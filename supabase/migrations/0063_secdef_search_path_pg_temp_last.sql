-- 0063: every SECURITY DEFINER function of the public schema gets pg_temp LAST in its search_path.
--
-- When pg_temp is not listed, PostgreSQL searches it FIRST for tables. 44 of 82 such functions had
-- "search_path=public" (or similar) and unqualified table names, so a session able to create
-- temporary tables could stand them in for real ones (shown by pgTAP 027: fake "plans" and
-- "subscriptions" lifted a plan's member limit in add_member). Through the app's API nobody can
-- create temporary tables, but the rule must not depend on that.
--
-- Each function keeps its own schema order; pg_temp is removed wherever it was and put last.
-- Nothing else changes (bodies, owners, grants). pgTAP 027 fails CI for any future function
-- that forgets it.
do $$
declare
  r record;
  v_path text;
  v_parts text[];
begin
  for r in
    select p.oid::regprocedure as fn,
           coalesce((select substr(c, length('search_path=') + 1) from unnest(coalesce(p.proconfig, '{}')) c
                     where c like 'search_path=%' limit 1), 'public') as path
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef
  loop
    select array_agg(btrim(x) order by ord) into v_parts
    from unnest(string_to_array(r.path, ',')) with ordinality as t(x, ord)
    where btrim(x) <> '' and btrim(x) <> 'pg_temp';
    v_path := array_to_string(coalesce(v_parts, array['public']), ', ') || ', pg_temp';
    execute format('alter function %s set search_path = %s', r.fn, v_path);
  end loop;
end $$;
