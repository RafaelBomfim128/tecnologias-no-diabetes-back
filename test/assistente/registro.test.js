const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { limparParaGuardar, limparResposta, montarRegistro, MAX_RESPOSTA } = require('../../assistente/registro');
const { responder } = require('../../assistente/responder');
const { CotaCloudflare, Pausas, limitesDoDia, chamarModelo, MODELOS } = require('../../assistente/modelos');
const { criarIndice } = require('../../assistente/busca');
const { CONTEUDO, resposta, respostaModelo, fetchFalso, ENV } = require('./exemplo');

describe('registro: o que é guardado da pergunta', () => {
    test('tira e-mail, link e números longos; mantém o resto', () => {
        assert.equal(limparParaGuardar('meu email é a.b@c.com.br', null), 'meu email é [e-mail]');
        assert.equal(limparParaGuardar('meu nightscout https://meu-ns.fly.dev/?token=abc não abre', null), 'meu nightscout [link] não abre');
        assert.equal(limparParaGuardar('acesso meuns.herokuapp.com e nada', null), 'acesso [link] e nada');
        assert.equal(limparParaGuardar('me liga (11) 98765-4321', null), 'me liga [número]');
        assert.equal(limparParaGuardar('cpf 123.456.789-00', null), 'cpf [número]');
        assert.equal(limparParaGuardar('glicemia 250 no sensor e 180 no dedo', null), 'glicemia 250 no sensor e 180 no dedo');
        assert.equal(limparParaGuardar('Smart 2.0 com AndroidAPS 3.2', null), 'Smart 2.0 com AndroidAPS 3.2');
    });

    test('emergência e dose: o texto não é guardado', () => {
        assert.equal(limparParaGuardar('meu filho está com 40 e desmaiou', 'emergencia'), null);
        assert.equal(limparParaGuardar('quantas unidades eu aplico?', 'dose'), null);
        assert.equal(limparParaGuardar('dá para usar o sensor mais dias?', 'prazo_do_sensor'), 'dá para usar o sensor mais dias?');
    });
});

describe('registro: o que é guardado da resposta', () => {
    test('mantém os passos e os links do site; tira e-mail, número longo e link de fora', () => {
        const texto = [
            'Você pode baixar o xDrip no site.',
            '1. Abra https://tecnologiasnodiabetes.com.br/downloads.html e toque em Baixar.',
            '2. Veja também tecnologiasnodiabetes.com.br/xdrip ou www.tecnologiasnodiabetes.com.br.',
            '3. Seu Nightscout https://meu-ns.fly.dev/?token=abc ou meuns.herokuapp.com.',
            '4. Escreva para a.b@c.com.br ou ligue (11) 98765-4321.'
        ].join('\n');
        assert.equal(limparResposta(texto, null), [
            'Você pode baixar o xDrip no site.',
            '1. Abra https://tecnologiasnodiabetes.com.br/downloads.html e toque em Baixar.',
            '2. Veja também tecnologiasnodiabetes.com.br/xdrip ou www.tecnologiasnodiabetes.com.br.',
            '3. Seu Nightscout [link] ou [link].',
            '4. Escreva para [e-mail] ou ligue [número].'
        ].join('\n'));
    });

    test('um domínio parecido com o do site não passa', () => {
        assert.equal(limparResposta('abra https://tecnologiasnodiabetes.com.br.golpe.com/x', null), 'abra [link]');
    });

    test('mantém números curtos (glicemia, versões) e junta linhas em branco demais', () => {
        assert.equal(limparResposta('Glicemia 250 no Smart 2.0\n\n\n\nfim  do   texto', null), 'Glicemia 250 no Smart 2.0\n\nfim do texto');
    });

    test('emergência e dose: a resposta não é guardada; texto vazio vira vazio', () => {
        assert.equal(limparResposta('Ligue 192 agora.', 'emergencia'), null);
        assert.equal(limparResposta('Fale com a equipe de saúde.', 'dose'), null);
        assert.equal(limparResposta('Siga o prazo oficial do sensor.', 'prazo_do_sensor'), 'Siga o prazo oficial do sensor.');
        assert.equal(limparResposta('', null), null);
        assert.equal(limparResposta(undefined, null), null);
    });

    test(`corta respostas muito longas em ${MAX_RESPOSTA} caracteres`, () => {
        assert.equal(limparResposta('a'.repeat(MAX_RESPOSTA + 500), null).length, MAX_RESPOSTA);
    });
});

