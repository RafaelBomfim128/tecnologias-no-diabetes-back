const supabase = require('./supabaseClient');

class Queries {
    getColumnValue(data, column) {
        if (!data || !data[0]) return null;
        return data[0][column];
    }

    getColumnRows(data, column) {
        return data.map(row => row[column])
    }

    // Contadores (acessos do site, testador e visualizador de Nightscout): total, do dia e do mês
    async readCounter(name) {
        const { data, error } = await supabase.rpc('contador_ler', { p_nome: name });
        if (error) {
            console.error(`Erro ao ler o contador "${name}": ${error.message}`);
            return null;
        }
        return data && data[0] ? data[0] : null;
    }

    async incrementCounter(name) {
        const { data, error } = await supabase.rpc('contador_incrementar', { p_nome: name });
        if (error) {
            console.error(`Erro ao incrementar o contador "${name}": ${error.message}`);
            return null;
        }
        return data && data[0] ? data[0] : null;
    }

    // Assistente com IA: uma linha por pergunta (docs/assistente_registro.sql). Sem IP.
    async registrarPerguntaAssistente(registro) {
        const { error } = await supabase.rpc('assistente_registrar', { p: registro });
        if (error) {
            console.error(`Erro ao registrar pergunta do assistente: ${error.message}`);
            return false;
        }
        return true;
    }

    async votarAssistente(id, ajudou) {
        const { error } = await supabase.rpc('assistente_votar', { p_id: id, p_ajudou: ajudou });
        if (error) {
            console.error(`Erro ao registrar o voto do assistente: ${error.message}`);
            return false;
        }
        return true;
    }

    // Neurons da Cloudflare gastos hoje (dia UTC), para o servidor retomar a conta depois de reiniciar
    async neuronsHojeAssistente() {
        const { data, error } = await supabase.rpc('assistente_neurons_hoje');
        if (error) {
            console.error(`Erro ao ler o gasto de neurons do dia: ${error.message}`);
            return null;
        }
        return Number(data) || 0;
    }

    async getAuthenticationQuiz(token) {
        const { data, error } = await supabase
            .from("authenticator")
            .select('token')
            .eq('name', 'View Sessions Quiz')
            .eq('token', token)

        if (error) {
            console.error(`Erro ao buscar autenticação para visualizar dados de sessão do Quiz": ${error.message}`);
            return null;
        }
        return data;
    }

    async getSessionBySessionID(sessionID) {
        const { data: session, error } = await supabase
            .from("quiz_sessions")
            .select("question_set_id, expires_at, categoria")
            .eq("session_id", sessionID)
            .maybeSingle();

        if (error) {
            console.error(`Erro ao buscar sessões do Quiz de um sessionID específico": ${error.message}`);
            return null;
        }
        return session;
    }

    async getAndDeleteOldSessionsQuiz() {
        const { data, error } = await supabase.rpc('get_and_delete_old_quiz_sessions');

        if (error) {
            console.error(`Erro ao buscar todas sessões do Quiz": ${error.message}`);
            return null;
        }
        return data;
    }

    async deleteSessionQuiz(sessionID) {
        const { data, error } = await supabase
            .from("quiz_sessions")
            .delete()
            .eq("session_id", sessionID);

        if (error) {
            console.error(`Erro ao deletar sessão do Quiz": ${error.message}`);
            return null;
        }
        return data;
    }

    async insertSessionQuiz(sessionID, questionSetID, expiresAt, category) {
        const { error: insertError } = await supabase
            .from("quiz_sessions")
            .insert([{ session_id: sessionID, question_set_id: questionSetID, expires_at: expiresAt, categoria: category }]);

        if (insertError) {
            console.error(`Erro ao inserir sessão do Quiz": ${insertError.message}`);
            return null;
        }
    }

    async insertRankingQuiz(name, score, correctCount, category) {
        const { error: insertError } = await supabase
            .from("quiz_ranking")
            .insert([
                {
                    name: name,
                    score: score,
                    correct_count: correctCount,
                    categoria: category
                }
            ]);

        if (insertError) {
            console.error(`Erro ao inserir sessão do Quiz": ${insertError.message}`);
            return null;
        }
    }

    async getQuizRanking() {
        const { data, error } = await supabase.rpc("get_and_reset_quiz_ranking");

        if (error) {
            console.error(`Erro ao buscar ranking do Quiz: ${error.message}`);
            return null;
        }
        return data;
    }

    // Ranking do dia e do mês de cada quiz (função em docs/quiz_categorias.sql)
    async getQuizRankingByCategory() {
        const { data, error } = await supabase.rpc("quiz_ranking_por_categoria");

        if (error) {
            console.error(`Erro ao buscar ranking do Quiz por categoria: ${error.message}`);
            return null;
        }
        return data;
    }

    async getAuthentication(name, token) {
        const { data, error } = await supabase
            .from("authenticator")
            .select('token')
            .eq('name', name)
            .eq('token', token)

        if (error) {
            console.error(`Erro ao buscar autenticação (${name}): ${error.message}`);
            return null;
        }
        return data;
    }

    async voteFaq(faqId, helpful) {
        const { error } = await supabase.rpc('vote_faq', { p_faq_id: faqId, p_helpful: helpful });

        if (error) {
            console.error(`Erro ao registrar voto do FAQ: ${error.message}`);
            return false;
        }
        return true;
    }

    async getFaqFeedback() {
        const { data, error } = await supabase.rpc('get_faq_feedback');

        if (error) {
            console.error(`Erro ao buscar votos do FAQ: ${error.message}`);
            return null;
        }
        return data;
    }
}

module.exports = new Queries();