-- Assistente com IA do site: registro de cada pergunta e consultas prontas de uso e de cota.
-- Rodar no editor SQL: primeiro no projeto de desenvolvimento, depois no de produção,
-- antes de publicar o backend que grava o registro (assistente/registro.js).
-- Pode rodar mais de uma vez: não duplica nem apaga as perguntas guardadas (só recria as funções, as consultas e as descrições).
--
-- Privacidade: sem IP e sem nada que ligue uma pergunta a quem perguntou. As perguntas da mesma conversa ficam
-- ligadas por um número aleatório criado pelo site a cada conversa (só na memória da página: duas visitas da
-- mesma pessoa não se ligam). O backend tira e-mails, links e
-- números longos antes de mandar; perguntas de emergência e dose chegam sem o texto. Cada linha é apagada
-- depois de 90 dias. Ninguém lê a tabela pela API: só o backend grava (pelas funções) e só o painel do
-- Supabase consulta.
--
-- Espaço: cerca de 2 a 3 KB por pergunta, já com a resposta (até 4.000 caracteres). 100 perguntas por dia durante
-- 90 dias dá uns 25 MB (o plano grátis tem 500 MB por projeto). Conta em "Database Size", não em "Storage".
--
-- 09/12/2026: a tabela ganhou a coluna "resposta" (o texto que a pessoa viu). Basta rodar o arquivo inteiro de novo:
-- a coluna é criada sem mexer nas perguntas que já estão guardadas.
-- 09/12/2026: quando o assistente devolve uma pergunta (falta saber o aparelho, o app ou onde o erro aparece),
-- a linha fica com categoria = 'pedir_contexto'. Aparece na coluna pediu_contexto de assistente_uso_por_dia.
-- 09/12/2026: "Ver uma resposta geral" (a IA responde sem o site, com aviso) vira uma linha nova com a mesma
-- pergunta e categoria = 'conhecimento_geral' (ou 'geral_sem_resposta', quando não houve resposta geral).
-- Contam em respostas_gerais de assistente_uso_por_dia, aparecem em assistente_para_melhorar (o site não tem
-- o assunto) e ficam fora de assistente_duvidas_frequentes, para a mesma pergunta não contar duas vezes.
-- 10/12/2026: coluna "conversa" (número aleatório da conversa, criado pelo site) e a consulta pronta
-- assistente_conversas: a conversa inteira numa linha, na ordem (pessoa, assistente, pessoa…). As perguntas de
-- antes desta data ficam sem conversa e não aparecem nela. Basta rodar o arquivo inteiro de novo.
-- 10/12/2026: as consultas prontas com lista começam pela coluna "ordem" (1 = a primeira da lista). O Table Editor
-- do Supabase ignora o "order by" da consulta e organiza pela primeira coluna, do menor para o maior; com a
-- "ordem" na frente, a lista já abre do jeito certo (as mais recentes ou as mais repetidas em cima).
-- "inicio" e "quando" viraram data e hora de verdade (antes eram texto, e ordenar por elas errava na virada do mês).

