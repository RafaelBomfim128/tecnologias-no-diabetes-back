-- "Isso ajudou?" do FAQ do site (tecnologiasnodiabetes.com.br)
-- Rodar no editor SQL do Supabase: primeiro no projeto de desenvolvimento, depois no de produção.
-- Guarda só a contagem de votos por pergunta. Nenhum IP ou dado pessoal é salvo.

create table if not exists public.faq_feedback (
    faq_id     text primary key check (faq_id ~ '^[A-Za-z0-9-]{8,64}$'),
    yes_count  integer not null default 0,
    no_count   integer not null default 0,
    updated_at timestamptz not null default now()
);

-- Ninguém lê nem grava a tabela direto: só pelas duas funções abaixo.
alter table public.faq_feedback enable row level security;

-- Soma 1 em "sim" ou em "não" para a pergunta.
create or replace function public.vote_faq(p_faq_id text, p_helpful boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
    if p_faq_id is null or p_faq_id !~ '^[A-Za-z0-9-]{8,64}$' or p_helpful is null then
        raise exception 'voto inválido';
    end if;

    insert into public.faq_feedback (faq_id, yes_count, no_count, updated_at)
    values (p_faq_id, case when p_helpful then 1 else 0 end, case when p_helpful then 0 else 1 end, now())
    on conflict (faq_id) do update set
        yes_count  = public.faq_feedback.yes_count + case when p_helpful then 1 else 0 end,
        no_count   = public.faq_feedback.no_count  + case when p_helpful then 0 else 1 end,
        updated_at = now();
end;
$$;

-- Totais de todas as perguntas (a rota que usa esta função exige o token do authenticator).
create or replace function public.get_faq_feedback()
returns table (faq_id text, yes_count integer, no_count integer, updated_at timestamptz)
language sql
security definer
set search_path = public
as $$
    select faq_id, yes_count, no_count, updated_at
    from public.faq_feedback
    order by faq_id;
$$;

revoke all on function public.vote_faq(text, boolean) from public;
revoke all on function public.get_faq_feedback() from public;
grant execute on function public.vote_faq(text, boolean) to anon;
grant execute on function public.get_faq_feedback() to anon;

-- Token para a publicação do site ler os votos (rota GET /api/faq/feedback).
-- O valor gerado aparece no resultado: copie e cadastre como secret FAQ_FEEDBACK_TOKEN no GitHub.
-- Se a tabela authenticator tiver outras colunas obrigatórias, preencha como na linha "View Sessions Quiz".
insert into public.authenticator (name, token)
values ('FAQ Feedback', replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''))
returning token;
