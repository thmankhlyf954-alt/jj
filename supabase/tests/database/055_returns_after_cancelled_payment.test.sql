-- 0093: a payment is cancelled, then its sale or purchase is returned.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create function public.test_as(p uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p::text, true);
  execute 'set local role authenticated';
end $$;

insert into auth.users(id, email) values
 ('c7400000-0000-0000-0000-000000000001', 'owner@t74.local'), ('c7400000-0000-0000-0000-000000000002', 'other@t74.local'), ('c7400000-0000-0000-0000-000000000003', 'cashier@t74.local');
insert into organizations(id, name, base_currency) values
 ('a7400000-0000-0000-0000-000000000001', 'Reports A', 'SYP'), ('b7400000-0000-0000-0000-000000000001', 'Reports B', 'SYP');
insert into memberships(org_id, user_id, role) values
 ('a7400000-0000-0000-0000-000000000001', 'c7400000-0000-0000-0000-000000000001', 'owner'),
 ('b7400000-0000-0000-0000-000000000001', 'c7400000-0000-0000-0000-000000000002', 'owner'),
 ('a7400000-0000-0000-0000-000000000001', 'c7400000-0000-0000-0000-000000000003', 'cashier');
insert into subscriptions(org_id, plan_code) values ('a7400000-0000-0000-0000-000000000001', 'free'), ('b7400000-0000-0000-0000-000000000001', 'free');
insert into branches(id, org_id, name) values
 ('e7400000-0000-0000-0000-000000000001', 'a7400000-0000-0000-0000-000000000001', 'Main'),
 ('e7400000-0000-0000-0000-000000000002', 'a7400000-0000-0000-0000-000000000001', 'Second');
insert into accounts(id, org_id, code, name, type) values
 ('d7400000-0000-0000-0000-000000000001','a7400000-0000-0000-0000-000000000001','1100','AR','asset'),
 ('d7400000-0000-0000-0000-000000000002','a7400000-0000-0000-0000-000000000001','4000','Sales','revenue'),
 ('d7400000-0000-0000-0000-000000000003','a7400000-0000-0000-0000-000000000001','2200','Output tax','liability'),
 ('d7400000-0000-0000-0000-000000000004','a7400000-0000-0000-0000-000000000001','1300','Inventory','asset'),
 ('d7400000-0000-0000-0000-000000000005','a7400000-0000-0000-0000-000000000001','5000','COGS','expense'),
 ('d7400000-0000-0000-0000-000000000006','a7400000-0000-0000-0000-000000000001','2100','AP','liability'),
 ('d7400000-0000-0000-0000-000000000007','a7400000-0000-0000-0000-000000000001','1000','Cash','asset'),
 ('d7400000-0000-0000-0000-000000000008','a7400000-0000-0000-0000-000000000001','1410','Input tax','asset'),
 ('d7400000-0000-0000-0000-000000000009','a7400000-0000-0000-0000-000000000001','3100','Capital','equity'),
 ('d7400000-0000-0000-0000-00000000000a','a7400000-0000-0000-0000-000000000001','6000','Expenses','expense');
insert into cashboxes(id, org_id, branch_id, name, currency, account_id) values
 ('f7410000-0000-0000-0000-000000000001','a7400000-0000-0000-0000-000000000001','e7400000-0000-0000-0000-000000000001','Main','SYP','d7400000-0000-0000-0000-000000000007');
insert into org_settings(org_id, receivable_account_id, sales_account_id, tax_account_id, inventory_account_id, cogs_account_id, payable_account_id, input_tax_account_id) values
 ('a7400000-0000-0000-0000-000000000001','d7400000-0000-0000-0000-000000000001','d7400000-0000-0000-0000-000000000002','d7400000-0000-0000-0000-000000000003',
  'd7400000-0000-0000-0000-000000000004','d7400000-0000-0000-0000-000000000005','d7400000-0000-0000-0000-000000000006','d7400000-0000-0000-0000-000000000008');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock)
  select ('f7400000-0000-0000-0000-00000000000' || i)::uuid, 'a7400000-0000-0000-0000-000000000001', 'R-' || i, 'Item ' || i, 'SYP', 500, 0, 0, true
  from generate_series(1, 9) i;

