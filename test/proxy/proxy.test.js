const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { criarProxy, enderecoPublico } = require('../../controllers/proxyController');

// Resposta do Express, só com o que o controller usa
async function pedir(proxy, url) {
    const r = { status: 200, headers: {}, corpo: null };
    const res = {
        status(s) { r.status = s; return this; },
        set(nome, valor) { r.headers[nome.toLowerCase()] = valor; return this; },
        send(corpo) { r.corpo = corpo; return this; },
        json(corpo) { r.corpo = corpo; return this; }
    };
    await proxy({ query: { url } }, res);
    return r;
}

const resolverPara = (...ips) => (host, opcoes, cb) => cb(null, ips.map(address => ({ address, family: address.includes(':') ? 6 : 4 })));
const resolverComErro = code => (host, opcoes, cb) => cb(Object.assign(new Error(code), { code }));

let servidor;
let base;
let visitas = 0;
before(async () => {
    servidor = http.createServer((req, res) => {
        visitas++;
        if (req.url === '/json') { res.setHeader('content-type', 'application/json'); return res.end('[{"sgv":112}]'); }
        if (req.url === '/503') { res.statusCode = 503; return res.end('{"error":{"code":"storage_quota_exceeded"}}'); }
        if (req.url === '/grande') return res.end('x'.repeat(5000));
        if (req.url === '/demora') return undefined;
        if (req.url.startsWith('/vai/')) { res.statusCode = 302; res.setHeader('location', decodeURIComponent(req.url.slice(5))); return res.end(); }
        return res.end('<b class="currentBG">112</b>');
    });
    await new Promise(r => servidor.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${servidor.address().port}`;
});
after(() => { servidor.closeAllConnections(); servidor.close(); });

describe('proxy do Nightscout', () => {
    const local = criarProxy({ permitirLocal: () => true });

    test('devolve o texto, o tipo e o status como vieram', async () => {
        const json = await pedir(local, `${base}/json`);
        assert.equal(json.corpo, '[{"sgv":112}]');
        assert.equal(json.headers['content-type'], 'application/json');
        const erro = await pedir(local, `${base}/503`);
        assert.equal(erro.status, 503);
        assert.match(erro.corpo, /storage_quota_exceeded/);
    });

    test('domínio que não existe: 422, com o motivo visível para o site', async () => {
        const r = await pedir(criarProxy({ permitirLocal: () => false, resolver: resolverComErro('ENOTFOUND') }), 'https://nao-existe.example/');
        assert.equal(r.status, 422);
        assert.equal(r.headers['x-proxy-error-type'], 'host-unresolved');
        assert.equal(r.headers['access-control-expose-headers'], 'X-Proxy-Error-Type');
    });

    test('conexão recusada ou demorada: fora do ar', async () => {
        const recusada = await pedir(local, 'http://127.0.0.1:1/');
        assert.equal(recusada.headers['x-proxy-error-type'], 'upstream-unreachable');
        const demorada = await pedir(criarProxy({ permitirLocal: () => true, tempoMaximoMs: 100 }), `${base}/demora`);
        assert.equal(demorada.status, 502);
        assert.equal(demorada.headers['x-proxy-error-type'], 'upstream-unreachable');
    });

    test('resposta grande demais é cortada', async () => {
        const r = await pedir(criarProxy({ permitirLocal: () => true, maxBytes: 1000 }), `${base}/grande`);
        assert.equal(r.headers['x-proxy-error-type'], 'proxy-error');
    });

    test('recusa o que não é http(s) ou não é endereço', async () => {
        for (const url of ['file:///etc/passwd', 'ftp://exemplo.com', 'abc', undefined]) {
            assert.equal((await pedir(local, url)).status, 400);
        }
    });

    test('recusa endereço interno, escrito como IP ou atrás de um domínio, sem conectar', async () => {
        const antes = visitas;
        const porta = new URL(base).port;
        const fechado = criarProxy({ permitirLocal: () => false, resolver: resolverPara('127.0.0.1') });
        for (const url of [`${base}/`, `http://2130706433:${porta}/`, `http://[::ffff:127.0.0.1]:${porta}/`, `http://interno.example:${porta}/`]) {
            const r = await pedir(fechado, url);
            assert.equal(r.status, 422, url);
        }
        const misto = criarProxy({ permitirLocal: () => false, resolver: resolverPara('93.184.216.34', '10.0.0.5') });
        assert.equal((await pedir(misto, 'http://misto.example/')).status, 422);
        assert.equal(visitas, antes);
    });

    test('segue o redirecionamento para fora e recusa o que leva para dentro da rede', async () => {
        // Aqui o 127.0.0.1 faz o papel de um site público
        const soUm = criarProxy({
            permitirLocal: () => false,
            publico: ip => ip === '127.0.0.1',
            resolver: (host, opcoes, cb) => resolverPara(host === 'interno.example' ? '10.0.0.5' : '127.0.0.1')(host, opcoes, cb)
        });
        assert.equal((await pedir(soUm, `${base}/vai/${encodeURIComponent('/json')}`)).corpo, '[{"sgv":112}]');
        for (const destino of ['http://169.254.169.254/latest', 'http://interno.example/']) {
            assert.equal((await pedir(soUm, `${base}/vai/${encodeURIComponent(destino)}`)).status, 422, destino);
        }
    });

    test('quais endereços são públicos', () => {
        ['8.8.8.8', '93.184.216.34', '2606:4700::1111'].forEach(ip => assert.ok(enderecoPublico(ip), ip));
        ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '2002:7f00:1::']
            .forEach(ip => assert.ok(!enderecoPublico(ip), ip));
    });
});
