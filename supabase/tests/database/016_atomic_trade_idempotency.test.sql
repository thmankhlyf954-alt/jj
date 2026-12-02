-- pgTAP: record_shop_trade is atomic, idempotent, numbered on the server and scoped to
-- organization, branch, cashbox and role. Also covers get_operation_result and get_dashboard_series.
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

insert into auth.users(id, email) values
 ('c5200000-0000-0000-0000-000000000001', 'owner@t52.local'),
 ('c5200000-0000-0000-0000-000000000002', 'cashier@t52.local'),
 ('c5200000-0000-0000-0000-000000000003', 'viewer@t52.local'),
 ('c5200000-0000-0000-0000-000000000004', 'owner-b@t52.local');
insert into organizations(id, name, base_currency) values
 ('a5200000-0000-0000-0000-000000000001', 'Shop A', 'USD'),
 ('b5200000-0000-0000-0000-000000000001', 'Shop B', 'USD');
insert into memberships(org_id, user_id, role) values
 ('a5200000-0000-0000-0000-000000000001', 'c5200000-0000-0000-0000-000000000001', 'owner'),
 ('a5200000-0000-0000-0000-000000000001', 'c5200000-0000-0000-0000-000000000002', 'cashier'),
 ('a5200000-0000-0000-0000-000000000001', 'c5200000-0000-0000-0000-000000000003', 'viewer'),
 ('b5200000-0000-0000-0000-000000000001', 'c5200000-0000-0000-0000-000000000004', 'owner');
insert into subscriptions(org_id, plan_code) values
 ('a5200000-0000-0000-0000-000000000001', 'free'), ('b5200000-0000-0000-0000-000000000001', 'free');
insert into branches(id, org_id, name) values
 ('e5200000-0000-0000-0000-000000000001', 'a5200000-0000-0000-0000-000000000001', 'Main'),
 ('e5200000-0000-0000-0000-000000000002', 'a5200000-0000-0000-0000-000000000001', 'Second'),
 ('e5200000-0000-0000-0000-000000000009', 'b5200000-0000-0000-0000-000000000001', 'B Main');
insert into accounts(id, org_id, code, name, type) values
 ('d5200000-0000-0000-0000-000000000001', 'a5200000-0000-0000-0000-000000000001', '1100', 'Receivables', 'asset'),
 ('d5200000-0000-0000-0000-000000000002', 'a5200000-0000-0000-0000-000000000001', '4000', 'Sales', 'revenue'),
 ('d5200000-0000-0000-0000-000000000003', 'a5200000-0000-0000-0000-000000000001', '2200', 'Output Tax', 'liability'),
 ('d5200000-0000-0000-0000-000000000004', 'a5200000-0000-0000-0000-000000000001', '1300', 'Inventory', 'asset'),
 ('d5200000-0000-0000-0000-000000000005', 'a5200000-0000-0000-0000-000000000001', '5000', 'COGS', 'expense'),
 ('d5200000-0000-0000-0000-000000000006', 'a5200000-0000-0000-0000-000000000001', '2100', 'Payables', 'liability'),
 ('d5200000-0000-0000-0000-000000000007', 'a5200000-0000-0000-0000-000000000001', '1000', 'Cash Main', 'asset'),
 ('d5200000-0000-0000-0000-000000000008', 'a5200000-0000-0000-0000-000000000001', '1410', 'Input Tax', 'asset'),
 ('d5200000-0000-0000-0000-000000000009', 'a5200000-0000-0000-0000-000000000001', '1001', 'Cash Second', 'asset');
insert into cashboxes(id, org_id, branch_id, name, currency, account_id) values
 ('f5210000-0000-0000-0000-000000000001', 'a5200000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001', 'Main USD', 'USD', 'd5200000-0000-0000-0000-000000000007'),
 ('f5210000-0000-0000-0000-000000000002', 'a5200000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000002', 'Second USD', 'USD', 'd5200000-0000-0000-0000-000000000009');
