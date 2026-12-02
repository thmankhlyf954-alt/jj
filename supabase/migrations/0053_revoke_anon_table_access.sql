-- 0053: defense in depth — the anonymous role gets no table or view privileges at all.
-- Row-level security already returns nothing to anon (pgTAP 017 checks it), but Supabase's
-- default grants left SELECT/INSERT/UPDATE/DELETE on tables and views. Signing in and signing
-- up use the auth API, not these tables, so nothing in the app needs them.
do $$
declare r record;
begin
  for r in
    select c.relname, c.relkind from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r','p','v','m','f')
  loop
    execute format('revoke all on table public.%I from anon', r.relname);
  end loop;
  for r in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'S'
  loop
    execute format('revoke all on sequence public.%I from anon', r.relname);
  end loop;
end $$;
revoke all on all tables in schema public from public;

-- Tables and sequences created by later migrations start without anon privileges too.
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;
