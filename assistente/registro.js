// Registro de uso do assistente: uma linha por pergunta na tabela assistente_perguntas (docs/assistente_registro.sql).
// Serve para ver as dúvidas mais comuns, o que ficou sem resposta e quanto das cotas grátis foi gasto.
//
// Privacidade (decisão do Rafael em 07/12/2026):
// - sem IP, sem passe, sem nada que ligue uma pergunta a quem perguntou;
// - as perguntas da mesma conversa ficam ligadas por um número aleatório que o site cria a cada conversa
//   (decisão do Rafael em 10/12/2026, para ver a conversa inteira). O número só existe na memória da página:
//   não fica no aparelho, então duas visitas da mesma pessoa não se ligam;
// - antes de guardar, tira e-mails, links e números longos (telefone, CPF, cartão do SUS);
// - perguntas de emergência e de dose não têm o texto guardado (só a categoria);
// - as perguntas anteriores da conversa não são guardadas (só se havia contexto);
// - cada linha é apagada depois de 90 dias (pelo próprio banco, na função de registrar).
// - a resposta mostrada também é guardada (decisão do Rafael em 09/12/2026), para conferir o que a IA disse.
//   Passa pela mesma limpeza (a IA pode repetir o que a pessoa escreveu), mas mantém os links do próprio site.
//   Emergência e dose: não guardada, como a pergunta.

const CATEGORIAS_SEM_TEXTO = new Set(['emergencia', 'dose']);
const MAX_RESPOSTA = 4000;
const LINK_DO_SITE = /^(?:https?:\/\/)?(?:www\.)?tecnologiasnodiabetes\.com\.br(?:[/?#]|$)/i;
const ID_VALIDO = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function limparParaGuardar(texto, categoria) {
    if (CATEGORIAS_SEM_TEXTO.has(categoria)) return null;
    return String(texto || '')
        .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[e-mail]')
        .replace(/\b(?:https?:\/\/|www\.)[^\s,;]+/gi, '[link]')
        .replace(/\b[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|br|app|io|me|info|dev|cloud|herokuapp|fly)(?:\.[a-z]{2})?\b[^\s,;]*/gi, '[link]')
        // 8 ou mais dígitos, com ou sem espaço, ponto, traço, barra ou parênteses no meio (telefone, CPF, SUS)
        .replace(/\+?\(?\d(?:[\s().\/-]*\d){7,}/g, '[número]')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 300);
}

// A resposta: tira e-mails, números longos e links de fora (ex.: um Nightscout com token repetido pela IA).
// Mantém as quebras de linha (os passos numerados) e os links do site.
function limparResposta(texto, categoria) {
    if (CATEGORIAS_SEM_TEXTO.has(categoria)) return null;
    // A pontuação no fim ("...com.br.") não faz parte do link
    const trocaLink = trecho => {
        const [, url, fim] = trecho.match(/^(.*?)([.!?:]*)$/);
        return (LINK_DO_SITE.test(url) ? url : '[link]') + fim;
    };
    const limpa = String(texto || '')
        .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[e-mail]')
        .replace(/\b(?:https?:\/\/|www\.)[^\s,;)\]]+/gi, trocaLink)
        .replace(/(?<![\w/.\-\[])[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|br|app|io|me|info|dev|cloud|herokuapp|fly)(?:\.[a-z]{2})?\b[^\s,;)\]]*/gi, trocaLink)
        .replace(/\+?\(?\d(?:[\s().\/-]*\d){7,}/g, '[número]')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
        .slice(0, MAX_RESPOSTA);
    return limpa || null;
}

function somar(lista, fn) {
    return lista.reduce((total, item) => total + (fn(item) || 0), 0);
}

// Monta a linha da tabela a partir do que o responder devolveu
function montarRegistro({ id, conversa, pergunta, anteriores = [], resposta, tentativas = [], ms }) {
    const groq = tentativas.filter(t => t.provedor === 'groq');
    const ultimoLimite = [...groq].reverse().map(t => t.limites).find(Boolean) || null;
    const usoTotal = lado => somar(tentativas, t => t.uso && t.uso[lado]);
    return {
        id,
        conversa: typeof conversa === 'string' && ID_VALIDO.test(conversa) ? conversa.toLowerCase() : null,
        pergunta: limparParaGuardar(pergunta, resposta.categoria),
        resposta: limparResposta(resposta.texto, resposta.categoria),
        com_contexto: anteriores.length > 0,
        origem: resposta.origem,
        categoria: resposta.categoria || null,
        modelo: resposta.modelo || null,
        paginas: (resposta.links || []).map(l => l.url),
        tentativas: tentativas.map(t => `${t.modelo}: ${t.erro || 'ok'}`).join('; ') || null,
        ms: Number.isFinite(ms) ? Math.round(ms) : null,
        tokens_entrada: usoTotal('entrada'),
        tokens_saida: usoTotal('saida'),
        cf_neurons: Math.round(somar(tentativas, t => t.neurons) * 100) / 100,
        groq_tokens: somar(groq, t => t.uso && t.uso.entrada + t.uso.saida),
        groq_pedidos: groq.length,
        groq_restante_dia: ultimoLimite ? ultimoLimite.restante : null,
        groq_limite_dia: ultimoLimite ? ultimoLimite.limite : null
    };
}

module.exports = { limparParaGuardar, limparResposta, montarRegistro, ID_VALIDO, CATEGORIAS_SEM_TEXTO, MAX_RESPOSTA };
