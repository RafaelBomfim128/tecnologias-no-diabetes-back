-- PASSO 1 da limpeza do Supabase: tabela única de contadores, sem IP.
-- Rodar no editor SQL: primeiro no projeto de desenvolvimento, depois no de produção.
-- Em produção, rode logo antes de publicar o backend novo (os acessos entre um e outro não são contados).
-- Pode rodar mais de uma vez: não duplica nem zera nada.

create table if not exists public.contadores (
    nome          text primary key,
    total         bigint  not null default 0,
    hoje          integer not null default 0,
    dia           date    not null default (now() at time zone 'America/Sao_Paulo')::date,
    mes           integer not null default 0,
    mes_ref       date    not null default date_trunc('month', now() at time zone 'America/Sao_Paulo')::date,
    atualizado_em timestamptz not null default now()
);

-- Ninguém lê nem grava a tabela direto: só pelas funções abaixo.
alter table public.contadores enable row level security;

-- Soma 1 no total, no dia e no mês. Dia e mês recomeçam sozinhos na virada (horário de Brasília).
create or replace function public.contador_incrementar(p_nome text)
returns table (valor_total bigint, valor_hoje integer, valor_mes integer)
language plpgsql
security definer
set search_path = public
as $$
declare
    v_dia date := (now() at time zone 'America/Sao_Paulo')::date;
    v_mes date := date_trunc('month', now() at time zone 'America/Sao_Paulo')::date;
begin
    update public.contadores c set
        total         = c.total + 1,
        hoje          = case when c.dia = v_dia then c.hoje + 1 else 1 end,
        dia           = v_dia,
        mes           = case when c.mes_ref = v_mes then c.mes + 1 else 1 end,
        mes_ref       = v_mes,
        atualizado_em = now()
    where c.nome = p_nome;

    if not found then
        raise exception 'contador inexistente: %', p_nome;
    end if;

    return query
        select c.total, c.hoje, c.mes from public.contadores c where c.nome = p_nome;
end;
$$;

-- Lê o contador. Se o dia ou o mês já virou, devolve 0 para eles.
create or replace function public.contador_ler(p_nome text)
returns table (valor_total bigint, valor_hoje integer, valor_mes integer)
language sql
stable
security definer
set search_path = public
as $$
    select c.total,
           case when c.dia = (now() at time zone 'America/Sao_Paulo')::date then c.hoje else 0 end,
           case when c.mes_ref = date_trunc('month', now() at time zone 'America/Sao_Paulo')::date then c.mes else 0 end
    from public.contadores c
    where c.nome = p_nome;
$$;

revoke all on function public.contador_incrementar(text) from public;
revoke all on function public.contador_ler(text) from public;
grant execute on function public.contador_incrementar(text) to anon;
grant execute on function public.contador_ler(text) to anon;

-- Valores atuais vindos das tabelas antigas.
insert into public.contadores (nome, total, hoje, dia, mes, mes_ref)
select 'acessos_site',
       coalesce((select views from public.view_counter where name = 'Total'), 0),
       coalesce((select views from public.view_counter where name = 'Diária'), 0),
       coalesce((select (last_reset at time zone 'America/Sao_Paulo')::date from public.view_counter where name = 'Diária'),
                (now() at time zone 'America/Sao_Paulo')::date),
       coalesce((select views from public.view_counter where name = 'Mensal'), 0),
       coalesce((select date_trunc('month', last_reset at time zone 'America/Sao_Paulo')::date from public.view_counter where name = 'Mensal'),
                date_trunc('month', now() at time zone 'America/Sao_Paulo')::date)
on conflict (nome) do nothing;

-- Testador e visualizador: só o total existia; dia e mês começam a contar agora.
insert into public.contadores (nome, total)
values ('testador_nightscout',     coalesce((select count from public.nightscout_tester_uses_general limit 1), 0)),
       ('visualizador_nightscout', coalesce((select count from public.nightscout_viewer_uses_general limit 1), 0))
on conflict (nome) do nothing;

-- Quiz: o backend novo deixa de gravar IP. A coluna fica opcional até ser apagada no passo 3.
alter table public.quiz_sessions alter column ip_address drop not null;
alter table public.quiz_ranking  alter column ip_address drop not null;

-- Limpeza das sessões do quiz sem depender do IP: apaga só as vencidas.
create or replace function public.get_and_delete_old_quiz_sessions()
returns setof public.quiz_sessions
language plpgsql
as $$
begin
    delete from public.quiz_sessions where expires_at <= now();
    return query select * from public.quiz_sessions;
end;
$$;

-- Conferência: deve mostrar as 3 linhas com os totais atuais.
select nome, total, hoje, dia, mes, mes_ref from public.contadores order by nome;
