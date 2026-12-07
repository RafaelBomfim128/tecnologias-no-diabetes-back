const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Conteudo } = require('../../assistente/conteudo');
const { conferirTurnstile } = require('../../assistente/turnstile');
const { criarAssistente, CONTADORES } = require('../../controllers/assistenteController');
const { CONTEUDO, resposta, fetchFalso } = require('./exemplo');

function resFalsa() {
    return {
        statusCode: 0,
        corpo: null,
        status(c) { this.statusCode = c; return this; },
        json(c) { this.corpo = c; return this; }
    };
}

describe('conteúdo do site', () => {
    test('carrega do endereço e fica com a última cópia boa se o site falhar', async () => {
        let falhar = false;
        const fetchImpl = async () => (falhar ? resposta(500, {}) : resposta(200, CONTEUDO));
        const conteudo = new Conteudo({ fonte: 'https://site/assistente-corpus.json', fetchImpl });
        assert.equal(await conteudo.atualizar(), true);
        assert.equal(conteudo.indice.trechos.length, 4);
        falhar = true;
        assert.equal(await conteudo.atualizar(), true);
        assert.equal(conteudo.indice.versao, 'abc123');
    });

    test('lê de um arquivo local (site montado na máquina)', async () => {
        const arquivo = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'assistente-')), 'assistente-corpus.json');
        fs.writeFileSync(arquivo, JSON.stringify(CONTEUDO));
        const conteudo = new Conteudo({ fonte: arquivo });
        assert.equal(await conteudo.atualizar(), true);
        assert.equal(conteudo.pronto(), true);
    });

    test('sem conteúdo nenhum, não fica pronto', async () => {
        const conteudo = new Conteudo({ fonte: 'https://site/x.json', fetchImpl: async () => resposta(404, {}) });
        assert.equal(await conteudo.atualizar(), false);
        assert.equal(conteudo.pronto(), false);
    });
});

describe('Turnstile', () => {
    test('aprova e reprova pelo resultado da Cloudflare', async () => {
        const env = { TURNSTILE_SECRET: 's' };
        const ok = fetchFalso({ turnstile: () => resposta(200, { success: true }) });
        const nao = fetchFalso({ turnstile: () => resposta(200, { success: false }) });
        assert.equal((await conferirTurnstile('t', { env, fetchImpl: ok })).ok, true);
        assert.equal((await conferirTurnstile('t', { env, fetchImpl: nao })).ok, false);
        assert.doesNotMatch(ok.chamadas[0].corpo, /remoteip/);
    });

    test('sem token reprova sem chamar a Cloudflare', async () => {
        const f = fetchFalso({});
        assert.equal((await conferirTurnstile('', { env: { TURNSTILE_SECRET: 's' }, fetchImpl: f })).ok, false);
        assert.equal(f.chamadas.length, 0);
    });

    test('sem a chave: pula em desenvolvimento e recusa em produção', async () => {
        assert.equal((await conferirTurnstile('t', { env: { NODE_ENV: 'development' } })).ok, true);
        assert.equal((await conferirTurnstile('t', { env: { NODE_ENV: 'production' } })).ok, false);
    });
});

describe('rotas /api/assistente', () => {
    async function montar({ pronto = true, humano = true, resposta: r = { texto: 'ok', links: [], grupo: null, origem: 'ia', modelo: 'groq' } } = {}) {
        const contados = [];
        const conteudo = new Conteudo({ fonte: 'https://site/assistente-corpus.json', fetchImpl: async () => resposta(200, CONTEUDO) });
        if (pronto) await conteudo.atualizar();
        const assistente = criarAssistente({
            conteudo,
            contar: async nome => { contados.push(nome); },
            verificarOrigem: () => true,
            turnstile: async () => (humano ? { ok: true } : { ok: false, motivo: 'reprovado' }),
            responderImpl: async () => ({ resposta: r, tentativas: [] }),
            env: {}
        });
        return { assistente, contados };
    }

    test('responde e soma nos contadores', async () => {
        const { assistente, contados } = await montar();
        const res = resFalsa();
        await assistente.perguntar({ body: { pergunta: '  como calibrar   o sensor ', token: 't' } }, res);
        await new Promise(r => setImmediate(r));
        assert.equal(res.statusCode, 200);
        assert.equal(res.corpo.texto, 'ok');
        assert.deepEqual(contados.sort(), [CONTADORES.groq, CONTADORES.perguntas].sort());
    });

    test('recusa pergunta curta, longa ou que não é texto', async () => {
        const { assistente } = await montar();
        for (const pergunta of ['oi', 'a'.repeat(301), 123, undefined]) {
            const res = resFalsa();
            await assistente.perguntar({ body: { pergunta, token: 't' } }, res);
            assert.equal(res.statusCode, 400, String(pergunta).slice(0, 10));
        }
    });

    test('sem passar no Turnstile: 403', async () => {
        const { assistente } = await montar({ humano: false });
        const res = resFalsa();
        await assistente.perguntar({ body: { pergunta: 'como calibrar o sensor', token: 't' } }, res);
        assert.equal(res.statusCode, 403);
    });

    test('sem o conteúdo do site: 503 (o site mostra a busca no lugar)', async () => {
        const { assistente } = await montar({ pronto: false });
        const res = resFalsa();
        await assistente.perguntar({ body: { pergunta: 'como calibrar o sensor', token: 't' } }, res);
        assert.equal(res.statusCode, 503);
    });

    test('"Isso ajudou?" soma sim ou não', async () => {
        const { assistente, contados } = await montar();
        const sim = resFalsa();
        await assistente.feedback({ body: { ajudou: true } }, sim);
        const errado = resFalsa();
        await assistente.feedback({ body: { ajudou: 'sim' } }, errado);
        await new Promise(r => setImmediate(r));
        assert.equal(sim.statusCode, 200);
        assert.equal(errado.statusCode, 400);
        assert.deepEqual(contados, [CONTADORES.sim]);
    });
});
