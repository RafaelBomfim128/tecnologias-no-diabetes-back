const queries = require('../queries');
const utils = require('../utils');

exports.healthCheck = async (req, res) => {
    res.status(200).json({ status: 'Working' })
}

// Contador "acessos_site" na tabela contadores: total, do dia e do mês (zeram sozinhos na virada)
const SITE_COUNTER = 'acessos_site';

async function sendCounter(res, field, label) {
    try {
        const row = await queries.readCounter(SITE_COUNTER);
        if (!row || row[field] === null || row[field] === undefined) {
            return res.status(500).json({ error: `Failed to fetch ${label} count` });
        }
        res.status(200).json({ counter: Number(row[field]) });
    } catch (error) {
        console.error(`Erro ao buscar contador "${label}":`, error.message);
        res.status(500).json({ error: `Failed to fetch ${label} count` });
    }
}

exports.getTotalViews = (req, res) => sendCounter(res, 'valor_total', 'Total');
exports.getResetMonthlyViews = (req, res) => sendCounter(res, 'valor_mes', 'Monthly');
exports.getResetDailyViews = (req, res) => sendCounter(res, 'valor_hoje', 'Daily');

exports.incrementViews = async (req, res) => {
    try {
        if (!utils.verifyAllMiddlewares(req, res)) return;

        const row = await queries.incrementCounter(SITE_COUNTER);
        res.json({
            message: 'Counters incremented successfully',
            totalCounter: row ? Number(row.valor_total) : null,
            monthlyCounter: row ? row.valor_mes : null,
            dailyCounter: row ? row.valor_hoje : null
        });
    } catch (err) {
        console.error("Erro ao incrementar contadores:", err);
        res.status(500).json({ message: "Failed to increment counters", error: err });
    }
};
