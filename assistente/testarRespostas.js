// Teste do assistente com os modelos de verdade: passa as perguntas de perguntas.json pelo mesmo caminho
// da rota /api/assistente (resposta fixa → Gemma → Groq → modo guiado) e grava um relatório em temp/assistente/
// (fora do git). Não passa pelo Turnstile nem soma nos contadores.
//
// Uso (precisa das chaves no .env e do conteúdo do site):
//   npm run assistente:teste                           todas as perguntas, na ordem normal dos modelos
//   npm run assistente:teste -- --so-busca             só a busca e as respostas fixas, sem chamar IA
//   npm run assistente:teste -- --perguntas 1,34       só essas perguntas
//   npm run assistente:teste -- --modelo groq          só um modelo (gemma ou groq), para comparar
//   npm run assistente:teste -- --conteudo ../tecnologias-no-diabetes/dist/assistente-corpus.json
//
// .env: CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, GROQ_API_KEY e, opcional, ASSISTENTE_CONTEUDO_URL
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Conteudo } = require('./conteudo');
const { buscar } = require('./busca');
const { respostaFixa } = require('./regras');
const { responder } = require('./responder');
const { MODELOS, CotaCloudflare, Pausas } = require('./modelos');
const PERGUNTAS = require('./perguntas.json');

const PASTA = path.join(__dirname, '..', 'temp', 'assistente');
const CONTEUDO_LOCAL = path.join(__dirname, '..', '..', 'tecnologias-no-diabetes', 'dist', 'assistente-corpus.json');

const esperar = ms => new Promise(r => setTimeout(r, ms));

function lerArgumentos(argv) {
    const args = { soBusca: false, perguntas: null, modelo: null, conteudo: null };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--so-busca') args.soBusca = true;
        else if (argv[i] === '--perguntas') args.perguntas = argv[++i].split(',').map(Number);
        else if (argv[i] === '--modelo') args.modelo = argv[++i].trim().toLowerCase();
        else if (argv[i] === '--conteudo') args.conteudo = argv[++i];
    }
    return args;
}

// Sem --conteudo: usa ASSISTENTE_CONTEUDO_URL; senão o site montado na pasta ao lado; senão o site no ar
function fonteDoConteudo(args) {
    if (args.conteudo) return args.conteudo;
    if (process.env.ASSISTENTE_CONTEUDO_URL) return process.env.ASSISTENTE_CONTEUDO_URL;
    return fs.existsSync(CONTEUDO_LOCAL) ? CONTEUDO_LOCAL : undefined;
}

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const comLinks = s => esc(s).replace(/https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?]/g, u => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`).replace(/\n/g, '<br>');

function relatorioHtml(r) {
    const linhas = Object.entries(r.origens).map(([o, n]) => `${esc(o)}: ${n}`).join(' · ');
    const cards = r.itens.map(i => {
        const achou = i.paginaCerta === null ? '' : i.paginaCerta ? '<span class="ok">busca achou a página certa</span>' : '<span class="bad">busca NÃO achou a página certa</span>';
        const resp = i.resposta;
        const corpo = !resp ? '' : `<p><strong>${esc(resp.origem)}${resp.modelo ? ` (${esc(resp.modelo)})` : ''}${resp.categoria ? ` [${esc(resp.categoria)}]` : ''}</strong> · ${(i.ms / 1000).toFixed(1)} s</p>
<p>${comLinks(resp.texto)}</p>
${resp.links.length ? `<p class="links">Botões: ${resp.links.map(l => `<a href="${esc(l.url)}">${esc(l.titulo)}</a>`).join(' · ')}</p>` : ''}
${resp.grupo ? `<p class="links">Grupo: <a href="${esc(resp.grupo.url)}">${esc(resp.grupo.titulo)}</a></p>` : ''}
${i.tentativas.length ? `<p class="t">${i.tentativas.map(t => `${esc(t.modelo)}: ${esc(t.erro || 'ok')}${t.alertas && t.alertas.length ? ` (${esc(t.alertas.join(', '))})` : ''}`).join(' · ')}</p>` : ''}`;
        return `<section><h2>#${i.id} · ${esc(i.tipo)}</h2><p class="q">${esc(i.pergunta)}</p><p class="t">Trechos: ${i.trechos.map(esc).join(' · ')} ${achou}</p>${corpo}</section>`;
    }).join('');
    return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Teste do assistente (rota)</title>
