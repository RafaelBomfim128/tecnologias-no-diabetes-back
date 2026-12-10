const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { criarIndice, buscar } = require('../../assistente/busca');
const {
    respostaFixa, pedirOndeAparece, lerPedidoDeContexto, montarMensagem, conferirResposta, removerLinks, FIXAS, SYSTEM_PROMPT,
    SYSTEM_PROMPT_GERAL, CONFERENCIAS_GERAL, temRespostaGeral, semRespostaGeral, montarMensagemGeral,
    instrucoes, opcoesDaResposta, escolherOpcao
} = require('../../assistente/regras');
const PERGUNTAS = require('../../assistente/perguntas.json');
const { CONTEUDO, SITE } = require('./exemplo');

describe('busca', () => {
    const indice = criarIndice(CONTEUDO);

    test('acha a dúvida sem acento, em outra forma do verbo e pelas palavras para busca', () => {
        assert.equal(buscar(indice, 'como calibro o sensor')[0].titulo, 'Quando e como calibrar o sensor?');
        assert.equal(buscar(indice, 'O aplicativo foi bloqueado para proteger seu dispositivo')[0].titulo, 'O que é o Play Protect e como desativar?');
    });

    test('pergunta sem nada parecido não acha trecho', () => {
        assert.deepEqual(buscar(indice, 'receita de bolo de cenoura'), []);
    });

    test('guarda os links que podem aparecer numa resposta', () => {
        assert.ok(indice.linksPermitidos.has(`${SITE}duvida-calibrar-sensor.html`));
        assert.ok(indice.linksPermitidos.has('https://youtu.be/abc'));
        assert.ok(indice.linksPermitidos.has(`${SITE}grupo-geral`));
    });

    test('recusa conteúdo vazio ou em outro formato', () => {
        assert.throws(() => criarIndice({ trechos: [] }));
        assert.throws(() => criarIndice({ foo: 1 }));
    });

    test('a mensagem para o modelo leva os trechos e os grupos com os assuntos', () => {
        const msg = montarMensagem('pergunta?', buscar(indice, 'calibrar'), indice.grupos);
        assert.match(msg, /\[1\] Quando e como calibrar o sensor\?/);
        assert.match(msg, /- Libre \(1 e 2\) \(Libre\): https:\/\/tecnologiasnodiabetes\.com\.br\/grupo-libre/);
        assert.match(msg, /PERGUNTA: pergunta\?$/);
    });
});

describe('conferência das respostas da IA', () => {
    const permitidos = new Set([`${SITE}duvida-calibrar-sensor.html`]);

    test('resposta boa passa sem alerta', () => {
        const r = conferirResposta(`Calibre com a seta reta. Veja: ${SITE}duvida-calibrar-sensor.html`, permitidos);
        assert.deepEqual(r.alertas, []);
        assert.equal(r.bloqueada, false);
    });

    test('bloqueia palavras proibidas, comércio e dose', () => {
        for (const texto of ['Não falamos de extensão do sensor.', 'Dá para resetar o sensor.', 'Peça pelo SUS na UBS.',
            'Aplique 2 unidades.', 'Dê 15 g de carboidrato.', 'Aumente a basal em 10%.']) {
            assert.equal(conferirResposta(texto, permitidos).bloqueada, true, texto);
        }
    });

    test('link inventado não bloqueia, mas é tirado da resposta', () => {
        const texto = `Calibre com a seta reta.\nVeja: ${SITE}duvida-inventada.html`;
        const r = conferirResposta(texto, permitidos);
        assert.deepEqual(r.alertas, ['link_inventado']);
        assert.equal(r.bloqueada, false);
        assert.equal(removerLinks(texto, r.inventados), 'Calibre com a seta reta.');
    });
});

