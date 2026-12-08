-- 0078: tighter table rights, with no change to what the app does.
--
-- * Shop settings can no longer be deleted (the owner could delete org_settings and break
--   every sale until repaired). Changing them stays allowed.
-- * Signed-in users and anon keep a write right (INSERT, UPDATE, DELETE) on a public table only
--   where a row-level policy allows that command; elsewhere RLS already refused every row, and
--   the right itself is now removed too. TRUNCATE, REFERENCES and TRIGGER are removed everywhere
--   (TRUNCATE ignores row-level security). Views are read-only for clients.
-- * trial_period() is used only inside the server; signed-in users no longer call it.
begin;
set local lock_timeout = '5s';

drop policy if exists org_settings_delete on public.org_settings;

revoke execute on function public.trial_period() from authenticated;

do $tighten$
declare
  t record;
  c text;
  n int := 0;
begin
  for t in
    select c.oid, c.relname, c.relkind
    from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm')
  loop
    execute format('revoke truncate, references, trigger on public.%I from anon, authenticated', t.relname);
    foreach c in array array['INSERT', 'UPDATE', 'DELETE'] loop
      if t.relkind <> 'r' and t.relkind <> 'p' or not exists (
        select 1 from pg_policies p
        where p.schemaname = 'public' and p.tablename = t.relname
          and (p.cmd = c or p.cmd = 'ALL')
          and (p.roles && array['authenticated', 'public']::name[])
      ) then
        if has_table_privilege('authenticated', t.oid, c) or has_table_privilege('anon', t.oid, c) then
          execute format('revoke %s on public.%I from anon, authenticated', c, t.relname);
          n := n + 1;
        end if;
      end if;
    end loop;
  end loop;
  raise notice 'removed % unused write rights', n;
end
$tighten$;

commit;
