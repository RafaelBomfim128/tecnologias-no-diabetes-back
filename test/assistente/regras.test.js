const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { criarIndice, buscar } = require('../../assistente/busca');
const { respostaFixa, montarMensagem, conferirResposta, removerLinks, FIXAS } = require('../../assistente/regras');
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
