-- Assistente com IA do site: contadores (só totais, sem a pergunta e sem IP).
-- Precisa da tabela e das funções de docs/contadores.sql (já rodado).
-- Rodar no editor SQL: primeiro no projeto de desenvolvimento, depois no de produção,
-- antes de publicar o backend com a rota /api/assistente.
-- Pode rodar mais de uma vez: não duplica nem zera nada.

insert into public.contadores (nome)
values ('assistente_perguntas'),      -- todas as perguntas respondidas
       ('assistente_fixa'),           -- respondidas com texto fixo (emergência, dose, prazo, compra, AndroidAPS, política; e, desde 09/12/2026, "onde aparece esse erro?")
       ('assistente_ia_cloudflare'),  -- respondidas pelo Gemma 4 (Cloudflare)
       ('assistente_ia_groq'),        -- respondidas pelo gpt-oss-120b (Groq)
       ('assistente_guiado'),         -- sem IA: cotas acabaram ou modelos falharam; mostrou só os links
       ('assistente_ajudou_sim'),     -- "Isso ajudou?" Sim
       ('assistente_ajudou_nao')      -- "Isso ajudou?" Não
on conflict (nome) do nothing;

-- Conferência: deve mostrar as 7 linhas do assistente.
select nome, total, hoje, mes from public.contadores where nome like 'assistente_%' order by nome;
