// Conteúdo do site para o assistente: baixa o assistente-corpus.json (gerado no build do site),
// monta o índice da busca e confere de 30 em 30 minutos se o site publicou uma versão nova. Se não conseguir
// baixar, fica com a última cópia boa.
//
// A conferência quase não gasta banda: manda a etiqueta de versão (ETag) que o Netlify deu na última vez
// (If-None-Match); sem mudança, o Netlify responde 304, sem o arquivo. Assim uma dúvida nova da planilha chega
// ao assistente em até meia hora depois de publicar (antes era em até 6 horas, 10/12/2026).
//
// Variável: ASSISTENTE_CONTEUDO_URL (padrão: o arquivo do site no ar). Aceita também um caminho de arquivo
// local, para testar com o site montado na máquina (ex.: ../tecnologias-no-diabetes/dist/assistente-corpus.json).
const fs = require('fs');
const { criarIndice } = require('./busca');

const URL_PADRAO = 'https://tecnologiasnodiabetes.com.br/assistente-corpus.json';
const INTERVALO_MS = 30 * 60 * 1000;
const NOVA_TENTATIVA_MS = 5 * 60 * 1000;

class Conteudo {
    constructor({ fonte = process.env.ASSISTENTE_CONTEUDO_URL || URL_PADRAO, fetchImpl = fetch } = {}) {
        this.fonte = fonte;
        this.fetchImpl = fetchImpl;
        this.indice = null;
        this.timer = null;
        this.etag = null;
    }

    // Devolve { dados, etag }, ou null quando o site diz que não mudou (304)
    async ler() {
        if (!/^https?:\/\//i.test(this.fonte)) {
            return { dados: JSON.parse(await fs.promises.readFile(this.fonte, 'utf8')), etag: null };
        }
        const headers = this.indice && this.etag ? { 'If-None-Match': this.etag } : {};
        const res = await this.fetchImpl(this.fonte, { headers, signal: AbortSignal.timeout(30000) });
        if (res.status === 304) return null;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return { dados: await res.json(), etag: res.headers.get('etag') };
    }

    // Devolve true se o conteúdo está pronto (novo ou o anterior)
    async atualizar() {
        try {
            const lido = await this.ler();
            if (lido === null) return true; // não mudou
            const { dados, etag } = lido;
            if (this.indice && dados && dados.versao && dados.versao === this.indice.versao) {
                this.etag = etag;
                return true;
            }
            this.indice = criarIndice(dados);
            // Só depois de montar o índice: um arquivo com defeito é baixado de novo na próxima conferência
            this.etag = etag;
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