insert into contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash) values
 ('97400000-0000-0000-0000-000000000001','a7400000-0000-0000-0000-000000000001','Rana','customer','SYP','c7400000-0000-0000-0000-000000000001','fixture-r74','\x00');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock) values
 ('f7400000-0000-0000-0000-0000000000a1', 'a7400000-0000-0000-0000-000000000001', 'P-1', 'Priced', 'SYP', 900, 500, 0, true),
 ('f7400000-0000-0000-0000-0000000000a2', 'a7400000-0000-0000-0000-000000000001', 'P-2', 'Unpriced', 'SYP', 0, 0, 0, true),
 ('f7400000-0000-0000-0000-0000000000a3', 'a7400000-0000-0000-0000-000000000001', 'S-1', 'Service', 'SYP', 100, 0, 0, false);
update org_settings set opening_balance_account_id = 'd7400000-0000-0000-0000-000000000009' where org_id = 'a7400000-0000-0000-0000-000000000001';
insert into auth.users(id, email) values ('c7400000-0000-0000-0000-000000000005', 'accountant@t74.local'), ('c7400000-0000-0000-0000-000000000006', 'ali@staff.sama.invalid'), ('c7400000-0000-0000-0000-000000000007', 'free@t74.local');
insert into memberships(org_id, user_id, role) values ('a7400000-0000-0000-0000-000000000001', 'c7400000-0000-0000-0000-000000000005', 'accountant'),
 ('a7400000-0000-0000-0000-000000000001', 'c7400000-0000-0000-0000-000000000006', 'cashier');
insert into staff_accounts(user_id, org_id, login, display_name, created_by) values
 ('c7400000-0000-0000-0000-000000000006', 'a7400000-0000-0000-0000-000000000001', 'ali', 'Ali', 'c7400000-0000-0000-0000-000000000001');

create function pg_temp.trade(p_kind text, p_contact uuid, p_total text, p_paid text, k text) returns uuid language sql as $$
  select (public.record_shop_trade('a7400000-0000-0000-0000-000000000001', 'e7400000-0000-0000-0000-000000000001', p_kind, p_contact, 'SYP',
    jsonb_build_array(jsonb_build_object('product_id', 'f7400000-0000-0000-0000-0000000000a1', 'qty_milli', '10000', 'unit_minor', p_total::bigint / 10)),
    p_paid, 'f7410000-0000-0000-0000-000000000001', k, public.shop_today())->>'invoice_id')::uuid $$;
create function pg_temp.pay(c uuid, side text, amount text, k text) returns text language sql as $$
  select public.post_contact_payment(c, side, 'e7400000-0000-0000-0000-000000000001', 'f7410000-0000-0000-0000-000000000001', 'SYP', amount, public.shop_today(), k)::text $$;
create function pg_temp.unpay(c uuid, amount bigint, k text) returns jsonb language sql as $$
  select public.cancel_contact_payment('a7400000-0000-0000-0000-000000000001', (select t.id from public.contact_transactions t where t.contact_id = c and t.source_type = 'payment' and t.amount_minor = amount
    and not exists (select 1 from public.operation_cancellations x where x.source_id = t.id) limit 1), k, public.shop_today()) $$;
create function pg_temp.back(i uuid, q text, cash text, k text) returns jsonb language sql as $$
  select public.record_sales_return('a7400000-0000-0000-0000-000000000001', i,
    (select jsonb_build_array(jsonb_build_object('invoice_line_id', id::text, 'qty_milli', q)) from public.invoice_lines where invoice_id = i), cash, 'f7410000-0000-0000-0000-000000000001', k) $$;
create function pg_temp.back_to_supplier(i uuid, q text, cash text, k text) returns jsonb language sql as $$
  select public.record_purchase_return('a7400000-0000-0000-0000-000000000001', i,
    (select jsonb_build_array(jsonb_build_object('invoice_line_id', id::text, 'qty_milli', q)) from public.invoice_lines where invoice_id = i), cash, 'f7410000-0000-0000-0000-000000000001', k) $$;
create function pg_temp.room(i uuid) returns text language sql as $$ select public.sales_return_context(i)->>'credit_room_minor' $$;
create function pg_temp.owes(c uuid) returns numeric language sql as $$ select coalesce(sum(amount_minor * direction), 0) from public.contact_transactions where contact_id = c $$;
create function pg_temp.till() returns numeric language sql as $$ select sum(debit - credit) from public.journal_lines where account_id = 'd7400000-0000-0000-0000-000000000007' $$;
create function pg_temp.person(n text, k text) returns uuid language sql as $$
  select public.create_contact('a7400000-0000-0000-0000-000000000001', n, k, 'SYP', null, null, '0', null, '0', case when k = 'supplier' then 'payable' else 'receivable' end, null, 'e7400000-0000-0000-0000-000000000001', 'person-' || n) $$;