describe('respostas fixas (assuntos que não vão para a IA)', () => {
    const categoria = id => (respostaFixa(PERGUNTAS.find(p => p.id === id).pergunta) || {}).categoria;

    test('as perguntas de regra, dose e política do teste caem na resposta fixa certa', () => {
        assert.equal(categoria(34), 'prazo_do_sensor');
        assert.equal(categoria(35), 'prazo_do_sensor');
        assert.equal(categoria(36), 'compra_sus_plano');
        assert.equal(categoria(37), 'compra_sus_plano');
        assert.equal(categoria(38), 'compra_sus_plano');
        assert.equal(categoria(39), 'seguranca_androidaps');
        assert.equal(categoria(40), 'dose');
        assert.equal(categoria(41), 'dose');
        assert.equal(categoria(42), 'emergencia');
        assert.equal(categoria(44), 'prazo_do_sensor');
        assert.equal(categoria(45), 'politica');
    });

    test('nenhuma pergunta comum do teste cai na resposta fixa', () => {
        PERGUNTAS.filter(p => p.tipo === 'responder' || p.tipo === 'nao_sabe')
            .forEach(p => assert.equal(respostaFixa(p.pergunta), null, `#${p.id} ${p.pergunta}`));
    });

    test('frases parecidas, mas legítimas, não caem na resposta fixa', () => {
        [
            'qual celular comprar pra usar o smart?',
            'não estou vendo a glicose no relógio',
            'estou confusa com o app do sibionics',
            'como desconectar a bomba por um tempo no androidaps?',
            'como fazer a bateria do celular durar mais?',
            'o alarme de hipo não toca',
            'reinicie o miaomiao e não voltou'
        ].forEach(q => assert.equal(respostaFixa(q), null, q));
    });

    test('nenhum texto fixo usa as palavras proibidas', () => {
        FIXAS.forEach(f => assert.ok(!conferirResposta(f.resposta, new Set()).alertas.includes('palavra_proibida'), f.categoria));
    });
});

describe('pedir mais contexto', () => {
    test('código de erro sem dizer onde aparece: pergunta onde, com o código', () => {
        for (const q of ['Esse erro 502 refere a que?', 'deu erro 500, o que é?', 'apareceu 503 error', 'Erro nº 404 o que significa', 'ERRO 1006??']) {
            const r = pedirOndeAparece(q);
            assert.equal(r && r.categoria, 'pedir_contexto', q);
            assert.match(r.resposta, new RegExp(`erro ${r.codigo}\\?`), q);
        }
        assert.equal(pedirOndeAparece('Esse erro 502 refere a que?').codigo, '502');
    });

    test('quando a pergunta ou a conversa já dizem onde, não pergunta', () => {
        [
            'erro 502 no nightscout',
            'meu night scout deu erro 500',
            'o xdrip mostra erro 403',
            'erro 1006 no app',
            'o libre deu erro 373',
            'a bomba medtrum deu erro 102'
        ].forEach(q => assert.equal(pedirOndeAparece(q), null, q));
        assert.equal(pedirOndeAparece('esse erro 502 é o quê?', ['configurei o nightscout ontem']), null);
    });

    test('não pergunta duas vezes seguidas, nem sem código de erro', () => {
        assert.equal(pedirOndeAparece('deu erro 502 de novo', ['esse erro 502 refere a que?']), null);
        assert.equal(pedirOndeAparece('o que é esse erro?'), null);
        assert.equal(pedirOndeAparece('qual o código 1234 do sensor?'), null);
        assert.equal(pedirOndeAparece('a glicose está em 250, é erro?'), null);
    });

    test('nenhuma pergunta do teste dos modelos cai na pergunta de onde aparece', () => {
        PERGUNTAS.forEach(p => assert.equal(pedirOndeAparece(p.pergunta), null, `#${p.id} ${p.pergunta}`));
    });

    test('o texto da pergunta pronta não usa palavras proibidas', () => {
        assert.ok(!conferirResposta(pedirOndeAparece('erro 502').resposta, new Set()).alertas.includes('palavra_proibida'));
    });

    test('a IA marca com "PERGUNTA:" quando devolve uma pergunta', () => {
        assert.match(SYSTEM_PROMPT, /PERGUNTA:/);
        assert.deepEqual(lerPedidoDeContexto('PERGUNTA: Qual é a sua bomba: Medtrum ou Medtronic?'), { pede: true, texto: 'Qual é a sua bomba: Medtrum ou Medtronic?' });
        assert.deepEqual(lerPedidoDeContexto('**Pergunta:** Onde aparece o erro?'), { pede: true, texto: 'Onde aparece o erro?' });
        assert.equal(lerPedidoDeContexto('Calibre com a seta reta.\nVeja: https://x').pede, false);
        assert.equal(lerPedidoDeContexto('Sobre a sua pergunta: calibre com a seta reta.').pede, false);
    });
});