create table if not exists public.assistente_perguntas (
    id                uuid primary key,
    conversa          uuid,                           -- número aleatório da conversa (o mesmo em todas as perguntas dela)
    criada_em         timestamptz not null default now(),
    pergunta          text,                           -- já limpa; vazia em emergência e dose
    resposta          text,                           -- o texto que a pessoa viu, já limpo; vazio em emergência e dose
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

-- Para quem já tinha a tabela antes de 09/12/2026
alter table public.assistente_perguntas add column if not exists resposta text;
-- Para quem já tinha a tabela antes de 10/12/2026
alter table public.assistente_perguntas add column if not exists conversa uuid;

create index if not exists assistente_perguntas_criada_em on public.assistente_perguntas (criada_em);
create index if not exists assistente_perguntas_conversa on public.assistente_perguntas (conversa, criada_em);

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
        id, conversa, pergunta, resposta, com_contexto, origem, categoria, modelo, paginas, tentativas, ms,
        tokens_entrada, tokens_saida, cf_neurons, groq_tokens, groq_pedidos, groq_restante_dia, groq_limite_dia
    ) values (
        (p->>'id')::uuid,
        case when p->>'conversa' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             then (p->>'conversa')::uuid end,
        left(p->>'pergunta', 300),
        left(p->>'resposta', 4000),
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
-- O Table Editor organiza pela primeira coluna, do menor para o maior, e não respeita o "order by" da consulta.
-- Por isso as listas começam pela coluna "ordem" (1 = a que deve ficar em cima).
-- Ficam fechadas para a API (security_invoker + revoke): só o painel do Supabase vê.
-- São apagadas e criadas de novo a cada vez que este arquivo roda (não guardam dados; os dados ficam na tabela).
-- A descrição de cada coluna está no fim do arquivo (comment on): no Table Editor, aparece ao passar o
-- mouse no nome da coluna ou em "Definition"/"Edit column".

drop view if exists public.assistente_cota_hoje;
drop view if exists public.assistente_uso_por_dia;
drop view if exists public.assistente_duvidas_frequentes;
drop view if exists public.assistente_paginas_mais_usadas;
drop view if exists public.assistente_para_melhorar;
drop view if exists public.assistente_conversas;

-- 1) Cota de hoje, em porcentagem do que ainda resta.
--    Cloudflare: 10.000 neurons por dia (o backend para em 9.000 e passa para o Groq).
--    Groq: o que resta de pedidos vem do próprio Groq; os tokens (cerca de 200 mil por dia) são somados aqui.
create view public.assistente_cota_hoje with (security_invoker = true) as
with
    dia_utc as (select date_trunc('day', now() at time zone 'UTC') at time zone 'UTC' as inicio),
    dia_br  as (select date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo' as inicio),
    gasto as (
        select coalesce(sum(cf_neurons), 0) as neurons,
               coalesce(sum(groq_tokens), 0) as tokens
        from public.assistente_perguntas, dia_utc
        where criada_em >= dia_utc.inicio
    ),
    hoje as (
        select count(*)                                as perguntas,
               count(*) filter (where origem = 'ia')     as ia,
               count(*) filter (where origem = 'fixa')   as fixas,
               count(*) filter (where origem = 'guiado') as so_links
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
    hoje.perguntas                                                         as perguntas_hoje,
    hoje.ia                                                                as respostas_ia_hoje,
    hoje.fixas                                                             as respostas_fixas_hoje,
    hoje.so_links                                                          as so_links_hoje,
    greatest(0, round(100 - gasto.neurons / 100, 1))                       as cloudflare_resta_pct,
    round(gasto.neurons)                                                   as cloudflare_neurons_gastos,
    greatest(0, round(100 - gasto.tokens * 100.0 / 200000, 1))             as groq_tokens_resta_pct,
    gasto.tokens                                                           as groq_tokens_gastos,
    round(u.groq_restante_dia * 100.0 / nullif(u.groq_limite_dia, 0), 1)   as groq_pedidos_resta_pct,
    u.groq_restante_dia                                                    as groq_pedidos_restantes,
    to_char(u.criada_em at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI') as groq_informado_em,
    'Cotas da Cloudflare e dos tokens do Groq recomeçam às 21h (Brasília)'  as observacao
from gasto, hoje
left join ultimo_groq u on true;

-- 2) Uso por dia (horário de Brasília)
create view public.assistente_uso_por_dia with (security_invoker = true) as
select
    row_number() over (order by min(criada_em) desc)                    as ordem,
    (criada_em at time zone 'America/Sao_Paulo')::date                  as dia,
    count(*)                                                            as perguntas,
    count(*) filter (where origem = 'ia' and modelo = 'gemma')          as ia_gemma,
    count(*) filter (where origem = 'ia' and modelo = 'groq')           as ia_groq,
    count(*) filter (where origem = 'fixa')                             as respostas_fixas,
    count(*) filter (where origem = 'guiado')                           as so_links,
    count(*) filter (where categoria = 'pedir_contexto')                as pediu_contexto,
    count(*) filter (where categoria = 'conhecimento_geral')            as respostas_gerais,
    count(*) filter (where ajudou)                                      as ajudou_sim,
    count(*) filter (where ajudou = false)                              as ajudou_nao,
    round(sum(cf_neurons))                                              as cloudflare_neurons,
    sum(groq_tokens)                                                    as groq_tokens,
    round(avg(ms) / 1000.0, 1)                                          as segundos_em_media
from public.assistente_perguntas
group by 2
order by 2 desc;

-- 3) Perguntas que se repetem (últimos 30 dias). Agrupa pelo texto sem maiúsculas e sem pontuação.
create view public.assistente_duvidas_frequentes with (security_invoker = true) as
select
    row_number() over (order by count(*) desc, max(criada_em) desc)     as ordem,
    regexp_replace(lower(pergunta), '[^[:alnum:][:space:]]', '', 'g')  as pergunta,
    count(*)                                                            as vezes,
    count(*) filter (where origem = 'guiado')                           as so_links,
    count(*) filter (where ajudou = false)                              as ajudou_nao,
    to_char(max(criada_em) at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI') as ultima_vez
from public.assistente_perguntas
where pergunta is not null and criada_em > now() - interval '30 days'
  and categoria is distinct from 'conhecimento_geral'
  and categoria is distinct from 'geral_sem_resposta'
group by 2
order by vezes desc, max(criada_em) desc;

-- 4) Páginas do site mais usadas nas respostas (últimos 30 dias): mostra os assuntos mais procurados
create view public.assistente_paginas_mais_usadas with (security_invoker = true) as
select
    row_number() over (order by count(*) desc, pagina)  as ordem,
    pagina,
    count(*)                                  as vezes,
    count(*) filter (where ajudou = false)    as ajudou_nao
from public.assistente_perguntas, unnest(paginas) as pagina
where criada_em > now() - interval '30 days'
group by 2
order by vezes desc, pagina;

-- 5) O que precisa de atenção (últimos 30 dias): só links (sem IA), sem página do site ou com "não ajudou".
--    É daqui que saem as perguntas novas do FAQ.
create view public.assistente_para_melhorar with (security_invoker = true) as
select
    row_number() over (order by criada_em desc)                          as ordem,
    (criada_em at time zone 'America/Sao_Paulo')::timestamp(0)           as quando,
    pergunta,
    case
        when categoria = 'conhecimento_geral' and ajudou = false then 'resposta geral (o site não tem); não ajudou'
        when categoria = 'conhecimento_geral' then 'resposta geral (o site não tem)'
        when categoria = 'geral_sem_resposta' then 'pediu resposta geral, mas não houve'
        when ajudou = false then 'não ajudou'
        when origem = 'guiado' then 'só links (a IA não respondeu)'
        else 'a IA não citou nenhuma página'
    end                                       as motivo,
    resposta,
    origem,
    modelo,
    paginas,
    conversa
