// Conteúdo pequeno, no formato do assistente-corpus.json do site, e um fetch simulado para os testes.
const SITE = 'https://tecnologiasnodiabetes.com.br/';

const CONTEUDO = {
    versao: 'abc123',
    site: SITE,
    grupos: [
        { titulo: 'Tecnologias no Diabetes 2', url: `${SITE}grupo-geral`, assuntos: ['Geral'] },
        { titulo: 'Libre (1 e 2)', url: `${SITE}grupo-libre`, assuntos: ['Libre'] }
    ],
    trechos: [
        {
            tipo: 'faq',
            titulo: 'Quando e como calibrar o sensor?',
            url: `${SITE}duvida-calibrar-sensor.html`,
            texto: 'Resposta: Calibre só com a glicemia estável.\nVer também: Assistir "Calibração no xDrip" (https://youtu.be/abc)\nNão resolveu? Pergunte no grupo do Libre (https://tecnologiasnodiabetes.com.br/grupo-libre)',
            links: ['https://youtu.be/abc', `${SITE}grupo-libre`],
            busca: 'calibracao calibrar'
        },
        {
            tipo: 'faq',
            titulo: 'O que é o Play Protect e como desativar?',
            url: `${SITE}duvida-play-protect-desativar.html`,
            texto: 'Resposta: É uma proteção do Android que bloqueia apps de fora da Play Store.',
            links: [],
            busca: 'aplicativo foi bloqueado para proteger seu dispositivo'
        },
        { tipo: 'app', titulo: 'xDrip+', url: `${SITE}downloads.html#xdrip`, texto: 'App para baixar (Android (APK)).', links: [], busca: 'xdrip' },
        { tipo: 'grupo', titulo: 'Libre (1 e 2)', url: `${SITE}grupo-libre`, texto: 'Grupo do WhatsApp da comunidade.', links: [], busca: 'grupo whatsapp' }
    ]
};

function resposta(status, corpo, cabecalhos = {}) {
    return new Response(typeof corpo === 'string' ? corpo : JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json', ...cabecalhos } });
}

function respostaModelo(texto, uso = { prompt_tokens: 1800, completion_tokens: 150 }) {
    return resposta(200, { choices: [{ message: { content: texto } }], usage: uso });
}

// fetch simulado: cada provedor responde com a função dada; registra as chamadas
function fetchFalso({ cloudflare, groq, turnstile } = {}) {
    const chamadas = [];
    const fn = async (url, opcoes = {}) => {
        const provedor = url.includes('cloudflare.com/client') ? 'cloudflare'
            : url.includes('groq.com') ? 'groq'
                : url.includes('turnstile') ? 'turnstile' : 'outro';
        chamadas.push({ provedor, url, corpo: opcoes.body });
        const handler = { cloudflare, groq, turnstile }[provedor];
        if (!handler) throw new Error(`chamada inesperada: ${url}`);
        return handler(opcoes);
    };
    fn.chamadas = chamadas;
    fn.de = provedor => chamadas.filter(c => c.provedor === provedor);
    return fn;
}

const ENV = { CLOUDFLARE_ACCOUNT_ID: 'conta', CLOUDFLARE_API_TOKEN: 'cf', GROQ_API_KEY: 'gq' };

module.exports = { SITE, CONTEUDO, resposta, respostaModelo, fetchFalso, ENV };