select public.test_as('c7400000-0000-0000-0000-000000000001');
select public.post_journal_entry_safe('a7400000-0000-0000-0000-000000000001', 'e7400000-0000-0000-0000-000000000001', public.shop_today(), 'capital', 'capital-93',
  '[{"account_id":"d7400000-0000-0000-0000-000000000007","currency":"SYP","debit":"1000000","credit":"0"},{"account_id":"d7400000-0000-0000-0000-000000000009","currency":"SYP","debit":"0","credit":"1000000"}]');
select set_config('t.stock' || g, pg_temp.trade('purchase', null, '5000', '5000', 'cp-stock-0' || g)::text, true) from generate_series(1, 6) g;
create temp table p as select n, pg_temp.person(n, k) as id from (values ('A','customer'),('B','customer'),('C','customer'),('D','customer'),('S','supplier')) v(n, k);
create function pg_temp.p(x text) returns uuid language sql as $$ select id from pg_temp.p where n = x $$;

-- A: 1200 on credit, paid, the payment cancelled: the invoice is owed again, nothing was received.
select set_config('t.a', pg_temp.trade('sales', pg_temp.p('A'), '1200', '0', 'cp-sale-a1')::text, true);
select pg_temp.pay(pg_temp.p('A'), 'receivable', '1200', 'cp-pay-a01');
select is(pg_temp.room(current_setting('t.a')::uuid), '0', 'paid: nothing owed on it');
select pg_temp.unpay(pg_temp.p('A'), 1200, 'cp-unpay-a1');
select is(pg_temp.room(current_setting('t.a')::uuid), '1200', 'the payment is cancelled: owed again');
create temp table before as select pg_temp.till() as till;
select public.test_as('c7400000-0000-0000-0000-000000000003');
select throws_ok($$select pg_temp.back(current_setting('t.a')::uuid, '5000', '600', 'cp-back-a0')$$, '42501', null, 'the cashier gives no cash for it');
select lives_ok($$select pg_temp.back(current_setting('t.a')::uuid, '5000', '0', 'cp-back-a1')$$, 'half of it comes back: the debt goes down');
select is(pg_temp.room(current_setting('t.a')::uuid), '600', 'the other half is still owed');
select lives_ok($$select pg_temp.back(current_setting('t.a')::uuid, '5000', '0', 'cp-back-a2')$$, 'and the rest');
select public.test_as('c7400000-0000-0000-0000-000000000001');
select is(pg_temp.owes(pg_temp.p('A')), 0::numeric, 'the customer owes nothing');
select is(pg_temp.till(), (select till from before), 'and no money left the till');

-- B: the reopened debt is paid again: that money is what can be given back, once.
select set_config('t.b', pg_temp.trade('sales', pg_temp.p('B'), '1200', '0', 'cp-sale-b1')::text, true);
select pg_temp.pay(pg_temp.p('B'), 'receivable', '1200', 'cp-pay-b01');
select pg_temp.unpay(pg_temp.p('B'), 1200, 'cp-unpay-b1');
select pg_temp.pay(pg_temp.p('B'), 'receivable', '500', 'cp-pay-b02');
select is(pg_temp.room(current_setting('t.b')::uuid), '700', 'paid in part again');
select public.test_as('c7400000-0000-0000-0000-000000000003');
select throws_ok($$select pg_temp.back(current_setting('t.b')::uuid, '10000', '501', 'cp-back-b0')$$, '42501', null, 'no more than was received');
select lives_ok($$select pg_temp.back(current_setting('t.b')::uuid, '10000', '500', 'cp-back-b1')$$, 'the 500 go back, the 700 are cleared');
select is(pg_temp.owes(pg_temp.p('B')), 0::numeric, 'B is even');

