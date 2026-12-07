// Busca dos trechos do site mais parecidos com a pergunta (BM25 simples, sem banco de vetores).
// O conteúdo vem do site: https://tecnologiasnodiabetes.com.br/assistente-corpus.json (gerado no build).

// Palavras que não ajudam a achar o assunto
const STOP = new Set(('a o e é as os um uma uns umas de da do das dos em no na nos nas por pra pro para com sem ' +
    'que se me te ele ela eles elas eu voce vc meu minha meus minhas seu sua seus suas dele dela isso esse essa ' +
    'este esta isto ao aos mais muito ja tem ter tá ta tô to foi ser era sao como qual quais quando onde ' +
    'porque por que q fazer faço faco posso pode da dar so ou mas nao não sim tambem também lo la').split(/\s+/)
    .map(w => normalizar(w).trim()));

// Minúsculas, sem acento, só letras e números
function normalizar(texto) {
    return String(texto || '')
        .toLowerCase()
        .normalize('NFD').replace(/[̀-ͯ]/g, '')
        .replace(/[^a-z0-9]+/g, ' ');
}

// Raiz simples para juntar plural e algumas formas verbais (sensores → sensor, calibro → calibr)
function raiz(palavra) {
    let p = palavra;
    if (p.length > 4) p = p.replace(/(oes|aes|ais|eis|ns|s)$/, m => (m === 'ns' ? 'm' : m === 'oes' || m === 'aes' ? 'ao' : ''));
    if (p.length > 5) p = p.replace(/(ando|endo|indo|ar|er|ir|ou|ei|o|a|e)$/, '');
    return p;
}

// "baixo" é ambíguo: "onde baixo o xDrip" (baixar) x "glicose baixa/baixo". Só vira "baixar" depois
// de palavras de pedido; "baixe" é sempre baixar.
function desambiguar(texto) {
    return texto
        .replace(/\b(onde|como|quero|queria|preciso|vou|posso|consigo|eu) baixo\b/g, '$1 baixar')
        .replace(/\bbaixe\b/g, 'baixar');
}

function termos(texto) {
    return desambiguar(normalizar(texto)).split(' ').filter(p => p.length > 1 && !STOP.has(p)).map(raiz);
}

// Monta o índice a partir do conteúdo do site. Lança erro se o arquivo não tiver o formato esperado.
function criarIndice(conteudo) {
    if (!conteudo || !Array.isArray(conteudo.trechos) || conteudo.trechos.length === 0) {
        throw new Error('Conteúdo do assistente vazio ou em formato inesperado');
    }
    const trechos = conteudo.trechos
        .filter(t => t && t.titulo && t.url)
        .map((t, id) => {
            // o título conta duas vezes: é onde está o assunto
            const lista = [...termos(t.titulo), ...termos(t.titulo), ...termos(t.texto), ...termos(t.busca)];
            const tf = new Map();
            lista.forEach(p => tf.set(p, (tf.get(p) || 0) + 1));
            return { id, tipo: t.tipo, titulo: t.titulo, url: t.url, texto: t.texto || '', links: t.links || [], tf, tamanho: lista.length };
        });
    const df = new Map();
    trechos.forEach(t => t.tf.forEach((_, p) => df.set(p, (df.get(p) || 0) + 1)));
    const grupos = (conteudo.grupos || []).filter(g => g && g.titulo && g.url);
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
        grupos,
        linksPermitidos
    };
}

// Peso maior para o FAQ (é onde estão as respostas)
const PESO_TIPO = { faq: 1.4, ferramenta: 1.2, grupo: 0.8, material: 0.6 };

// Palavras das perguntas anteriores da conversa contam menos que as da pergunta atual:
// ajudam no "e com o Juggluco?" sem puxar a busca quando a pessoa muda de assunto.
const PESO_CONTEXTO = 0.5;

function buscar(indice, pergunta, { k = 5, maxCaracteres = 5000, contexto = '' } = {}) {
    const q = new Map(termos(pergunta).map(p => [p, 1]));
    for (const p of termos(contexto)) if (!q.has(p)) q.set(p, PESO_CONTEXTO);
    const N = indice.trechos.length;
    const pontuados = indice.trechos.map(t => {
        let nota = 0;
        for (const [p, peso] of q) {
            const f = t.tf.get(p);
            if (!f) continue;
            const n = indice.df.get(p) || 0;
            const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
            nota += peso * idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * t.tamanho / indice.mediaTamanho));
        }
        return { trecho: t, nota: nota * (PESO_TIPO[t.tipo] || 1) };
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

module.exports = { normalizar, termos, criarIndice, buscar, buscarNaConversa };
