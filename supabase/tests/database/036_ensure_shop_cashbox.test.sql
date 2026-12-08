-- pgTAP: a branch or currency without a cash box gets one (0074), and expenses then work.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
insert into auth.users(id, email) values
  ('e3600000-0000-0000-0000-000000000001', 'own-036@test.local'),
  ('e3600000-0000-0000-0000-000000000002', 'cash-036@test.local'),
  ('e3600000-0000-0000-0000-000000000003', 'out-036@test.local');
create function public.as_036(u uuid) returns void language plpgsql as $$ begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', u::text, true);
  set local role authenticated; end $$;

create function public.fund_036(p_box uuid, p_key text) returns uuid language sql as $$
  select public.post_journal_entry_safe(current_setting('t.org')::uuid, (select branch_id from public.cashboxes where id = p_box), current_date, 'opening cash', p_key,
    jsonb_build_array(
      jsonb_build_object('account_id', (select account_id from public.cashboxes where id = p_box), 'currency', 'SYP', 'debit', '1000', 'credit', '0'),
      jsonb_build_object('account_id', (select id from public.accounts where org_id = current_setting('t.org')::uuid and code = '3000'), 'currency', 'SYP', 'debit', '0', 'credit', '1000'))) $$;

select public.as_036('e3600000-0000-0000-0000-000000000001');
select set_config('t.org', public.create_organization('Box 036', 'USD')::text, true);
select set_config('t.main', (select id::text from public.branches where org_id = current_setting('t.org')::uuid limit 1), true);
select set_config('t.main_box', (select id::text from public.cashboxes where org_id = current_setting('t.org')::uuid limit 1), true);
reset role;
insert into public.branches(id, org_id, name) values ('b3600000-0000-0000-0000-000000000002', current_setting('t.org')::uuid, 'الفرع 2');
insert into public.organization_currencies(org_id, currency_code, enabled, is_default) values (current_setting('t.org')::uuid, 'SYP', true, false)
  on conflict (org_id, currency_code) do update set enabled = true;
select public.as_036('e3600000-0000-0000-0000-000000000001');
select public.add_member(current_setting('t.org')::uuid, 'e3600000-0000-0000-0000-000000000002', 'cashier');

-- The production failure: no SYP box anywhere.
select throws_ok($$select public.post_smart_expense(current_setting('t.org')::uuid, current_setting('t.main')::uuid, current_date, 'SYP', '500', 'x', 'k036-e0')$$,
  '22023', null, 'before: an expense in a currency without a box fails');

select is(public.ensure_shop_cashbox(current_setting('t.org')::uuid, current_setting('t.main')::uuid, 'USD'), current_setting('t.main_box')::uuid,
  'an existing box is returned, nothing created');
select set_config('t.syp', public.ensure_shop_cashbox(current_setting('t.org')::uuid, current_setting('t.main')::uuid, 'syp')::text, true);
select is((select currency from public.cashboxes where id = current_setting('t.syp')::uuid), 'SYP', 'a SYP box is created');
select is((select a.type::text from public.cashboxes c join public.accounts a on a.id = c.account_id where c.id = current_setting('t.syp')::uuid), 'asset', 'on its own asset account');
select isnt((select account_id from public.cashboxes where id = current_setting('t.syp')::uuid), (select account_id from public.cashboxes where id = current_setting('t.main_box')::uuid), 'not on the USD box account');
select is(public.ensure_shop_cashbox(current_setting('t.org')::uuid, current_setting('t.main')::uuid, 'SYP'), current_setting('t.syp')::uuid, 'calling again returns the same box');
select lives_ok($$select public.post_smart_expense(current_setting('t.org')::uuid, current_setting('t.main')::uuid, current_date, 'SYP', '500', 'x', 'k036-e0b')$$,
  'a new box may go below zero (0082): the expense is recorded and the box shows -500');
select public.fund_036(current_setting('t.syp')::uuid, 'k036-f1');
select lives_ok($$select public.post_smart_expense(current_setting('t.org')::uuid, current_setting('t.main')::uuid, current_date, 'SYP', '500', 'x', 'k036-e1')$$,
  'after: the SYP expense is recorded');

-- The other production failure: a later branch without a box.
select throws_ok($$select public.post_smart_expense(current_setting('t.org')::uuid, 'b3600000-0000-0000-0000-000000000002', current_date, 'SYP', '500', 'x', 'k036-e2')$$,
  '22023', null, 'before: branch 2 has no SYP box');
select public.as_036('e3600000-0000-0000-0000-000000000002');
select throws_ok($$select public.ensure_shop_cashbox(current_setting('t.org')::uuid, 'b3600000-0000-0000-0000-000000000002', 'SYP')$$,
  '22023', null, 'a cashier cannot create a box');
select is(public.ensure_shop_cashbox(current_setting('t.org')::uuid, current_setting('t.main')::uuid, 'SYP'), current_setting('t.syp')::uuid, 'but can look one up');
select public.as_036('e3600000-0000-0000-0000-000000000001');
select set_config('t.b2', public.ensure_shop_cashbox(current_setting('t.org')::uuid, 'b3600000-0000-0000-0000-000000000002', 'SYP')::text, true);
select is((select branch_id from public.cashboxes where id = current_setting('t.b2')::uuid), 'b3600000-0000-0000-0000-000000000002'::uuid, 'branch 2 gets its own box');
select public.fund_036(current_setting('t.b2')::uuid, 'k036-f2');
select lives_ok($$select public.post_smart_expense(current_setting('t.org')::uuid, 'b3600000-0000-0000-0000-000000000002', current_date, 'SYP', '500', 'x', 'k036-e3')$$,
  'after: the branch 2 expense is recorded');
select is((select count(*)::int from public.journal_entries e where e.org_id = current_setting('t.org')::uuid
  and (select sum(debit - credit) from public.journal_lines l where l.entry_id = e.id) <> 0), 0, 'every entry balanced');

select throws_ok($$select public.ensure_shop_cashbox(current_setting('t.org')::uuid, current_setting('t.main')::uuid, 'JPY')$$, '22023', null, 'a currency not enabled is refused');
select public.as_036('e3600000-0000-0000-0000-000000000003');
select throws_ok($$select public.ensure_shop_cashbox(current_setting('t.org')::uuid, current_setting('t.main')::uuid, 'SYP')$$, '42501', null, 'another account is refused');
reset role;
select * from finish();
rollback;
