// Passe do assistente: o Turnstile só na primeira pergunta; as seguintes usam o passe.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { Passes } = require('../../assistente/passe');
const { Conteudo } = require('../../assistente/conteudo');
const { criarAssistente } = require('../../controllers/assistenteController');
const { CONTEUDO, resposta } = require('./exemplo');

describe('passe', () => {
    test('vale para o mesmo IP, até o limite de usos', () => {
        const passes = new Passes({ maxUsos: 2 });
        const { valor, expiraEm } = passes.emitir('1.1.1.1');
        assert.ok(expiraEm > Date.now());
        assert.equal(passes.usar(valor, '1.1.1.1'), true);
        assert.equal(passes.usar(valor, '1.1.1.1'), true);
        assert.equal(passes.usar(valor, '1.1.1.1'), false);
    });

    test('não vale em outro IP, depois do prazo, nem com a assinatura mexida', () => {
        let agora = 1000;
        const passes = new Passes({ agora: () => agora, validadeMs: 500 });
        const { valor } = passes.emitir('1.1.1.1');
        assert.equal(passes.usar(valor, '2.2.2.2'), false);
        const [id, expira, assinatura] = valor.split('.');
        assert.equal(passes.usar(`${id}.${Number(expira) + 99999}.${assinatura}`, '1.1.1.1'), false);
        assert.equal(passes.usar(`${id}.${expira}.${assinatura.slice(1)}x`, '1.1.1.1'), false);
        agora = 1600;
        assert.equal(passes.usar(valor, '1.1.1.1'), false);
    });

    test('passe de outro servidor (ou de antes de reiniciar) não vale', () => {
        const { valor } = new Passes().emitir('1.1.1.1');
        assert.equal(new Passes().usar(valor, '1.1.1.1'), false);
    });

    test('lixo não vale e não quebra', () => {
        const passes = new Passes();
        for (const v of [undefined, null, 123, '', 'a.b', 'a.b.c', 'x'.repeat(300), {}]) {
            assert.equal(passes.usar(v, '1.1.1.1'), false);
        }
    });
});

describe('rota com passe', () => {
    async function montar() {
        const conteudo = new Conteudo({ fonte: 'https://site/assistente-corpus.json', fetchImpl: async () => resposta(200, CONTEUDO) });
        await conteudo.atualizar();
        const verificacoes = [];
        const assistente = criarAssistente({
            conteudo,
            contar: async () => {},
            registrar: async () => {},
            votar: async () => {},
            lerNeuronsHoje: async () => null,
            verificarOrigem: () => true,
            turnstile: async token => { verificacoes.push(token); return token === 'bom' ? { ok: true } : { ok: false, motivo: 'reprovado' }; },
            responderImpl: async () => ({ resposta: { texto: 'ok', links: [], grupo: null, origem: 'ia', modelo: 'gemma' }, tentativas: [] }),
            env: {}
        });
        return { assistente, verificacoes };
    }
    const resFalsa = () => ({ status(c) { this.statusCode = c; return this; }, json(c) { this.corpo = c; return this; } });
    const perguntar = async (assistente, body, ip = '1.1.1.1') => {
        const res = resFalsa();
        await assistente.perguntar({ ip, body: { pergunta: 'como calibrar o sensor', ...body } }, res);
        return res;
    };

    test('a primeira pergunta passa pelo Turnstile e recebe o passe; a segunda usa o passe', async () => {
        const { assistente, verificacoes } = await montar();
        const primeira = await perguntar(assistente, { token: 'bom' });
        assert.equal(primeira.statusCode, 200);
        assert.ok(primeira.corpo.passe && primeira.corpo.passe.valor);

        const segunda = await perguntar(assistente, { passe: primeira.corpo.passe.valor });
        assert.equal(segunda.statusCode, 200);
        assert.equal(segunda.corpo.passe, undefined);
        assert.deepEqual(verificacoes, ['bom']);
    });

    test('passe que não vale e sem token: 403 (o site volta ao Turnstile)', async () => {
        const { assistente } = await montar();
        const primeira = await perguntar(assistente, { token: 'bom' });
        const outroIp = await perguntar(assistente, { passe: primeira.corpo.passe.valor }, '9.9.9.9');
        assert.equal(outroIp.statusCode, 403);
        assert.equal(outroIp.corpo.error, 'verificacao');
    });

    test('passe que não vale, mas com token bom: responde e entrega um passe novo', async () => {
        const { assistente } = await montar();
        const res = await perguntar(assistente, { passe: 'velho.1.x', token: 'bom' });
        assert.equal(res.statusCode, 200);
        assert.ok(res.corpo.passe.valor);
    });
});
