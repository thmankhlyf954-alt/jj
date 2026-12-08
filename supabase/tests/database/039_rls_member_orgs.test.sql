-- pgTAP: row-level security reads the user's organizations once per query (0077), with the
-- same visibility as has_role.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select is((select count(*)::int from pg_policies where schemaname = 'public'
           and (coalesce(qual, '') ~ 'has_role\(org_id' or coalesce(with_check, '') ~ 'has_role\(org_id')), 0,
  'no policy calls has_role(org_id, …) per row any more');
select ok((select count(*) from pg_policies where schemaname = 'public' and coalesce(qual, '') ~ 'member_org_ids') > 20,
  'the policies use member_org_ids');
select ok(not has_function_privilege('anon', 'public.member_org_ids(public.member_role[])', 'execute'), 'anon cannot list organizations');

insert into auth.users(id, email) values
  ('e3900000-0000-0000-0000-000000000001', 'a-039@test.local'),
  ('e3900000-0000-0000-0000-000000000002', 'b-039@test.local'),
  ('e3900000-0000-0000-0000-000000000003', 'view-039@test.local');
create function public.as_039(u uuid) returns void language plpgsql as $$ begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', u::text, true);
  set local role authenticated; end $$;

select public.as_039('e3900000-0000-0000-0000-000000000001');
select set_config('t.a', public.create_organization('A 039', 'USD')::text, true);
select public.add_member(current_setting('t.a')::uuid, 'e3900000-0000-0000-0000-000000000003', 'viewer');
select public.as_039('e3900000-0000-0000-0000-000000000002');
select set_config('t.b', public.create_organization('B 039', 'USD')::text, true);

select public.as_039('e3900000-0000-0000-0000-000000000001');
select is(array(select public.member_org_ids(array['owner']::public.member_role[])), array[current_setting('t.a')::uuid], 'the owner of A gets A only');
select is((select count(*)::int from public.accounts where org_id = current_setting('t.b')::uuid), 0, 'A''s owner sees none of B''s accounts');
select ok((select count(*) from public.accounts where org_id = current_setting('t.a')::uuid) > 0, 'but sees A''s own accounts');

select public.as_039('e3900000-0000-0000-0000-000000000003');
select ok((select count(*) from public.accounts where org_id = current_setting('t.a')::uuid) > 0, 'a viewer reads the shop');
select is(array(select public.member_org_ids(array['owner','admin']::public.member_role[])), '{}'::uuid[], 'a viewer holds no owner or admin role');
select throws_ok($$insert into public.branches(org_id, name) values (current_setting('t.a')::uuid, 'x')$$, '42501', null,
  'a viewer still cannot write');
reset role;

select * from finish();
rollback;