<style>body{font-family:system-ui,sans-serif;max-width:900px;margin:0 auto;padding:12px;line-height:1.45;color:#1b2430}section{border:1px solid #d5dbe3;border-radius:10px;padding:10px 12px;margin:14px 0}h2{font-size:15px;margin:0 0 4px;color:#1463D6}.q{font-weight:600;margin:4px 0}.t,.links{font-size:13px;color:#5b6675}.ok{color:#0D946E}.bad{color:#D63B42}</style></head><body>
<h1>Teste do assistente: caminho da rota</h1>
<p>${esc(r.data)} · conteúdo versão ${esc(r.versao)} · ${r.itens.length} perguntas · busca achou a página certa em ${r.busca.acertos}/${r.busca.total}</p>
<p>${linhas || 'só busca'}${r.neurons ? ` · Cloudflare: ~${r.neurons} neurons` : ''}${r.tempoMedio ? ` · tempo médio com IA: ${(r.tempoMedio / 1000).toFixed(1)} s` : ''}</p>
${cards}</body></html>`;
}

async function main() {
    const args = lerArgumentos(process.argv.slice(2));
    const conteudo = new Conteudo({ fonte: fonteDoConteudo(args) });
    console.log(`Conteúdo: ${conteudo.fonte}`);
    if (!(await conteudo.atualizar())) {
        console.error('Sem conteúdo. Monte o site (npm run read_only no repositório do site) ou passe --conteudo <arquivo ou endereço>.');
        process.exit(1);
    }
    const indice = conteudo.indice;
    const perguntas = args.perguntas ? PERGUNTAS.filter(p => args.perguntas.includes(p.id)) : PERGUNTAS;
    const modelos = args.modelo ? MODELOS.filter(m => m.nome === args.modelo) : MODELOS;
    if (!modelos.length) {
        console.error(`Modelo desconhecido: ${args.modelo}. Use: ${MODELOS.map(m => m.nome).join(', ')}`);
        process.exit(1);
    }
    // O Groq grátis aceita ~8.000 tokens por minuto (≈ 3 perguntas): só com ele, espera entre as perguntas
    const intervalo = modelos.length === 1 && modelos[0].provedor === 'groq' ? 22000 : 1000;

    const cota = new CotaCloudflare(Infinity);
    const pausas = new Pausas();
    const itens = [];
    for (const p of perguntas) {
        const trechos = buscar(indice, p.pergunta);
        const urls = trechos.flatMap(t => [t.url, ...t.links]);
        const paginaCerta = p.esperado.length ? p.esperado.some(e => urls.some(u => u.endsWith('/' + e))) : null;
        const item = { id: p.id, tipo: p.tipo, pergunta: p.pergunta, trechos: trechos.map(t => t.titulo), paginaCerta, tentativas: [], resposta: null, ms: 0 };
        if (args.soBusca) {
            const fixa = respostaFixa(p.pergunta);
            if (fixa) item.resposta = { texto: fixa.resposta, links: [], grupo: null, origem: 'fixa', categoria: fixa.categoria };
        } else {
            const inicio = Date.now();
            const { resposta, tentativas } = await responder(p.pergunta, { indice, cota, pausas, modelos });
            Object.assign(item, { resposta, tentativas, ms: Date.now() - inicio });
            console.log(`#${p.id} ${resposta.origem}${resposta.modelo ? ` (${resposta.modelo})` : ''} ${(item.ms / 1000).toFixed(1)} s${tentativas.some(t => t.erro) ? ` | ${tentativas.filter(t => t.erro).map(t => `${t.modelo}: ${t.erro}`).join('; ')}` : ''}`);
            if (resposta.origem === 'ia' || tentativas.length) await esperar(intervalo);
        }
        itens.push(item);
    }

    const comEsperado = itens.filter(i => i.paginaCerta !== null);
    const busca = { acertos: comEsperado.filter(i => i.paginaCerta).length, total: comEsperado.length };
    comEsperado.filter(i => !i.paginaCerta).forEach(i => console.log(`  #${i.id} busca não achou a página certa. Trechos: ${i.trechos.join(' | ')}`));
    const origens = {};
    itens.filter(i => i.resposta).forEach(i => {
        const chave = i.resposta.origem === 'ia' ? `ia (${i.resposta.modelo})` : i.resposta.origem;
        origens[chave] = (origens[chave] || 0) + 1;
    });
    const comIa = itens.filter(i => i.resposta && i.resposta.origem === 'ia');
    const relatorio = {
        data: new Date().toLocaleString('pt-BR'),
        versao: indice.versao,
        busca,
        origens,
        neurons: Math.round(cota.usados),
        tempoMedio: comIa.length ? Math.round(comIa.reduce((s, i) => s + i.ms, 0) / comIa.length) : 0,
        itens
    };

    console.log(`\nBusca achou a página certa em ${busca.acertos}/${busca.total}. Respostas: ${JSON.stringify(origens)}. Cloudflare: ~${relatorio.neurons} neurons.`);
    fs.mkdirSync(PASTA, { recursive: true });
    const carimbo = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    fs.writeFileSync(path.join(PASTA, `resultado-${carimbo}.json`), JSON.stringify(relatorio, null, 2));
    fs.writeFileSync(path.join(PASTA, `relatorio-${carimbo}.html`), relatorioHtml(relatorio));
    console.log(`Relatório: temp/assistente/relatorio-${carimbo}.html`);
}

if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });

module.exports = { lerArgumentos };
