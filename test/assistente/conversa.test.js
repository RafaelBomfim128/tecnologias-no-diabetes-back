// Contexto entre perguntas: o site manda até 2 perguntas anteriores da conversa (só as perguntas).
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { criarIndice, buscar, buscarNaConversa, termos, termosDaPergunta, distancia } = require('../../assistente/busca');
const { responder } = require('../../assistente/responder');
const { CotaCloudflare, Pausas } = require('../../assistente/modelos');
const { criarAssistente, limparAnteriores, limparUltimaResposta } = require('../../controllers/assistenteController');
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
    test('guarda só as 5 últimas e ignora o que vier fora do formato', () => {
        assert.deepEqual(limparAnteriores(undefined), []);
        assert.deepEqual(limparAnteriores('como calibrar'), []);
        assert.deepEqual(limparAnteriores(['zero', 'um', 'dois', '  tres   ', 'quatro', 'cinco']), ['um', 'dois', 'tres', 'quatro', 'cinco']);
        assert.deepEqual(limparAnteriores([123, 'a'.repeat(301), '  ', 'como calibrar o sensor']), ['como calibrar o sensor']);
        assert.deepEqual(limparAnteriores(['1']), ['1']);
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
        await assistente.perguntar({ body: { pergunta: 'e com o juggluco?', token: 't', anteriores: ['como conectar o smart', 'a'.repeat(301), 'x'] } }, res);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(recebidas, ['como conectar o smart', 'x']);
    });
});

describe('erros de digitação', () => {
    test('distância: troca, letra a mais, a menos e duas invertidas contam 1', () => {
        assert.equal(distancia('xdrop', 'xdrip', 2), 1);
        assert.equal(distancia('jugluco', 'juggluco', 2), 1);
        assert.equal(distancia('xdirp', 'xdrip', 2), 1);
        assert.equal(distancia('sibionix', 'sibionics', 2), 2);
        assert.equal(distancia('glicose', 'xdrip', 1), 2);
    });

    test('"Como abaixar xdrop" acha a página de baixar o xDrip', () => {
        assert.equal(buscar(indice, 'Como abaixar xdrop')[0].url, `${SITE}duvida-baixar-xdrip.html`);
        assert.equal(buscar(indice, 'onde baicho o xdrip')[0].url, `${SITE}duvida-baixar-xdrip.html`);
    });

    test('nome do aparelho ou do app com uma ou duas letras erradas', () => {
        assert.equal(buscar(indice, 'como usar o sibionix com o jugluco')[0].url, `${SITE}duvida-sibionics-juggluco.html`);
        assert.equal(buscar(indice, 'passar o smart pro juguluco')[0].url, `${SITE}duvida-smart-juggluco.html`);
    });

    test('nomes escritos como se fala ou separados', () => {
        assert.ok(termos('como instala o x drip').includes('xdrip'));
        assert.ok(termos('o que é o naitscout').includes('nightscout'));
        assert.ok(termos('android aps').includes('androidap'));
        assert.ok(termos('meu livre 2 perdeu o sinal').includes('libre'));
        assert.ok(!termos('o celular está sem espaço livre').includes('libre'));
        for (const nome of ['simbionic', 'simbionix', 'sinbionics', 'sibionix', 'Simbionics']) {
            assert.ok(termos(`meu ${nome} perdeu o sinal`).includes('sibionic'), nome);
        }
    });

    test('"Libre 2" conta como Libre 2 Plus (o site só fala do 2 Plus)', () => {
        for (const pergunta of ['O libre 2.da para espelhar no xdrip?', 'meu livre 2 perdeu o sinal', 'libre2 no xdrip', 'Libre 2 Plus no xDrip']) {
            const t = termos(pergunta);
            assert.ok(t.includes('libre') && t.includes('plus'), pergunta);
            assert.equal(t.filter(x => x === 'plus').length, 1, pergunta);
        }
        assert.ok(!termos('libre 20 dias').includes('plus'));
        assert.ok(!termos('libre 1 com miaomiao').includes('plus'));
    });

    test('Glucy é o nome novo do JugglucoNG: os dois acham as mesmas páginas', () => {
        assert.deepEqual(termos('como calibrar no Glucy?'), termos('como calibrar no JugglucoNG?'));
    });

    test('"abaixar a glicose" não vira baixar; "abaixar o app" vira', () => {
        assert.ok(!termos('como abaixar a glicose').includes('baix'));
        assert.ok(termos('como abaixar o app').includes('baix'));
    });

    test('palavra que existe no site não é trocada; parecida com palavra vazia sai; curta não é corrigida', () => {
        assert.deepEqual([...termosDaPergunta(indice, 'xdrip')], [['xdrip', 1]]);
        assert.equal(termosDaPergunta(indice, 'comoo').size, 0);
        assert.equal(termosDaPergunta(indice, 'xdip').size, 0);
        assert.deepEqual(buscar(indice, 'receita de bolo de cenoura'), []);
    });

    test('a palavra corrigida vale um pouco menos que a escrita certa', () => {
        assert.deepEqual([...termosDaPergunta(indice, 'xdrop')], [['xdrip', 0.8]]);
    });

    test('modo guiado: o grupo do aparelho é achado mesmo com o nome errado', async () => {
        const f = fetchFalso({ cloudflare: () => resposta(500, {}), groq: () => resposta(500, {}) });
        const { resposta: r } = await responder('meu sibionix perdeu o sinal', { indice, cota: new CotaCloudflare(), pausas: new Pausas(), env: ENV, fetchImpl: f, anteriores: [] });
        assert.equal(r.origem, 'guiado');
        assert.equal(r.grupo.url, `${SITE}grupo-sibionics`);
    });
});

