// Proxy para o "Testar meu Nightscout" e as "Glicemias em tabela", quando o Nightscout da pessoa recusa o navegador (CORS).
// Só abre endereços públicos (http ou https): um pedido para dentro da rede do servidor é recusado, também nos
// redirecionamentos e quando um domínio aponta para um endereço interno. Em NODE_ENV=development, aceita os locais.
const dns = require('dns');
const http = require('http');
const https = require('https');
const net = require('net');
const axios = require('axios');

// O site espera 60 s; aqui para um pouco antes, para a pessoa receber a mensagem certa
const TEMPO_MAXIMO_MS = 55 * 1000;
const MAX_BYTES = 20 * 1024 * 1024;
const BLOQUEADO = 'ENDERECO_BLOQUEADO';

const internos = new net.BlockList();
[
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
    ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]
].forEach(([rede, bits]) => internos.addSubnet(rede, bits, 'ipv4'));

const publicosV6 = new net.BlockList();
publicosV6.addSubnet('2000::', 3, 'ipv6');
// Formatos IPv6 que carregam um IPv4 dentro (6to4 e Teredo) poderiam esconder um endereço interno
const embutidosV6 = new net.BlockList();
embutidosV6.addSubnet('2002::', 16, 'ipv6');
embutidosV6.addSubnet('2001::', 32, 'ipv6');

function enderecoPublico(ip) {
    if (net.isIPv4(ip)) return !internos.check(ip, 'ipv4');
    return net.isIPv6(ip) && publicosV6.check(ip, 'ipv6') && !embutidosV6.check(ip, 'ipv6');
}

function erroBloqueado() {
    return Object.assign(new Error('endereço interno recusado'), { code: BLOQUEADO });
}

// Confere o endereço na hora da conexão, já com o IP que vai ser usado
function criarLookup(resolver, publico) {
    return (host, opcoes, callback) => resolver(host, { ...opcoes, all: true }, (erro, enderecos) => {
        if (erro) return callback(erro);
        if (!enderecos.length || enderecos.some(e => !publico(e.address))) return callback(erroBloqueado());
        return opcoes.all ? callback(null, enderecos) : callback(null, enderecos[0].address, enderecos[0].family);
    });
}

// Endereço escrito direto como IP não passa pelo lookup
function conferirHost(hostname, publico) {
    const ip = String(hostname || '').replace(/^\[|\]$/g, '');
    if (net.isIP(ip) && !publico(ip)) throw erroBloqueado();
}

const NAO_ACHOU = new Set(['ENOTFOUND', 'EAI_AGAIN', BLOQUEADO]);
const FORA_DO_AR = new Set(['ECONNREFUSED', 'ETIMEDOUT', 'ECONNABORTED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH']);

function criarProxy({
    permitirLocal = () => process.env.NODE_ENV === 'development',
    resolver = dns.lookup,
    publico = enderecoPublico,
    tempoMaximoMs = TEMPO_MAXIMO_MS,
    maxBytes = MAX_BYTES
} = {}) {
    const lookup = criarLookup(resolver, publico);
    const agentes = { httpAgent: new http.Agent({ lookup }), httpsAgent: new https.Agent({ lookup }) };

    return async function getContentHtml(req, res) {
        const targetUrl = req.query.url;

        if (!targetUrl) {
            console.error('Erro ao devolver HTML pelo Proxy: URL ausente');
            return res.status(400).json({ error: 'Missing url parameter' });
        }

        let alvo;
        try {
            alvo = new URL(targetUrl);
        } catch (err) {
            alvo = null;
        }
        if (!alvo || !['http:', 'https:'].includes(alvo.protocol)) {
            return res.status(400).json({ error: 'Invalid url parameter' });
        }

        res.set('Access-Control-Allow-Origin', '*');
        // Sem isto, o navegador esconde do site o motivo do erro
        res.set('Access-Control-Expose-Headers', 'X-Proxy-Error-Type');

        try {
            const local = permitirLocal();
            if (!local) conferirHost(alvo.hostname, publico);
            const response = await axios.get(alvo.href, {
                ...(local ? {} : agentes),
                beforeRedirect: opcoes => { if (!local) conferirHost(opcoes.hostname, publico); },
                proxy: false,
                maxRedirects: 10,
                maxContentLength: maxBytes,
                signal: AbortSignal.timeout(tempoMaximoMs),
                headers: { Accept: '*/*', 'User-Agent': 'node' },
                responseType: 'text',
                transformResponse: [corpo => corpo],
                validateStatus: () => true
            });

            res.status(response.status);
            res.set('Content-Type', response.headers['content-type'] || 'text/html; charset=utf-8');
            res.set('X-Upstream-Url', alvo.href);
            return res.send(response.data);
        } catch (err) {
            // O axios embrulha o erro do redirecionamento e do tempo esgotado
            const code = (err && err.cause && err.cause.code) || (err && err.code);
            // Só o código: a mensagem pode trazer o endereço do Nightscout da pessoa
            console.error('Erro no proxy ao acessar target:', code || 'desconhecido');

            if (NAO_ACHOU.has(code)) {
                res.set('X-Proxy-Error-Type', 'host-unresolved');
                return res.status(422).send('Proxy error: host not found (domain could not be resolved)');
            }

            if (FORA_DO_AR.has(code) || axios.isCancel(err)) {
                res.set('X-Proxy-Error-Type', 'upstream-unreachable');
                return res.status(502).send('Proxy error: upstream unreachable (connection refused or timed out)');
            }

            res.set('X-Proxy-Error-Type', 'proxy-error');
            return res.status(502).send('Proxy error: unexpected error contacting target');
        }
    };
}

exports.getContentHtml = criarProxy();
exports.criarProxy = criarProxy;
exports.enderecoPublico = enderecoPublico;
