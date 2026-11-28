-- PASSO 3 da limpeza do Supabase: apagar o que ficou sem uso.
-- Só rode DEPOIS de:
--   1) rodar docs/contadores.sql;
--   2) publicar o backend novo e conferir que os contadores do site estão subindo;
--   3) exportar em CSV as tabelas abaixo (Table Editor › tabela › Export › CSV), se quiser guardar.
-- O que for apagado aqui não volta. Rode primeiro no desenvolvimento.

begin;

-- Funções antigas de contagem (por IP e gerais)
drop function if exists public.increment_ip_count_nightscout_tester(text);
drop function if exists public.increment_ip_count_nightscout_viewer(text);
drop function if exists public.increment_nightscout_tester_uses_general();
drop function if exists public.increment_nightscout_viewer_uses_general();
drop function if exists public.increment_views(text);
drop function if exists public.manual_reset_views(text);
drop function if exists public.get_and_reset_daily_views();
drop function if exists public.get_and_reset_monthly_views();

-- Tabelas antigas de contagem (as duas primeiras guardavam IP)
drop table if exists public.nightscout_tester_uses;
drop table if exists public.nightscout_viewer_uses;
drop table if exists public.nightscout_tester_uses_general;
drop table if exists public.nightscout_viewer_uses_general;
drop table if exists public.view_counter;

-- Quiz sem IP
alter table public.quiz_sessions drop column if exists ip_address;
alter table public.quiz_ranking  drop column if exists ip_address;

-- authenticator: colunas sem uso (estavam vazias nas duas linhas)
alter table public.authenticator drop column if exists username;
alter table public.authenticator drop column if exists password;

commit;

-- Conferência: devem sobrar authenticator, contadores, faq_feedback, quiz_ranking e quiz_sessions.
select table_name from information_schema.tables where table_schema = 'public' order by 1;
