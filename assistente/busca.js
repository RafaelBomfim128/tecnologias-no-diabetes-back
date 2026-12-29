// Busca dos trechos do site mais parecidos com a pergunta (BM25 simples, sem banco de vetores).
// O conteúdo vem do site: https://tecnologiasnodiabetes.com.br/assistente-corpus.json (gerado no build).

// Palavras que não ajudam a achar o assunto
const STOP = new Set(('a o e é as os um uma uns umas de da do das dos em no na nos nas por pra pro para com sem ' +
    'que se me te ele ela eles elas eu voce vc meu minha meus minhas seu sua seus suas dele dela isso esse essa ' +
    'este esta isto ao aos mais muito ja tem ter tá ta tô to foi ser era sao como qual quais quando onde ' +
    'porque por que q fazer faço faco fasso faso vose posso pode da dar so ou mas nao não sim tambem também lo la').split(/\s+/)
    .map(w => normalizar(w).trim()));

// Minúsculas, sem acento, só letras e números
function normalizar(texto) {
    return String(texto || '')
        .toLowerCase()
        .normalize('NFD').replace(/[̀-ͯ]/g, '')
        .replace(/[^a-z0-9]+/g, ' ');
}

// Raiz simples para juntar plural e algumas formas verbais (sensores → sensor, calibro → calibr,
// desconectou/desconectado → desconect, perdeu/perdido → perd)
function raiz(palavra) {
    let p = palavra;
    if (p.length > 4) p = p.replace(/(oes|aes|ais|eis|ns|s)$/, m => (m === 'ns' ? 'm' : m === 'oes' || m === 'aes' ? 'ao' : ''));
    if (p.length > 6 && /(ado|ada|ido|ida)$/.test(p)) return p.slice(0, -3);
    if (p.length > 5) p = p.replace(/(ando|endo|indo|ar|er|ir|ou|eu|ei|o|a|e)$/, '');
    return p;
}

// Nomes escritos como se fala ou separados ("x drip", "naitscout", "android aps") viram o nome do site.
// Valem para o site e para a pergunta, depois de normalizar.
const APELIDOS = [
    [/\b(?:x|xis|xiz|chis|shis)\s?drip[eiy]?\b/g, 'xdrip'],
    [/\b(?:night|nigth|nait|naiti|naite|naight)\s?(?:scout|scaut|iscaut|iscout|scalt|scot)\b/g, 'nightscout'],
    [/\bandroid\s+aps\b/g, 'androidaps'],
    // o JugglucoNG mudou de nome para Glucy (12/2026): os dois nomes contam como um só
    [/\bglucy\b/g, 'jugglucong'],
    // o corretor do celular troca Libre por "livre"; "espaço livre", "tempo livre" etc. continuam
    [/(?<!\b(?:espaco|tempo|memoria|armazenamento|acesso|software|codigo|gratis|graca|horario|uso)\s)\blivre(s?)\b/g, 'libre$1'],
    // Na comunidade, "Libre 2" quase sempre é o Libre 2 Plus, e o site só fala do 2 Plus (decisão do Rafael,
    // 10/12/2026). Vem depois de "livre" → "libre", para "livre 2" também valer.
    [/\blibre ?2\b(?! ?plus\b)/g, 'libre 2 plus'],
    // "simbionic", "simbionix", "sinbionics", "sibionix"
    [/\bsi[mn]?bion[ie]?[ckx]s?\b/g, 'sibionics'],
    [/\bfree\s+style\b/g, 'freestyle'],
    // o site fala "filho"; sem isso "filha" viraria "falha"
    [/\bfilha(s?)\b/g, 'filho$1']
];

// "baixo" é ambíguo: "onde baixo o xDrip" (baixar) x "glicose baixa/baixo". Só vira "baixar" depois
// de palavras de pedido; "baixe" é sempre baixar. "Abaixar o app" e "baichar" também são baixar,
// mas "abaixar a glicose" continua como está.
function desambiguar(texto) {
    let t = texto;
    for (const [de, para] of APELIDOS) t = t.replace(de, para);
    return t
        .replace(/\babaixar\b(?!\s+(?:a\s+|o\s+)?(?:glicose|glicemia|acucar|taxa|hiper))/g, 'baixar')
        .replace(/\bbaich(ar|ei|e|o)\b/g, 'baix$1')
        .replace(/\b(onde|como|quero|queria|preciso|vou|posso|consigo|eu) baixo\b/g, '$1 baixar')
        .replace(/\bbaixe\b/g, 'baixar');
}

