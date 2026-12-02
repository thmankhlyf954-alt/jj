-- pgTAP: sales returns — partial and full, cash refund and customer credit, exact rounding
-- closure, cost back to stock, balanced ledger, idempotency, roles and tenant scope.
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
 ('c5900000-0000-0000-0000-000000000001', 'owner@t59.local'),
 ('c5900000-0000-0000-0000-000000000002', 'cashier@t59.local'),
 ('c5900000-0000-0000-0000-000000000003', 'viewer@t59.local'),
 ('c5900000-0000-0000-0000-000000000004', 'owner-b@t59.local');
insert into organizations(id, name, base_currency) values
 ('a5900000-0000-0000-0000-000000000001', 'Returns A', 'USD'), ('b5900000-0000-0000-0000-000000000001', 'Returns B', 'USD');
insert into memberships(org_id, user_id, role) values
 ('a5900000-0000-0000-0000-000000000001', 'c5900000-0000-0000-0000-000000000001', 'owner'),
 ('a5900000-0000-0000-0000-000000000001', 'c5900000-0000-0000-0000-000000000002', 'cashier'),
 ('a5900000-0000-0000-0000-000000000001', 'c5900000-0000-0000-0000-000000000003', 'viewer'),
 ('b5900000-0000-0000-0000-000000000001', 'c5900000-0000-0000-0000-000000000004', 'owner');
insert into subscriptions(org_id, plan_code) values ('a5900000-0000-0000-0000-000000000001', 'free'), ('b5900000-0000-0000-0000-000000000001', 'free');
insert into branches(id, org_id, name) values ('e5900000-0000-0000-0000-000000000001', 'a5900000-0000-0000-0000-000000000001', 'Main');
insert into accounts(id, org_id, code, name, type) values
 ('d5900000-0000-0000-0000-000000000001','a5900000-0000-0000-0000-000000000001','1100','AR','asset'),
 ('d5900000-0000-0000-0000-000000000002','a5900000-0000-0000-0000-000000000001','4000','Sales','revenue'),
 ('d5900000-0000-0000-0000-000000000003','a5900000-0000-0000-0000-000000000001','2200','Output tax','liability'),
 ('d5900000-0000-0000-0000-000000000004','a5900000-0000-0000-0000-000000000001','1300','Inventory','asset'),
 ('d5900000-0000-0000-0000-000000000005','a5900000-0000-0000-0000-000000000001','5000','COGS','expense'),
 ('d5900000-0000-0000-0000-000000000006','a5900000-0000-0000-0000-000000000001','2100','AP','liability'),
 ('d5900000-0000-0000-0000-000000000007','a5900000-0000-0000-0000-000000000001','1000','Cash','asset'),
 ('d5900000-0000-0000-0000-000000000008','a5900000-0000-0000-0000-000000000001','1410','Input tax','asset');
insert into cashboxes(id, org_id, branch_id, name, currency, account_id) values
 ('f5910000-0000-0000-0000-000000000001','a5900000-0000-0000-0000-000000000001','e5900000-0000-0000-0000-000000000001','Main','USD','d5900000-0000-0000-0000-000000000007');
insert into org_settings(org_id, receivable_account_id, sales_account_id, tax_account_id, inventory_account_id, cogs_account_id, payable_account_id, input_tax_account_id) values
 ('a5900000-0000-0000-0000-000000000001','d5900000-0000-0000-0000-000000000001','d5900000-0000-0000-0000-000000000002','d5900000-0000-0000-0000-000000000003',
  'd5900000-0000-0000-0000-000000000004','d5900000-0000-0000-0000-000000000005','d5900000-0000-0000-0000-000000000006','d5900000-0000-0000-0000-000000000008');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp) values
 ('f5900000-0000-0000-0000-000000000001','a5900000-0000-0000-0000-000000000001','R-1','Kettle','USD',1000,600,0),
 ('f5900000-0000-0000-0000-000000000002','a5900000-0000-0000-0000-000000000001','R-2','Taxed','USD',333,100,1000);