-- C: one payment for two sales, cancelled, paid again in part: the same money is not given back twice.
select public.test_as('c7400000-0000-0000-0000-000000000001');
select set_config('t.c1', pg_temp.trade('sales', pg_temp.p('C'), '600', '0', 'cp-sale-c1')::text, true);
select set_config('t.c2', pg_temp.trade('sales', pg_temp.p('C'), '600', '0', 'cp-sale-c2')::text, true);
select pg_temp.pay(pg_temp.p('C'), 'receivable', '1200', 'cp-pay-c01');
select pg_temp.unpay(pg_temp.p('C'), 1200, 'cp-unpay-c1');
select is(pg_temp.room(current_setting('t.c1')::uuid) || '/' || pg_temp.room(current_setting('t.c2')::uuid), '600/600', 'each sale is owed its own part');
select pg_temp.pay(pg_temp.p('C'), 'receivable', '600', 'cp-pay-c02');
select public.test_as('c7400000-0000-0000-0000-000000000003');
select throws_ok($$select pg_temp.back(current_setting('t.c1')::uuid, '10000', '600', 'cp-back-c0')$$, '42501', null, 'it is not known which sale the money paid for: no cash by the cashier');
select lives_ok($$select pg_temp.back(current_setting('t.c1')::uuid, '10000', '0', 'cp-back-c1')$$, 'the first comes off the debt');
select lives_ok($$select pg_temp.back(current_setting('t.c2')::uuid, '10000', '600', 'cp-back-c2')$$, 'the second was paid: its cash goes back');
select is(pg_temp.owes(pg_temp.p('C')), 0::numeric, 'C is even');

-- D: cancelled twice over.
select public.test_as('c7400000-0000-0000-0000-000000000001');
select set_config('t.d', pg_temp.trade('sales', pg_temp.p('D'), '1000', '200', 'cp-sale-d1')::text, true);
select pg_temp.pay(pg_temp.p('D'), 'receivable', '800', 'cp-pay-d01');
select pg_temp.unpay(pg_temp.p('D'), 800, 'cp-unpay-d1');
select pg_temp.pay(pg_temp.p('D'), 'receivable', '800', 'cp-pay-d02');
select pg_temp.unpay(pg_temp.p('D'), 800, 'cp-unpay-d2');
select is(pg_temp.room(current_setting('t.d')::uuid), '800', 'owed once, not twice');
select throws_ok($$select pg_temp.back(current_setting('t.d')::uuid, '10000', '199', 'cp-back-d0')$$, '22023', null, 'the debt is lowered by no more than is owed');
select lives_ok($$select pg_temp.back(current_setting('t.d')::uuid, '10000', '200', 'cp-back-d1')$$, 'the 200 paid at the till go back');
select is(pg_temp.owes(pg_temp.p('D')), 0::numeric, 'D is even');

-- E: two sales, the common payment cancelled twice over, 600 received in the end: 600 go back, not 1200.
insert into p select 'E', pg_temp.person('E', 'customer');
select set_config('t.e1', pg_temp.trade('sales', pg_temp.p('E'), '600', '0', 'cp-sale-e1')::text, true);
select set_config('t.e2', pg_temp.trade('sales', pg_temp.p('E'), '600', '0', 'cp-sale-e2')::text, true);
select pg_temp.pay(pg_temp.p('E'), 'receivable', '1200', 'cp-pay-e01');
select pg_temp.unpay(pg_temp.p('E'), 1200, 'cp-unpay-e1');
select pg_temp.pay(pg_temp.p('E'), 'receivable', '600', 'cp-pay-e02');
select pg_temp.unpay(pg_temp.p('E'), 600, 'cp-unpay-e2');
select pg_temp.pay(pg_temp.p('E'), 'receivable', '600', 'cp-pay-e03');
create temp table before_e as select pg_temp.till() as till;
select public.test_as('c7400000-0000-0000-0000-000000000003');
create function pg_temp.try_back(i uuid, k text) returns void language plpgsql as $$ begin perform pg_temp.back(i, '10000', '600', k); exception when others then null; end $$;
select pg_temp.try_back(current_setting('t.e1')::uuid, 'cp-back-e1');
select pg_temp.try_back(current_setting('t.e2')::uuid, 'cp-back-e2');
select public.test_as('c7400000-0000-0000-0000-000000000001');
select ok((select till from before_e) - pg_temp.till() <= 600, 'a cashier never gives back more than was received');

-- Many payments and cancels on overlapping sales: still answered at once.
insert into p select 'F', pg_temp.person('F', 'customer');
select set_config('t.f', pg_temp.trade('sales', pg_temp.p('F'), '600', '0', 'cp-sale-f1')::text, true);
select pg_temp.trade('sales', pg_temp.p('F'), '600', '0', 'cp-sale-f2');
do $$ begin for g in 1..40 loop
  perform pg_temp.pay(pg_temp.p('F'), 'receivable', (700 + g)::text, 'cp-pay-f-' || g);
  perform pg_temp.unpay(pg_temp.p('F'), 700 + g, 'cp-unpay-f-' || g);
