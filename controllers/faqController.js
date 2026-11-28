const queries = require('../queries');
const utils = require('../utils');

// IDs do FAQ são os UUIDs gerados pela planilha (coluna C)
const FAQ_ID = /^[A-Za-z0-9-]{8,64}$/;

// POST /api/faq/feedback  { id, helpful }  -> soma 1 em "sim" ou "não"
exports.submitFeedback = async (req, res) => {
    if (!utils.verifyAllMiddlewares(req, res)) return;
    try {
        const { id, helpful } = req.body || {};
        if (typeof id !== 'string' || !FAQ_ID.test(id) || typeof helpful !== 'boolean') {
            return res.status(400).json({ error: 'Dados inválidos' });
        }
        const ok = await queries.voteFaq(id, helpful);
        if (!ok) return res.status(500).json({ error: 'Erro interno no servidor.' });
        return res.status(200).json({ ok: true });
    } catch (error) {
        console.error('Erro ao registrar voto do FAQ:', error);
        return res.status(500).json({ error: 'Erro interno no servidor.' });
    }
};

// GET /api/faq/feedback  (Authorization: token da tabela authenticator, nome "FAQ Feedback")
exports.getFeedback = async (req, res) => {
    try {
        const token = req.headers.authorization;
        if (!token) return res.status(403).json({ error: 'Access denied' });
        const auth = await queries.getAuthentication('FAQ Feedback', token);
        if (!auth || auth.length === 0) return res.status(403).json({ error: 'Access denied' });

        const rows = await queries.getFaqFeedback();
        if (!rows) return res.status(500).json({ error: 'Erro interno no servidor.' });
        return res.status(200).json({
            feedback: rows.map(({ faq_id, yes_count, no_count, updated_at }) => ({
                id: faq_id, yes: yes_count, no: no_count, updatedAt: updated_at
            }))
        });
    } catch (error) {
        console.error('Erro ao ler votos do FAQ:', error);
        return res.status(500).json({ error: 'Erro interno no servidor.' });
    }
};
