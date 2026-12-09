// O caminho de uma pergunta: resposta fixa → pedir onde aparece o erro → busca → Gemma (Cloudflare) →
// gpt-oss-120b (Groq) → modo guiado. Com "geral": resposta fixa → Gemma → Groq, sem os trechos (responderGeral).
// A pergunta nunca vai para o log. O registro de uso (assistente/registro.js) é feito pelo controller.
// "pedeContexto: true" na resposta: o assistente devolveu uma pergunta (falta saber o aparelho, o app ou onde
// o erro aparece). O site mostra só o texto, sem "Isso ajudou?" e sem o botão do grupo.
// "podeGeral: true": a IA não citou página do site; o site oferece "Ver uma resposta geral" (responderGeral).
const { buscarNaConversa, normalizar, termos, termosDaPergunta } = require('./busca');
const {
    SYSTEM_PROMPT_GERAL, CONFERENCIAS_GERAL, instrucoes, respostaFixa, pedirOndeAparece, lerPedidoDeContexto, escolherOpcao,
    temRespostaGeral, semRespostaGeral, montarMensagem, montarMensagemGeral, conferirResposta, removerLinks
} = require('./regras');
const { MODELOS, chamarModelo, neuronsGastos } = require('./modelos');

const MAX_LINKS = 3;

function grupoGeral(indice) {
    return indice.grupos.find(g => (g.assuntos || []).some(a => normalizar(a).trim() === 'geral')) || null;
}

// Palavras dos nomes dos grupos que não dizem qual é o aparelho
const GENERICAS = new Set(['grupo', 'bomba', 'sensor', 'geral', 'vale', 'tudo', 'tecnologia', 'diabete', 'minim']);

// Grupo do aparelho citado na pergunta ("o smart perdeu o sinal" → grupo do Smart)
function grupoDaPergunta(indice, pergunta) {
    const daPergunta = new Set(termosDaPergunta(indice, pergunta).keys());
    if (!daPergunta.size) return null;
    return indice.grupos.find(g => {
        if ((g.assuntos || []).some(a => ['geral', 'vale tudo'].includes(normalizar(a).trim()))) return false;
        const palavras = termos([g.titulo, ...(g.assuntos || [])].join(' ')).filter(p => p.length > 2 && !GENERICAS.has(p) && !/^\d+$/.test(p));
        return palavras.some(p => daPergunta.has(p));
    }) || null;
}

// Grupo para o "Não resolveu? Pergunte no grupo": o do aparelho citado na pergunta, o citado na resposta,
// o da dúvida usada na resposta, o do aparelho citado nas perguntas anteriores da conversa ou o geral
function grupoIndicado(indice, pergunta, paginas = [], urlsDaResposta = [], anteriores = []) {
    const porUrl = url => indice.grupos.find(g => g.url === url);
    const faq = paginas.find(t => t.tipo === 'faq');
    return grupoDaPergunta(indice, pergunta)
        || urlsDaResposta.map(porUrl).find(Boolean)
        || (faq && faq.links.map(porUrl).find(Boolean))
        || [...anteriores].reverse().map(p => grupoDaPergunta(indice, p)).find(Boolean)
        || grupoGeral(indice);
}

// Páginas do site citadas na resposta (viram botões). Se a IA não citou nenhuma, não há botão:
// normalmente é porque o site não tem a resposta, e um botão "parecido" confundiria.
function paginasCitadas(indice, urls) {
    const porUrl = url => indice.trechos.find(t => t.url === url && t.tipo !== 'grupo');
    return [...new Map(urls.map(porUrl).filter(Boolean).map(t => [t.url, t])).values()].slice(0, MAX_LINKS);
}

function botoes(paginas) {
    return paginas.map(t => ({ titulo: t.titulo, url: t.url }));
}

// O código de erro aparece em alguma página do site? Então a busca acha a página e a IA responde direto,
// sem a pergunta "onde aparece esse erro?" (vale quando o FAQ ganhar, por exemplo, o erro 502 do Nightscout).
function codigoNoSite(indice, codigo) {
    const re = new RegExp(`\\b${codigo}\\b`);
    return indice.trechos.some(t => t.tipo !== 'grupo' && re.test(`${t.titulo} ${t.texto}`.replace(/https?:\/\/\S+/g, '')));
}

function semGrupo(grupo) {
    return grupo ? { titulo: grupo.titulo, url: grupo.url } : null;
}

