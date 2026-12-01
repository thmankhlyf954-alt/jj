-- 0049: remove TRUNCATE from the Data API roles on every public table.
-- Row level security does not gate TRUNCATE, and the Data API never issues it, so the
-- privilege only matters to a direct database session or a mistaken SECURITY INVOKER
-- routine running as anon/authenticated. Ledger, invoice and stock tables are append-only
-- by design, so no client role has a legitimate reason to empty them.
-- service_role and the table owner keep their privileges for administrative maintenance.
begin;

revoke truncate on all tables in schema public from anon, authenticated;

-- Tables created by later migrations must not regain the privilege through defaults.
alter default privileges in schema public revoke truncate on tables from anon, authenticated;

commit;
