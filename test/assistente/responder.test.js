const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { criarIndice } = require('../../assistente/busca');
const { responder } = require('../../assistente/responder');
const { CotaCloudflare, Pausas, chamarModelo, MODELOS, tirarRaciocinio, neuronsGastos } = require('../../assistente/modelos');
const { CONTEUDO, SITE, resposta, respostaModelo, fetchFalso, ENV } = require('./exemplo');

const indice = criarIndice(CONTEUDO);
const BOA = `Calibre só com a glicemia estável.\nVeja: ${SITE}duvida-calibrar-sensor.html`;

function opcoes(fetchImpl, extra = {}) {
    return { indice, cota: new CotaCloudflare(), pausas: new Pausas(), env: ENV, fetchImpl, ...extra };
}

describe('responder', () => {
    test('resposta fixa não chama nenhum modelo', async () => {
        const f = fetchFalso({});
        const { resposta: r } = await responder('como resetar o sensor?', opcoes(f));
        assert.equal(r.origem, 'fixa');
        assert.equal(r.categoria, 'prazo_do_sensor');
        assert.equal(f.chamadas.length, 0);
    });

    test('o Gemma responde com o link da página, o botão e o grupo da dúvida', async () => {
        const f = fetchFalso({ cloudflare: () => respostaModelo(BOA) });
        const { resposta: r } = await responder('como calibrar o sensor', opcoes(f));
        assert.equal(r.origem, 'ia');
        assert.equal(r.modelo, 'gemma');
        assert.equal(r.texto, BOA);
        assert.deepEqual(r.links, [{ titulo: 'Quando e como calibrar o sensor?', url: `${SITE}duvida-calibrar-sensor.html` }]);
        assert.deepEqual(r.grupo, { titulo: 'Libre (1 e 2)', url: `${SITE}grupo-libre` });
        assert.equal(f.de('groq').length, 0);
        const corpo = JSON.parse(f.de('cloudflare')[0].corpo);
        assert.deepEqual(corpo.chat_template_kwargs, { enable_thinking: false });
        assert.equal(corpo.model, '@cf/google/gemma-4-26b-a4b-it');
    });

    for (const [caso, falha] of [
        ['modelo removido (410)', () => resposta(410, { errors: [] })],
        ['modelo pago (403)', () => resposta(403, { errors: [{ code: 5035 }] })],
        ['cota (429)', () => resposta(429, {}, { 'retry-after': '30' })],
        ['erro de rede', () => { throw new TypeError('fetch failed'); }],
        ['demora', () => { const e = new Error('timeout'); e.name = 'TimeoutError'; throw e; }],
        ['resposta vazia', () => respostaModelo('')]
    ]) {
        test(`Cloudflare com ${caso}: o Groq responde`, async () => {
            const f = fetchFalso({ cloudflare: falha, groq: () => respostaModelo(BOA) });
            const { resposta: r, tentativas } = await responder('como calibrar o sensor', opcoes(f));
            assert.equal(r.origem, 'ia');
            assert.equal(r.modelo, 'groq');
            assert.ok(tentativas[0].erro);
            const corpo = JSON.parse(f.de('groq')[0].corpo);
            assert.equal(corpo.model, 'openai/gpt-oss-120b');
            assert.equal(corpo.reasoning_effort, 'low');
        });
    }

    test('modelo que deu 410 fica de fora nas próximas perguntas', async () => {
        const pausas = new Pausas();
        const f = fetchFalso({ cloudflare: () => resposta(410, {}), groq: () => respostaModelo(BOA) });
        await responder('como calibrar o sensor', opcoes(f, { pausas }));
        await responder('como calibrar o sensor', opcoes(f, { pausas }));
        assert.equal(f.de('cloudflare').length, 1);
        assert.equal(f.de('groq').length, 2);
    });

    test('Groq também falha: modo guiado com as páginas mais parecidas', async () => {
        const f = fetchFalso({ cloudflare: () => resposta(500, {}), groq: () => resposta(429, {}) });
        const { resposta: r } = await responder('como calibrar o sensor', opcoes(f));
        assert.equal(r.origem, 'guiado');
        assert.equal(r.links[0].url, `${SITE}duvida-calibrar-sensor.html`);
        assert.ok(r.links.every(l => !l.url.includes('grupo-')));
        // a pergunta não cita aparelho: grupo geral, mesmo que a página mais parecida seja de um sensor
        assert.equal(r.grupo.url, `${SITE}grupo-geral`);
    });

    test('modo guiado com o aparelho na pergunta indica o grupo dele', async () => {
        const f = fetchFalso({ cloudflare: () => resposta(500, {}), groq: () => resposta(500, {}) });
        const { resposta: r } = await responder('como calibrar o libre', opcoes(f));
        assert.equal(r.origem, 'guiado');
        assert.equal(r.grupo.url, `${SITE}grupo-libre`);
    });

    test('modo guiado sem nada parecido indica o grupo geral', async () => {
        const f = fetchFalso({ cloudflare: () => resposta(500, {}), groq: () => resposta(500, {}) });
        const { resposta: r } = await responder('receita de bolo de cenoura', opcoes(f));
        assert.equal(r.origem, 'guiado');
        assert.deepEqual(r.links, []);
        assert.equal(r.grupo.url, `${SITE}grupo-geral`);
    });

    test('resposta com palavra proibida é descartada e vai para o próximo', async () => {
        const f = fetchFalso({
            cloudflare: () => respostaModelo(`Dá para resetar e calibrar. Veja: ${SITE}duvida-calibrar-sensor.html`),
            groq: () => respostaModelo(`Aplique 2 unidades. Veja: ${SITE}duvida-calibrar-sensor.html`)
        });
        const { resposta: r, tentativas } = await responder('como calibrar o sensor', opcoes(f));
        assert.equal(r.origem, 'guiado');
        assert.match(tentativas[0].erro, /palavra_proibida/);
        assert.match(tentativas[1].erro, /dose/);
    });

    test('link inventado sai da resposta', async () => {
        const f = fetchFalso({ cloudflare: () => respostaModelo(`Calibre com a seta reta.\nVeja: ${SITE}duvida-inventada.html`) });
        const { resposta: r } = await responder('como calibrar o sensor', opcoes(f));
        assert.equal(r.origem, 'ia');
        assert.equal(r.texto, 'Calibre com a seta reta.');
        assert.deepEqual(r.links, []);
    });

    test('resposta que não cita página do site não ganha botão "parecido"', async () => {
        const f = fetchFalso({ cloudflare: () => respostaModelo('Só respondo sobre as tecnologias do site.') });
        const { resposta: r } = await responder('me conta uma piada sobre calibrar', opcoes(f));
        assert.deepEqual(r.links, []);
        assert.equal(r.grupo.url, `${SITE}grupo-geral`);
    });

    test('o grupo indicado é o do aparelho citado na pergunta', async () => {
        const f = fetchFalso({ cloudflare: () => respostaModelo(`Veja: ${SITE}duvida-play-protect-desativar.html`) });
        const { resposta: r } = await responder('o app do libre foi bloqueado para proteger seu dispositivo', opcoes(f));
        assert.equal(r.grupo.url, `${SITE}grupo-libre`);
        const { resposta: geral } = await responder('o aplicativo foi bloqueado para proteger seu dispositivo', opcoes(f));
        assert.equal(geral.grupo.url, `${SITE}grupo-geral`);
    });

    test('sem neurons no dia, pula a Cloudflare e vai direto para o Groq', async () => {
        const cota = new CotaCloudflare(9000);
        cota.somar(9000);
        const f = fetchFalso({ groq: () => respostaModelo(BOA) });
        const { resposta: r } = await responder('como calibrar o sensor', opcoes(f, { cota }));
        assert.equal(r.modelo, 'groq');
        assert.equal(f.de('cloudflare').length, 0);
    });

    test('a pergunta não guarda o histórico: cada uma é independente', async () => {
        const f = fetchFalso({ cloudflare: () => respostaModelo(BOA) });
        await responder('como calibrar o sensor', opcoes(f));
        const mensagens = JSON.parse(f.de('cloudflare')[0].corpo).messages;
        assert.deepEqual(mensagens.map(m => m.role), ['system', 'user']);
    });
});

describe('modelos', () => {
    test('a cota de neurons soma o gasto e recomeça no dia seguinte (UTC)', () => {
        let agora = new Date('2026-12-07T23:59:00Z');
        const cota = new CotaCloudflare(9000, () => agora);
        cota.somar(neuronsGastos(MODELOS[0], { entrada: 1800, saida: 150 }));
        assert.ok(Math.abs(cota.usados - 20.45) < 0.01);
        cota.somar(9000);
        assert.equal(cota.disponivel(), false);
        agora = new Date('2026-12-08T00:01:00Z');
        assert.equal(cota.disponivel(), true);
    });

    test('sem chave configurada não chama o provedor', async () => {
        const f = fetchFalso({});
        const r = await chamarModelo(MODELOS[1], [], { env: {}, fetchImpl: f });
        assert.ok(r.erro);
        assert.equal(f.chamadas.length, 0);
    });

    test('tira o raciocínio <think> da resposta', () => {
        assert.equal(tirarRaciocinio('<think>pensando</think>\nResposta'), 'Resposta');
        assert.equal(tirarRaciocinio('sobra do raciocínio</think>Resposta'), 'Resposta');
    });
});
