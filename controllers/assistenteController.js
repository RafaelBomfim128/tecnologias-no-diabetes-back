// Assistente com IA do site ("Pergunte ao TnD").
//   POST /api/assistente           { pergunta, token | passe, anteriores?, ultimaResposta?, geral?, conversa? }
//                                  -> { texto, links, grupo, origem, modelo?, categoria?, pedeContexto?, podeGeral?, geral?, passe?, registro }
//                                  pedeContexto: true quando a resposta é uma pergunta de volta (falta o aparelho, o app ou onde o erro aparece)
//                                  podeGeral: true quando o site não tem a resposta; o site oferece "Ver uma resposta geral",
//                                  que manda a mesma pergunta com geral: true (resposta da IA sem o site, com aviso)
//                                  anteriores: até 5 perguntas anteriores da conversa (só as perguntas)
//                                  ultimaResposta: { texto, pedeContexto } da última resposta mostrada (não é guardada)
//                                  conversa: número aleatório que o site cria a cada conversa (só na memória da página);
//                                  vai para o registro, para ver a conversa inteira numa linha (assistente_conversas)
//                                  passe: entregue depois do Turnstile; vale 30 min (assistente/passe.js)
//                                  registro: número aleatório da linha guardada, para o voto
//   POST /api/assistente/feedback  { ajudou, registro? } -> soma no contador "Isso ajudou?" e marca o voto na pergunta
// Soma nos contadores (docs/assistente.sql) e guarda a pergunta limpa, sem IP, por 90 dias
// (assistente/registro.js e docs/assistente_registro.sql). A pergunta nunca vai para o log.
const crypto = require('crypto');
const { Conteudo } = require('../assistente/conteudo');
const { montarRegistro, ID_VALIDO } = require('../assistente/registro');
const { CotaCloudflare, Pausas } = require('../assistente/modelos');
const { responder } = require('../assistente/responder');
const { conferirTurnstile } = require('../assistente/turnstile');
const { Passes } = require('../assistente/passe');

// 1 letra basta: a resposta a uma pergunta de volta pode ser só "1" (10/12/2026; antes eram 3)
const MIN_CARACTERES = 1;
const MAX_CARACTERES = 300;
const MAX_ANTERIORES = 5;
const MAX_ULTIMA_RESPOSTA = 1500;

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

// Última resposta mostrada na conversa (para a IA saber o que perguntou). Mantém as quebras de linha das opções.
function limparUltimaResposta(valor) {
    if (!valor || typeof valor !== 'object' || typeof valor.texto !== 'string') return null;
    const texto = valor.texto.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_ULTIMA_RESPOSTA);
    return texto ? { texto, pedeContexto: valor.pedeContexto === true } : null;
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
    registrar = linha => require('../queries').registrarPerguntaAssistente(linha),
    votar = (id, ajudou) => require('../queries').votarAssistente(id, ajudou),
    lerNeuronsHoje = () => require('../queries').neuronsHojeAssistente(),
    novoId = () => crypto.randomUUID(),
    verificarOrigem = (req, res) => require('../utils').verifyAllMiddlewares(req, res),
    turnstile = conferirTurnstile,
    passes = new Passes(),
    responderImpl = responder,
    env = process.env
} = {}) {
    // Contador nunca atrasa nem derruba a resposta
    const somar = nome => Promise.resolve().then(() => contar(nome)).catch(e => console.error(`Assistente: contador ${nome}: ${e.message}`));
    // O registro também: a resposta sai sem esperar o Supabase
    const guardar = linha => Promise.resolve().then(() => registrar(linha)).catch(e => console.error(`Assistente: registro: ${e.message}`));

    async function perguntar(req, res) {
        if (!verificarOrigem(req, res)) return;
        const { pergunta, token, anteriores, passe, geral, ultimaResposta, conversa: idConversa } = req.body || {};
        const texto = limparTexto(pergunta);
        if (!textoValido(texto)) {
            return res.status(400).json({ error: 'pergunta_invalida', min: MIN_CARACTERES, max: MAX_CARACTERES });
        }
        // Com um passe válido, não precisa do Turnstile de novo; sem ele, o Turnstile confere e um passe novo vai na resposta
        let passeNovo;
        if (!passes.usar(passe, req.ip)) {
            const humano = await turnstile(token, { env });
            if (!humano.ok) return res.status(403).json({ error: 'verificacao', motivo: humano.motivo });
            passeNovo = passes.emitir(req.ip);
        }
        const comPasse = corpo => (passeNovo ? { ...corpo, passe: passeNovo } : corpo);
        if (!conteudo.pronto()) return res.status(503).json(comPasse({ error: 'indisponivel' }));

        try {
            const inicio = Date.now();
            const conversa = limparAnteriores(anteriores);
            const { resposta, tentativas } = await responderImpl(texto, { indice: conteudo.indice, cota, pausas, env, anteriores: conversa, geral: geral === true, ultima: limparUltimaResposta(ultimaResposta) });
            const ms = Date.now() - inicio;
            somar(CONTADORES.perguntas);
            somar(resposta.origem === 'ia' ? CONTADORES[resposta.modelo] || CONTADORES.gemma : CONTADORES[resposta.origem]);
            const registro = novoId();
            guardar(montarRegistro({ id: registro, conversa: idConversa, pergunta: texto, anteriores: conversa, resposta, tentativas, ms }));
            // Log sem a pergunta: só o caminho que a resposta fez
            console.log(`Assistente: ${resposta.origem}${resposta.modelo ? ` (${resposta.modelo})` : ''}${resposta.categoria ? ` [${resposta.categoria}]` : ''} em ${ms} ms` +
                (tentativas.length ? ` | ${tentativas.map(t => `${t.modelo}: ${t.erro || 'ok'}`).join('; ')}` : ''));
            return res.status(200).json(comPasse({ ...resposta, registro }));
        } catch (error) {
            console.error('Assistente: erro inesperado:', error.message);
            return res.status(500).json({ error: 'Erro interno no servidor.' });
        }
    }

    async function feedback(req, res) {
        if (!verificarOrigem(req, res)) return;
        const { ajudou, registro } = req.body || {};
        if (typeof ajudou !== 'boolean') return res.status(400).json({ error: 'Dados inválidos' });
        somar(ajudou ? CONTADORES.sim : CONTADORES.nao);
        // Sem registro (site antigo) ou fora do formato: só o contador
        if (typeof registro === 'string' && ID_VALIDO.test(registro)) {
            Promise.resolve().then(() => votar(registro, ajudou)).catch(e => console.error(`Assistente: voto: ${e.message}`));
        }
        return res.status(200).json({ ok: true });
    }

    // Depois de reiniciar, a conta de neurons do dia continua de onde estava (se o Supabase responder)
    async function retomarCota() {
        try {
            const neurons = await lerNeuronsHoje();
            if (neurons != null) cota.retomar(neurons);
        } catch (e) {
            console.error(`Assistente: não deu para ler o gasto do dia: ${e.message}`);
        }
    }

    function iniciar() {
        retomarCota();
        return conteudo.iniciar();
    }

    return { perguntar, feedback, iniciar, conteudo, cota, retomarCota };
}

module.exports = { criarAssistente, limparAnteriores, limparUltimaResposta, CONTADORES, MIN_CARACTERES, MAX_CARACTERES, MAX_ANTERIORES };
