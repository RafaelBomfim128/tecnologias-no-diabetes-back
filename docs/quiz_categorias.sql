-- Quiz com dois quizzes (Diabetes e Tecnologias no diabetes) e um ranking para cada um.
-- Rodar no editor SQL do Supabase: primeiro no projeto de desenvolvimento, depois no de produção.
-- Rode ANTES de publicar o backend novo (ele grava a coluna "categoria").
-- Pode rodar mais de uma vez: não duplica nem apaga nada.
-- As jogadas que já existem ficam no quiz "diabetes", o único que havia até agora.

alter table public.quiz_sessions add column if not exists categoria text not null default 'diabetes';
alter table public.quiz_ranking  add column if not exists categoria text not null default 'diabetes';

do $$
begin
    if not exists (select 1 from pg_constraint where conname = 'quiz_sessions_categoria_ck') then
        alter table public.quiz_sessions add constraint quiz_sessions_categoria_ck check (categoria in ('diabetes', 'tecnologias'));
    end if;
    if not exists (select 1 from pg_constraint where conname = 'quiz_ranking_categoria_ck') then
        alter table public.quiz_ranking add constraint quiz_ranking_categoria_ck check (categoria in ('diabetes', 'tecnologias'));
    end if;
end $$;

-- Ranking de hoje e do mês (horário de Brasília): as 10 maiores pontuações de cada quiz.
-- Só lê; a função antiga get_and_reset_quiz_ranking continua servindo o site antigo.
create or replace function public.quiz_ranking_por_categoria()
returns table (categoria text, ranking_type text, name text, score double precision, correct_count integer, created_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
    with base as (
        select r.categoria,
               r.name,
               round(r.score::numeric, 2)::double precision as score,
               r.correct_count::integer as correct_count,
               r.created_at::timestamptz as created_at,
               (r.created_at::timestamptz at time zone 'America/Sao_Paulo') as local_at
        from public.quiz_ranking r
        where r.created_at::timestamptz >= (date_trunc('month', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo')
    ),
    hoje as (
        select b.*, row_number() over (partition by b.categoria order by b.score desc, b.created_at desc) as pos
        from base b
        where b.local_at >= date_trunc('day', now() at time zone 'America/Sao_Paulo')
    ),
    mes as (
        select b.*, row_number() over (partition by b.categoria order by b.score desc, b.created_at desc) as pos
        from base b
    )
    select h.categoria, 'daily'::text, h.name, h.score, h.correct_count, h.created_at from hoje h where h.pos <= 10
    union all
    select m.categoria, 'monthly'::text, m.name, m.score, m.correct_count, m.created_at from mes m where m.pos <= 10;
$$;

revoke all on function public.quiz_ranking_por_categoria() from public;
grant execute on function public.quiz_ranking_por_categoria() to anon;

-- Conferência: quantas jogadas de cada quiz, e o ranking que o site vai mostrar.
select categoria, count(*) as jogadas from public.quiz_ranking group by categoria;
select * from public.quiz_ranking_por_categoria();
