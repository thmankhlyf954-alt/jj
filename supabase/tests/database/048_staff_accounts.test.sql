-- pgTAP: staff accounts made by the owner (0087): who may, which roles, the plan's limit, resets.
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
insert into auth.users(id, email) select ('c4800000-0000-0000-0000-00000000000' || n)::uuid, 'u' || n || '@t48.local' from generate_series(1, 9) n;
select public.test_as('c4800000-0000-0000-0000-000000000001');
select set_config('t.org', public.create_organization('Staff 048', 'SYP')::text, true);
select public.test_as('c4800000-0000-0000-0000-000000000009');
select set_config('t.other', public.create_organization('Other 048', 'SYP')::text, true);
reset role;
update plans set max_members = 50;
insert into memberships(org_id, user_id, role) values (current_setting('t.org')::uuid, 'c4800000-0000-0000-0000-000000000002', 'admin'),
  (current_setting('t.org')::uuid, 'c4800000-0000-0000-0000-000000000003', 'cashier');

select public.test_as('c4800000-0000-0000-0000-000000000001');
select ok(public.staff_account_check(current_setting('t.org')::uuid, 'ahmad', 'cashier'), 'the owner may');
select throws_ok($$select public.staff_account_check(current_setting('t.org')::uuid, 'Ahmad ', 'cashier')$$, '22023', null, 'a badly written name is refused');
select throws_ok($$select public.staff_account_check(current_setting('t.org')::uuid, 'ahmad', 'owner')$$, '22023', null, 'never an owner');
select throws_ok($$select public.staff_account_check(current_setting('t.other')::uuid, 'ahmad', 'cashier')$$, '42501', null, 'nor for another shop');
select throws_ok($$select public.register_staff_account(current_setting('t.org')::uuid, 'c4800000-0000-0000-0000-000000000001', 'c4800000-0000-0000-0000-000000000004', 'ahmad', 'x', 'cashier')$$, '42501', null, 'the app cannot register by itself');
select throws_ok($$select public.finish_staff_reset(current_setting('t.org')::uuid, 'c4800000-0000-0000-0000-000000000001', 'c4800000-0000-0000-0000-000000000003')$$, '42501', null, 'nor end sessions');
select public.test_as('c4800000-0000-0000-0000-000000000002');
select ok(public.staff_account_check(current_setting('t.org')::uuid, 'ahmad', 'cashier'), 'a manager may add a cashier');
select throws_ok($$select public.staff_account_check(current_setting('t.org')::uuid, 'ahmad', 'admin')$$, '42501', null, 'but not another manager');
select public.test_as('c4800000-0000-0000-0000-000000000003');
select throws_ok($$select public.staff_account_check(current_setting('t.org')::uuid, 'ahmad', 'cashier')$$, '42501', null, 'a cashier may not');

reset role;
select lives_ok($$select public.register_staff_account(current_setting('t.org')::uuid, 'c4800000-0000-0000-0000-000000000001', 'c4800000-0000-0000-0000-000000000004', 'ahmad', 'أحمد', 'cashier')$$, 'the server registers it');
select is((select role::text from memberships where org_id = current_setting('t.org')::uuid and user_id = 'c4800000-0000-0000-0000-000000000004'), 'cashier', 'with its role');
select throws_ok($$select public.register_staff_account(current_setting('t.org')::uuid, 'c4800000-0000-0000-0000-000000000003', 'c4800000-0000-0000-0000-000000000005', 'omar', 'x', 'cashier')$$, '42501', null, 'the server checks the actor again');
select throws_ok($$select public.register_staff_account(current_setting('t.org')::uuid, 'c4800000-0000-0000-0000-000000000001', 'c4800000-0000-0000-0000-000000000005', 'ahmad', 'x', 'cashier')$$, '23505', null, 'one name, one account');
select is((select count(*)::int from memberships where user_id = 'c4800000-0000-0000-0000-000000000005'), 0, 'and a refused one gets no membership');

