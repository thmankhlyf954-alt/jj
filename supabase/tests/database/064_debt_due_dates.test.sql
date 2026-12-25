-- pgTAP: the day a customer promised to pay (0101).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
create function public.test_as_064(p_user uuid) returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  set local role authenticated;
end $$;
insert into auth.users(id, email) values ('e6400000-0000-0000-0000-000000000001', 'owner-064@test.local'), ('e6400000-0000-0000-0000-000000000002', 'viewer-064@test.local'), ('e6400000-0000-0000-0000-000000000003', 'other-064@test.local');
select public.test_as_064('e6400000-0000-0000-0000-000000000003');
select set_config('t.b', public.create_organization('Other 064', 'SYP')::text, true);
select public.test_as_064('e6400000-0000-0000-0000-000000000001');
select set_config('t.a', public.create_organization('Shop 064', 'SYP')::text, true);
select set_config('t.br', (select id::text from branches where org_id = current_setting('t.a')::uuid limit 1), true);
select set_config('t.box', (select id::text from cashboxes where org_id = current_setting('t.a')::uuid and currency = 'SYP' limit 1), true);
reset role;
insert into memberships(org_id, user_id, role) values (current_setting('t.a')::uuid, 'e6400000-0000-0000-0000-000000000002', 'viewer');
select public.test_as_064('e6400000-0000-0000-0000-000000000001');
create function pg_temp.person(p_name text, p_kind text, p_owes text, p_key text) returns text language sql as $$
  select public.create_contact(current_setting('t.a')::uuid, p_name, p_kind, 'SYP', null, null, '0', null, p_owes, case p_kind when 'supplier' then 'payable' else 'receivable' end, null, current_setting('t.br')::uuid, p_key)::text $$;
select set_config('t.c', pg_temp.person('أحمد', 'customer', '50000', 'n64-c-00001'), true);
select set_config('t.s', pg_temp.person('مورد', 'supplier', '0', 'n64-c-00002'), true);
select set_config('t.n', (select count(*) from journal_entries where org_id = current_setting('t.a')::uuid)::text, true);
select public.set_debt_due(current_setting('t.a')::uuid, current_setting('t.c')::uuid, public.shop_today() + 3);
select public.set_debt_due(current_setting('t.a')::uuid, current_setting('t.c')::uuid, public.shop_today() + 5);
select is(public.list_debt_dues(current_setting('t.a')::uuid), jsonb_build_array(jsonb_build_object('contact_id', current_setting('t.c'), 'due_date', public.shop_today() + 5)), 'one day for a customer, the last one said');
select is((select count(*) from journal_entries where org_id = current_setting('t.a')::uuid)::text, current_setting('t.n'), 'the books are not touched');
select throws_ok(format($$select public.set_debt_due(%L, %L, public.shop_today() - 5)$$, current_setting('t.a'), current_setting('t.c')), '22023', null, 'a past day is refused');
select throws_ok(format($$select public.set_debt_due(%L, %L, public.shop_today())$$, current_setting('t.a'), current_setting('t.s')), 'P0002', null, 'a supplier has none');
select throws_ok(format($$select public.set_debt_due(%L, %L, public.shop_today())$$, current_setting('t.b'), current_setting('t.c')), '42501', null, 'not in another shop');
select throws_ok($$select * from public.debt_due_dates$$, '42501', null, 'the table is not readable directly');
-- Part of it paid: the day stays. All of it: the day is over, and a new debt starts without one.
select public.post_contact_payment(current_setting('t.c')::uuid, 'receivable', current_setting('t.br')::uuid, current_setting('t.box')::uuid, 'SYP', '20000', public.shop_today(), 'n64-pay-0001');
reset role; update public.debt_due_dates set set_at = now() - interval '1 hour'; select public.test_as_064('e6400000-0000-0000-0000-000000000001');
select is(jsonb_array_length(public.list_debt_dues(current_setting('t.a')::uuid)), 1, 'still owed');
select public.post_contact_payment(current_setting('t.c')::uuid, 'receivable', current_setting('t.br')::uuid, current_setting('t.box')::uuid, 'SYP', '30000', public.shop_today(), 'n64-pay-0002');
select is(public.list_debt_dues(current_setting('t.a')::uuid), '[]'::jsonb, 'paid in full: over');
select public.set_debt_due(current_setting('t.a')::uuid, current_setting('t.c')::uuid, public.shop_today() + 9);
select is(jsonb_array_length(public.list_debt_dues(current_setting('t.a')::uuid)), 1, 'a day set again counts');
select public.set_debt_due(current_setting('t.a')::uuid, current_setting('t.c')::uuid, null);
select is(public.list_debt_dues(current_setting('t.a')::uuid), '[]'::jsonb, 'taken away');
select public.test_as_064('e6400000-0000-0000-0000-000000000002');
select throws_ok(format($$select public.set_debt_due(%L, %L, public.shop_today())$$, current_setting('t.a'), current_setting('t.c')), '42501', null, 'a viewer cannot set it');
select lives_ok(format($$select public.list_debt_dues(%L)$$, current_setting('t.a')), 'but sees it');
select public.test_as_064('e6400000-0000-0000-0000-000000000003');
select throws_ok(format($$select public.list_debt_dues(%L)$$, current_setting('t.a')), '42501', null, 'another shop does not');
reset role; set local role anon;
select throws_ok(format($$select public.list_debt_dues(%L)$$, current_setting('t.a')), '42501', null, 'nor anyone signed out');
reset role;
select * from finish();
rollback;