function modoGuiado(indice, trechos, pergunta = '', anteriores = []) {
    const paginas = trechos.filter(t => t.tipo !== 'grupo').slice(0, MAX_LINKS);
    // Sem a IA, a página mais parecida pode ser de outro aparelho: o grupo só vem do aparelho citado na pergunta
    // (ou nas anteriores da conversa); sem aparelho, o geral.
    const grupo = semGrupo(grupoIndicado(indice, pergunta, [], [], anteriores));
    if (!paginas.length) {
        return {
            texto: 'Não encontrei isso no site. Pergunte no grupo do WhatsApp: outras famílias e os admins ajudam.',
            links: [],
            grupo,
            origem: 'guiado'
        };
    }
    return {
        texto: 'Não consegui montar uma resposta agora, mas estas páginas do site falam desse assunto:',
        links: botoes(paginas),
        grupo,
        origem: 'guiado'
    };
}

// Devolve { resposta, tentativas }. "resposta" vai para o site; "tentativas" só para o log.
// "anteriores": até 5 perguntas anteriores da conversa (só as perguntas, não as respostas), para entender
// continuações como "e com o Juggluco?". A IA recebe as 5; a busca usa só as 3 mais recentes, para um assunto
// antigo da conversa não puxar páginas erradas. A resposta fixa olha só a pergunta atual.
// "geral": a pessoa tocou em "Ver uma resposta geral" (responderGeral). A resposta fixa vale também aí.
// "ultima": a última resposta que a pessoa viu ({ texto, pedeContexto }). Se ela foi uma pergunta de volta,
// não há outra pergunta agora (no máximo uma seguida), e "1" ou "a segunda" viram o texto da opção escolhida.
const ANTERIORES_NA_BUSCA = 3;

async function responder(pergunta, { indice, cota, pausas, env = process.env, fetchImpl = fetch, modelos = MODELOS, anteriores = [], geral = false, ultima = null }) {
    const fixa = respostaFixa(pergunta);
    if (fixa) {
        return { resposta: { texto: fixa.resposta, links: [], grupo: null, origem: 'fixa', categoria: fixa.categoria }, tentativas: [] };
    }
    if (geral) return responderGeral(pergunta, { indice, cota, pausas, env, fetchImpl, modelos, anteriores });
    const jaPerguntou = !!(ultima && ultima.pedeContexto);
    const onde = jaPerguntou ? null : pedirOndeAparece(pergunta, anteriores);
    if (onde && !codigoNoSite(indice, onde.codigo)) {
        return { resposta: { texto: onde.resposta, links: [], grupo: null, origem: 'fixa', categoria: onde.categoria, pedeContexto: true }, tentativas: [] };
    }
    // "1" sozinho não acha nada na busca: com a opção escolhida junto, acha
    const escolhida = escolherOpcao(pergunta, ultima);
    const consulta = escolhida ? `${pergunta} (opção escolhida: ${escolhida})` : pergunta;

    const trechos = buscarNaConversa(indice, consulta, anteriores.slice(-ANTERIORES_NA_BUSCA));
    const mensagens = [
        { role: 'system', content: instrucoes({ podePerguntar: !jaPerguntou }) },
        { role: 'user', content: montarMensagem(consulta, trechos, indice.grupos, anteriores, ultima) }
    ];
    const { texto: textoDaIA, modelo, conferencia, tentativas } = await tentarModelos(mensagens, { indice, cota, pausas, env, fetchImpl, modelos });
    if (!textoDaIA) return { resposta: modoGuiado(indice, trechos, consulta, anteriores), tentativas };

    let texto = textoDaIA;
    const pedido = lerPedidoDeContexto(texto);
    // Pergunta de novo, logo depois de outra: sai como resposta comum (sem a marca), para não virar um interrogatório
    if (pedido.pede && pedido.texto && jaPerguntou) texto = pedido.texto;
    else if (pedido.pede && pedido.texto) {
        return {
            resposta: {
                texto: removerLinks(pedido.texto, conferencia.inventados),
                links: [],
                grupo: null,
                origem: 'ia',
                modelo,
                categoria: 'pedir_contexto',
                pedeContexto: true
            },
            tentativas
        };
    }
    const paginas = paginasCitadas(indice, conferencia.urls);
    const resposta = {
        texto: removerLinks(texto, conferencia.inventados),
        links: botoes(paginas),
        grupo: semGrupo(grupoIndicado(indice, consulta, paginas, conferencia.urls, anteriores)),
        origem: 'ia',
        modelo
    };
    // Sem página citada, normalmente o site não tem a resposta: o site oferece "Ver uma resposta geral"
    if (!paginas.length && geralLigada(env) && temRespostaGeral(consulta, anteriores)) resposta.podeGeral = true;
    return { resposta, tentativas };
}