insert into stock_movements(org_id, product_id, branch_id, qty_milli, unit_cost_minor, created_by) values
 ('a5900000-0000-0000-0000-000000000001','f5900000-0000-0000-0000-000000000001','e5900000-0000-0000-0000-000000000001',20000,600,'c5900000-0000-0000-0000-000000000001'),
 ('a5900000-0000-0000-0000-000000000001','f5900000-0000-0000-0000-000000000002','e5900000-0000-0000-0000-000000000001',10000,100,'c5900000-0000-0000-0000-000000000001');
insert into contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash) values
 ('95900000-0000-0000-0000-000000000001','a5900000-0000-0000-0000-000000000001','Rana','customer','USD','c5900000-0000-0000-0000-000000000001','fixture-rana','\x00');

create temp table r(k text primary key, v jsonb);
grant all on r to authenticated;
create temp view line_of as select il.id, i.number from invoice_lines il join invoices i on i.id = il.invoice_id;
grant select on line_of to authenticated;

-- Sale 1: cash, 3 kettles at 1000 (cost 600 each).
select public.test_as('c5900000-0000-0000-0000-000000000001');
insert into r select 'sale1', public.record_shop_trade('a5900000-0000-0000-0000-000000000001','e5900000-0000-0000-0000-000000000001','sales',null,'USD',
  '[{"product_id":"f5900000-0000-0000-0000-000000000001","qty_milli":"3000","unit_minor":"1000"}]','3000','f5910000-0000-0000-0000-000000000001','ret-test-sale-1','2026-04-01');
reset role;
insert into r select 'line1', to_jsonb((select il.id from invoice_lines il where il.invoice_id = (select (v->>'invoice_id')::uuid from r where k='sale1')));

-- 1. Partial cash return of one kettle.
select public.test_as('c5900000-0000-0000-0000-000000000002');
insert into r select 'ret1', public.record_sales_return('a5900000-0000-0000-0000-000000000001', (select (v->>'invoice_id')::uuid from r where k='sale1'),
  jsonb_build_array(jsonb_build_object('invoice_line_id', (select v from r where k='line1'), 'qty_milli', '1000')),
  '1000', 'f5910000-0000-0000-0000-000000000001', 'ret-test-r1-0001', '2026-04-02', 'damaged');
select is((select v->>'number' from r where k='ret1'), 'R2026-000001', 'a cashier records a return with its own number');
select is((select v->>'total_minor' from r where k='ret1'), '1000', 'return value of one unit');
reset role;
select is((select cost_minor from sales_returns where number='R2026-000001'), 600::bigint, 'the unit goes back at the cost it left with');
select is((select sum(qty_milli) from stock_movements where product_id='f5900000-0000-0000-0000-000000000001'), 18000::numeric, '20 - 3 sold + 1 returned');

-- 2. Replay and key reuse.
select public.test_as('c5900000-0000-0000-0000-000000000002');
select is((public.record_sales_return('a5900000-0000-0000-0000-000000000001', (select (v->>'invoice_id')::uuid from r where k='sale1'),
  jsonb_build_array(jsonb_build_object('invoice_line_id', (select v from r where k='line1'), 'qty_milli', '1000')),
  '1000', 'f5910000-0000-0000-0000-000000000001', 'ret-test-r1-0001', '2026-04-02', 'damaged'))->>'replayed', 'true', 'a retry is replayed');
select throws_ok(format($$select public.record_sales_return('a5900000-0000-0000-0000-000000000001', %L,
  jsonb_build_array(jsonb_build_object('invoice_line_id', %s, 'qty_milli', '2000')), '2000', 'f5910000-0000-0000-0000-000000000001', 'ret-test-r1-0001', '2026-04-02', 'damaged')$$,
  (select v->>'invoice_id' from r where k='sale1'), (select v from r where k='line1')), '23505', null, 'the same key with other data is refused');
reset role;
select is((select count(*) from sales_returns where invoice_id = (select (v->>'invoice_id')::uuid from r where k='sale1')), 1::bigint, 'the retry created nothing');

-- 3. Over-return refused; closing return takes the exact remainder.
select public.test_as('c5900000-0000-0000-0000-000000000001');
select throws_ok(format($$select public.record_sales_return('a5900000-0000-0000-0000-000000000001', %L,
  jsonb_build_array(jsonb_build_object('invoice_line_id', %s, 'qty_milli', '3000')), '3000', 'f5910000-0000-0000-0000-000000000001', 'ret-test-over-001', '2026-04-03', null)$$,
  (select v->>'invoice_id' from r where k='sale1'), (select v from r where k='line1')), '22023', null, 'cannot return more than is left');
