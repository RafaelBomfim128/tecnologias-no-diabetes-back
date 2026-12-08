const express = require('express');
const dotenv = require('dotenv');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const viewsController = require('./controllers/viewsController');
const quizController = require('./controllers/quizController');
const proxyController = require('./controllers/proxyController')
const nightscoutTesterController = require('./controllers/nightscoutTesterController')
const nightscoutViewerController = require('./controllers/nightscoutViewerController');
const faqController = require('./controllers/faqController');
const { criarAssistente } = require('./controllers/assistenteController');

dotenv.config();
const app = express();
const PORT = process.env.PORT || 3000;
const assistente = criarAssistente();

// Middleware para JSON
app.use(express.json());
app.set('trust proxy', 1); // Confia no proxy reverso

// Origens permitidas
const allowedOrigins = [
    /^https:\/\/(?:[a-zA-Z0-9-]+--)?diabetesdm1\.netlify\.app$/,
    /^https:\/\/(?:.*\.)?tecnologiasnodiabetes\.com\.br$/
];

if (process.env.NODE_ENV === 'development') {
    allowedOrigins.push(/^http:\/\/localhost(:\d+)?(\/.*)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?(\/.*)?$/);
}

// Middleware de CORS
const corsMiddleware = cors({
    origin: (origin, callback) => {
        if (
            origin && allowedOrigins.some(o => {
                //Tratamento de barra final
                const normalizedOrigin = origin.replace(/\/$/, '');
                if (typeof o === 'string') {
                    return normalizedOrigin === o.replace(/\/$/, ''); //
                } else if (o instanceof RegExp) {
                    return o.test(normalizedOrigin);
                }
                return false;
            })
        ) {
            callback(null, true); // Permitir acesso
        } else {
            console.error('CORS bloqueado para:', origin);
            callback(new Error('Not allowed by CORS'));
        }
    },
    methods: ['GET', 'POST', 'OPTIONS'], // Métodos permitidos
    allowedHeaders: ['Content-Type', 'x-api-key'],
    optionsSuccessStatus: 200,
});

// FAQ: leitura dos votos pela publicação do site (servidor a servidor, sem Origin).
// Fica antes do CORS porque a requisição não vem de navegador; o acesso é pelo token.
const faqFeedbackReadLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 10,
    handler: (req, res) => res.status(429).json({ error: 'Too many requests, please try again later.' }),
});
app.get('/api/faq/feedback', faqFeedbackReadLimiter, faqController.getFeedback);

if (process.env.NODE_ENV === 'development') {
    app.use(
        cors({
            origin: "*",
            methods: "GET,POST,PUT,DELETE",
            allowedHeaders: "Content-Type, x-api-key",
        })
    );
} else {
    app.use(corsMiddleware);
    app.options('/api/incrementViews', corsMiddleware);
    app.options('/api/faq/feedback', corsMiddleware);
    app.options('/api/assistente', corsMiddleware);
    app.options('/api/assistente/feedback', corsMiddleware);
}

// Rate Limiting global
const globalLimiter = rateLimit({
    windowMs: 60 * 1000, // 1 minuto
    max: 100, // 100 requisições por IP
    message: 'Too many requests, please try again later.',
    handler: (req, res) => {
        console.error('Rate limit excedido:', req.ip);
        res.status(429).json({ error: 'Too many requests, please try again later.' });
    },
});
app.use(globalLimiter);

// Rate Limiting para increment
const incrementViewCounterLimiter = rateLimit({
    windowMs: 120 * 1000, // 2 minutos
    max: 1, // 1 requisição por IP
    message: 'Too many increments in a short time.',
    handler: (req, res) => {
        console.error('Rate limit excedido para a API de incremento de views:', req.ip);
        res.status(429).json({ error: 'Too many increments in a short time.' });
    },
});

// Rate Limiting para increment de usos do Nightscout Tester e Viewer
const incrementNightscoutUsesLimiter = rateLimit({
    windowMs: 10 * 1000, // 10 segundos
    max: 1, // 1 requisição por IP
    message: 'Too many increments in a short time.',
    handler: (req, res) => {
        console.error('Rate limit excedido para a API de incremento de uso do Nightscout Tester:', req.ip);
        res.status(429).json({ error: 'Too many increments in a short time.' });
    },
});

//Health check
app.get('/', viewsController.healthCheck);
app.get('/healthcheck', viewsController.healthCheck);

//Views
app.get('/api/dailyViews', viewsController.getResetDailyViews);
app.get('/api/monthlyViews', viewsController.getResetMonthlyViews);
app.get('/api/totalViews', viewsController.getTotalViews);
app.post('/api/incrementViews', incrementViewCounterLimiter, viewsController.incrementViews);

// Votos do "Isso ajudou?" do FAQ: até 30 votos a cada 10 minutos por IP
const faqVoteLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 30,
    handler: (req, res) => {
        console.error('Rate limit excedido para votos do FAQ:', req.ip);
        res.status(429).json({ error: 'Too many votes in a short time.' });
    },
});

//FAQ
app.post('/api/faq/feedback', faqVoteLimiter, faqController.submitFeedback);

// Assistente com IA: até 10 perguntas a cada 10 minutos por IP (o IP fica só na memória do limitador).
// As cotas grátis de IA são da conta inteira, então o limite é mais apertado que o das outras rotas.
const assistenteLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 10,
    handler: (req, res) => res.status(429).json({ error: 'muitas_perguntas' }),
});
const assistenteFeedbackLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 30,
    handler: (req, res) => res.status(429).json({ error: 'Too many votes in a short time.' }),
});

//Assistente
app.post('/api/assistente', assistenteLimiter, assistente.perguntar);
app.post('/api/assistente/feedback', assistenteFeedbackLimiter, assistente.feedback);

//Quiz
app.post('/api/quiz/start-quiz', quizController.startQuiz);
app.get('/api/quiz/view-sessions', quizController.viewSessionsQuiz);
app.post('/api/quiz/submit', quizController.submitQuizScore);
app.get('/api/quiz/ranking', quizController.getQuizRanking);

//Proxy (bypass para política de CORS, usado principalmente pelo testador de nightscout)
app.get('/api/proxy', proxyController.getContentHtml);

//APIs do testador de Nightscout
app.get('/api/nightscoutTesterUses', nightscoutTesterController.getTotalUses);
app.post('/api/incrementNightscoutTesterUses', incrementNightscoutUsesLimiter, nightscoutTesterController.incrementCounterUses);

//APIs do visualizador de Nightscout
app.get('/api/nightscoutViewerUses', nightscoutViewerController.getTotalUses);
app.post('/api/incrementNightscoutViewerUses', incrementNightscoutUsesLimiter, nightscoutViewerController.incrementCounterUses);

// Tratamento de erros
app.use((err, req, res, next) => {
    console.error(err.stack);
    if (err instanceof Error && err.message === 'Not allowed by CORS') {
        console.error('Acesso negado pela política de CORS:', req.headers.origin);
        return res.status(403).json({ error: 'Access denied by CORS policy' });
    }
    console.error('Ocorreu um erro geral inesperado:', err.message);
    res.status(500).json({ error: 'An general unexpected error occurred' });
});

// Inicializa o servidor
app.listen(PORT, () => {
    console.log(`Server rodando na porta ${PORT} no ambiente: ${process.env.NODE_ENV || 'null'}`);
    // Baixa o conteúdo do site para o assistente (sem ele, a rota responde 503 e o site esconde o assistente)
    assistente.iniciar();
});