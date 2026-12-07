-- Assistente com IA do site: registro de cada pergunta e consultas prontas de uso e de cota.
-- Rodar no editor SQL: primeiro no projeto de desenvolvimento, depois no de produção,
-- antes de publicar o backend que grava o registro (assistente/registro.js).
-- Pode rodar mais de uma vez: não duplica nem apaga nada (só recria as funções e as consultas).
--
-- Privacidade: sem IP e sem nada que ligue uma pergunta a quem perguntou. O backend tira e-mails, links e
-- números longos antes de mandar; perguntas de emergência e dose chegam sem o texto. Cada linha é apagada
-- depois de 90 dias. Ninguém lê a tabela pela API: só o backend grava (pelas funções) e só o painel do
-- Supabase consulta.
--
-- Espaço: cerca de 1 KB por pergunta. 500 perguntas por dia durante 90 dias dá uns 45 MB (o plano grátis tem 500 MB).

create table if not exists public.assistente_perguntas (
    id                uuid primary key,
    criada_em         timestamptz not null default now(),
    pergunta          text,                           -- já limpa; vazia em emergência e dose
    com_contexto      boolean not null default false, -- havia perguntas anteriores na conversa (elas não são guardadas)
    origem            text not null,                  -- fixa | ia | guiado
    categoria         text,                           -- da resposta fixa: emergencia, dose, prazo_do_sensor...
    modelo            text,                           -- gemma | groq
    paginas           text[] not null default '{}',   -- páginas do site que viraram botão na resposta
    tentativas        text,                           -- caminho: "gemma: cota do dia; groq: ok"
    ms                integer,                        -- tempo da resposta
    tokens_entrada    integer not null default 0,
    tokens_saida      integer not null default 0,
    cf_neurons        numeric(10,2) not null default 0,
    groq_tokens       integer not null default 0,
    groq_pedidos      integer not null default 0,
    groq_restante_dia integer,                        -- pedidos do dia que o Groq disse que ainda restavam
    groq_limite_dia   integer,
    ajudou            boolean                         -- "Isso ajudou?" (vazio: não votou)
);

create index if not exists assistente_perguntas_criada_em on public.assistente_perguntas (criada_em);

alter table public.assistente_perguntas enable row level security;
revoke all on table public.assistente_perguntas from anon, authenticated;