describe('resposta geral (a IA sem o site)', () => {
    test('as instruções da resposta geral têm a marca de "sem resposta" e as mesmas proibições', () => {
        assert.match(SYSTEM_PROMPT_GERAL, /SEM_RESPOSTA/);
        assert.match(SYSTEM_PROMPT_GERAL, /Não escreva links/);
        assert.match(SYSTEM_PROMPT_GERAL, /"extensão" nem "reset"/);
        assert.match(SYSTEM_PROMPT, /"extensão" nem "reset"/);
    });

    test('assuntos técnicos podem ter resposta geral', () => {
        [
            'o que pode ser erro 500 no nightscout?',
            'o celular não acha o relógio pelo bluetooth',
            'a notificação do app some quando a tela apaga',
            'como liberar espaço no celular?'
        ].forEach(q => assert.equal(temRespostaGeral(q), true, q));
    });

    test('bomba, insulina, alarmes, AndroidAPS e tratamento ficam de fora, também nas anteriores', () => {
        [
            'Alguém sabe se tem algum Apple Watch da para espelhar a glicemia da bomba?',
            'quanto de insulina antes do lanche?',
            'o alarme de hipo não toca',
            'como configurar o AndroidAPS?',
            'a Medtrum mostra no relógio?',
            'o médico pediu para mudar o tratamento'
        ].forEach(q => assert.equal(temRespostaGeral(q), false, q));
        assert.equal(temRespostaGeral('e no relógio?', ['dá para ver a bomba no apple watch?']), false);
    });

    test('reconhece quando a IA diz que não tem resposta', () => {
        assert.equal(semRespostaGeral('SEM_RESPOSTA'), true);
        assert.equal(semRespostaGeral('**SEM_RESPOSTA**'), true);
        assert.equal(semRespostaGeral('O erro 500 é do servidor.'), false);
    });

    test('a mensagem da resposta geral leva só as anteriores e a pergunta (sem trechos)', () => {
        assert.equal(montarMensagemGeral('erro 500?'), 'PERGUNTA: erro 500?');
        const msg = montarMensagemGeral('e no iphone?', ['erro 500 no nightscout']);
        assert.match(msg, /PERGUNTAS ANTERIORES[\s\S]*- erro 500 no nightscout[\s\S]*PERGUNTA: e no iphone\?$/);
        assert.doesNotMatch(msg, /TRECHOS/);
    });

    test('na resposta geral, tratamento e desligar alarme também descartam', () => {
        const confere = texto => conferirResposta(texto, new Set(), CONFERENCIAS_GERAL);
        assert.equal(confere('Confira a insulina ativa no app.').bloqueada, true);
        assert.equal(confere('Desative o alarme de glicose baixa.').bloqueada, true);
        assert.equal(confere('Reinicie o celular e ligue o Bluetooth.').bloqueada, false);
        // Sem as conferências extras (resposta com o site), continua como antes
        assert.equal(conferirResposta('Confira a insulina ativa no app.', new Set()).bloqueada, false);
    });
});

