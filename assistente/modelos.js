// Chamada aos modelos de IA grátis, na ordem: Gemma 4 (Cloudflare Workers AI) → gpt-oss-120b (Groq).
// Teste de 06/12/2026: docs/contexto/assistente-ia.md no repositório do site.
// Qualquer falha (erro, cota, demora, modelo fora do ar) pula para o próximo; nunca espera nem repete.
//
// Variáveis: CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN (só Workers AI), GROQ_API_KEY.

// Cota grátis da Cloudflare: 10.000 neurons por dia (UTC), somando todos os modelos da conta.
// Para com folga para não esbarrar no bloqueio.
const CF_LIMITE_DIA = 9000;
const TEMPO_MAXIMO_MS = 20000;

const MODELOS = [
    {
        nome: 'gemma',
        provedor: 'cloudflare',
        id: '@cf/google/gemma-4-26b-a4b-it',
        // neurons por milhão de tokens (entrada, saída), tabela do Workers AI em 12/2026
        neurons: [9091, 27273],
        // Obrigatório: sem isso o Gemma gasta a resposta inteira "pensando"
        extra: { max_tokens: 600, chat_template_kwargs: { enable_thinking: false } }
    },
    {
        nome: 'groq',
        provedor: 'groq',
        id: 'openai/gpt-oss-120b',
        // o raciocínio do gpt-oss também conta em max_tokens
        extra: { max_tokens: 900, reasoning_effort: 'low' }
    }
];

const PROVEDORES = {
    cloudflare: {
        configurado: env => Boolean(env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN),
        url: env => `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/ai/v1/chat/completions`,
        chave: env => env.CLOUDFLARE_API_TOKEN
    },
    groq: {
        configurado: env => Boolean(env.GROQ_API_KEY),
        url: () => 'https://api.groq.com/openai/v1/chat/completions',
        chave: env => env.GROQ_API_KEY
    }
};

// Gasto de neurons do dia, na memória. Se o servidor reiniciar, recomeça do zero: sem problema,
// porque ao passar da cota a Cloudflare só bloqueia (sem cobrança) e o próximo modelo responde.
class CotaCloudflare {
    constructor(limite = CF_LIMITE_DIA, agora = () => new Date()) {
        this.limite = limite;
        this.agora = agora;
        this.dia = '';
        this.usados = 0;
    }

    virarDia() {
        const hoje = this.agora().toISOString().slice(0, 10);
        if (hoje !== this.dia) {
            this.dia = hoje;
            this.usados = 0;
        }
    }

    disponivel() {
        this.virarDia();
        return this.usados < this.limite;
    }

    somar(neurons) {
        this.virarDia();
        this.usados += neurons;
    }

    // Ao ligar o servidor: retoma o gasto do dia guardado no Supabase (se for maior que o da memória)
    retomar(neurons) {
        this.virarDia();
        if (Number.isFinite(neurons) && neurons > this.usados) this.usados = neurons;
    }
}

// Modelos que deram erro ficam de fora por um tempo (cota do minuto, modelo removido, chave sem acesso)
class Pausas {
    constructor(agora = () => Date.now()) {
        this.agora = agora;
        this.ate = new Map();
    }

    pausado(nome) {
        return (this.ate.get(nome) || 0) > this.agora();
    }

    pausar(nome, ms) {
        this.ate.set(nome, this.agora() + ms);
    }
}

function tirarRaciocinio(texto) {
    return String(texto || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '').trim();
}

// Quanto tempo o modelo fica de fora depois de cada tipo de erro
function pausaPara(status, retryAfter) {
    if (status === 429) return Math.min(Math.max(Number(retryAfter) || 60, 10), 3600) * 1000;
    if ([401, 403, 404, 410].includes(status)) return 60 * 60 * 1000; // sem acesso, pago ou removido: 1 hora
    return 0;
}

// Pedidos por dia que ainda restam no Groq, como ele mesmo informa nos cabeçalhos de cada resposta.
// (Os cabeçalhos de tokens são por minuto; os tokens do dia são somados por nós.)
function limitesDoDia(headers) {
    const numero = nome => {
        const v = headers && headers.get(nome);
        return v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null;
    };
    const restante = numero('x-ratelimit-remaining-requests');
    const limite = numero('x-ratelimit-limit-requests');
    return restante == null || limite == null ? null : { restante, limite };
}

// Devolve { texto, uso: { entrada, saida }, ms, limites? } ou { erro, status, pausaMs, ms, limites? }
async function chamarModelo(modelo, mensagens, { env = process.env, fetchImpl = fetch, tempoMaximoMs = TEMPO_MAXIMO_MS } = {}) {
    const provedor = PROVEDORES[modelo.provedor];
    if (!provedor.configurado(env)) return { erro: 'sem chave configurada', ms: 0 };
    const inicio = Date.now();
    try {
        const res = await fetchImpl(provedor.url(env), {
            method: 'POST',
            headers: { Authorization: `Bearer ${provedor.chave(env)}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: modelo.id, messages: mensagens, temperature: 0.2, ...modelo.extra }),
            signal: AbortSignal.timeout(tempoMaximoMs)
        });
        const ms = Date.now() - inicio;
        const limites = modelo.provedor === 'groq' ? limitesDoDia(res.headers) : null;
        const comLimites = r => (limites ? { ...r, limites } : r);
        if (!res.ok) {
            return comLimites({ erro: `HTTP ${res.status}`, status: res.status, pausaMs: pausaPara(res.status, res.headers.get('retry-after')), ms });
        }
        const dados = await res.json();
        const escolha = dados.choices && dados.choices[0];
        const u = dados.usage || {};
        const uso = { entrada: u.prompt_tokens || 0, saida: u.completion_tokens || 0 };
        const texto = tirarRaciocinio(escolha && escolha.message && escolha.message.content);
        if (!texto) return comLimites({ erro: 'resposta vazia', uso, ms });
        return comLimites({ texto, uso, ms });
    } catch (e) {
        const demorou = e.name === 'TimeoutError' || e.name === 'AbortError';
        return { erro: demorou ? `demorou mais de ${tempoMaximoMs / 1000} s` : `falha de rede (${e.message})`, ms: Date.now() - inicio };
    }
}

function neuronsGastos(modelo, uso) {
    if (!modelo.neurons || !uso) return 0;
    return (uso.entrada * modelo.neurons[0] + uso.saida * modelo.neurons[1]) / 1e6;
}

module.exports = { MODELOS, CotaCloudflare, Pausas, chamarModelo, neuronsGastos, tirarRaciocinio, pausaPara, limitesDoDia, CF_LIMITE_DIA };