insert into org_settings(org_id, receivable_account_id, sales_account_id, tax_account_id,
  inventory_account_id, cogs_account_id, payable_account_id, input_tax_account_id) values
 ('a5200000-0000-0000-0000-000000000001', 'd5200000-0000-0000-0000-000000000001', 'd5200000-0000-0000-0000-000000000002',
  'd5200000-0000-0000-0000-000000000003', 'd5200000-0000-0000-0000-000000000004', 'd5200000-0000-0000-0000-000000000005',
  'd5200000-0000-0000-0000-000000000006', 'd5200000-0000-0000-0000-000000000008');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp) values
 ('f5200000-0000-0000-0000-000000000001', 'a5200000-0000-0000-0000-000000000001', 'A-1', 'Sugar', 'USD', 1000, 600, 0),
 ('f5200000-0000-0000-0000-000000000009', 'b5200000-0000-0000-0000-000000000001', 'B-1', 'Foreign', 'USD', 1000, 600, 0);
insert into stock_movements(org_id, product_id, branch_id, qty_milli, unit_cost_minor, created_by) values
 ('a5200000-0000-0000-0000-000000000001', 'f5200000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001', 50000, 600, 'c5200000-0000-0000-0000-000000000001');
insert into contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash) values
 ('95200000-0000-0000-0000-000000000001', 'a5200000-0000-0000-0000-000000000001', 'Karim', 'customer', 'USD', 'c5200000-0000-0000-0000-000000000001', 'fixture-karim', '\x00');

create temp table r(k text primary key, v jsonb);
grant all on r to authenticated;

-- 1. Cash sale by the owner: one posted invoice with a server number.
select public.test_as('c5200000-0000-0000-0000-000000000001');
insert into r select 'sale1', public.record_shop_trade(
  'a5200000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001', 'sales', null, 'usd',
  '[{"product_id":"f5200000-0000-0000-0000-000000000001","qty_milli":"2000","unit_minor":"1000"}]',
  '2000', 'f5210000-0000-0000-0000-000000000001', 'test-key-sale-0001', '2026-03-05');
select is((select v->>'number' from r where k = 'sale1'), 'S2026-000001', 'server assigns the first sales number');
select is((select v->>'replayed' from r where k = 'sale1'), 'false', 'first call is not a replay');
select is((select status::text from invoices where id = (select (v->>'invoice_id')::uuid from r where k = 'sale1')), 'posted', 'invoice is posted');
select is((select total_minor from invoices where id = (select (v->>'invoice_id')::uuid from r where k = 'sale1')), 2000::bigint, 'total computed on the server');

-- 2. Same key and data again (lost response): same result, nothing duplicated.
reset role;
create temp table before_counts as select
  (select count(*) from invoices where org_id = 'a5200000-0000-0000-0000-000000000001') inv,
  (select count(*) from journal_entries where org_id = 'a5200000-0000-0000-0000-000000000001') je,
  (select count(*) from stock_movements where org_id = 'a5200000-0000-0000-0000-000000000001') sm;
grant select on before_counts to authenticated;
select public.test_as('c5200000-0000-0000-0000-000000000001');
insert into r select 'sale1-retry', public.record_shop_trade(
  'a5200000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001', 'sales', null, 'USD',
  '[{"product_id":"f5200000-0000-0000-0000-000000000001","qty_milli":"2000","unit_minor":"1000"}]',
  '2000', 'f5210000-0000-0000-0000-000000000001', 'test-key-sale-0001', '2026-03-05');
select is((select v->>'invoice_id' from r where k = 'sale1-retry'), (select v->>'invoice_id' from r where k = 'sale1'), 'retry returns the same invoice');
select is((select v->>'replayed' from r where k = 'sale1-retry'), 'true', 'retry is reported as a replay');
reset role;
select is((select count(*) from invoices where org_id = 'a5200000-0000-0000-0000-000000000001'), (select inv from before_counts), 'retry creates no invoice');
select is((select count(*) from journal_entries where org_id = 'a5200000-0000-0000-0000-000000000001'), (select je from before_counts), 'retry creates no journal entry');
select is((select count(*) from stock_movements where org_id = 'a5200000-0000-0000-0000-000000000001'), (select sm from before_counts), 'retry creates no stock movement');

-- 3. Same key, different data: rejected.
select public.test_as('c5200000-0000-0000-0000-000000000001');
select throws_ok($$select public.record_shop_trade(
  'a5200000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001', 'sales', null, 'USD',
  '[{"product_id":"f5200000-0000-0000-0000-000000000001","qty_milli":"3000","unit_minor":"1000"}]',
  '3000', 'f5210000-0000-0000-0000-000000000001', 'test-key-sale-0001', '2026-03-05')$$,
  '23505', null, 'reusing a key with different data is rejected');