from public.assistente_perguntas
where criada_em > now() - interval '30 days'
  and pergunta is not null
  and categoria is distinct from 'pedir_contexto'
  and (ajudou = false or origem = 'guiado' or (origem = 'ia' and cardinality(paginas) = 0) or categoria = 'geral_sem_resposta')
order by criada_em desc;

-- 6) Cada conversa numa linha só: a linha do tempo inteira (pessoa, assistente, pessoa…), da mais nova para a
--    mais antiga. Para achar a conversa de uma pergunta: copie o "conversa" da linha da tabela (ou de
--    assistente_para_melhorar) e filtre aqui por ele.
create view public.assistente_conversas with (security_invoker = true) as
select
    row_number() over (order by min(criada_em) desc)                            as ordem,
    conversa,
    (min(criada_em) at time zone 'America/Sao_Paulo')::timestamp(0)             as inicio,
    count(*)                                                                    as mensagens,
    string_agg(
        to_char(criada_em at time zone 'America/Sao_Paulo', 'HH24:MI') || ' Pessoa: '
            || coalesce(pergunta, '(texto não guardado)') || E'\n'
        || '      TnD (' || concat_ws(', ',
                case origem when 'ia' then coalesce(modelo, 'IA') when 'fixa' then 'texto pronto' else 'só links' end,
                case categoria
                    when 'pedir_contexto' then 'pergunta de volta'
                    when 'conhecimento_geral' then 'resposta geral'
                    when 'geral_sem_resposta' then 'sem resposta geral'
                    else categoria
                end,
                case when ajudou then 'ajudou' when ajudou = false then 'NÃO ajudou' end,
                case when tentativas like '%;%' then 'caminho: ' || tentativas end
           ) || '): '
            || coalesce(resposta, '(não guardada)'),
        E'\n\n' order by criada_em
    )                                                                           as linha_do_tempo,
    string_agg(distinct modelo, ', ')                                           as modelos,
    count(*) filter (where categoria = 'pedir_contexto')                        as perguntas_de_volta,
    count(*) filter (where ajudou = false)                                      as ajudou_nao
