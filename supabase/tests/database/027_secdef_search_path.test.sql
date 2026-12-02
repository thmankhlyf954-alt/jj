-- pgTAP: every SECURITY DEFINER function of the public schema fixes its search_path with pg_temp
-- LAST (an unlisted pg_temp is searched FIRST for tables, so a session's temporary table could
-- stand in for a real one), and an attack with such temporary tables changes nothing.
-- This file fails CI, which blocks deployment, if any new function forgets it.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- 1. Static rule for all functions, present and future.
select is(
  (select coalesce(string_agg(p.oid::regprocedure::text, ', ' order by 1), '')
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef
      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c ~ '^search_path=.*\mpg_temp$')),
  '', 'every SECURITY DEFINER function ends its search_path with pg_temp');

-- 2. Attack: an admin at the plan's member limit shadows plans/subscriptions/memberships with
--    temporary tables to add one more member. It must be refused exactly as without the tables.
create function public.test_as(u uuid) returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', u::text, true);
  set local role authenticated;
end $$;
insert into auth.users(id, email) values
 ('c6300000-0000-0000-0000-000000000001', 'admin@t63.local'),
 ('c6300000-0000-0000-0000-000000000002', 'extra@t63.local'),
 ('c6300000-0000-0000-0000-000000000003', 'victim@t63.local');
insert into organizations(id, name, base_currency) values
 ('a6300000-0000-0000-0000-000000000001', 'Small shop', 'USD'),
 ('b6300000-0000-0000-0000-000000000001', 'Victim shop', 'USD');
insert into memberships(org_id, user_id, role) values
 ('a6300000-0000-0000-0000-000000000001', 'c6300000-0000-0000-0000-000000000001', 'owner'),
 ('b6300000-0000-0000-0000-000000000001', 'c6300000-0000-0000-0000-000000000003', 'owner');
insert into subscriptions(org_id, plan_code) values
 ('a6300000-0000-0000-0000-000000000001', 'free'), ('b6300000-0000-0000-0000-000000000001', 'free');
update plans set max_members = 1 where code = 'free';

select public.test_as('c6300000-0000-0000-0000-000000000001');
create temp table plans (code text, max_members int);
insert into plans values ('free', 999);
create temp table subscriptions (org_id uuid, plan_code text);
insert into subscriptions values ('a6300000-0000-0000-0000-000000000001', 'free');
select throws_ok($$select public.add_member('a6300000-0000-0000-0000-000000000001','c6300000-0000-0000-0000-000000000002','cashier')$$,
  '53400', null, 'fake temporary plan tables do not lift the member limit');
-- A fake membership table must not open another shop either.
create temp table memberships (org_id uuid, user_id uuid, role member_role);
insert into memberships values ('b6300000-0000-0000-0000-000000000001', 'c6300000-0000-0000-0000-000000000001', 'owner');
select is(public.has_role('b6300000-0000-0000-0000-000000000001', array['owner']::member_role[]), false,
  'a fake temporary membership never grants a role in another shop');
select throws_ok($$select public.add_member('b6300000-0000-0000-0000-000000000001','c6300000-0000-0000-0000-000000000002','owner')$$,
  '42501', null, 'nor lets an outsider add members there');
reset role;
select is((select count(*) from public.memberships where user_id = 'c6300000-0000-0000-0000-000000000002'), 0::bigint,
  'no real membership was created');

select * from finish();
rollback;
