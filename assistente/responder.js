// O caminho de uma pergunta: resposta fixa → busca → Gemma (Cloudflare) → gpt-oss-120b (Groq) → modo guiado.
// A pergunta nunca vai para o log. O registro de uso (assistente/registro.js) é feito pelo controller.
const { buscarNaConversa, normalizar, termos, termosDaPergunta } = require('./busca');
const { SYSTEM_PROMPT, respostaFixa, montarMensagem, conferirResposta, removerLinks } = require('./regras');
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
// "anteriores": até 2 perguntas anteriores da conversa (só as perguntas, não as respostas), para entender
// continuações como "e com o Juggluco?". A resposta fixa olha só a pergunta atual.
async function responder(pergunta, { indice, cota, pausas, env = process.env, fetchImpl = fetch, modelos = MODELOS, anteriores = [] }) {
    const fixa = respostaFixa(pergunta);
    if (fixa) {
        return { resposta: { texto: fixa.resposta, links: [], grupo: null, origem: 'fixa', categoria: fixa.categoria }, tentativas: [] };
    }

    const trechos = buscarNaConversa(indice, pergunta, anteriores);
    const mensagens = [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: montarMensagem(pergunta, trechos, indice.grupos, anteriores) }
    ];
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
        const conferencia = conferirResposta(r.texto, indice.linksPermitidos);
        if (conferencia.bloqueada) {
            tentativas.push({ modelo: modelo.nome, erro: `descartada (${conferencia.alertas.join(', ')})`, ms: r.ms, ...gasto });
            continue;
        }
        tentativas.push({ modelo: modelo.nome, ms: r.ms, alertas: conferencia.alertas, ...gasto });
        const paginas = paginasCitadas(indice, conferencia.urls);
        return {
            resposta: {
                texto: removerLinks(r.texto, conferencia.inventados),
                links: botoes(paginas),
                grupo: semGrupo(grupoIndicado(indice, pergunta, paginas, conferencia.urls, anteriores)),
                origem: 'ia',
                modelo: modelo.nome
            },
            tentativas
        };
    }

    return { resposta: modoGuiado(indice, trechos, pergunta, anteriores), tentativas };
}

module.exports = { responder, modoGuiado, grupoIndicado, grupoDaPergunta, paginasCitadas };