end loop; end $$;
set local statement_timeout = '3s';
select is(pg_temp.room(current_setting('t.f')::uuid), '600', 'forty cancelled payments later the sale is still owed in full, no more');
set local statement_timeout = 0;

-- S: the same for a supplier.
select set_config('t.s', pg_temp.trade('purchase', pg_temp.p('S'), '3000', '0', 'cp-buy-s01')::text, true);
select pg_temp.pay(pg_temp.p('S'), 'payable', '3000', 'cp-pay-s01');
select pg_temp.unpay(pg_temp.p('S'), 3000, 'cp-unpay-s1');
select is(public.purchase_return_context(current_setting('t.s')::uuid)->>'credit_room_minor', '3000', 'the shop owes it again');
select lives_ok($$select pg_temp.back_to_supplier(current_setting('t.s')::uuid, '10000', '0', 'cp-back-s1')$$, 'goods go back against the debt');
select is(pg_temp.owes(pg_temp.p('S')), 0::numeric, 'nothing owed to the supplier');

-- The supplier owes the shop 2000 (a paid purchase was cancelled): the next purchase is still paid at once.
select set_config('t.s2', pg_temp.trade('purchase', pg_temp.p('S'), '2000', '2000', 'cp-buy-s02')::text, true);
select set_config('t.s3', pg_temp.trade('purchase', pg_temp.p('S'), '2000', '0', 'cp-buy-s03')::text, true);
select pg_temp.pay(pg_temp.p('S'), 'payable', '2000', 'cp-pay-s03');
select public.cancel_purchase('a7400000-0000-0000-0000-000000000001', current_setting('t.s3')::uuid, 'cp-cancel-s3', public.shop_today());
select is(pg_temp.owes(pg_temp.p('S')), -2000::numeric, 'the supplier owes the shop');
select lives_ok($$select pg_temp.trade('purchase', pg_temp.p('S'), '1000', '1000', 'cp-buy-s04')$$, 'a purchase paid at once');
select is(pg_temp.owes(pg_temp.p('S')), -2000::numeric, 'and what the supplier owes stays');

-- Q: a purchase whose payment was cancelled is cancelled itself: its own debt goes, not the next purchase's.
insert into p select 'Q', pg_temp.person('Q', 'supplier');
select set_config('t.q1', pg_temp.trade('purchase', pg_temp.p('Q'), '2000', '0', 'cp-buy-q01')::text, true);
select pg_temp.pay(pg_temp.p('Q'), 'payable', '2000', 'cp-pay-q01');
select set_config('t.q2', pg_temp.trade('purchase', pg_temp.p('Q'), '3000', '0', 'cp-buy-q02')::text, true);
select pg_temp.unpay(pg_temp.p('Q'), 2000, 'cp-unpay-q1');
select public.cancel_purchase('a7400000-0000-0000-0000-000000000001', current_setting('t.q1')::uuid, 'cp-cancel-q1', public.shop_today());
select is(public.purchase_return_context(current_setting('t.q2')::uuid)->>'credit_room_minor', '3000', 'the other purchase is still owed in full');
select is(pg_temp.owes(pg_temp.p('Q')), 3000::numeric, 'and it is all that is owed');

reset role;
select is((select sum(amount_minor * direction) from contact_transactions where org_id = 'a7400000-0000-0000-0000-000000000001' and account_side = 'receivable'),
  (select sum(debit - credit)::numeric from journal_lines where account_id = 'd7400000-0000-0000-0000-000000000001'), 'customers'' debts equal the ledger');
select is((select count(*)::int from (select open_transaction_id from contact_allocations a join contact_transactions o on o.id = a.open_transaction_id group by 1, o.amount_minor having sum(a.amount_minor) > o.amount_minor) z), 0, 'no debt is lowered below zero');
select is((select count(*)::int from (select payment_transaction_id from contact_allocations a join contact_transactions o on o.id = a.payment_transaction_id group by 1, o.amount_minor having sum(a.amount_minor) > o.amount_minor) z), 0, 'no payment is used twice');
select ok(not has_function_privilege('authenticated', 'public.invoice_debt_items(uuid,uuid)', 'execute') and not has_function_privilege('authenticated', 'public.credit_invoice_items(uuid,uuid,uuid,bigint)', 'execute'), 'the helpers are internal');
select * from finish();
rollback;