describe('registro: a linha da tabela', () => {
    test('soma tokens e neurons das tentativas e guarda o que o Groq disse que resta no dia', () => {
        const linha = montarRegistro({
            id: 'id-1',
            pergunta: 'como calibrar o sensor',
            anteriores: [],
            resposta: { texto: 'x', links: [{ titulo: 'Calibrar', url: 'https://site/duvida.html' }], origem: 'ia', modelo: 'groq' },
            tentativas: [
                { modelo: 'gemma', erro: 'HTTP 500', provedor: 'cloudflare', uso: null, neurons: 0, limites: null },
                { modelo: 'groq', provedor: 'groq', uso: { entrada: 2000, saida: 300 }, neurons: 0, limites: { restante: 990, limite: 1000 } }
            ],
            ms: 1234.4
        });
        assert.deepEqual(linha, {
            id: 'id-1',
            conversa: null,
            pergunta: 'como calibrar o sensor',
            resposta: 'x',
            com_contexto: false,
            origem: 'ia',
            categoria: null,
            modelo: 'groq',
            paginas: ['https://site/duvida.html'],
            tentativas: 'gemma: HTTP 500; groq: ok',
            ms: 1234,
            tokens_entrada: 2000,
            tokens_saida: 300,
            cf_neurons: 0,
            groq_tokens: 2300,
            groq_pedidos: 1,
            groq_restante_dia: 990,
            groq_limite_dia: 1000
        });
    });

    test('resposta fixa: sem tentativas e sem gasto', () => {
        const linha = montarRegistro({ id: 'id-2', pergunta: 'qual a dose?', resposta: { texto: 'x', links: [], origem: 'fixa', categoria: 'dose' }, ms: 3 });
        assert.equal(linha.pergunta, null);
        assert.equal(linha.resposta, null);
        assert.equal(linha.categoria, 'dose');
        assert.equal(linha.tentativas, null);
        assert.equal(linha.cf_neurons, 0);
        assert.equal(linha.groq_restante_dia, null);
    });

    test('pergunta de volta (pedir_contexto): guarda a pergunta, a resposta e a categoria', async () => {
        const { resposta: r, tentativas } = await responder('Esse erro 502 refere a que?', {
            indice: criarIndice(CONTEUDO), cota: new CotaCloudflare(), pausas: new Pausas(), env: ENV, fetchImpl: fetchFalso({})
        });
        const linha = montarRegistro({ id: 'id-3', pergunta: 'Esse erro 502 refere a que?', resposta: r, tentativas, ms: 2 });
        assert.equal(linha.categoria, 'pedir_contexto');
        assert.equal(linha.origem, 'fixa');
        assert.equal(linha.pergunta, 'Esse erro 502 refere a que?');
        assert.equal(linha.resposta, r.texto);
    });
});

describe('registro: gasto que o responder informa', () => {
    test('Gemma responde: neurons calculados pelos tokens', async () => {
        const f = fetchFalso({ cloudflare: () => respostaModelo('Calibre com a glicemia estável.', { prompt_tokens: 2000, completion_tokens: 200 }) });
        const cota = new CotaCloudflare();
        const { tentativas } = await responder('como calibrar o sensor', { indice: criarIndice(CONTEUDO), cota, pausas: new Pausas(), env: ENV, fetchImpl: f });
        const esperado = (2000 * 9091 + 200 * 27273) / 1e6;
        assert.equal(tentativas[0].provedor, 'cloudflare');
        assert.ok(Math.abs(tentativas[0].neurons - esperado) < 1e-9);
        assert.ok(Math.abs(cota.usados - esperado) < 1e-9);
    });

    test('Groq: lê dos cabeçalhos quantos pedidos restam no dia', async () => {
        const groq = () => resposta(200, { choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } },
            { 'x-ratelimit-remaining-requests': '987', 'x-ratelimit-limit-requests': '1000', 'x-ratelimit-remaining-tokens': '7000' });
        const r = await chamarModelo(MODELOS.find(m => m.provedor === 'groq'), [], { env: ENV, fetchImpl: fetchFalso({ groq }) });
        assert.deepEqual(r.limites, { restante: 987, limite: 1000 });
        assert.deepEqual(r.uso, { entrada: 10, saida: 5 });
    });

    test('Groq com 429 também informa o que resta; sem os cabeçalhos, nada', async () => {
        const cheio = () => resposta(429, {}, { 'retry-after': '30', 'x-ratelimit-remaining-requests': '0', 'x-ratelimit-limit-requests': '1000' });
        const r = await chamarModelo(MODELOS.find(m => m.provedor === 'groq'), [], { env: ENV, fetchImpl: fetchFalso({ groq: cheio }) });
        assert.deepEqual(r.limites, { restante: 0, limite: 1000 });
        assert.equal(limitesDoDia(new Headers({})), null);
    });

    test('a cota retomada do Supabase só aumenta a conta da memória', () => {
        const cota = new CotaCloudflare(9000, () => new Date('2026-12-07T12:00:00Z'));
        cota.somar(100);
        cota.retomar(50);
        assert.equal(cota.usados, 100);
        cota.retomar(4000);
        assert.equal(cota.usados, 4000);
        cota.retomar(NaN);
        assert.equal(cota.usados, 4000);
    });
});

describe('registro: conversa', () => {
    const base = { id: 'id-9', pergunta: 'oi', resposta: { texto: 'x', links: [], origem: 'ia', modelo: 'gemma' } };

    test('guarda o número da conversa que o site mandou (em minúsculas)', () => {
        const conversa = '0B6C1E2A-1111-4222-8333-944455556666';
        assert.equal(montarRegistro({ ...base, conversa }).conversa, conversa.toLowerCase());
    });

    test('número fora do formato vira vazio (a pergunta é guardada assim mesmo)', () => {
        for (const conversa of [undefined, null, '', 'abc', 123, { id: 1 }, "'; drop table x; --"]) {
            assert.equal(montarRegistro({ ...base, conversa }).conversa, null);
        }
    });
});
