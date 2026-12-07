// Conteúdo do site para o assistente: baixa o assistente-corpus.json (gerado no build do site),
// monta o índice da busca e atualiza de 6 em 6 horas. Se não conseguir baixar, fica com a última cópia boa.
//
// Variável: ASSISTENTE_CONTEUDO_URL (padrão: o arquivo do site no ar). Aceita também um caminho de arquivo
// local, para testar com o site montado na máquina (ex.: ../tecnologias-no-diabetes/dist/assistente-corpus.json).
const fs = require('fs');
const { criarIndice } = require('./busca');

const URL_PADRAO = 'https://tecnologiasnodiabetes.com.br/assistente-corpus.json';
const INTERVALO_MS = 6 * 60 * 60 * 1000;
const NOVA_TENTATIVA_MS = 5 * 60 * 1000;

class Conteudo {
    constructor({ fonte = process.env.ASSISTENTE_CONTEUDO_URL || URL_PADRAO, fetchImpl = fetch } = {}) {
        this.fonte = fonte;
        this.fetchImpl = fetchImpl;
        this.indice = null;
        this.timer = null;
    }

    async ler() {
        if (!/^https?:\/\//i.test(this.fonte)) {
            return JSON.parse(await fs.promises.readFile(this.fonte, 'utf8'));
        }
        const res = await this.fetchImpl(this.fonte, { signal: AbortSignal.timeout(30000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
    }

    // Devolve true se o conteúdo está pronto (novo ou o anterior)
    async atualizar() {
        try {
            const dados = await this.ler();
            if (this.indice && dados && dados.versao && dados.versao === this.indice.versao) return true;
            this.indice = criarIndice(dados);
            console.log(`Assistente: conteúdo carregado (${this.indice.trechos.length} trechos, versão ${this.indice.versao}).`);
            return true;
        } catch (e) {
            console.error(`Assistente: não consegui carregar o conteúdo (${e.message}).${this.indice ? ' Continuo com o anterior.' : ''}`);
            return Boolean(this.indice);
        }
    }

    // Carrega agora e agenda as próximas atualizações (sem segurar o processo aberto)
    iniciar() {
        const agendar = ms => {
            this.timer = setTimeout(async () => {
                const ok = await this.atualizar();
                agendar(ok ? INTERVALO_MS : NOVA_TENTATIVA_MS);
            }, ms);
            this.timer.unref();
        };
        return this.atualizar().then(ok => {
            agendar(ok ? INTERVALO_MS : NOVA_TENTATIVA_MS);
            return ok;
        });
    }

    parar() {
        clearTimeout(this.timer);
    }

    pronto() {
        return Boolean(this.indice);
    }
}

module.exports = { Conteudo, URL_PADRAO };
