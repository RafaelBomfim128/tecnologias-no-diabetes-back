// Contexto entre perguntas: o site manda até 2 perguntas anteriores da conversa (só as perguntas).
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { criarIndice, buscar, buscarNaConversa, termos } = require('../../assistente/busca');
const { responder } = require('../../assistente/responder');
const { CotaCloudflare, Pausas } = require('../../assistente/modelos');
const { criarAssistente, limparAnteriores } = require('../../controllers/assistenteController');
const { Conteudo } = require('../../assistente/conteudo');
const { CONTEUDO, SITE, resposta, respostaModelo, fetchFalso, ENV } = require('./exemplo');

const CONVERSA = {
    versao: 'conversa',
    site: SITE,
    grupos: [
        { titulo: 'Tecnologias no Diabetes 2', url: `${SITE}grupo-geral`, assuntos: ['Geral'] },
        { titulo: 'Smart 2.0', url: `${SITE}grupo-smart`, assuntos: ['Smart'] },
        { titulo: 'Sibionics', url: `${SITE}grupo-sibionics`, assuntos: ['Sibionics'] }
    ],
    trechos: [
        { tipo: 'faq', titulo: 'Como usar o Sibionics com o Juggluco?', url: `${SITE}duvida-sibionics-juggluco.html`, texto: 'Resposta: abra o Juggluco e escaneie o Sibionics.', links: [], busca: '' },
        { tipo: 'faq', titulo: 'Como passar o Smart 2.0 para o Juggluco?', url: `${SITE}duvida-smart-juggluco.html`, texto: 'Resposta: abra o Juggluco e conecte o Smart.', links: [], busca: '' },
        { tipo: 'faq', titulo: 'Como conectar o Smart 2.0 ao xDrip?', url: `${SITE}duvida-smart-xdrip.html`, texto: 'Resposta: no xDrip, escolha a fonte de dados do Smart.', links: [], busca: '' },
        { tipo: 'faq', titulo: 'Onde baixar o xDrip?', url: `${SITE}duvida-baixar-xdrip.html`, texto: 'Resposta: o xDrip não está na Play Store; baixe pela página de apps.', links: [], busca: '' },
        { tipo: 'faq', titulo: 'O que fazer com a glicose baixa à noite?', url: `${SITE}duvida-baixa-noite.html`, texto: 'Resposta: siga o plano da equipe de saúde quando a glicose estiver baixa.', links: [], busca: '' }
    ]
};
const indice = criarIndice(CONVERSA);
const urls = trechos => trechos.map(t => t.url);

describe('busca na conversa', () => {
    test('"quero usando o Juggluco" depois de perguntar do Smart traz o Smart com Juggluco', () => {
        const r = buscarNaConversa(indice, 'Quero usando o Juggluco', ['Como conectar o Smart 2.0 ao xDrip']);
        assert.ok(urls(r).slice(0, 2).includes(`${SITE}duvida-smart-juggluco.html`));
    });

    test('quem muda de assunto continua recebendo a página da pergunta nova em primeiro', () => {
        const r = buscarNaConversa(indice, 'onde baixo o xdrip?', ['Como conectar o Smart 2.0 ao xDrip', 'Quero usando o Juggluco']);
        assert.equal(r[0].url, `${SITE}duvida-baixar-xdrip.html`);
    });

    test('sem perguntas anteriores, é a busca de sempre', () => {
        assert.deepEqual(buscarNaConversa(indice, 'como usar o juggluco', []), buscar(indice, 'como usar o juggluco'));
    });

    test('"onde baixo" é baixar; "glicose baixa" continua sendo glicose baixa', () => {
        assert.ok(termos('onde baixo o xdrip').includes('baix'));
        assert.ok(termos('baixe o app').includes('baix'));
        assert.ok(!termos('glicose baixa a noite').includes('baix'));
        assert.equal(buscar(indice, 'Onde baixo o xDrip?')[0].url, `${SITE}duvida-baixar-xdrip.html`);
    });
});

