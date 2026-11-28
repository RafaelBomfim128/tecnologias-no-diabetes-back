const queries = require('../queries');
const utils = require('../utils');

// Contador "visualizador_nightscout" na tabela contadores (sem guardar IP)
const COUNTER = 'visualizador_nightscout';

exports.getTotalUses = async (req, res) => {
    try {
        const row = await queries.readCounter(COUNTER);
        if (!row || row.valor_total === null || row.valor_total === undefined) {
            return res.status(500).json({ error: 'Failed to fetch usage counter for Nightscout viewer' });
        }
        res.status(200).json({ count: Number(row.valor_total) });
    } catch (error) {
        console.error('Erro ao buscar contador de usos do visualizador de Nightscout:', error.message);
        res.status(500).json({ error: 'Failed to fetch usage counter for Nightscout viewer' });
    }
};

exports.incrementCounterUses = async (req, res) => {
    try {
        if (!utils.verifyAllMiddlewares(req, res)) return;

        const row = await queries.incrementCounter(COUNTER);
        if (!row) {
            return res.status(500).json({ message: 'Erro ao incrementar contador de usos do Nightscout viewer' });
        }
        res.status(200).json({ message: 'Nightscout Viewer uses incremented successfully' });
    } catch (err) {
        console.error("Erro ao incrementar contador de usos do visualizador de Nightscout:", err);
        res.status(500).json({ message: "Failed to increment usage counter for Nightscout viewer", error: err });
    }
};
