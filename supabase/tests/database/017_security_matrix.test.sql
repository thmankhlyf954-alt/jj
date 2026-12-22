-- pgTAP: security matrix over the WHOLE public schema (not only the tables a feature touches).
--  * every table has row-level security enabled
--  * anon holds no table privilege
--  * every SECURITY DEFINER function pins search_path and is not executable by anon/public
--  * a member of organization B reads zero rows of organization A from every org-scoped
--    table or view, and cannot write rows for organization A
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function public.test_as(u uuid) returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', u::text, true);
  set local role authenticated;
end $$;

-- 1. RLS on every table.
select is(
  (select coalesce(string_agg(c.relname, ', ' order by c.relname), '') from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r','p') and not c.relrowsecurity),
  '', 'every public table has row-level security enabled');

-- 2. No table privilege for anon.
select is(
  (select coalesce(string_agg(distinct table_name || ':' || privilege_type, ', '), '') from information_schema.role_table_grants
   where table_schema = 'public' and grantee in ('anon', 'PUBLIC')),
  '', 'anon and PUBLIC hold no privilege on any public table or view');

-- 3. SECURITY DEFINER functions: pinned search_path, not callable by anon.
select is(
  (select coalesce(string_agg(p.proname, ', ' order by p.proname), '') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) cfg where cfg like 'search_path=%')),
  '', 'every SECURITY DEFINER function pins its search_path');
select is(
  (select coalesce(string_agg(distinct p.proname, ', ' order by p.proname), '') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef and has_function_privilege('anon', p.oid, 'execute')),
  'debt_page', 'anon can execute one SECURITY DEFINER function only: the customer debt page, opened by its secret link (0094)');

-- 4. Cross-tenant reads and writes, as a real member of another organization.
insert into auth.users(id, email) values
 ('c5700000-0000-0000-0000-000000000001', 'owner-a@t57.local'),
 ('c5700000-0000-0000-0000-000000000002', 'owner-b@t57.local');
insert into organizations(id, name, base_currency) values
 ('a5700000-0000-0000-0000-000000000001', 'Matrix A', 'USD'),
 ('b5700000-0000-0000-0000-000000000001', 'Matrix B', 'USD');
insert into memberships(org_id, user_id, role) values
 ('a5700000-0000-0000-0000-000000000001', 'c5700000-0000-0000-0000-000000000001', 'owner'),
 ('b5700000-0000-0000-0000-000000000001', 'c5700000-0000-0000-0000-000000000002', 'owner');
insert into branches(id, org_id, name) values ('e5700000-0000-0000-0000-000000000001', 'a5700000-0000-0000-0000-000000000001', 'A main');
insert into accounts(id, org_id, code, name, type) values ('d5700000-0000-0000-0000-000000000001', 'a5700000-0000-0000-0000-000000000001', '1000', 'Cash', 'asset');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp) values
 ('f5700000-0000-0000-0000-000000000001', 'a5700000-0000-0000-0000-000000000001', 'M-1', 'Secret item', 'USD', 1000, 500, 0);
insert into invoices(org_id, branch_id, kind, number, currency, issue_date, status, total_minor, paid_minor, created_by) values
 ('a5700000-0000-0000-0000-000000000001', 'e5700000-0000-0000-0000-000000000001', 'sales', 'SECRET-1', 'USD', current_date, 'draft', 0, 0, 'c5700000-0000-0000-0000-000000000001');

-- Every relation (table or view) in public with an org_id column.
create temp table org_relations as
  select c.relname::text as rel
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  join pg_attribute a on a.attrelid = c.oid and a.attname = 'org_id' and not a.attisdropped
  where n.nspname = 'public' and c.relkind in ('r','p','v','m');
grant select on org_relations to authenticated;
create temp table leaks(rel text, n bigint);
grant all on leaks to authenticated;

select public.test_as('c5700000-0000-0000-0000-000000000002');
do $$
declare r record; n bigint;
begin
  for r in select rel from org_relations loop
    begin
      execute format('select count(*) from public.%I where org_id = %L', r.rel, 'a5700000-0000-0000-0000-000000000001') into n;
      if n > 0 then insert into leaks values (r.rel, n); end if;
    exception when insufficient_privilege then null;  -- no grant at all is also safe
    end;
  end loop;
end $$;
select is((select coalesce(string_agg(rel || '=' || n, ', '), '') from leaks), '',
  'a member of another organization reads zero rows of this organization from every org-scoped table and view');
select ok((select count(*) from org_relations) >= 20, 'the matrix covered the org-scoped relations');

select throws_ok($$insert into public.invoices(org_id, branch_id, kind, number, currency, issue_date, status, total_minor, paid_minor, created_by)
  values ('a5700000-0000-0000-0000-000000000001', 'e5700000-0000-0000-0000-000000000001', 'sales', 'INTRUDER', 'USD', current_date, 'draft', 0, 0,
          'c5700000-0000-0000-0000-000000000002')$$, '42501', null, 'cannot create invoices in another organization');
select is_empty($$update public.products set price_minor = 1 where org_id = 'a5700000-0000-0000-0000-000000000001' returning id$$,
  'cannot update another organization''s products');
select throws_ok($$delete from public.invoices where org_id = 'a5700000-0000-0000-0000-000000000001'$$, '42501', null,
  'cannot delete invoices at all (0078 removed the unused delete right; cancelling is a reversing entry)');
select throws_ok($$select public.record_shop_trade('a5700000-0000-0000-0000-000000000001', 'e5700000-0000-0000-0000-000000000001', 'sales', null, 'USD',
  '[{"product_id":"f5700000-0000-0000-0000-000000000001","qty_milli":"1000","unit_minor":"1000"}]', '0', null, 'matrix-intruder-01', current_date)$$,
  '42501', null, 'cannot trade in another organization through RPC');

-- anon sees nothing either.
reset role;
set local role anon;
create temp table anon_leaks(rel text);
reset role;
grant all on anon_leaks to anon;
grant select on org_relations to anon;
set local role anon;
do $$
declare r record; n bigint;
begin
  for r in select rel from org_relations loop
    begin
      execute format('select count(*) from public.%I', r.rel) into n;
      if n > 0 then insert into anon_leaks values (r.rel); end if;
    exception when insufficient_privilege then null;
    end;
  end loop;
end $$;
select is((select coalesce(string_agg(rel, ', '), '') from anon_leaks), '', 'anon reads no organization data');

reset role;
select * from finish();
rollback;