describe('responder com as perguntas anteriores', () => {
    const opcoes = (fetchImpl, anteriores) => ({ indice, cota: new CotaCloudflare(), pausas: new Pausas(), env: ENV, fetchImpl, anteriores });

    test('as perguntas anteriores vão para a IA, marcadas como contexto', async () => {
        const f = fetchFalso({ cloudflare: () => respostaModelo(`Abra o Juggluco e conecte o Smart.\nVeja: ${SITE}duvida-smart-juggluco.html`) });
        const { resposta: r } = await responder('Quero usando o Juggluco', opcoes(f, ['Como conectar o Smart 2.0 ao xDrip']));
        const mensagem = JSON.parse(f.de('cloudflare')[0].corpo).messages[1].content;
        assert.match(mensagem, /PERGUNTAS ANTERIORES DESTA CONVERSA[^]*- Como conectar o Smart 2\.0 ao xDrip[^]*PERGUNTA: Quero usando o Juggluco$/);
        assert.equal(r.origem, 'ia');
        assert.equal(r.grupo.url, `${SITE}grupo-smart`);
    });

    test('sem as anteriores, a mensagem não tem a parte da conversa', async () => {
        const f = fetchFalso({ cloudflare: () => respostaModelo(`Abra o Juggluco.\nVeja: ${SITE}duvida-sibionics-juggluco.html`) });
        await responder('como usar o juggluco', opcoes(f, []));
        assert.doesNotMatch(JSON.parse(f.de('cloudflare')[0].corpo).messages[1].content, /PERGUNTAS ANTERIORES/);
    });

    test('modo guiado: sem aparelho na pergunta, usa o aparelho das anteriores', async () => {
        const f = fetchFalso({ cloudflare: () => resposta(500, {}), groq: () => resposta(500, {}) });
        const { resposta: r } = await responder('Quero usando o Juggluco', opcoes(f, ['Como conectar o Smart 2.0 ao xDrip']));
        assert.equal(r.origem, 'guiado');
        assert.equal(r.grupo.url, `${SITE}grupo-smart`);
    });

    test('a resposta fixa olha só a pergunta atual', async () => {
        const f = fetchFalso({ cloudflare: () => respostaModelo(`Abra o Juggluco.\nVeja: ${SITE}duvida-sibionics-juggluco.html`) });
        const { resposta: r } = await responder('como usar o juggluco', opcoes(f, ['como resetar o sensor?']));
        assert.equal(r.origem, 'ia');
    });
});

describe('rota: perguntas anteriores', () => {
    test('guarda só as 2 últimas e ignora o que vier fora do formato', () => {
        assert.deepEqual(limparAnteriores(undefined), []);
        assert.deepEqual(limparAnteriores('como calibrar'), []);
        assert.deepEqual(limparAnteriores(['primeira pergunta', '  segunda   pergunta ', 'terceira pergunta']), ['segunda pergunta', 'terceira pergunta']);
        assert.deepEqual(limparAnteriores(['oi', 123, 'a'.repeat(301), 'como calibrar o sensor']), ['como calibrar o sensor']);
    });

    test('a rota passa as anteriores limpas para a resposta', async () => {
        const conteudo = new Conteudo({ fonte: 'https://site/assistente-corpus.json', fetchImpl: async () => resposta(200, CONTEUDO) });
        await conteudo.atualizar();
        let recebidas = null;
        const assistente = criarAssistente({
            conteudo,
            contar: async () => {},
            registrar: async () => {},
            votar: async () => {},
            lerNeuronsHoje: async () => null,
            verificarOrigem: () => true,
            turnstile: async () => ({ ok: true }),
            responderImpl: async (pergunta, opcoes) => {
                recebidas = opcoes.anteriores;
                return { resposta: { texto: 'ok', links: [], grupo: null, origem: 'ia', modelo: 'gemma' }, tentativas: [] };
            },
            env: {}
        });
        const res = { status(c) { this.statusCode = c; return this; }, json(c) { this.corpo = c; return this; } };
        await assistente.perguntar({ body: { pergunta: 'e com o juggluco?', token: 't', anteriores: ['como conectar o smart', 'x'] } }, res);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(recebidas, ['como conectar o smart']);
    });
});