from public.assistente_perguntas
where conversa is not null
group by conversa
order by min(criada_em) desc;

revoke all on public.assistente_cota_hoje           from anon, authenticated;
revoke all on public.assistente_uso_por_dia         from anon, authenticated;
revoke all on public.assistente_duvidas_frequentes  from anon, authenticated;
revoke all on public.assistente_paginas_mais_usadas from anon, authenticated;
revoke all on public.assistente_para_melhorar       from anon, authenticated;
revoke all on public.assistente_conversas           from anon, authenticated;


-- ===================== O que significa cada coluna =====================

comment on table public.assistente_perguntas is 'Uma linha por pergunta feita ao assistente do site. Sem IP. Apagada depois de 90 dias.';
comment on column public.assistente_perguntas.id is 'Número aleatório da pergunta. O site recebe esse número só para mandar o voto "Isso ajudou?".';
comment on column public.assistente_perguntas.conversa is 'Número aleatório da conversa: é o mesmo em todas as perguntas de uma conversa. Criado pelo site a cada conversa, só na memória da página (não liga visitas diferentes). Vazio nas perguntas de antes de 10/12/2026. A conversa inteira fica em assistente_conversas.';
comment on column public.assistente_perguntas.criada_em is 'Quando a pergunta foi feita (o painel mostra em UTC: 3 horas a mais que Brasília).';
comment on column public.assistente_perguntas.pergunta is 'A pergunta, sem e-mails, links e números longos. Vazia (NULL) nas respostas fixas de emergência e de dose: o texto não é guardado.';
comment on column public.assistente_perguntas.resposta is 'O texto que a pessoa viu, sem e-mails, números longos e links de fora do site (até 4.000 caracteres). Vazio (NULL) em emergência e dose, e nas perguntas de antes de 09/12/2026.';
comment on column public.assistente_perguntas.com_contexto is 'TRUE: a pessoa já tinha feito outra pergunta na mesma conversa. Para ver a conversa toda, use a coluna conversa e a consulta assistente_conversas.';
comment on column public.assistente_perguntas.origem is 'Quem respondeu: ia (Gemma ou Groq), fixa (texto pronto para assuntos proibidos ou sensíveis) ou guiado (as IAs falharam ou as cotas acabaram; mostrou só links do site).';
comment on column public.assistente_perguntas.categoria is 'Nas respostas fixas: emergencia, dose, prazo_do_sensor, compra_sus_plano, seguranca_androidaps ou politica. pedir_contexto: o assistente devolveu uma pergunta (falta o aparelho, o app ou onde o erro aparece); pode ser fixa (código de erro sem dizer onde) ou da IA. conhecimento_geral: resposta geral da IA, sem o site (a pessoa tocou em "Ver uma resposta geral"). geral_sem_resposta: pediu resposta geral, mas o assunto fica de fora (bomba, insulina, alarmes, AndroidAPS, tratamento) ou a IA não soube.';
comment on column public.assistente_perguntas.modelo is 'Só quando origem = ia: gemma (Cloudflare, 1ª opção) ou groq (gpt-oss-120b, 2ª opção).';
comment on column public.assistente_perguntas.paginas is 'Páginas do site que viraram botão na resposta.';
comment on column public.assistente_perguntas.tentativas is 'Caminho até a resposta, ex.: "gemma: cota do dia; groq: ok". Vazio nas respostas fixas.';
comment on column public.assistente_perguntas.ms is 'Tempo para responder, em milissegundos (1000 = 1 segundo).';
comment on column public.assistente_perguntas.tokens_entrada is 'Tokens enviados às IAs (pergunta + trechos do site + instruções), somando as tentativas.';
comment on column public.assistente_perguntas.tokens_saida is 'Tokens da resposta das IAs, somando as tentativas.';
comment on column public.assistente_perguntas.cf_neurons is 'Neurons da Cloudflare gastos nesta pergunta (a cota grátis é de 10.000 por dia).';
comment on column public.assistente_perguntas.groq_tokens is 'Tokens do Groq gastos nesta pergunta (cerca de 200 mil por dia no plano grátis).';
comment on column public.assistente_perguntas.groq_pedidos is 'Quantas vezes o Groq foi chamado nesta pergunta (0 ou 1).';
comment on column public.assistente_perguntas.groq_restante_dia is 'Pedidos do dia que o Groq disse que ainda restavam, logo depois desta pergunta.';
comment on column public.assistente_perguntas.groq_limite_dia is 'Limite de pedidos por dia do Groq, como ele informou (1.000 no plano grátis).';
comment on column public.assistente_perguntas.ajudou is '"Isso ajudou?": TRUE sim, FALSE não, vazio (NULL) se a pessoa não votou.';