// Tenta os modelos em ordem (Gemma → Groq). Falha, cota ou resposta descartada pela conferência: vai para o próximo.
// Devolve { texto, modelo, conferencia, tentativas }; sem nenhuma resposta boa, só { tentativas }.
async function tentarModelos(mensagens, { indice, cota, pausas, env, fetchImpl, modelos, extras = [] }) {
    const tentativas = [];
    for (const modelo of modelos) {
        if (pausas.pausado(modelo.nome)) {
            tentativas.push({ modelo: modelo.nome, erro: 'pausado' });
            continue;
        }
        if (modelo.provedor === 'cloudflare' && !cota.disponivel()) {
            tentativas.push({ modelo: modelo.nome, erro: 'cota do dia' });
            continue;
        }
        const r = await chamarModelo(modelo, mensagens, { env, fetchImpl });
        const neurons = modelo.provedor === 'cloudflare' ? neuronsGastos(modelo, r.uso) : 0;
        if (neurons) cota.somar(neurons);
        // Gasto de cada chamada (vai para o registro de uso; nunca para o site)
        const gasto = { provedor: modelo.provedor, uso: r.uso || null, neurons, limites: r.limites || null };
        if (r.erro) {
            if (r.pausaMs) pausas.pausar(modelo.nome, r.pausaMs);
            tentativas.push({ modelo: modelo.nome, erro: r.erro, ms: r.ms, ...gasto });
            continue;
        }
        const conferencia = conferirResposta(r.texto, indice.linksPermitidos, extras);
        if (conferencia.bloqueada) {
            tentativas.push({ modelo: modelo.nome, erro: `descartada (${conferencia.alertas.join(', ')})`, ms: r.ms, ...gasto });
            continue;
        }
        tentativas.push({ modelo: modelo.nome, ms: r.ms, alertas: conferencia.alertas, ...gasto });
        return { texto: r.texto, modelo: modelo.nome, conferencia, tentativas };
    }
    return { tentativas };
}

// Resposta geral ligada? ASSISTENTE_RESPOSTA_GERAL=0 no Northflank desliga sem mexer no código
// (o botão some do site e pedidos que chegarem recebem o texto de "sem resposta geral").
function geralLigada(env) {
    return String((env && env.ASSISTENTE_RESPOSTA_GERAL) || '').trim() !== '0';
}

const TEXTO_SEM_GERAL = 'Não tenho uma resposta geral segura para isso. Pergunte no grupo do WhatsApp: outras famílias e os admins ajudam.';
const TEXTO_TEMA_SEM_GERAL = 'Bomba, insulina, alarmes, AndroidAPS e tratamento dependem do aparelho e de cada criança, então o assistente não dá resposta geral sobre esses assuntos. Pergunte no grupo do WhatsApp: outras famílias e os admins ajudam.';
const TEXTO_GERAL_FORA = 'Não consegui montar uma resposta geral agora. Pergunte no grupo do WhatsApp: outras famílias e os admins ajudam.';

// "Ver uma resposta geral": a IA responde com o que sabe, sem os trechos do site.
// Sai com "geral: true" e categoria "conhecimento_geral"; o site mostra num cartão com aviso.
// Quando não há resposta geral (assunto de fora, a IA não sabe, desligada), categoria "geral_sem_resposta".
async function responderGeral(pergunta, { indice, cota, pausas, env, fetchImpl, modelos, anteriores }) {
    const grupo = semGrupo(grupoIndicado(indice, pergunta, [], [], anteriores));
    const semResposta = (texto, extra = {}) => ({ texto, links: [], grupo, origem: 'fixa', categoria: 'geral_sem_resposta', ...extra });
    if (!geralLigada(env)) return { resposta: semResposta(TEXTO_SEM_GERAL), tentativas: [] };
    if (!temRespostaGeral(pergunta, anteriores)) return { resposta: semResposta(TEXTO_TEMA_SEM_GERAL), tentativas: [] };

    const mensagens = [
        { role: 'system', content: SYSTEM_PROMPT_GERAL },
        { role: 'user', content: montarMensagemGeral(pergunta, anteriores) }
    ];
    const { texto, modelo, conferencia, tentativas } = await tentarModelos(mensagens, { indice, cota, pausas, env, fetchImpl, modelos, extras: CONFERENCIAS_GERAL });
    if (!texto) return { resposta: semResposta(TEXTO_GERAL_FORA, { origem: 'guiado' }), tentativas };
    if (semRespostaGeral(texto)) return { resposta: semResposta(TEXTO_SEM_GERAL, { origem: 'ia', modelo }), tentativas };
    return {
        resposta: {
            texto: removerLinks(texto, conferencia.inventados),
            links: [],
            grupo,
            origem: 'ia',
            modelo,
            categoria: 'conhecimento_geral',
            geral: true
        },
        tentativas
    };
}

module.exports = { responder, modoGuiado, grupoIndicado, grupoDaPergunta, paginasCitadas, geralLigada };