insert into r select 'ret2', public.record_sales_return('a5900000-0000-0000-0000-000000000001', (select (v->>'invoice_id')::uuid from r where k='sale1'),
  jsonb_build_array(jsonb_build_object('invoice_line_id', (select v from r where k='line1'), 'qty_milli', '2000')),
  '2000', 'f5910000-0000-0000-0000-000000000001', 'ret-test-r2-0001', '2026-04-03', null);
reset role;
select is((select sum(total_minor) from sales_returns where invoice_id = (select (v->>'invoice_id')::uuid from r where k='sale1')), 3000::numeric, 'all returns equal the invoice exactly');
select is((select sum(cost_minor) from sales_returns where invoice_id = (select (v->>'invoice_id')::uuid from r where k='sale1')), 1800::numeric, 'all returned cost equals the cost of sale exactly');
select is((select qty_left from public.sales_return_remaining((select (v->>'invoice_id')::uuid from r where k='sale1'))), 0::bigint, 'nothing left to return');

-- 4. Credit sale: credit reduces what the customer owes, limited to the open amount.
select public.test_as('c5900000-0000-0000-0000-000000000001');
insert into r select 'sale2', public.record_shop_trade('a5900000-0000-0000-0000-000000000001','e5900000-0000-0000-0000-000000000001','sales','95900000-0000-0000-0000-000000000001','USD',
  '[{"product_id":"f5900000-0000-0000-0000-000000000001","qty_milli":"5000","unit_minor":"1000"}]','1500','f5910000-0000-0000-0000-000000000001','ret-test-sale-2','2026-04-05');
reset role;
insert into r select 'line2', to_jsonb((select il.id from invoice_lines il where il.invoice_id = (select (v->>'invoice_id')::uuid from r where k='sale2')));
select public.test_as('c5900000-0000-0000-0000-000000000001');
insert into r select 'ret3', public.record_sales_return('a5900000-0000-0000-0000-000000000001', (select (v->>'invoice_id')::uuid from r where k='sale2'),
  jsonb_build_array(jsonb_build_object('invoice_line_id', (select v from r where k='line2'), 'qty_milli', '2000')),
  '0', null, 'ret-test-r3-0001', '2026-04-06', null);
reset role;
select is((select sum(amount_minor * direction) from contact_transactions where contact_id='95900000-0000-0000-0000-000000000001'), 1500::numeric, 'customer owed 3500, return credit 2000 leaves 1500');
select public.test_as('c5900000-0000-0000-0000-000000000002');
select is((select public.sales_return_context((select (v->>'invoice_id')::uuid from r where k='sale2'))->>'credit_room_minor'), '1500', 'the return screen sees how much can still be credited');
select is((select public.sales_return_context((select (v->>'invoice_id')::uuid from r where k='sale2'))->'lines'->0->>'qty_left'), '3000', 'and what is left to return');
select is((select public.sales_return_context((select (v->>'invoice_id')::uuid from r where k='sale2'))->'lines'->0->>'name'), 'Kettle', 'with the item name');
reset role;
select is((select count(*) from contact_allocations a join contact_transactions t on t.id = a.payment_transaction_id where t.kind = 'credit_note'), 1::bigint, 'the credit note is allocated to the invoice');
select public.test_as('c5900000-0000-0000-0000-000000000001');
select throws_ok(format($$select public.record_sales_return('a5900000-0000-0000-0000-000000000001', %L,
  jsonb_build_array(jsonb_build_object('invoice_line_id', %s, 'qty_milli', '3000')), '0', null, 'ret-test-r4-0001', '2026-04-06', null)$$,
  (select v->>'invoice_id' from r where k='sale2'), (select v from r where k='line2')), '22023', null, 'credit above the open amount must be refunded in cash');
insert into r select 'ret4', public.record_sales_return('a5900000-0000-0000-0000-000000000001', (select (v->>'invoice_id')::uuid from r where k='sale2'),
  jsonb_build_array(jsonb_build_object('invoice_line_id', (select v from r where k='line2'), 'qty_milli', '3000')),
  '1500', 'f5910000-0000-0000-0000-000000000001', 'ret-test-r4-0002', '2026-04-06', null);
