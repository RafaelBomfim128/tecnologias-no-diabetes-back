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

    test('confere com a etiqueta de versão: sem mudança, não baixa de novo; com versão nova, troca o índice', async () => {
        const pedidos = [];
        let atual = { etag: '"v1"', corpo: CONTEUDO };
        const fetchImpl = async (url, opcoes = {}) => {
            const enviada = (opcoes.headers || {})['If-None-Match'];
            pedidos.push(enviada || null);
            if (enviada === atual.etag) return new Response(null, { status: 304 });
            return resposta(200, atual.corpo, { ETag: atual.etag });
        };
        const conteudo = new Conteudo({ fonte: 'https://site/assistente-corpus.json', fetchImpl });
        assert.equal(await conteudo.atualizar(), true);
        const primeiro = conteudo.indice;
        assert.equal(await conteudo.atualizar(), true);
        assert.equal(conteudo.indice, primeiro, 'sem mudança: o mesmo índice');
        assert.deepEqual(pedidos, [null, '"v1"']);

        atual = { etag: '"v2"', corpo: { ...CONTEUDO, versao: 'nova' } };
        assert.equal(await conteudo.atualizar(), true);
        assert.equal(conteudo.indice.versao, 'nova');
        assert.equal(await conteudo.atualizar(), true);
        assert.deepEqual(pedidos, [null, '"v1"', '"v1"', '"v2"']);
    });

    test('arquivo novo com defeito: fica com o anterior e tenta baixar de novo na próxima conferência', async () => {
        let corpo = CONTEUDO;
        const pedidos = [];
        const fetchImpl = async (url, opcoes = {}) => {
            pedidos.push((opcoes.headers || {})['If-None-Match'] || null);
            return resposta(200, corpo, { ETag: corpo === CONTEUDO ? '"v1"' : '"quebrado"' });
        };
        const conteudo = new Conteudo({ fonte: 'https://site/assistente-corpus.json', fetchImpl });
        assert.equal(await conteudo.atualizar(), true);
        corpo = '{ quebrado';
        assert.equal(await conteudo.atualizar(), true);
        assert.equal(conteudo.indice.versao, 'abc123');
        assert.equal(await conteudo.atualizar(), true);
        assert.deepEqual(pedidos, [null, '"v1"', '"v1"']);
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
        const registros = [];
        const votos = [];
        const conteudo = new Conteudo({ fonte: 'https://site/assistente-corpus.json', fetchImpl: async () => resposta(200, CONTEUDO) });
        if (pronto) await conteudo.atualizar();
        const assistente = criarAssistente({
            conteudo,
            contar: async nome => { contados.push(nome); },
            registrar: async linha => { registros.push(linha); },
            votar: async (id, ajudou) => { votos.push([id, ajudou]); },
            lerNeuronsHoje: async () => 4321,
            novoId: () => '0b6c1e2a-1111-4222-8333-944455556666',
            verificarOrigem: () => true,
            turnstile: async () => (humano ? { ok: true } : { ok: false, motivo: 'reprovado' }),
            responderImpl: async () => ({ resposta: r, tentativas: [] }),
            env: {}
        });
        return { assistente, contados, registros, votos };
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

    test('recusa pergunta vazia, longa ou que não é texto (1 letra basta: "1" responde a uma pergunta de volta)', async () => {
        const { assistente } = await montar();
        for (const pergunta of ['   ', 'a'.repeat(301), 123, undefined]) {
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

    test('guarda a pergunta limpa (sem e-mail) e devolve o número do registro', async () => {
        const { assistente, registros } = await montar();
        const res = resFalsa();
        await assistente.perguntar({ body: { pergunta: 'meu e-mail é fulano@exemplo.com, como calibrar?', token: 't', anteriores: ['como conectar o smart'] } }, res);
        await new Promise(r => setImmediate(r));
        assert.equal(res.corpo.registro, '0b6c1e2a-1111-4222-8333-944455556666');
        assert.equal(registros.length, 1);
        assert.equal(registros[0].id, res.corpo.registro);
        assert.equal(registros[0].pergunta, 'meu e-mail é [e-mail], como calibrar?');
        assert.equal(registros[0].resposta, res.corpo.texto, 'guarda a resposta que a pessoa viu');
        assert.equal(registros[0].com_contexto, true);
        assert.equal(registros[0].origem, 'ia');
        assert.equal(registros[0].modelo, 'groq');
        assert.ok(!JSON.stringify(registros[0]).includes('conectar o smart'), 'as anteriores não são guardadas');
    });

    test('o registro com erro não atrapalha a resposta', async () => {
        const conteudo = new Conteudo({ fonte: 'https://site/assistente-corpus.json', fetchImpl: async () => resposta(200, CONTEUDO) });
        await conteudo.atualizar();
        const assistente = criarAssistente({
            conteudo,
            contar: async () => {},
            registrar: async () => { throw new Error('Supabase fora do ar'); },
            votar: async () => {},
            lerNeuronsHoje: async () => null,
            verificarOrigem: () => true,
            turnstile: async () => ({ ok: true }),
            responderImpl: async () => ({ resposta: { texto: 'ok', links: [], grupo: null, origem: 'guiado' }, tentativas: [] }),
            env: {}
        });
        const res = resFalsa();
        await assistente.perguntar({ body: { pergunta: 'como calibrar o sensor', token: 't' } }, res);
        await new Promise(r => setImmediate(r));
        assert.equal(res.statusCode, 200);
    });

    test('o voto com o número do registro marca a pergunta; sem número ou com número estranho, só o contador', async () => {
        const { assistente, votos, contados } = await montar();
        const id = '0b6c1e2a-1111-4222-8333-944455556666';
        await assistente.feedback({ body: { ajudou: false, registro: id } }, resFalsa());
        await assistente.feedback({ body: { ajudou: true } }, resFalsa());
        await assistente.feedback({ body: { ajudou: true, registro: "x'; drop table" } }, resFalsa());
        await new Promise(r => setImmediate(r));
        assert.deepEqual(votos, [[id, false]]);
        assert.equal(contados.length, 3);
    });

    test('ao ligar, retoma o gasto de neurons do dia guardado no Supabase', async () => {
        const { assistente } = await montar();
        await assistente.retomarCota();
        assert.equal(assistente.cota.usados, 4321);
    });
});