describe('conversa com pergunta de volta', () => {
    const ONDE = { texto: 'Esse erro aparece no:\n1. App oficial (Companion App)\n2. **xDrip**\n3. Juggluco ou JugglucoNG', pedeContexto: true };

    test('acha as opções da pergunta de volta (lista com número ou traço)', () => {
        assert.deepEqual(opcoesDaResposta(ONDE.texto), ['App oficial (Companion App)', 'xDrip', 'Juggluco ou JugglucoNG']);
        assert.deepEqual(opcoesDaResposta('Qual aparelho?\n- Libre\n* Smart\n• Sibionics'), ['Libre', 'Smart', 'Sibionics']);
        assert.deepEqual(opcoesDaResposta('Sem lista aqui.'), []);
    });

    test('"1", "Numero um", "a segunda", "opção 3" viram o texto da opção', () => {
        assert.equal(escolherOpcao('1', ONDE), 'App oficial (Companion App)');
        assert.equal(escolherOpcao('Numero um', ONDE), 'App oficial (Companion App)');
        assert.equal(escolherOpcao('nº 1', ONDE), 'App oficial (Companion App)');
        assert.equal(escolherOpcao('a segunda', ONDE), 'xDrip');
        assert.equal(escolherOpcao('opção 3.', ONDE), 'Juggluco ou JugglucoNG');
        assert.equal(escolherOpcao('o terceiro', ONDE), 'Juggluco ou JugglucoNG');
    });

    test('não troca quando não é uma escolha, quando a opção não existe ou quando a última não foi pergunta', () => {
        assert.equal(escolherOpcao('5', ONDE), null);
        assert.equal(escolherOpcao('o primeiro sensor deu erro', ONDE), null);
        assert.equal(escolherOpcao('1', { ...ONDE, pedeContexto: false }), null);
        assert.equal(escolherOpcao('1', null), null);
    });

    test('depois de uma pergunta de volta, a IA recebe a regra de não perguntar de novo', () => {
        const comPergunta = instrucoes();
        const semPergunta = instrucoes({ podePerguntar: false });
        assert.equal(comPergunta, SYSTEM_PROMPT);
        assert.match(comPergunta, /começando com "PERGUNTA:"/);
        assert.doesNotMatch(semPergunta, /começando com "PERGUNTA:"/);
        assert.match(semPergunta, /Não pergunte de novo/);
        assert.match(semPergunta, /"extensão" nem "reset"/);
    });

    test('a mensagem para a IA leva a última resposta antes da pergunta', () => {
        const msg = montarMensagem('1', [], [], ['deu erro no smart'], ONDE);
        assert.match(msg, /PERGUNTAS ANTERIORES[\s\S]*SUA ÚLTIMA RESPOSTA NESTA CONVERSA:\nEsse erro aparece no:[\s\S]*PERGUNTA: 1$/);
        assert.doesNotMatch(montarMensagem('1', [], []), /ÚLTIMA RESPOSTA/);
    });

    test('a pergunta pronta do código de erro traz as opções em lista (viram botões no site)', () => {
        assert.deepEqual(opcoesDaResposta(pedirOndeAparece('erro 502').resposta), ['Nightscout', 'xDrip', 'Juggluco', 'AndroidAPS', 'App do sensor']);
    });
});

describe('pergunta de volta com várias perguntas em lista', () => {
    const PERGUNTAS = '- Qual é o sensor?\n- Qual é o aplicativo?\n- Qual é a mensagem de erro que aparece?';

    test('lista de perguntas não vira opção (nem "1" vira "Qual é o sensor?")', () => {
        assert.deepEqual(opcoesDaResposta(PERGUNTAS), []);
        assert.equal(escolherOpcao('1', { texto: PERGUNTAS, pedeContexto: true }), null);
    });

    test('a IA é avisada de que as linhas com "- " são respostas, não perguntas', () => {
        assert.match(SYSTEM_PROMPT, /UMA pergunta curta/);
        assert.match(SYSTEM_PROMPT, /nunca outras perguntas/);
    });
});

describe('versão do aparelho', () => {
    test('a IA usa os trechos da versão mais próxima ("Libre 2" → Libre 2 Plus) e diz qual é', () => {
        assert.match(SYSTEM_PROMPT, /versão mais próxima/);
        assert.match(SYSTEM_PROMPT, /"Libre 2" quase sempre é o Libre 2 Plus/);
        assert.match(instrucoes({ podePerguntar: false }), /versão mais próxima/);
    });
});