// "instalado" conta como "instal" (junta com instalar) e como "instalad" (acha a mensagem "App não instalado")
function raizes(palavra) {
    const r = raiz(palavra);
    const sem = palavra.replace(/s$/, '');
    return r.length + 3 === sem.length && /(ado|ada|ido|ida)$/.test(sem) ? [r, sem.slice(0, -1)] : [r];
}

// Palavras inteiras (sem raiz) que contam para a busca
function palavras(texto) {
    return desambiguar(normalizar(texto)).split(' ').filter(p => p.length > 1 && !STOP.has(p));
}

function termos(texto) {
    return palavras(texto).flatMap(raizes);
}

// Erros de digitação: "xdrop" → xdrip, "jugluco" → juggluco, "libri" → libre, "sibionix" → sibionics.
// Uma palavra da pergunta que não existe no site troca pela palavra do site mais parecida:
// até 1 letra de diferença (trocada, a mais, a menos ou duas invertidas); 2 letras nas palavras longas.
const MIN_LETRAS_ERRO = 5;
const MIN_LETRAS_DOIS_ERROS = 8;
const PESO_CORRIGIDA = 0.8;

// Distância de edição com troca de letras vizinhas; para cedo quando passa do limite
function distancia(a, b, limite) {
    if (Math.abs(a.length - b.length) > limite) return limite + 1;
    let antes = null;
    let linha = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
        const nova = [i];
        let menor = i;
        for (let j = 1; j <= b.length; j++) {
            const custo = a[i - 1] === b[j - 1] ? 0 : 1;
            let d = Math.min(linha[j] + 1, nova[j - 1] + 1, linha[j - 1] + custo);
            if (antes && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, antes[j - 2] + 1);
            nova.push(d);
            if (d < menor) menor = d;
        }
        if (menor > limite) return limite + 1;
        antes = linha;
        linha = nova;
    }
    return linha[b.length];
}

// Raízes do site para uma palavra da pergunta (com o peso de cada uma)
function corrigir(indice, palavra) {
    const exata = raiz(palavra);
    if (indice.palavras.has(palavra) || indice.df.has(exata)) return raizes(palavra).map(r => [r, 1]);
    if (palavra.length < MIN_LETRAS_ERRO || /\d/.test(palavra)) return [];
    if (indice.correcoes.has(palavra)) return indice.correcoes.get(palavra);
    const limite = palavra.length >= MIN_LETRAS_DOIS_ERROS ? 2 : 1;
    let melhor = limite + 1;
    let achadas = [];
    for (const candidata of [...indice.palavras.keys(), ...STOP]) {
        const d = distancia(palavra, candidata, Math.min(limite, melhor));
        if (d < melhor) { melhor = d; achadas = [candidata]; } else if (d === melhor && d <= limite) achadas.push(candidata);
    }
    // Parecida com uma palavra que não ajuda ("cmoo" → como): fica de fora
    let resultado = [];
    if (melhor <= limite && !achadas.some(p => STOP.has(p))) {
        const raizes = [...new Set(achadas.map(p => indice.palavras.get(p)))];
        resultado = raizes.sort((a, b) => (indice.df.get(b) || 0) - (indice.df.get(a) || 0)).slice(0, 2).map(r => [r, PESO_CORRIGIDA]);
    }
    if (indice.correcoes.size < 5000) indice.correcoes.set(palavra, resultado);
    return resultado;
}

// Termos da pergunta já corrigidos, com peso: Map(raiz → peso)
function termosDaPergunta(indice, texto, peso = 1) {
    const q = new Map();
    for (const p of palavras(texto)) {
        for (const [r, w] of corrigir(indice, p)) if ((q.get(r) || 0) < w * peso) q.set(r, w * peso);
    }
    return q;
}

