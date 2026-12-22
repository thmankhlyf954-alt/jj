-- pgTAP: the security contract every future migration must keep (0078). A new table, view or
-- function that breaks a rule here fails CI until it is fixed.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- Tables
select is((select count(*)::int from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p') and not c.relrowsecurity), 0,
  'every public table has row-level security on');
select is(array(select c.relname::text from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m')
    and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('anon', c.oid, 'insert')
      or has_table_privilege('anon', c.oid, 'update') or has_table_privilege('anon', c.oid, 'delete'))
    and c.relname not in ('currencies','plans') order by 1), '{}'::text[],
  'anon reads or writes no shop table');
select is(array(select c.relname::text || ':' || pt from pg_class c, unnest(array['TRUNCATE','REFERENCES','TRIGGER']) pt
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m')
    and (has_table_privilege('authenticated', c.oid, pt) or has_table_privilege('anon', c.oid, pt)) order by 1), '{}'::text[],
  'nobody can TRUNCATE (it skips row-level security), reference or add triggers to a public table');
select is(array(select c.relname::text || ':' || pt from pg_class c, unnest(array['INSERT','UPDATE','DELETE']) pt
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p')
    and has_table_privilege('authenticated', c.oid, pt)
    and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname
                    and (p.cmd = pt or p.cmd = 'ALL') and p.roles && array['authenticated','public']::name[])
  order by 1), '{}'::text[],
  'a signed-in user has a write right only where a policy allows that command');
select is(array(select c.relname::text || ':' || pt from pg_class c, unnest(array['INSERT','UPDATE','DELETE']) pt
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('v','m') and has_table_privilege('authenticated', c.oid, pt) order by 1), '{}'::text[],
  'views are read-only for clients');
select is(array(select c.relname::text from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind = 'v'
    and not coalesce((select option_value = 'true' from pg_options_to_table(c.reloptions) where option_name = 'security_invoker'), false)
  order by 1), '{}'::text[],
  'every view checks row-level security as the signed-in user (security_invoker)');
select is((select count(*)::int from pg_policies where tablename = 'org_settings' and cmd in ('DELETE','ALL')), 0,
  'shop settings cannot be deleted');

-- Functions
select is(array(select p.proname::text from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef
  and (p.proconfig is null or not exists (select 1 from unnest(p.proconfig) x where x like 'search_path=%')) order by 1), '{}'::text[],
  'every SECURITY DEFINER function pins its search_path');
select is(array(select p.proname::text from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef
  and has_function_privilege('anon', p.oid, 'execute') order by 1), '{debt_page}'::text[],
  'anon runs one SECURITY DEFINER function only: the customer debt page, opened by its secret link (0094)');
select is(array(select p.proname::text from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef
  and has_function_privilege('authenticated', p.oid, 'execute')
  and p.prosrc !~* '(auth\.uid\(\)|has_role\(|is_platform_owner\(|member_org_ids\()'
  and p.proname not in ('get_latest_build', 'debt_page') order by 1), '{}'::text[],
  'every SECURITY DEFINER function a signed-in user can call checks who is calling (the public build number and the debt page, whose key is its link, excepted)');
select ok(not has_function_privilege('authenticated', 'public.trial_period()', 'execute'), 'trial_period is server-only');

-- The rules above still let the app work.
select ok(has_table_privilege('authenticated', 'public.products', 'insert') and has_table_privilege('authenticated', 'public.org_settings', 'update'),
  'the app''s own direct writes (items, settings) are still allowed');

select * from finish();
rollback;