-- 4. Next sale gets the next number; partial payment puts the rest on the customer.
insert into r select 'sale2', public.record_shop_trade(
  'a5200000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001', 'sales',
  '95200000-0000-0000-0000-000000000001', 'USD',
  '[{"product_id":"f5200000-0000-0000-0000-000000000001","qty_milli":"5000","unit_minor":"1000"}]',
  '1500', 'f5210000-0000-0000-0000-000000000001', 'test-key-sale-0002', '2026-03-06');
select is((select v->>'number' from r where k = 'sale2'), 'S2026-000002', 'numbers are sequential');
reset role;
select is((select sum(amount_minor * direction) from contact_transactions where contact_id = '95200000-0000-0000-0000-000000000001'), 3500::numeric,
  'customer owes total minus paid');
select ok(not exists (
  select 1 from journal_lines group by entry_id, currency having sum(debit) <> sum(credit)), 'every journal entry is balanced');

-- 4b. Several payments against the same credit sale; a lost-response retry does not pay twice.
select public.test_as('c5200000-0000-0000-0000-000000000001');
select lives_ok($$select public.post_contact_payment('95200000-0000-0000-0000-000000000001', 'receivable', 'e5200000-0000-0000-0000-000000000001',
  'f5210000-0000-0000-0000-000000000001', 'USD', '1000', '2026-03-07', 'test-pay-0001')$$, 'first instalment');
select lives_ok($$select public.post_contact_payment('95200000-0000-0000-0000-000000000001', 'receivable', 'e5200000-0000-0000-0000-000000000001',
  'f5210000-0000-0000-0000-000000000001', 'USD', '1000', '2026-03-07', 'test-pay-0001')$$, 'retry of the first instalment');
select lives_ok($$select public.post_contact_payment('95200000-0000-0000-0000-000000000001', 'receivable', 'e5200000-0000-0000-0000-000000000001',
  'f5210000-0000-0000-0000-000000000001', 'USD', '1000', '2026-03-08', 'test-pay-0002')$$, 'second instalment');
select throws_ok($$select public.post_contact_payment('95200000-0000-0000-0000-000000000001', 'receivable', 'e5200000-0000-0000-0000-000000000001',
  'f5210000-0000-0000-0000-000000000001', 'USD', '900', '2026-03-08', 'test-pay-0002')$$, '23505', null, 'payment key reused with another amount is refused');
reset role;
select is((select sum(amount_minor * direction) from contact_transactions where contact_id = '95200000-0000-0000-0000-000000000001'), 1500::numeric,
  'two instalments counted once each: 3500 - 1000 - 1000');
select is((select sum(a.amount_minor) from contact_allocations a join contact_transactions t on t.id = a.payment_transaction_id
  where t.contact_id = '95200000-0000-0000-0000-000000000001' and t.idempotency_key in ('test-pay-0001','test-pay-0002')), 2000::numeric,
  'both instalments are allocated to the open sale');

-- 5. Atomicity: a posting failure (paid > total) leaves no draft and burns no number.
select public.test_as('c5200000-0000-0000-0000-000000000001');
select throws_ok($$select public.record_shop_trade(
  'a5200000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001', 'sales', null, 'USD',
  '[{"product_id":"f5200000-0000-0000-0000-000000000001","qty_milli":"1000","unit_minor":"1000"}]',
  '9000', 'f5210000-0000-0000-0000-000000000001', 'test-key-sale-0003', '2026-03-06')$$,
  '22023', null, 'paid above total fails');
reset role;
select is((select count(*) from invoices where org_id = 'a5200000-0000-0000-0000-000000000001' and status = 'draft'), 0::bigint, 'no orphan draft after a failure');
select is((select last_value from invoice_number_counters where org_id = 'a5200000-0000-0000-0000-000000000001' and kind = 'sales' and year = 2026), 2::bigint,
  'a failed trade does not consume a number');
select is((select count(*) from operation_requests where idempotency_key = 'test-key-sale-0003'), 0::bigint, 'a failed trade stores no result');