select public.test_as('c4800000-0000-0000-0000-000000000001');
select throws_ok($$select public.staff_account_check(current_setting('t.org')::uuid, 'ahmad', 'cashier')$$, '23505', null, 'a taken name is said so before anything is created');
select ok(public.staff_reset_check(current_setting('t.org')::uuid, 'c4800000-0000-0000-0000-000000000004'), 'the owner may reset an account the shop made');
select throws_ok($$select public.staff_reset_check(current_setting('t.org')::uuid, 'c4800000-0000-0000-0000-000000000003')$$, '42501', null, 'never a person''s own account');
select is((select count(*)::int from staff_accounts), 1, 'the owner sees the shop''s staff accounts');
select public.test_as('c4800000-0000-0000-0000-000000000003');
select is((select count(*)::int from staff_accounts), 0, 'a cashier does not');
select public.test_as('c4800000-0000-0000-0000-000000000009');
select throws_ok($$select public.staff_reset_check(current_setting('t.org')::uuid, 'c4800000-0000-0000-0000-000000000004')$$, '42501', null, 'nor another shop''s owner');
select is((select count(*)::int from staff_accounts), 0, 'who sees nothing');

reset role;
insert into auth.sessions(id, user_id) values ('54800000-0000-0000-0000-000000000001', 'c4800000-0000-0000-0000-000000000004');
select lives_ok($$select public.finish_staff_reset(current_setting('t.org')::uuid, 'c4800000-0000-0000-0000-000000000001', 'c4800000-0000-0000-0000-000000000004')$$, 'a reset');
select is((select count(*)::int from auth.sessions where user_id = 'c4800000-0000-0000-0000-000000000004'), 0, 'signs the old phone out');
-- The old phone still holds an access token for a while: it reads nothing and cannot take the account back.
create function public.with_session(u uuid, sid text) returns void language plpgsql as $$ begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated', 'session_id', sid)::text, true);
  perform set_config('request.jwt.claim.sub', u::text, true);
  set local role authenticated; end $$;
select public.with_session('c4800000-0000-0000-0000-000000000004', '54800000-0000-0000-0000-000000000001');
select is(public.has_role(current_setting('t.org')::uuid, array['cashier']::member_role[]), false, 'the old token has no role');
select throws_ok($$select public.claim_session('old phone')$$, '42501', null, 'and cannot claim the account');
reset role;
insert into auth.sessions(id, user_id) values ('54800000-0000-0000-0000-000000000002', 'c4800000-0000-0000-0000-000000000004');
select public.with_session('c4800000-0000-0000-0000-000000000004', '54800000-0000-0000-0000-000000000002');
select lives_ok($$select public.claim_session('new phone')$$, 'the new sign-in claims it');
select ok(public.has_role(current_setting('t.org')::uuid, array['cashier']::member_role[]), 'and works');
select public.with_session('c4800000-0000-0000-0000-000000000004', '54800000-0000-0000-0000-000000000001');
select is(public.has_role(current_setting('t.org')::uuid, array['cashier']::member_role[]), false, 'the old one still does not');
reset role;
insert into memberships(org_id, user_id, role) values (current_setting('t.other')::uuid, 'c4800000-0000-0000-0000-000000000004', 'cashier');
select public.test_as('c4800000-0000-0000-0000-000000000001');
select throws_ok($$select public.staff_reset_check(current_setting('t.org')::uuid, 'c4800000-0000-0000-0000-000000000004')$$, '42501', null, 'not while the person also works in another shop');
reset role;
update plans set max_members = (select count(*) from memberships where org_id = current_setting('t.org')::uuid)
  where code = (select plan_code from subscriptions where org_id = current_setting('t.org')::uuid);
select public.test_as('c4800000-0000-0000-0000-000000000001');
select throws_ok($$select public.staff_account_check(current_setting('t.org')::uuid, 'omar', 'cashier')$$, '53400', null, 'the plan''s member limit holds');
reset role;
select * from finish();
rollback;
