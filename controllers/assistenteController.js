// Assistente com IA do site ("Pergunte ao TnD").
//   POST /api/assistente           { pergunta, token, anteriores? }  -> { texto, links, grupo, origem, modelo? }
//                                  anteriores: até 2 perguntas anteriores da conversa (só as perguntas)
//   POST /api/assistente/feedback  { ajudou }           -> soma no contador "Isso ajudou?"
// Não guarda a pergunta nem o IP: só soma nos contadores (tabela contadores, docs/assistente.sql).
const { Conteudo } = require('../assistente/conteudo');
const { CotaCloudflare, Pausas } = require('../assistente/modelos');
const { responder } = require('../assistente/responder');
const { conferirTurnstile } = require('../assistente/turnstile');

const MIN_CARACTERES = 3;
const MAX_CARACTERES = 300;
const MAX_ANTERIORES = 2;

function limparTexto(valor) {
    return typeof valor === 'string' ? valor.replace(/\s+/g, ' ').trim() : '';
}

function textoValido(texto) {
    return texto.length >= MIN_CARACTERES && texto.length <= MAX_CARACTERES;
}

// Perguntas anteriores da conversa: o que vier fora do formato é ignorado (a pergunta atual segue sozinha)
function limparAnteriores(valor) {
    if (!Array.isArray(valor)) return [];
    return valor.slice(-MAX_ANTERIORES).map(limparTexto).filter(textoValido);
}

const CONTADORES = {
    perguntas: 'assistente_perguntas',
    fixa: 'assistente_fixa',
    gemma: 'assistente_ia_cloudflare',
    groq: 'assistente_ia_groq',
    guiado: 'assistente_guiado',
    sim: 'assistente_ajudou_sim',
    nao: 'assistente_ajudou_nao'
};

function criarAssistente({
    conteudo = new Conteudo(),
    cota = new CotaCloudflare(),
    pausas = new Pausas(),
    contar = nome => require('../queries').incrementCounter(nome),
    verificarOrigem = (req, res) => require('../utils').verifyAllMiddlewares(req, res),
    turnstile = conferirTurnstile,
    responderImpl = responder,
    env = process.env
} = {}) {
    // Contador nunca atrasa nem derruba a resposta
    const somar = nome => Promise.resolve().then(() => contar(nome)).catch(e => console.error(`Assistente: contador ${nome}: ${e.message}`));

    async function perguntar(req, res) {
        if (!verificarOrigem(req, res)) return;
        const { pergunta, token, anteriores } = req.body || {};
        const texto = limparTexto(pergunta);
        if (!textoValido(texto)) {
            return res.status(400).json({ error: 'pergunta_invalida', min: MIN_CARACTERES, max: MAX_CARACTERES });
        }
        const humano = await turnstile(token, { env });
        if (!humano.ok) return res.status(403).json({ error: 'verificacao', motivo: humano.motivo });
        if (!conteudo.pronto()) return res.status(503).json({ error: 'indisponivel' });

        try {
            const inicio = Date.now();
            const { resposta, tentativas } = await responderImpl(texto, { indice: conteudo.indice, cota, pausas, env, anteriores: limparAnteriores(anteriores) });
            somar(CONTADORES.perguntas);
            somar(resposta.origem === 'ia' ? CONTADORES[resposta.modelo] || CONTADORES.gemma : CONTADORES[resposta.origem]);
            // Log sem a pergunta: só o caminho que a resposta fez
            console.log(`Assistente: ${resposta.origem}${resposta.modelo ? ` (${resposta.modelo})` : ''}${resposta.categoria ? ` [${resposta.categoria}]` : ''} em ${Date.now() - inicio} ms` +
                (tentativas.length ? ` | ${tentativas.map(t => `${t.modelo}: ${t.erro || 'ok'}`).join('; ')}` : ''));
            return res.status(200).json(resposta);
        } catch (error) {
            console.error('Assistente: erro inesperado:', error.message);
            return res.status(500).json({ error: 'Erro interno no servidor.' });
        }
    }

    async function feedback(req, res) {
        if (!verificarOrigem(req, res)) return;
        const { ajudou } = req.body || {};
        if (typeof ajudou !== 'boolean') return res.status(400).json({ error: 'Dados inválidos' });
        somar(ajudou ? CONTADORES.sim : CONTADORES.nao);
        return res.status(200).json({ ok: true });
    }

    return { perguntar, feedback, iniciar: () => conteudo.iniciar(), conteudo, cota };
}

module.exports = { criarAssistente, limparAnteriores, CONTADORES, MIN_CARACTERES, MAX_CARACTERES, MAX_ANTERIORES };
