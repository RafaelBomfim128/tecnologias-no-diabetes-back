// Cloudflare Turnstile (grátis): confere que a pergunta veio de uma pessoa no site, antes de gastar cota de IA.
// Variável: TURNSTILE_SECRET (no Northflank). Em desenvolvimento, sem a variável, a conferência é pulada.
// Chaves de teste da Cloudflare (sempre aprovam): site 1x00000000000000000000AA, secret 1x0000000000000000000000000000000AA.
const URL_VERIFICACAO = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

// Devolve { ok: true } ou { ok: false, motivo }
async function conferirTurnstile(token, { env = process.env, fetchImpl = fetch } = {}) {
    const secret = env.TURNSTILE_SECRET;
    if (!secret) {
        if (env.NODE_ENV === 'development') return { ok: true, pulado: true };
        return { ok: false, motivo: 'sem_configuracao' };
    }
    if (typeof token !== 'string' || !token || token.length > 2048) return { ok: false, motivo: 'sem_token' };
    try {
        // Sem enviar o IP da pessoa (é opcional para a Cloudflare)
        const res = await fetchImpl(URL_VERIFICACAO, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ secret, response: token }).toString(),
            signal: AbortSignal.timeout(5000)
        });
        const dados = await res.json();
        return dados && dados.success ? { ok: true } : { ok: false, motivo: 'reprovado' };
    } catch (e) {
        console.error('Turnstile: falha ao conferir o token:', e.message);
        return { ok: false, motivo: 'falha' };
    }
}

module.exports = { conferirTurnstile };