-- 6. Branch, cashbox and product scope.
select public.test_as('c5200000-0000-0000-0000-000000000001');
select throws_ok($$select public.record_shop_trade(
  'a5200000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001', 'sales', null, 'USD',
  '[{"product_id":"f5200000-0000-0000-0000-000000000001","qty_milli":"1000","unit_minor":"1000"}]',
  '1000', 'f5210000-0000-0000-0000-000000000002', 'test-key-sale-0004', '2026-03-06')$$,
  '22023', null, 'a cashbox of another branch is refused');
select throws_ok($$select public.record_shop_trade(
  'a5200000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000009', 'sales', null, 'USD',
  '[{"product_id":"f5200000-0000-0000-0000-000000000001","qty_milli":"1000","unit_minor":"1000"}]',
  '0', null, 'test-key-sale-0005', '2026-03-06')$$,
  '22023', null, 'a branch of another organization is refused');
select throws_ok($$select public.record_shop_trade(
  'a5200000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001', 'sales', null, 'USD',
  '[{"product_id":"f5200000-0000-0000-0000-000000000009","qty_milli":"1000","unit_minor":"1000"}]',
  '1000', 'f5210000-0000-0000-0000-000000000001', 'test-key-sale-0006', '2026-03-06')$$,
  '22023', null, 'a product of another organization is refused');
select throws_ok($$select public.record_shop_trade(
  'a5200000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001', 'sales', null, 'USD',
  '[{"product_id":"f5200000-0000-0000-0000-000000000001","qty_milli":"1000","unit_minor":"1000"}]',
  '1000', 'f5210000-0000-0000-0000-000000000001', 'short', '2026-03-06')$$,
  '22023', null, 'a too-short key is refused');

-- 7. Roles and tenant isolation.
select public.test_as('c5200000-0000-0000-0000-000000000002');
insert into r select 'cashier-sale', public.record_shop_trade(
  'a5200000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001', 'sales', null, 'USD',
  '[{"product_id":"f5200000-0000-0000-0000-000000000001","qty_milli":"1000","unit_minor":"1000"}]',
  '1000', 'f5210000-0000-0000-0000-000000000001', 'test-key-cashier-01', '2026-03-07');
select is((select v->>'number' from r where k = 'cashier-sale'), 'S2026-000003', 'a cashier can sell');
select throws_ok($$select public.record_shop_trade(
  'a5200000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001', 'purchase', null, 'USD',
  '[{"product_id":"f5200000-0000-0000-0000-000000000001","qty_milli":"1000","unit_minor":"600"}]',
  '600', 'f5210000-0000-0000-0000-000000000001', 'test-key-cashier-02', '2026-03-07')$$,
  '42501', null, 'a cashier cannot buy');
select public.test_as('c5200000-0000-0000-0000-000000000003');
select throws_ok($$select public.record_shop_trade(
  'a5200000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001', 'sales', null, 'USD',
  '[{"product_id":"f5200000-0000-0000-0000-000000000001","qty_milli":"1000","unit_minor":"1000"}]',
  '1000', 'f5210000-0000-0000-0000-000000000001', 'test-key-viewer-01', '2026-03-07')$$,
  '42501', null, 'a viewer cannot sell');
select public.test_as('c5200000-0000-0000-0000-000000000004');
select throws_ok($$select public.record_shop_trade(
  'a5200000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001', 'sales', null, 'USD',
  '[{"product_id":"f5200000-0000-0000-0000-000000000001","qty_milli":"1000","unit_minor":"1000"}]',
  '1000', 'f5210000-0000-0000-0000-000000000001', 'test-key-foreign-01', '2026-03-07')$$,
  '42501', null, 'another organization''s owner cannot sell here');
select throws_ok($$select public.get_operation_result('a5200000-0000-0000-0000-000000000001', 'test-key-sale-0001')$$,
  '42501', null, 'another organization cannot read request results');
select is((select count(*) from operation_requests), 0::bigint, 'RLS hides other organizations'' requests');

-- 8. Purchase by the owner adds stock; result lookup works for members.
select public.test_as('c5200000-0000-0000-0000-000000000001');
insert into r select 'buy1', public.record_shop_trade(
  'a5200000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001', 'purchase', null, 'USD',
  '[{"product_id":"f5200000-0000-0000-0000-000000000001","qty_milli":"5000","unit_minor":"600"}]',
  '3000', 'f5210000-0000-0000-0000-000000000001', 'test-key-buy-0001', '2026-03-08');
