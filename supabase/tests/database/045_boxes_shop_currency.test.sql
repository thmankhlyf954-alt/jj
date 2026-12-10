-- pgTAP: «صناديق المحل» in the shop's own currency (0084). A company kept in USD whose shop
-- trades in SYP: the boxes read the SYP ledger; the USD cash is listed apart.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function public.test_as_045(u uuid) returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', u::text, true);
  set local role authenticated;
end $$;

insert into auth.users(id, email) values
 ('c4500000-0000-0000-0000-000000000001', 'owner@t45.local'),
 ('c4500000-0000-0000-0000-000000000002', 'cashier@t45.local'),
 ('c4500000-0000-0000-0000-000000000003', 'other@t45.local');
insert into organizations(id, name, base_currency) values
 ('a4500000-0000-0000-0000-000000000001', 'Boxes SYP', 'USD'), ('b4500000-0000-0000-0000-000000000001', 'Other', 'USD');
insert into memberships(org_id, user_id, role) values
 ('a4500000-0000-0000-0000-000000000001', 'c4500000-0000-0000-0000-000000000001', 'owner'),
 ('a4500000-0000-0000-0000-000000000001', 'c4500000-0000-0000-0000-000000000002', 'cashier'),
 ('b4500000-0000-0000-0000-000000000001', 'c4500000-0000-0000-0000-000000000003', 'owner');
insert into subscriptions(org_id, plan_code) values ('a4500000-0000-0000-0000-000000000001', 'free'), ('b4500000-0000-0000-0000-000000000001', 'free');
insert into branches(id, org_id, name) values ('e4500000-0000-0000-0000-000000000001', 'a4500000-0000-0000-0000-000000000001', 'Main');
insert into accounts(id, org_id, code, name, type) values
 ('d4500000-0000-0000-0000-000000000001','a4500000-0000-0000-0000-000000000001','1100','AR','asset'),
 ('d4500000-0000-0000-0000-000000000002','a4500000-0000-0000-0000-000000000001','4000','Sales','revenue'),
 ('d4500000-0000-0000-0000-000000000003','a4500000-0000-0000-0000-000000000001','2200','Output tax','liability'),
 ('d4500000-0000-0000-0000-000000000004','a4500000-0000-0000-0000-000000000001','1300','Inventory','asset'),
 ('d4500000-0000-0000-0000-000000000005','a4500000-0000-0000-0000-000000000001','5000','COGS','expense'),
 ('d4500000-0000-0000-0000-000000000006','a4500000-0000-0000-0000-000000000001','2100','AP','liability'),
 ('d4500000-0000-0000-0000-000000000007','a4500000-0000-0000-0000-000000000001','1000','Cash USD','asset'),
 ('d4500000-0000-0000-0000-000000000008','a4500000-0000-0000-0000-000000000001','1001','Cash SYP','asset'),
 ('d4500000-0000-0000-0000-000000000009','a4500000-0000-0000-0000-000000000001','3000','Equity','equity'),
 ('d4500000-0000-0000-0000-000000000010','a4500000-0000-0000-0000-000000000001','1410','Input tax','asset'),
 ('d4500000-0000-0000-0000-000000000011','a4500000-0000-0000-0000-000000000001','6000','Rent','expense');
insert into cashboxes(id, org_id, branch_id, name, currency, account_id) values
 ('f4510000-0000-0000-0000-000000000001','a4500000-0000-0000-0000-000000000001','e4500000-0000-0000-0000-000000000001','USD box','USD','d4500000-0000-0000-0000-000000000007'),
 ('f4510000-0000-0000-0000-000000000002','a4500000-0000-0000-0000-000000000001','e4500000-0000-0000-0000-000000000001','SYP box','SYP','d4500000-0000-0000-0000-000000000008');
insert into org_settings(org_id, receivable_account_id, sales_account_id, tax_account_id, inventory_account_id, cogs_account_id, payable_account_id, input_tax_account_id) values
 ('a4500000-0000-0000-0000-000000000001','d4500000-0000-0000-0000-000000000001','d4500000-0000-0000-0000-000000000002','d4500000-0000-0000-0000-000000000003',
  'd4500000-0000-0000-0000-000000000004','d4500000-0000-0000-0000-000000000005','d4500000-0000-0000-0000-000000000006','d4500000-0000-0000-0000-000000000010');

create function public.post_045(k text, lines jsonb) returns void language sql as $$
  select public.post_journal_entry_safe('a4500000-0000-0000-0000-000000000001', 'e4500000-0000-0000-0000-000000000001', current_date, k, 'k045-' || k, lines) $$;
create function public.l_045(acct text, cur text, dr text, cr text) returns jsonb language sql as $$
  select jsonb_build_object('account_id', (select id from public.accounts where org_id = 'a4500000-0000-0000-0000-000000000001' and code = acct), 'currency', cur, 'debit', dr, 'credit', cr) $$;