describe('app oficial primeiro', () => {
    const OFICIAL = {
        versao: 'oficial',
        site: SITE,
        grupos: [
            { titulo: 'Tecnologias no Diabetes 2', url: `${SITE}grupo-geral`, assuntos: ['Geral'] },
            { titulo: 'Sibionics', url: `${SITE}grupo-sibionics`, assuntos: ['Sibionics'] },
            { titulo: 'xDrip / Zukka', url: `${SITE}grupo-xdrip`, assuntos: ['xDrip'] }
        ],
        trechos: [
            { tipo: 'faq', titulo: 'Como usar o Sibionics com o Juggluco?', url: `${SITE}duvida-usar-sibionics-juggluco.html`, texto: 'Resposta: no Juggluco, escaneie o QR code do Sibionics para usar.', links: [], busca: 'Sibionics Juggluco' },
            { tipo: 'faq', titulo: 'Qual aplicativo usar com o meu sensor?', url: `${SITE}duvida-aplicativo-usar-sensor.html`, texto: 'Resposta: durante o prazo, use o app oficial de cada sensor. Sibionics: app SIBIONICS.', links: [], busca: 'qual app, Sibionics' },
            { tipo: 'tutorial', titulo: 'Como aplicar o sensor e configurar o aplicativo SIBIONICS', url: `${SITE}item-tutorial-sibionics.html#sibionics-oficial`, texto: 'Vídeo: aplicar o Sibionics e iniciar no app oficial.', links: [], busca: 'Sibionics' },
            { tipo: 'tutorial', titulo: 'Enviando glicose do Sibionics para o xDrip usando o Juggluco', url: `${SITE}item-tutorial-sibionics.html#sibionics-juggluco-1`, texto: 'Vídeo: Sibionics no Juggluco e do Juggluco para o xDrip.', links: [], busca: 'Sibionics' },
            { tipo: 'ferramenta', titulo: 'QR Code do Sibionics', url: `${SITE}gerador-qr-code-juggluco-sibionics.html`, texto: 'Gera o QR code do Sibionics.', links: [], busca: 'Sibionics' },
            { tipo: 'faq', titulo: 'O que fazer com a glicose baixa à noite?', url: `${SITE}duvida-baixa-noite.html`, texto: 'Resposta: siga o plano da equipe de saúde.', links: [], busca: '' },
            // outros assuntos, para "Sibionics" e "usar" serem tão comuns quanto no site (cerca de 15% das páginas)
            ...Array.from({ length: 30 }, (_, i) => ({
                tipo: 'faq', titulo: `Outra dúvida ${i}`, url: `${SITE}duvida-outra-${i}.html`, links: [], busca: '',
                texto: i < 3 ? 'Resposta: vale para Libre, Sibionics e Smart.' : i < 8 ? 'Resposta: dá para usar assim.' : 'Resposta: bomba de insulina e relógio.'
            }))
        ]
    };
    const ind = criarIndice(OFICIAL);
    const primeira = (q, opcoes) => buscar(ind, q, opcoes)[0].url;

    test('sem citar outro app, vem primeiro o app oficial', () => {
        for (const q of ['como usar o sibionics', 'como usar o simbionix']) {
            const urls = buscar(ind, q).map(t => t.url);
            assert.equal(urls[0], `${SITE}duvida-aplicativo-usar-sensor.html`, q);
            assert.ok(urls.includes(`${SITE}item-tutorial-sibionics.html#sibionics-oficial`), q);
        }
    });

    test('quem cita o Juggluco ou o xDrip recebe o Juggluco', () => {
        assert.equal(primeira('como usar o sibionics com o juggluco'), `${SITE}duvida-usar-sibionics-juggluco.html`);
        assert.equal(primeira('como passar o sibionics para o xdrip'), `${SITE}item-tutorial-sibionics.html#sibionics-juggluco-1`);
    });

    test('o Juggluco citado numa pergunta anterior da conversa também vale', () => {
        assert.equal(primeira('e como usar o sibionics?', { contexto: 'baixei o juggluco' }), `${SITE}duvida-usar-sibionics-juggluco.html`);
    });

    test('o app de fora é reconhecido também pelo endereço da página', () => {
        assert.ok(ind.trechos.find(t => t.titulo === 'QR Code do Sibionics').appDeFora);
        assert.ok(!ind.trechos.find(t => t.titulo.startsWith('Como aplicar')).appDeFora);
    });

    test('os aparelhos vêm da aba Grupos, sem o grupo geral e sem os apps', () => {
        assert.deepEqual([...ind.aparelhos], ['sibionic']);
    });
});

