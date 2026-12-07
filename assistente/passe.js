// Passe do assistente: depois que o Turnstile confirma que é uma pessoa, o backend entrega um passe que vale
// por 30 minutos (até 30 perguntas). As perguntas seguintes usam o passe, sem pedir o "não sou um robô" de novo.
// O passe é assinado com uma chave sorteada na memória ao iniciar (reiniciou o serviço, os passes antigos
// deixam de valer e a pessoa passa pelo Turnstile de novo). Vale só para o mesmo IP, mas o IP não fica
// guardado: entra só na assinatura. O limite de perguntas por IP continua valendo por cima.
const crypto = require('crypto');

const VALIDADE_MS = 30 * 60 * 1000;
const MAX_USOS = 30;
const MAX_PASSES = 5000;

class Passes {
    constructor({ chave = crypto.randomBytes(32), agora = () => Date.now(), validadeMs = VALIDADE_MS, maxUsos = MAX_USOS } = {}) {
        this.chave = chave;
        this.agora = agora;
        this.validadeMs = validadeMs;
        this.maxUsos = maxUsos;
        this.usos = new Map(); // id -> { usos, expira }
    }

    assinar(id, expira, ip) {
        return crypto.createHmac('sha256', this.chave).update(`${id}.${expira}.${ip || ''}`).digest('base64url');
    }

    limpar() {
        const agora = this.agora();
        for (const [id, p] of this.usos) if (p.expira <= agora) this.usos.delete(id);
        // Nunca cresce sem limite: tira os mais antigos
        while (this.usos.size >= MAX_PASSES) this.usos.delete(this.usos.keys().next().value);
    }

    // Devolve { valor, expiraEm } para o site guardar
    emitir(ip) {
        this.limpar();
        const id = crypto.randomBytes(12).toString('base64url');
        const expira = this.agora() + this.validadeMs;
        this.usos.set(id, { usos: 0, expira });
        return { valor: `${id}.${expira}.${this.assinar(id, expira, ip)}`, expiraEm: expira };
    }

    // true se o passe é deste servidor, deste IP, está no prazo e ainda tem usos (e conta mais um uso)
    usar(valor, ip) {
        if (typeof valor !== 'string' || valor.length > 200) return false;
        const partes = valor.split('.');
        if (partes.length !== 3) return false;
        const [id, expiraTexto, assinatura] = partes;
        const expira = Number(expiraTexto);
        if (!Number.isFinite(expira) || expira <= this.agora()) return false;
        const esperada = Buffer.from(this.assinar(id, expira, ip));
        const recebida = Buffer.from(assinatura);
        if (esperada.length !== recebida.length || !crypto.timingSafeEqual(esperada, recebida)) return false;
        const registro = this.usos.get(id);
        if (!registro || registro.usos >= this.maxUsos) return false;
        registro.usos += 1;
        return true;
    }
}

module.exports = { Passes, VALIDADE_MS, MAX_USOS };