select is((select v->>'number' from r where k = 'buy1'), 'P2026-000001', 'purchases have their own sequence');
select is((select public.get_operation_result('a5200000-0000-0000-0000-000000000001', 'test-key-buy-0001')->>'invoice_id'),
  (select v->>'invoice_id' from r where k = 'buy1'), 'a member can look up a request result');
select is((select public.get_operation_result('a5200000-0000-0000-0000-000000000001', 'test-key-unknown-1')), null::jsonb, 'unknown key returns null');
reset role;
select is((select sum(qty_milli) from stock_movements where product_id = 'f5200000-0000-0000-0000-000000000001'),
  (50000 - 2000 - 5000 - 1000 + 5000)::numeric, 'stock reflects every trade exactly once');

-- 9. Server-side dashboard totals.
select public.test_as('c5200000-0000-0000-0000-000000000003');
insert into r select 'dash', public.get_dashboard_series('a5200000-0000-0000-0000-000000000001', 'USD',
  '2026-03-05', '2026-03-08', '2026-03-01', '2026-03-04', false);
select is((select v->>'sales' from r where k = 'dash'), '8000', 'period sales total is exact');
select is((select v->>'purchases' from r where k = 'dash'), '3000', 'period purchase total is exact');
select is((select (v->>'sales_count')::int from r where k = 'dash'), 3, 'sales count');
select is((select v->>'sales_prev' from r where k = 'dash'), '0', 'previous period total');
select is((select jsonb_array_length(v->'buckets') from r where k = 'dash'), 4, 'one bucket per active day');
select public.test_as('c5200000-0000-0000-0000-000000000004');
select throws_ok($$select public.get_dashboard_series('a5200000-0000-0000-0000-000000000001', 'USD',
  '2026-03-05', '2026-03-08', '2026-03-01', '2026-03-04', false)$$, '42501', null, 'dashboard totals are tenant-scoped');

-- 10. Reserved numbers for drafts continue the same sequence and respect roles.
select public.test_as('c5200000-0000-0000-0000-000000000001');
select is(public.reserve_invoice_number('a5200000-0000-0000-0000-000000000001', 'sales', '2026-05-01'), 'S2026-000004', 'reserved number continues the sequence');
select public.test_as('c5200000-0000-0000-0000-000000000002');
select throws_ok($$select public.reserve_invoice_number('a5200000-0000-0000-0000-000000000001', 'purchase', '2026-05-01')$$, '42501', null, 'a cashier cannot reserve purchase numbers');
select public.test_as('c5200000-0000-0000-0000-000000000004');
select throws_ok($$select public.reserve_invoice_number('a5200000-0000-0000-0000-000000000001', 'sales', '2026-05-01')$$, '42501', null, 'numbers are tenant-scoped');

-- 10b. Past 999,999 numbers keep growing (7 digits) instead of wrapping.
reset role;
update invoice_number_counters set last_value = 999999 where org_id = 'a5200000-0000-0000-0000-000000000001' and kind = 'sales' and year = 2026;
select public.test_as('c5200000-0000-0000-0000-000000000001');
select is(public.reserve_invoice_number('a5200000-0000-0000-0000-000000000001', 'sales', '2026-06-01'), 'S2026-1000000', 'numbering does not wrap after 999999');
select is(public.reserve_invoice_number('a5200000-0000-0000-0000-000000000001', 'sales', '2026-06-01'), 'S2026-1000001', 'and keeps increasing');
select throws_ok($$select public.record_shop_trade(
  'a5200000-0000-0000-0000-000000000001', 'e5200000-0000-0000-0000-000000000001', 'sales', null, 'USD',
  '[{"product_id":"f5200000-0000-0000-0000-000000000001","qty_milli":"1000","unit_minor":"1000"}]',
  '1000', 'f5210000-0000-0000-0000-000000000001', repeat('k', 141), '2026-03-06')$$,
  '22023', null, 'keys longer than 140 characters are refused up front');

-- 11. Internal helpers are not callable from the API.
select public.test_as('c5200000-0000-0000-0000-000000000001');
select throws_ok($$select public.next_invoice_number('a5200000-0000-0000-0000-000000000001', 'sales', current_date)$$,
  '42501', null, 'numbering is internal');

select * from finish();
rollback;