// Monta o índice a partir do conteúdo do site. Lança erro se o arquivo não tiver o formato esperado.
function criarIndice(conteudo) {
    if (!conteudo || !Array.isArray(conteudo.trechos) || conteudo.trechos.length === 0) {
        throw new Error('Conteúdo do assistente vazio ou em formato inesperado');
    }
    // Palavras do site (para corrigir erros de digitação) e a raiz de cada uma
    const vocabulario = new Map();
    const trechos = conteudo.trechos
        .filter(t => t && t.titulo && t.url)
        .map((t, id) => {
            const doTitulo = palavras(t.titulo);
            const todas = [...doTitulo, ...palavras(t.texto), ...palavras(t.busca)];
            todas.forEach(p => vocabulario.set(p, raiz(p)));
            // o título conta duas vezes: é onde está o assunto
            const lista = [...doTitulo, ...todas].flatMap(raizes);
            const tf = new Map();
            lista.forEach(p => tf.set(p, (tf.get(p) || 0) + 1));
            return { id, tipo: t.tipo, titulo: t.titulo, url: t.url, texto: t.texto || '', links: t.links || [], tf, tamanho: lista.length, noTitulo: new Set(doTitulo.flatMap(raizes)),
                appDeFora: [...doTitulo, ...palavras(t.url.replace(/^https?:\/\/[^/]+\//, ''))].map(raiz).some(p => APPS_DE_FORA.has(p)) };
        });
    const df = new Map();
    trechos.forEach(t => t.tf.forEach((_, p) => df.set(p, (df.get(p) || 0) + 1)));
    const grupos = (conteudo.grupos || []).filter(g => g && g.titulo && g.url);
    grupos.forEach(g => palavras([g.titulo, ...(g.assuntos || [])].join(' ')).forEach(p => vocabulario.set(p, raiz(p))));
    // Links que podem aparecer numa resposta: páginas do conteúdo, links citados nelas e os grupos
    const linksPermitidos = new Set([
        ...trechos.flatMap(t => [t.url, ...t.links]),
        ...grupos.map(g => g.url),
        conteudo.site
    ].filter(Boolean));
    return {
        versao: conteudo.versao || '',
        site: conteudo.site || 'https://tecnologiasnodiabetes.com.br/',
        trechos,
        df,
        mediaTamanho: trechos.reduce((s, t) => s + t.tamanho, 0) / trechos.length,
        palavras: vocabulario,
        aparelhos: new Set(grupos
            .filter(g => !(g.assuntos || []).some(a => ['geral', 'vale tudo'].includes(normalizar(a).trim())))
            .flatMap(g => termos([g.titulo, ...(g.assuntos || [])].join(' ')))
            .filter(p => p.length > 2 && !GENERICAS.has(p) && !APPS_DE_FORA.has(p) && !/^\d+$/.test(p))),
        correcoes: new Map(),
        grupos,
        linksPermitidos
    };
}

// Peso maior para o FAQ (é onde estão as respostas)
const PESO_TIPO = { faq: 1.4, ferramenta: 1.2, grupo: 0.8, material: 0.6 };

// Palavras das perguntas anteriores da conversa contam menos que as da pergunta atual:
// ajudam no "e com o Juggluco?" sem puxar a busca quando a pessoa muda de assunto.
const PESO_CONTEXTO = 0.5;

// Apps que não são do fabricante. Se a pergunta (e a conversa) não cita nenhum, a pessoa quer o app oficial
// (é o que o site orienta durante o prazo do sensor): as páginas com esses apps no título ou no endereço
// (gerador-qr-code-juggluco-sibionics) contam só 35%,
// inclusive "Posso usar o app oficial junto com o Juggluco?", que é sobre o Juggluco.
// "como usar o Sibionics" → app oficial; "Sibionics com xDrip" ou "com o Juggluco" → Juggluco.
const APPS_DE_FORA = new Set(['juggluc', 'jugglucong', 'xdrip', 'zukka', 'diabox', 'androidap', 'aaps']);
const PESO_APP_DE_FORA = 0.35;
// Página cujo título tem as palavras da pergunta sobe até 50% (todas no título). Palavra rara pesa mais:
// em "como usar o Sibionics", ter "Sibionics" no título vale mais que ter "usar".
const BONUS_TITULO = 0.5;
// Aparelho citado na pergunta (os nomes vêm da aba Grupos): página com ele no título vale 50% a mais
const BONUS_APARELHO = 1.5;
const GENERICAS = new Set(['grupo', 'bomba', 'sensor', 'geral', 'vale', 'tudo', 'tecnologi', 'diabet', 'minim', 'ios']);

function buscar(indice, pergunta, { k = 5, maxCaracteres = 5000, contexto = '' } = {}) {
    const q = termosDaPergunta(indice, pergunta);
    for (const [p, peso] of termosDaPergunta(indice, contexto, PESO_CONTEXTO)) if (!q.has(p)) q.set(p, peso);
    const N = indice.trechos.length;
    const citaAppDeFora = [...q.keys()].some(p => APPS_DE_FORA.has(p));
    const citaAparelho = [...q.keys()].filter(p => indice.aparelhos.has(p));
    const idf = p => { const n = indice.df.get(p) || 0; return Math.log(1 + (N - n + 0.5) / (n + 0.5)); };
    const daPergunta = [...q].filter(([p, peso]) => peso > PESO_CONTEXTO && indice.df.has(p)).map(([p]) => [p, idf(p)]);
    const totalIdf = daPergunta.reduce((s, [, v]) => s + v, 0);
    const pontuados = indice.trechos.map(t => {
        let nota = 0;
        for (const [p, peso] of q) {
            const f = t.tf.get(p);
            if (!f) continue;
            nota += peso * idf(p) * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * t.tamanho / indice.mediaTamanho));
        }
        if (!nota) return { trecho: t, nota: 0 };
        nota *= PESO_TIPO[t.tipo] || 1;
        if (totalIdf) nota *= 1 + BONUS_TITULO * daPergunta.reduce((s, [p, v]) => s + (t.noTitulo.has(p) ? v : 0), 0) / totalIdf;
        if (citaAparelho.length && citaAparelho.some(p => t.noTitulo.has(p))) nota *= BONUS_APARELHO;
        if (!citaAppDeFora && t.appDeFora) nota *= PESO_APP_DE_FORA;
        return { trecho: t, nota };
    }).filter(s => s.nota > 0).sort((a, b) => b.nota - a.nota);

    const escolhidos = [];
    let usados = 0;
    for (const s of pontuados) {
        if (escolhidos.length >= k) break;
        const tamanho = s.trecho.titulo.length + s.trecho.texto.length + s.trecho.url.length;
        if (escolhidos.length && usados + tamanho > maxCaracteres) continue;
        escolhidos.push({ ...s.trecho, nota: Number(s.nota.toFixed(2)) });
        usados += tamanho;
    }
    return escolhidos;
}

// Busca de uma pergunta dentro de uma conversa: intercala os trechos da pergunta sozinha com os da pergunta
// somada às anteriores. "E com o Juggluco?" depois de uma pergunta do Smart traz o Smart com Juggluco; e quem
// muda de assunto ("onde baixo o xDrip?") continua recebendo os trechos da pergunta nova. A IA escolhe.
function buscarNaConversa(indice, pergunta, anteriores = [], { k = 5, maxCaracteres = 5000 } = {}) {
    if (!anteriores.length) return buscar(indice, pergunta, { k, maxCaracteres });
    const sozinha = buscar(indice, pergunta, { k, maxCaracteres: Infinity });
    const comConversa = buscar(indice, pergunta, { k, maxCaracteres: Infinity, contexto: anteriores.join(' ') });
    const escolhidos = [];
    const vistos = new Set();
    let usados = 0;
    for (let i = 0; i < k && escolhidos.length < k; i++) {
        for (const t of [sozinha[i], comConversa[i]]) {
            if (!t || vistos.has(t.url) || escolhidos.length >= k) continue;
            const tamanho = t.titulo.length + t.texto.length + t.url.length;
            if (escolhidos.length && usados + tamanho > maxCaracteres) continue;
            vistos.add(t.url);
            escolhidos.push(t);
            usados += tamanho;
        }
    }
    return escolhidos;
}

module.exports = { normalizar, termos, termosDaPergunta, distancia, criarIndice, buscar, buscarNaConversa };