reset role;
select is((select sum(amount_minor * direction) from contact_transactions where contact_id='95900000-0000-0000-0000-000000000001'), 0::numeric, 'fully returned credit sale leaves no balance');

-- 5. Taxed and discounted line: partial returns and the closing one sum to the line exactly.
insert into invoices(id, org_id, branch_id, kind, number, currency, issue_date, status, total_minor, paid_minor, created_by) values
 ('15900000-0000-0000-0000-000000000001','a5900000-0000-0000-0000-000000000001','e5900000-0000-0000-0000-000000000001','sales','TAX-1','USD','2026-04-07','draft',0,0,'c5900000-0000-0000-0000-000000000001');
insert into invoice_lines(invoice_id, org_id, product_id, qty_milli, unit_minor, discount_bp, tax_bp) values
 ('15900000-0000-0000-0000-000000000001','a5900000-0000-0000-0000-000000000001','f5900000-0000-0000-0000-000000000002',3000,333,500,1000);
select public.test_as('c5900000-0000-0000-0000-000000000001');
select lives_ok($$select public.post_sales_invoice_pro('15900000-0000-0000-0000-000000000001','1044',null,null,'tax-sale-post-1','f5910000-0000-0000-0000-000000000001')$$, 'taxed invoice posts for 1044');
reset role;
insert into r select 'line3', to_jsonb((select id from invoice_lines where invoice_id='15900000-0000-0000-0000-000000000001'));
select public.test_as('c5900000-0000-0000-0000-000000000001');
insert into r select 't1', public.record_sales_return('a5900000-0000-0000-0000-000000000001','15900000-0000-0000-0000-000000000001',
  jsonb_build_array(jsonb_build_object('invoice_line_id', (select v from r where k='line3'), 'qty_milli', '1000')), '348', 'f5910000-0000-0000-0000-000000000001', 'ret-test-tax-001', '2026-04-08', null);
insert into r select 't2', public.record_sales_return('a5900000-0000-0000-0000-000000000001','15900000-0000-0000-0000-000000000001',
  jsonb_build_array(jsonb_build_object('invoice_line_id', (select v from r where k='line3'), 'qty_milli', '1000')), '348', 'f5910000-0000-0000-0000-000000000001', 'ret-test-tax-002', '2026-04-08', null);
insert into r select 't3', public.record_sales_return('a5900000-0000-0000-0000-000000000001','15900000-0000-0000-0000-000000000001',
  jsonb_build_array(jsonb_build_object('invoice_line_id', (select v from r where k='line3'), 'qty_milli', '1000')), '348', 'f5910000-0000-0000-0000-000000000001', 'ret-test-tax-003', '2026-04-08', null);
reset role;
select is((select string_agg(taxable_minor || '+' || tax_minor, ',' order by number) from sales_returns where invoice_id='15900000-0000-0000-0000-000000000001'),
  '316+32,316+32,317+31', 'partial returns use the line formula; the closing one takes the exact remainder');
select is((select sum(total_minor) from sales_returns where invoice_id='15900000-0000-0000-0000-000000000001'),
  (select total_minor::numeric from invoices where id='15900000-0000-0000-0000-000000000001'), 'three returns sum to the taxed invoice exactly');
select is((select sum(tax_minor) from sales_returns where invoice_id='15900000-0000-0000-0000-000000000001'), 95::numeric, 'output tax fully reversed');

-- 6. Ledger integrity across everything above.
select is((select count(*) from (select 1 from journal_lines where org_id='a5900000-0000-0000-0000-000000000001' group by entry_id, currency having sum(debit) <> sum(credit)) x),
  0::bigint, 'every entry is balanced');
select is((select coalesce(sum(debit) - sum(credit), 0) from journal_lines where account_id='d5900000-0000-0000-0000-000000000002'), 0::numeric,
  'revenue nets to zero after every sale was returned');
select is((select coalesce(sum(debit) - sum(credit), 0) from journal_lines where account_id='d5900000-0000-0000-0000-000000000005'), 0::numeric,
  'cost of goods sold nets to zero after every sale was returned');
select is((select sum(qty_milli) from stock_movements where product_id='f5900000-0000-0000-0000-000000000001'), 20000::numeric, 'stock is back to the start');