describe('raiz das palavras', () => {
    test('desconectou, desconectado e desconectar se encontram; "instalado" também guarda a forma inteira', () => {
        assert.ok(termos('desconectou').includes('desconect'));
        assert.ok(termos('desconectado').includes('desconect'));
        assert.ok(termos('desconectar').includes('desconect'));
        assert.deepEqual(termos('instalado'), ['instal', 'instalad']);
        assert.deepEqual(termos('perdeu'), ['perd']);
    });
});

describe('rota: resposta geral', () => {
    test('passa "geral" só quando vem true', async () => {
        const conteudo = new Conteudo({ fonte: 'https://site/assistente-corpus.json', fetchImpl: async () => resposta(200, CONTEUDO) });
        await conteudo.atualizar();
        const recebidas = [];
        const assistente = criarAssistente({
            conteudo,
            contar: async () => {},
            registrar: async () => {},
            votar: async () => {},
            lerNeuronsHoje: async () => null,
            verificarOrigem: () => true,
            turnstile: async () => ({ ok: true }),
            responderImpl: async (pergunta, opcoes) => {
                recebidas.push(opcoes.geral);
                return { resposta: { texto: 'ok', links: [], grupo: null, origem: 'ia', modelo: 'gemma' }, tentativas: [] };
            },
            env: {}
        });
        const res = () => ({ status(c) { this.statusCode = c; return this; }, json(c) { this.corpo = c; return this; } });
        await assistente.perguntar({ body: { pergunta: 'erro 500 no nightscout', token: 't', geral: true } }, res());
        await assistente.perguntar({ body: { pergunta: 'erro 500 no nightscout', token: 't', geral: 'sim' } }, res());
        await assistente.perguntar({ body: { pergunta: 'erro 500 no nightscout', token: 't' } }, res());
        assert.deepEqual(recebidas, [true, false, false]);
    });
});

