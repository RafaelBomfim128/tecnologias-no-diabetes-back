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

    test('código de erro sem dizer onde: pergunta onde aparece, sem chamar a IA', async () => {
        const f = fetchFalso({});
        const { resposta: r, tentativas } = await responder('Esse erro 502 refere a que?', opcoes(f));
        assert.equal(r.origem, 'fixa');
        assert.equal(r.categoria, 'pedir_contexto');
        assert.equal(r.pedeContexto, true);
        assert.match(r.texto, /Onde aparece esse erro 502\?/);
        assert.deepEqual(r.links, []);
        assert.equal(r.grupo, null);
        assert.equal(f.chamadas.length, 0);
        assert.deepEqual(tentativas, []);
    });

    test('a resposta à pergunta de volta vai para a IA, com a pergunta anterior junto', async () => {
        const f = fetchFalso({ cloudflare: () => respostaModelo(BOA) });
        const { resposta: r } = await responder('no nightscout', opcoes(f, { anteriores: ['Esse erro 502 refere a que?'] }));
        assert.equal(r.origem, 'ia');
        assert.equal(r.pedeContexto, undefined);
        assert.match(JSON.parse(f.de('cloudflare')[0].corpo).messages[1].content, /Esse erro 502 refere a que\?/);
    });

    test('código de erro que o site explica: vai direto para a busca e a IA', async () => {
        const comErro = criarIndice({
            ...CONTEUDO,
            trechos: [...CONTEUDO.trechos, {
                tipo: 'faq', titulo: 'O que é o erro 502?', url: `${SITE}duvida-erro-502.html`,
                texto: 'Resposta: O erro 502 aparece quando o servidor não responde.', links: [], busca: ''
            }]
        });
        const f = fetchFalso({ cloudflare: () => respostaModelo(`O servidor não respondeu.\nVeja: ${SITE}duvida-erro-502.html`) });
        const { resposta: r } = await responder('Esse erro 502 refere a que?', opcoes(f, { indice: comErro }));
        assert.equal(r.origem, 'ia');
        assert.equal(r.pedeContexto, undefined);
        assert.deepEqual(r.links, [{ titulo: 'O que é o erro 502?', url: `${SITE}duvida-erro-502.html` }]);
    });

    test('a IA devolve uma pergunta: sai sem a marca, sem botões e sem grupo', async () => {
        const f = fetchFalso({ cloudflare: () => respostaModelo('PERGUNTA: Qual é a sua bomba: Medtrum ou Medtronic?') });
        const { resposta: r, tentativas } = await responder('dá para ver a glicemia da bomba no apple watch?', opcoes(f));
        assert.deepEqual(r, {
            texto: 'Qual é a sua bomba: Medtrum ou Medtronic?',
            links: [],
            grupo: null,
            origem: 'ia',
            modelo: 'gemma',
            categoria: 'pedir_contexto',
            pedeContexto: true
        });
        assert.equal(tentativas.length, 1);
        assert.equal(f.de('groq').length, 0);
    });

    test('pergunta da IA com palavra proibida também é descartada', async () => {
        const f = fetchFalso({
            cloudflare: () => respostaModelo('PERGUNTA: Você quer fazer o reset do sensor?'),
            groq: () => respostaModelo(BOA)
        });
        const { resposta: r } = await responder('o sensor parou, e agora?', opcoes(f));
        assert.equal(r.modelo, 'groq');
        assert.equal(r.pedeContexto, undefined);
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

describe('resposta geral', () => {
    const SEM_PAGINA = 'Não encontrei isso no site. Pergunte no grupo: https://tecnologiasnodiabetes.com.br/grupo-geral';
    const GERAL = 'O erro 500 costuma ser um problema no servidor onde o Nightscout está.\n1. Abra o painel da hospedagem.\n2. Confira se o serviço está ligado.';

    test('a IA não citou página do site: a resposta oferece a resposta geral', async () => {
        const f = fetchFalso({ cloudflare: () => respostaModelo(SEM_PAGINA) });
        const { resposta: r } = await responder('o que pode ser erro 500 no nightscout?', opcoes(f));
        assert.equal(r.origem, 'ia');
        assert.deepEqual(r.links, []);
        assert.equal(r.podeGeral, true);
    });

    test('não oferece quando a resposta cita página, quando o assunto fica de fora ou quando está desligada', async () => {
        const comPagina = await responder('como calibrar o sensor', opcoes(fetchFalso({ cloudflare: () => respostaModelo(BOA) })));
        assert.equal(comPagina.resposta.podeGeral, undefined);
        const bomba = await responder('dá para ver a bomba no apple watch?', opcoes(fetchFalso({ cloudflare: () => respostaModelo(SEM_PAGINA) })));
        assert.equal(bomba.resposta.podeGeral, undefined);
        const desligada = await responder('o que pode ser erro 500 no nightscout?', opcoes(fetchFalso({ cloudflare: () => respostaModelo(SEM_PAGINA) }), { env: { ...ENV, ASSISTENTE_RESPOSTA_GERAL: '0' } }));
        assert.equal(desligada.resposta.podeGeral, undefined);
    });

    test('com "geral": a IA recebe as instruções da resposta geral, sem os trechos, e a resposta vem marcada', async () => {
        const f = fetchFalso({ cloudflare: () => respostaModelo(`${GERAL}\nVeja: https://exemplo.com/ajuda`) });
        const { resposta: r, tentativas } = await responder('o que pode ser erro 500 no nightscout?', opcoes(f, { geral: true, anteriores: ['meu nightscout parou'] }));
        assert.deepEqual(r, {
            texto: GERAL,
            links: [],
            grupo: { titulo: 'Tecnologias no Diabetes 2', url: `${SITE}grupo-geral` },
            origem: 'ia',
            modelo: 'gemma',
            categoria: 'conhecimento_geral',
            geral: true
        });
        assert.equal(tentativas.length, 1);
        const mensagens = JSON.parse(f.de('cloudflare')[0].corpo).messages;
        assert.match(mensagens[0].content, /a pessoa pediu uma resposta geral/);
        assert.doesNotMatch(mensagens[1].content, /TRECHOS/);
        assert.match(mensagens[1].content, /- meu nightscout parou[\s\S]*PERGUNTA: o que pode ser erro 500 no nightscout\?$/);
    });

    test('com "geral", a resposta fixa continua valendo e não chama a IA', async () => {
        const f = fetchFalso({});
        const { resposta: r } = await responder('como resetar o sensor?', opcoes(f, { geral: true }));
        assert.equal(r.categoria, 'prazo_do_sensor');
        assert.equal(f.chamadas.length, 0);
    });

    test('com "geral", bomba, insulina e alarmes não vão para a IA', async () => {
        const f = fetchFalso({});
        const { resposta: r } = await responder('dá para ver a glicemia da bomba no apple watch?', opcoes(f, { geral: true }));
        assert.equal(r.origem, 'fixa');
        assert.equal(r.categoria, 'geral_sem_resposta');
        assert.equal(r.geral, undefined);
        assert.match(r.texto, /Pergunte no grupo/);
        assert.equal(f.chamadas.length, 0);
    });

    test('com "geral" desligada (ASSISTENTE_RESPOSTA_GERAL=0), não chama a IA', async () => {
        const f = fetchFalso({});
        const { resposta: r } = await responder('o que pode ser erro 500 no nightscout?', opcoes(f, { geral: true, env: { ...ENV, ASSISTENTE_RESPOSTA_GERAL: '0' } }));
        assert.equal(r.categoria, 'geral_sem_resposta');
        assert.equal(f.chamadas.length, 0);
    });

    test('a IA diz SEM_RESPOSTA: texto de "sem resposta geral", com o grupo', async () => {
        const f = fetchFalso({ cloudflare: () => respostaModelo('SEM_RESPOSTA') });
        const { resposta: r } = await responder('qual o melhor sensor?', opcoes(f, { geral: true }));
        assert.equal(r.origem, 'ia');
        assert.equal(r.categoria, 'geral_sem_resposta');
        assert.equal(r.geral, undefined);
        assert.match(r.texto, /Não tenho uma resposta geral segura/);
        assert.ok(r.grupo);
        assert.equal(f.de('groq').length, 0);
    });

    test('resposta geral que fala de insulina é descartada e vai para o próximo modelo', async () => {
        const f = fetchFalso({
            cloudflare: () => respostaModelo('Confira a insulina ativa no Nightscout.'),
            groq: () => respostaModelo(GERAL)
        });
        const { resposta: r, tentativas } = await responder('o que pode ser erro 500 no nightscout?', opcoes(f, { geral: true }));
        assert.equal(r.modelo, 'groq');
        assert.equal(r.geral, true);
        assert.match(tentativas[0].erro, /descartada \(.*tratamento/);
    });

    test('todos os modelos falham: avisa e indica o grupo', async () => {
        const f = fetchFalso({ cloudflare: () => resposta(500, {}), groq: () => resposta(500, {}) });
        const { resposta: r } = await responder('o que pode ser erro 500 no nightscout?', opcoes(f, { geral: true }));
        assert.equal(r.origem, 'guiado');
        assert.equal(r.categoria, 'geral_sem_resposta');
        assert.match(r.texto, /Não consegui montar uma resposta geral/);
    });
});

describe('conversa com pergunta de volta', () => {
    const PERGUNTOU = { texto: 'Esse erro aparece no:\n1. App oficial\n2. xDrip', pedeContexto: true };

    test('resposta "1": a busca e a IA recebem a opção escolhida, e a IA não pode perguntar de novo', async () => {
        const f = fetchFalso({ cloudflare: () => respostaModelo(BOA) });
        const { resposta: r } = await responder('Numero um', opcoes(f, { anteriores: ['deu erro no sensor'], ultima: PERGUNTOU }));
        assert.equal(r.origem, 'ia');
        const [sistema, usuario] = JSON.parse(f.de('cloudflare')[0].corpo).messages;
        assert.match(sistema.content, /Não pergunte de novo/);
        assert.match(usuario.content, /SUA ÚLTIMA RESPOSTA NESTA CONVERSA:\nEsse erro aparece no:/);
        assert.match(usuario.content, /PERGUNTA: Numero um \(opção escolhida: App oficial\)$/);
    });

    test('a IA pergunta de novo logo depois de outra pergunta: sai como resposta comum, sem a marca', async () => {
        const f = fetchFalso({ cloudflare: () => respostaModelo('PERGUNTA: Qual erro aparece no seu sensor?') });
        const { resposta: r } = await responder('outro erro', opcoes(f, { ultima: PERGUNTOU }));
        assert.equal(r.texto, 'Qual erro aparece no seu sensor?');
        assert.equal(r.pedeContexto, undefined);
        assert.equal(r.categoria, undefined);
    });

    test('código de erro logo depois de uma pergunta de volta: não pergunta onde de novo', async () => {
        const f = fetchFalso({ cloudflare: () => respostaModelo(BOA) });
        const { resposta: r } = await responder('deu erro 502', opcoes(f, { ultima: PERGUNTOU }));
        assert.equal(r.origem, 'ia');
        assert.equal(f.de('cloudflare').length, 1);
    });

    test('última resposta comum: pode perguntar de volta normalmente', async () => {
        const f = fetchFalso({ cloudflare: () => respostaModelo('PERGUNTA: Qual é o seu sensor?\n- Libre\n- Smart') });
        const { resposta: r } = await responder('deu erro', opcoes(f, { ultima: { texto: 'Calibre com a seta reta.', pedeContexto: false } }));
        assert.equal(r.pedeContexto, true);
        assert.match(JSON.parse(f.de('cloudflare')[0].corpo).messages[0].content, /Comece essa resposta com "PERGUNTA:"/);
    });
});

describe('conversa longa', () => {
    const CINCO = ['como calibrar o sensor', 'obrigado', 'valeu', 'beleza', 'certo'];

    test('a IA recebe as 5 perguntas anteriores', async () => {
        const f = fetchFalso({ cloudflare: () => respostaModelo(BOA) });
        await responder('e agora?', opcoes(f, { anteriores: CINCO }));
        const usuario = JSON.parse(f.de('cloudflare')[0].corpo).messages[1].content;
        for (const p of CINCO) assert.match(usuario, new RegExp(`- ${p}
`));
    });

    test('a busca usa só as 3 mais recentes: um assunto antigo não puxa a página dele', async () => {
        const antigo = fetchFalso({ cloudflare: () => respostaModelo(BOA) });
        await responder('e agora?', opcoes(antigo, { anteriores: CINCO }));
        assert.doesNotMatch(JSON.parse(antigo.de('cloudflare')[0].corpo).messages[1].content, /duvida-calibrar-sensor/);

        const recente = fetchFalso({ cloudflare: () => respostaModelo(BOA) });
        await responder('e agora?', opcoes(recente, { anteriores: CINCO.slice(2).concat('como calibrar o sensor') }));
        assert.match(JSON.parse(recente.de('cloudflare')[0].corpo).messages[1].content, /duvida-calibrar-sensor/);
    });
});