-- Grava uma pergunta (chamada pelo backend) e apaga as que passaram de 90 dias
create or replace function public.assistente_registrar(p jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
    insert into public.assistente_perguntas (
        id, pergunta, com_contexto, origem, categoria, modelo, paginas, tentativas, ms,
        tokens_entrada, tokens_saida, cf_neurons, groq_tokens, groq_pedidos, groq_restante_dia, groq_limite_dia
    ) values (
        (p->>'id')::uuid,
        left(p->>'pergunta', 300),
        coalesce((p->>'com_contexto')::boolean, false),
        left(coalesce(p->>'origem', '?'), 20),
        left(p->>'categoria', 40),
        left(p->>'modelo', 20),
        coalesce(array(
            select left(x, 300)
            from jsonb_array_elements_text(case when jsonb_typeof(p->'paginas') = 'array' then p->'paginas' else '[]'::jsonb end) as x
            limit 5
        ), '{}'),
        left(p->>'tentativas', 300),
        (p->>'ms')::integer,
        coalesce((p->>'tokens_entrada')::integer, 0),
        coalesce((p->>'tokens_saida')::integer, 0),
        coalesce((p->>'cf_neurons')::numeric, 0),
        coalesce((p->>'groq_tokens')::integer, 0),
        coalesce((p->>'groq_pedidos')::integer, 0),
        (p->>'groq_restante_dia')::integer,
        (p->>'groq_limite_dia')::integer
    )
    on conflict (id) do nothing;

    delete from public.assistente_perguntas where criada_em < now() - interval '90 days';
end;
$$;

-- "Isso ajudou?" ligado à pergunta (só no dia em que ela foi feita)
create or replace function public.assistente_votar(p_id uuid, p_ajudou boolean)
returns void
language sql
security definer
set search_path = public
as $$
    update public.assistente_perguntas
    set ajudou = p_ajudou
    where id = p_id and criada_em > now() - interval '1 day';
$$;

-- Neurons da Cloudflare gastos hoje. O dia da Cloudflare é o de Londres (UTC): vira às 21h de Brasília.
create or replace function public.assistente_neurons_hoje()
returns numeric
language sql
stable
security definer
set search_path = public
as $$
    select coalesce(sum(cf_neurons), 0)
    from public.assistente_perguntas
    where criada_em >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
$$;

revoke all on function public.assistente_registrar(jsonb) from public;
revoke all on function public.assistente_votar(uuid, boolean) from public;
revoke all on function public.assistente_neurons_hoje() from public;
grant execute on function public.assistente_registrar(jsonb) to anon;
grant execute on function public.assistente_votar(uuid, boolean) to anon;
grant execute on function public.assistente_neurons_hoje() to anon;


-- ===================== Consultas prontas (Table Editor › aparecem na lista como "view") =====================
-- Ficam fechadas para a API (security_invoker + revoke): só o painel do Supabase vê.

-- 1) Cota de hoje, em porcentagem do que ainda resta.
--    Cloudflare: 10.000 neurons por dia (o backend para em 9.000 e passa para o Groq).
--    Groq: o que resta de pedidos vem do próprio Groq; os tokens (cerca de 200 mil por dia) são somados aqui.
create or replace view public.assistente_cota_hoje with (security_invoker = true) as
with
    dia_utc as (select date_trunc('day', now() at time zone 'UTC') at time zone 'UTC' as inicio),
    dia_br  as (select date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo' as inicio),
    gasto as (
        select coalesce(sum(cf_neurons), 0) as neurons,
               coalesce(sum(groq_tokens), 0) as tokens,
               coalesce(sum(groq_pedidos), 0) as pedidos
        from public.assistente_perguntas, dia_utc
        where criada_em >= dia_utc.inicio
    ),
    hoje as (
        select count(*) as perguntas,
               count(*) filter (where origem = 'guiado') as sem_ia
        from public.assistente_perguntas, dia_br
        where criada_em >= dia_br.inicio
    ),
    ultimo_groq as (
        select groq_restante_dia, groq_limite_dia, criada_em
        from public.assistente_perguntas
        where groq_limite_dia is not null
        order by criada_em desc
        limit 1
    )
select
    hoje.perguntas                                                        as perguntas_hoje,
    hoje.sem_ia                                                           as respondidas_sem_ia_hoje,
    greatest(0, round(100 - gasto.neurons / 100, 1))                      as cloudflare_resta_pct,
    round(gasto.neurons)                                                  as cloudflare_neurons_gastos,
    greatest(0, round(100 - gasto.tokens * 100.0 / 200000, 1))            as groq_tokens_resta_pct,
    gasto.tokens                                                          as groq_tokens_gastos,
    round(u.groq_restante_dia * 100.0 / nullif(u.groq_limite_dia, 0), 1)  as groq_pedidos_resta_pct,
    u.groq_restante_dia                                                   as groq_pedidos_restantes,
    to_char(u.criada_em at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI') as groq_informado_em,
    'Cotas da Cloudflare e dos tokens do Groq recomeçam às 21h (Brasília)' as observacao
from gasto, hoje
left join ultimo_groq u on true;

-- 2) Uso por dia (horário de Brasília)
create or replace view public.assistente_uso_por_dia with (security_invoker = true) as
select
    (criada_em at time zone 'America/Sao_Paulo')::date                  as dia,
    count(*)                                                            as perguntas,
    count(*) filter (where origem = 'ia' and modelo = 'gemma')          as ia_gemma,
    count(*) filter (where origem = 'ia' and modelo = 'groq')           as ia_groq,
    count(*) filter (where origem = 'fixa')                             as resposta_fixa,
    count(*) filter (where origem = 'guiado')                           as sem_ia,
    count(*) filter (where ajudou)                                      as ajudou_sim,
    count(*) filter (where ajudou = false)                              as ajudou_nao,
    round(sum(cf_neurons))                                              as cloudflare_neurons,
    sum(groq_tokens)                                                    as groq_tokens,
    round(avg(ms) / 1000.0, 1)                                          as segundos_em_media
from public.assistente_perguntas
group by 1
order by 1 desc;

-- 3) Perguntas que se repetem (últimos 30 dias). Agrupa pelo texto sem maiúsculas e sem pontuação.
create or replace view public.assistente_duvidas_frequentes with (security_invoker = true) as
select
    regexp_replace(lower(pergunta), '[^[:alnum:][:space:]]', '', 'g')  as pergunta,
    count(*)                                                            as vezes,
    count(*) filter (where origem = 'guiado')                           as sem_ia,
    count(*) filter (where ajudou = false)                              as ajudou_nao,
    to_char(max(criada_em) at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI') as ultima_vez
from public.assistente_perguntas
where pergunta is not null and criada_em > now() - interval '30 days'
group by 1
order by vezes desc, max(criada_em) desc;

-- 4) Páginas do site mais usadas nas respostas (últimos 30 dias): mostra os assuntos mais procurados
create or replace view public.assistente_paginas_mais_usadas with (security_invoker = true) as
select
    pagina,
    count(*)                                  as vezes,
    count(*) filter (where ajudou = false)    as ajudou_nao
from public.assistente_perguntas, unnest(paginas) as pagina
where criada_em > now() - interval '30 days'
group by 1
order by vezes desc;

-- 5) O que precisa de atenção (últimos 30 dias): respondidas sem IA, sem página do site ou com "não ajudou".
--    É daqui que saem as perguntas novas do FAQ.
create or replace view public.assistente_para_melhorar with (security_invoker = true) as
select
    to_char(criada_em at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI') as quando,
    pergunta,
    case
        when ajudou = false then 'não ajudou'
        when origem = 'guiado' then 'sem IA (só links)'
        else 'a IA não citou nenhuma página'
    end                                       as motivo,
    origem,
    modelo,
    paginas
from public.assistente_perguntas
where criada_em > now() - interval '30 days'
  and pergunta is not null
  and (ajudou = false or origem = 'guiado' or (origem = 'ia' and cardinality(paginas) = 0))
order by criada_em desc;

revoke all on public.assistente_cota_hoje           from anon, authenticated;
revoke all on public.assistente_uso_por_dia         from anon, authenticated;
revoke all on public.assistente_duvidas_frequentes  from anon, authenticated;
revoke all on public.assistente_paginas_mais_usadas from anon, authenticated;
revoke all on public.assistente_para_melhorar       from anon, authenticated;

-- Conferência: deve mostrar 1 linha (com zeros, se ainda não houve pergunta).
select * from public.assistente_cota_hoje;