create temp table r(k text primary key, v jsonb);
grant all on r to authenticated;

select public.test_as_045('c4500000-0000-0000-0000-000000000001');
select lives_ok($$select public.post_045('open-syp', jsonb_build_array(public.l_045('1001','SYP','50000','0'), public.l_045('3000','SYP','0','50000')))$$, 'SYP opening cash');
select lives_ok($$select public.post_045('buy', jsonb_build_array(public.l_045('1300','SYP','30000','0'), public.l_045('1001','SYP','0','25000'), public.l_045('2100','SYP','0','5000')))$$, 'goods bought in SYP, part on credit');
select lives_ok($$select public.post_045('sale', jsonb_build_array(public.l_045('1100','SYP','20000','0'), public.l_045('4000','SYP','0','20000'), public.l_045('5000','SYP','12000','0'), public.l_045('1300','SYP','0','12000')))$$, 'a credit sale in SYP');
select lives_ok($$select public.post_045('rent', jsonb_build_array(public.l_045('6000','SYP','1500','0'), public.l_045('1001','SYP','0','1500')))$$, 'an expense in SYP');
select lives_ok($$select public.post_045('open-usd', jsonb_build_array(public.l_045('1000','USD','700','0'), public.l_045('3000','USD','0','700')))$$, 'USD opening cash');

insert into r values ('syp', public.get_shop_boxes('a4500000-0000-0000-0000-000000000001', 'syp'));
insert into r values ('base', public.get_shop_boxes('a4500000-0000-0000-0000-000000000001'));
insert into r values ('bad', public.get_shop_boxes('a4500000-0000-0000-0000-000000000001', 'xx'));
insert into r values ('none', public.get_shop_boxes('a4500000-0000-0000-0000-000000000001', 'EUR'));
reset role;

select is((select v->>'currency' from r where k = 'syp'), 'SYP', 'boxes in the shop currency');
select is((select v->>'cash_minor' from r where k = 'syp'), '23500', 'cash: 50000 − 25000 − 1500');
select is((select v->'other_cash' from r where k = 'syp'), '[{"currency": "USD", "minor": "700"}]'::jsonb, 'the USD box is listed apart');
select is((select v->>'stock_minor' from r where k = 'syp'), '18000', 'goods: 30000 bought − 12000 sold at cost');
select is((select v->>'receivable_minor' from r where k = 'syp'), '20000', 'customers owe 20000');
select is((select v->>'payable_minor' from r where k = 'syp'), '5000', 'the shop owes suppliers 5000');
select is((select v->>'profit_minor' from r where k = 'syp'), '8000', 'profit: 20000 − 12000');
select is((select v->>'expenses_minor' from r where k = 'syp'), '1500', 'expenses 1500');
select is((select v->>'worth_minor' from r where k = 'syp'), '56500', 'worth: 23500 + 18000 + 20000 − 5000');
select is((select v->>'other_minor' from r where k = 'syp'), '0', 'nothing unexplained');
select is(((select v->>'collected_profit_minor' from r where k = 'syp')::bigint + (select v->>'pending_profit_minor' from r where k = 'syp')::bigint), 8000::bigint, 'collected + in debts = profit');

select is((select v->>'currency' from r where k = 'base'), 'USD', 'the one-argument function is unchanged: base currency');
select is((select v->>'cash_minor' from r where k = 'base'), '700', 'old function: USD cash');
select is((select v->'other_cash' from r where k = 'base'), '[{"currency": "SYP", "minor": "23500"}]'::jsonb, 'old function: SYP apart');
select is((select v from r where k = 'bad'), (select v from r where k = 'base'), 'an invalid currency falls back to the base currency');
select is((select v->>'worth_minor' from r where k = 'none'), '0', 'a currency with no entries: zero, and the cash in other currencies listed');
select is(jsonb_array_length((select v->'other_cash' from r where k = 'none')), 2, 'both boxes listed apart');

select public.test_as_045('c4500000-0000-0000-0000-000000000002');
select throws_ok($$select public.get_shop_boxes('a4500000-0000-0000-0000-000000000001', 'SYP')$$, '42501', null, 'a cashier does not see the boxes');
select public.test_as_045('c4500000-0000-0000-0000-000000000003');
select throws_ok($$select public.get_shop_boxes('a4500000-0000-0000-0000-000000000001', 'SYP')$$, '42501', null, 'another company cannot read them');
reset role;
select ok(not has_function_privilege('anon', 'public.get_shop_boxes(uuid, text)', 'execute'), 'anon cannot call it');
select ok(has_function_privilege('authenticated', 'public.get_shop_boxes(uuid, text)', 'execute'), 'signed-in users can');

select * from finish();
rollback;