comment on view public.assistente_cota_hoje is 'Quanto resta hoje das cotas grátis das IAs, em porcentagem, e quantas perguntas houve hoje.';
comment on column public.assistente_cota_hoje.perguntas_hoje is 'Perguntas feitas hoje (dia de Brasília).';
comment on column public.assistente_cota_hoje.respostas_ia_hoje is 'Respondidas hoje pela IA (Gemma ou Groq).';
comment on column public.assistente_cota_hoje.respostas_fixas_hoje is 'Respondidas hoje com texto pronto (emergência, dose, prazo do sensor, compra/SUS, AndroidAPS, política, ou a pergunta de onde aparece um código de erro). Não gastam cota.';
comment on column public.assistente_cota_hoje.so_links_hoje is 'Hoje, quantas vezes as duas IAs falharam ou estavam sem cota e o assistente mostrou só links do site. Se subir, a cota está acabando.';
comment on column public.assistente_cota_hoje.cloudflare_resta_pct is 'Quanto resta da cota da Cloudflare (Gemma) hoje, em %. O backend passa para o Groq quando chega a 10%.';
comment on column public.assistente_cota_hoje.cloudflare_neurons_gastos is 'Neurons da Cloudflare gastos hoje pelo site, de 10.000. O número exato da conta fica no painel da Cloudflare.';
comment on column public.assistente_cota_hoje.groq_tokens_resta_pct is 'Quanto resta dos cerca de 200 mil tokens por dia do Groq, em % (conta aproximada, feita aqui).';
comment on column public.assistente_cota_hoje.groq_tokens_gastos is 'Tokens do Groq gastos hoje pelo site.';
comment on column public.assistente_cota_hoje.groq_pedidos_resta_pct is 'Quanto resta dos pedidos por dia do Groq, em %, como o próprio Groq informou na última chamada. Vazio até o Groq ser usado.';
comment on column public.assistente_cota_hoje.groq_pedidos_restantes is 'Pedidos do dia que restavam no Groq na última chamada.';
comment on column public.assistente_cota_hoje.groq_informado_em is 'Quando o Groq informou os pedidos restantes (horário de Brasília). Se for antigo, o número pode estar desatualizado.';
comment on column public.assistente_cota_hoje.observacao is 'Lembrete de quando as cotas recomeçam.';

comment on view public.assistente_uso_por_dia is 'Uso do assistente dia a dia (horário de Brasília), dos últimos 90 dias.';
comment on column public.assistente_uso_por_dia.ia_gemma is 'Respondidas pelo Gemma (Cloudflare).';
comment on column public.assistente_uso_por_dia.ia_groq is 'Respondidas pelo gpt-oss-120b (Groq).';
comment on column public.assistente_uso_por_dia.respostas_fixas is 'Respondidas com texto pronto (assuntos proibidos ou sensíveis, ou a pergunta de onde aparece um código de erro).';
comment on column public.assistente_uso_por_dia.pediu_contexto is 'Vezes em que o assistente devolveu uma pergunta (falta o aparelho, o app ou onde o erro aparece). Também contam em respostas_fixas (sem IA) ou nas da IA.';
comment on column public.assistente_uso_por_dia.respostas_gerais is 'Respostas gerais da IA, sem o site (botão "Ver uma resposta geral"). Também contam em ia_gemma ou ia_groq.';
comment on column public.assistente_uso_por_dia.so_links is 'As IAs falharam ou estavam sem cota: mostrou só links do site.';
comment on column public.assistente_uso_por_dia.ajudou_sim is 'Votos "Isso ajudou?" Sim.';
comment on column public.assistente_uso_por_dia.ajudou_nao is 'Votos "Isso ajudou?" Não.';
comment on column public.assistente_uso_por_dia.cloudflare_neurons is 'Neurons gastos no dia de Brasília (a cota da Cloudflare vira às 21h, então não bate exatamente com ela).';
comment on column public.assistente_uso_por_dia.groq_tokens is 'Tokens do Groq gastos no dia.';
comment on column public.assistente_uso_por_dia.segundos_em_media is 'Tempo médio de resposta, em segundos.';