-- 7. Guards: cash sale credit, roles, tenant, append-only.
select public.test_as('c5900000-0000-0000-0000-000000000001');
insert into r select 'sale3', public.record_shop_trade('a5900000-0000-0000-0000-000000000001','e5900000-0000-0000-0000-000000000001','sales',null,'USD',
  '[{"product_id":"f5900000-0000-0000-0000-000000000001","qty_milli":"1000","unit_minor":"1000"}]','1000','f5910000-0000-0000-0000-000000000001','ret-test-sale-3','2026-04-09');
reset role;
insert into r select 'line4', to_jsonb((select il.id from invoice_lines il where il.invoice_id = (select (v->>'invoice_id')::uuid from r where k='sale3')));
select public.test_as('c5900000-0000-0000-0000-000000000001');
select throws_ok(format($$select public.record_sales_return('a5900000-0000-0000-0000-000000000001', %L,
  jsonb_build_array(jsonb_build_object('invoice_line_id', %s, 'qty_milli', '1000')), '0', null, 'ret-test-cash-001', '2026-04-09', null)$$,
  (select v->>'invoice_id' from r where k='sale3'), (select v from r where k='line4')), '22023', null, 'a cash sale cannot be returned as credit');
select throws_ok(format($$select public.record_sales_return('a5900000-0000-0000-0000-000000000001', %L,
  jsonb_build_array(jsonb_build_object('invoice_line_id', %s, 'qty_milli', '1000')), '1000', null, 'ret-test-cash-002', '2026-04-09', null)$$,
  (select v->>'invoice_id' from r where k='sale3'), (select v from r where k='line4')), '22023', null, 'a refund needs this branch''s cash box');
select throws_ok(format($$select public.record_sales_return('a5900000-0000-0000-0000-000000000001', %L,
  jsonb_build_array(jsonb_build_object('invoice_line_id', %s, 'qty_milli', '1000')), '1000', 'f5910000-0000-0000-0000-000000000001', 'ret-test-cash-003', '2026-04-09', null)$$,
  (select v->>'invoice_id' from r where k='sale1'), (select v from r where k='line4')), '22023', null, 'a line of another invoice is refused');
select throws_ok(format($$select public.record_sales_return('a5900000-0000-0000-0000-000000000001', %L,
  jsonb_build_array(jsonb_build_object('invoice_line_id', %s, 'qty_milli', '1000')), '1000', 'f5910000-0000-0000-0000-000000000001', 'ret-test-date-001', '2026-04-08', null)$$,
  (select v->>'invoice_id' from r where k='sale3'), (select v from r where k='line4')), '22023', null, 'a return cannot be dated before its invoice');
select public.test_as('c5900000-0000-0000-0000-000000000003');
select throws_ok(format($$select public.record_sales_return('a5900000-0000-0000-0000-000000000001', %L,
  jsonb_build_array(jsonb_build_object('invoice_line_id', %s, 'qty_milli', '1000')), '1000', 'f5910000-0000-0000-0000-000000000001', 'ret-test-view-001', '2026-04-09', null)$$,
  (select v->>'invoice_id' from r where k='sale3'), (select v from r where k='line4')), '42501', null, 'a viewer cannot return');
select public.test_as('c5900000-0000-0000-0000-000000000004');
select throws_ok(format($$select public.record_sales_return('a5900000-0000-0000-0000-000000000001', %L,
  jsonb_build_array(jsonb_build_object('invoice_line_id', %s, 'qty_milli', '1000')), '1000', 'f5910000-0000-0000-0000-000000000001', 'ret-test-forn-001', '2026-04-09', null)$$,
  (select v->>'invoice_id' from r where k='sale3'), (select v from r where k='line4')), '42501', null, 'another organization cannot return');
select is((select count(*) from public.sales_return_remaining((select (v->>'invoice_id')::uuid from r where k='sale3'))), 0::bigint, 'another organization sees no returnable lines');
select is((select count(*) from public.sales_returns), 0::bigint, 'RLS hides other organizations'' returns');
select throws_ok(format($$select public.sales_return_context(%L)$$, (select v->>'invoice_id' from r where k='sale3')), 'P0002', null, 'another organization cannot open the return screen');
reset role;
select throws_ok($$update public.sales_returns set total_minor = 1$$, '55000', null, 'returns are append-only');

select * from finish();
rollback;