describe('rota: última resposta da conversa', () => {
    test('aceita { texto, pedeContexto }, mantém as linhas das opções e corta textos longos', () => {
        assert.deepEqual(limparUltimaResposta({ texto: '  Qual?\r\n-  Libre\n\n\n\n- Smart ', pedeContexto: true }), { texto: 'Qual?\n- Libre\n\n- Smart', pedeContexto: true });
        assert.equal(limparUltimaResposta({ texto: 'x'.repeat(2000) }).texto.length, 1500);
        assert.equal(limparUltimaResposta({ texto: 'ok', pedeContexto: 'sim' }).pedeContexto, false);
        for (const estranho of [undefined, null, 'texto', { texto: 3 }, { texto: '   ' }]) assert.equal(limparUltimaResposta(estranho), null);
    });

    test('a rota passa a última resposta limpa para o responder', async () => {
        const conteudo = new Conteudo({ fonte: 'https://site/assistente-corpus.json', fetchImpl: async () => resposta(200, CONTEUDO) });
        await conteudo.atualizar();
        let recebida;
        const assistente = criarAssistente({
            conteudo, contar: async () => {}, registrar: async () => {}, votar: async () => {}, lerNeuronsHoje: async () => null,
            verificarOrigem: () => true, turnstile: async () => ({ ok: true }),
            responderImpl: async (pergunta, opcoes) => {
                recebida = opcoes.ultima;
                return { resposta: { texto: 'ok', links: [], grupo: null, origem: 'ia', modelo: 'gemma' }, tentativas: [] };
            },
            env: {}
        });
        const res = { status(c) { this.statusCode = c; return this; }, json(c) { this.corpo = c; return this; } };
        await assistente.perguntar({ body: { pergunta: '1', token: 't', anteriores: ['deu erro'], ultimaResposta: { texto: 'Onde?\n- Nightscout', pedeContexto: true } } }, res);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(recebida, { texto: 'Onde?\n- Nightscout', pedeContexto: true });
    });

    test('o número da conversa vai para o registro, não para o responder', async () => {
        const conteudo = new Conteudo({ fonte: 'https://site/assistente-corpus.json', fetchImpl: async () => resposta(200, CONTEUDO) });
        await conteudo.atualizar();
        const linhas = [];
        let opcoesRecebidas;
        const assistente = criarAssistente({
            conteudo, contar: async () => {}, registrar: async l => { linhas.push(l); }, votar: async () => {}, lerNeuronsHoje: async () => null,
            verificarOrigem: () => true, turnstile: async () => ({ ok: true }),
            responderImpl: async (pergunta, opcoes) => {
                opcoesRecebidas = opcoes;
                return { resposta: { texto: 'ok', links: [], grupo: null, origem: 'ia', modelo: 'gemma' }, tentativas: [] };
            },
            env: {}
        });
        const res = { status(c) { this.statusCode = c; return this; }, json(c) { this.corpo = c; return this; } };
        const conversa = '0b6c1e2a-1111-4222-8333-944455556666';
        await assistente.perguntar({ body: { pergunta: 'como calibrar', token: 't', conversa } }, res);
        await new Promise(r => setImmediate(r));
        assert.equal(res.statusCode, 200);
        assert.equal(linhas.length, 1);
        assert.equal(linhas[0].conversa, conversa);
        assert.equal(opcoesRecebidas.conversa, undefined);
        assert.equal(res.corpo.conversa, undefined);
    });
});