comment on view public.assistente_duvidas_frequentes is 'Perguntas iguais (sem contar maiúsculas e pontuação) nos últimos 30 dias, das mais repetidas para as menos.';
comment on column public.assistente_duvidas_frequentes.vezes is 'Quantas vezes a pergunta foi feita.';
comment on column public.assistente_duvidas_frequentes.so_links is 'Quantas dessas vezes a IA não respondeu (só links).';
comment on column public.assistente_duvidas_frequentes.ajudou_nao is 'Quantas dessas vezes a pessoa votou "não ajudou".';
comment on column public.assistente_duvidas_frequentes.ultima_vez is 'Última vez que foi perguntada (horário de Brasília).';

comment on view public.assistente_paginas_mais_usadas is 'Páginas do site que mais viraram botão nas respostas nos últimos 30 dias: os assuntos mais procurados.';
comment on column public.assistente_paginas_mais_usadas.vezes is 'Em quantas respostas a página apareceu.';
comment on column public.assistente_paginas_mais_usadas.ajudou_nao is 'Quantas dessas respostas tiveram voto "não ajudou": a página pode estar incompleta.';

comment on view public.assistente_para_melhorar is 'Perguntas dos últimos 30 dias que pedem atenção: viram pergunta nova no FAQ ou melhoria numa que já existe.';
comment on column public.assistente_para_melhorar.quando is 'Quando foi perguntada (horário de Brasília).';
comment on column public.assistente_para_melhorar.resposta is 'O que o assistente respondeu (vazio nas perguntas de antes de 09/12/2026).';
comment on column public.assistente_para_melhorar.motivo is 'não ajudou (voto), só links (a IA não respondeu) ou a IA não citou nenhuma página (o site talvez não tenha a resposta).';

comment on view public.assistente_conversas is 'Cada conversa com o assistente numa linha só, da mais nova para a mais antiga (só as de 10/12/2026 em diante).';
comment on column public.assistente_conversas.conversa is 'Número aleatório da conversa (o mesmo da coluna conversa da tabela assistente_perguntas).';
comment on column public.assistente_conversas.inicio is 'Quando a conversa começou (horário de Brasília).';
comment on column public.assistente_conversas.mensagens is 'Quantas perguntas a pessoa fez nesta conversa (cada toque em "Ver uma resposta geral" conta como uma).';
comment on column public.assistente_conversas.linha_do_tempo is 'A conversa inteira, na ordem: hora, o que a pessoa escreveu e o que o assistente respondeu. Entre parênteses: quem respondeu (gemma, groq, texto pronto ou só links), se foi pergunta de volta ou resposta geral, o voto e, quando a primeira IA falhou, o caminho até a resposta. Clique na célula para ler tudo.';
comment on column public.assistente_conversas.modelos is 'IAs que responderam nesta conversa.';
comment on column public.assistente_conversas.perguntas_de_volta is 'Quantas vezes o assistente devolveu uma pergunta. Mais de uma seguida é sinal de que ele se perdeu.';
comment on column public.assistente_conversas.ajudou_nao is 'Quantas respostas da conversa tiveram voto "não ajudou".';
comment on column public.assistente_para_melhorar.conversa is 'Número da conversa: filtre assistente_conversas por ele para ver a conversa inteira.';

comment on column public.assistente_uso_por_dia.ordem is '1 = o dia mais recente.';
comment on column public.assistente_duvidas_frequentes.ordem is '1 = a pergunta mais repetida.';
comment on column public.assistente_paginas_mais_usadas.ordem is '1 = a página mais usada.';
comment on column public.assistente_para_melhorar.ordem is '1 = a pergunta mais recente.';
comment on column public.assistente_conversas.ordem is '1 = a conversa mais recente.';

-- Conferência: deve mostrar 1 linha (com zeros, se ainda não houve pergunta).
select * from public.assistente_cota_hoje;
