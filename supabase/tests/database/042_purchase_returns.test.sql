-- pgTAP: purchase returns (0081) — partial and full, supplier debit note and cash refund, exact
-- rounding closure, stock out at purchase value, balanced ledger, no return of goods already
-- sold, idempotency, roles, tenant scope, append-only, and no cancel after a return.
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
 ('c6200000-0000-0000-0000-000000000001', 'owner@t62.local'),
 ('c6200000-0000-0000-0000-000000000002', 'cashier@t62.local'),
 ('c6200000-0000-0000-0000-000000000004', 'owner-b@t62.local');
insert into organizations(id, name, base_currency) values
 ('a6200000-0000-0000-0000-000000000001', 'PReturns A', 'USD'), ('b6200000-0000-0000-0000-000000000001', 'PReturns B', 'USD');
insert into memberships(org_id, user_id, role) values
 ('a6200000-0000-0000-0000-000000000001', 'c6200000-0000-0000-0000-000000000001', 'owner'),
 ('a6200000-0000-0000-0000-000000000001', 'c6200000-0000-0000-0000-000000000002', 'cashier'),
 ('b6200000-0000-0000-0000-000000000001', 'c6200000-0000-0000-0000-000000000004', 'owner');
insert into subscriptions(org_id, plan_code) values ('a6200000-0000-0000-0000-000000000001', 'free'), ('b6200000-0000-0000-0000-000000000001', 'free');
insert into branches(id, org_id, name) values ('e6200000-0000-0000-0000-000000000001', 'a6200000-0000-0000-0000-000000000001', 'Main');
insert into accounts(id, org_id, code, name, type) values
 ('d6200000-0000-0000-0000-000000000001','a6200000-0000-0000-0000-000000000001','1100','AR','asset'),
 ('d6200000-0000-0000-0000-000000000002','a6200000-0000-0000-0000-000000000001','4000','Sales','revenue'),
 ('d6200000-0000-0000-0000-000000000003','a6200000-0000-0000-0000-000000000001','2200','Output tax','liability'),
 ('d6200000-0000-0000-0000-000000000004','a6200000-0000-0000-0000-000000000001','1300','Inventory','asset'),
 ('d6200000-0000-0000-0000-000000000005','a6200000-0000-0000-0000-000000000001','5000','COGS','expense'),
 ('d6200000-0000-0000-0000-000000000006','a6200000-0000-0000-0000-000000000001','2100','AP','liability'),
 ('d6200000-0000-0000-0000-000000000007','a6200000-0000-0000-0000-000000000001','1000','Cash','asset'),
 ('d6200000-0000-0000-0000-000000000008','a6200000-0000-0000-0000-000000000001','1410','Input tax','asset'),
 ('d6200000-0000-0000-0000-000000000009','a6200000-0000-0000-0000-000000000001','3000','Equity','equity');
insert into cashboxes(id, org_id, branch_id, name, currency, account_id) values
 ('f6210000-0000-0000-0000-000000000001','a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','Main','USD','d6200000-0000-0000-0000-000000000007');
insert into org_settings(org_id, receivable_account_id, sales_account_id, tax_account_id, inventory_account_id, cogs_account_id, payable_account_id, input_tax_account_id) values
 ('a6200000-0000-0000-0000-000000000001','d6200000-0000-0000-0000-000000000001','d6200000-0000-0000-0000-000000000002','d6200000-0000-0000-0000-000000000003',
  'd6200000-0000-0000-0000-000000000004','d6200000-0000-0000-0000-000000000005','d6200000-0000-0000-0000-000000000006','d6200000-0000-0000-0000-000000000008');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock) values
 ('f6200000-0000-0000-0000-000000000001','a6200000-0000-0000-0000-000000000001','P-1','Kettle','USD',500,300,0,true),
 ('f6200000-0000-0000-0000-000000000002','a6200000-0000-0000-0000-000000000001','P-2','Taxed','USD',500,333,1000,true),
 ('f6200000-0000-0000-0000-000000000003','a6200000-0000-0000-0000-000000000001','P-3','Service','USD',0,250,0,false);
insert into contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash) values
 ('96200000-0000-0000-0000-000000000001','a6200000-0000-0000-0000-000000000001','Supplier S','supplier','USD','c6200000-0000-0000-0000-000000000001','fixture-s62','\x00');

create temp table r(k text primary key, v jsonb);
grant all on r to authenticated;
create temp view pline as select il.id, i.id as invoice_id, il.product_id, i.number from invoice_lines il join invoices i on i.id = il.invoice_id;
grant select on pline to authenticated;

select public.test_as('c6200000-0000-0000-0000-000000000001');
-- Opening cash so the cash purchase and refunds never hit the no-negative-cash rule.
select public.post_journal_entry_safe('a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','2026-04-01','opening','pr-open-0001',
  jsonb_build_array(jsonb_build_object('account_id','d6200000-0000-0000-0000-000000000007','currency','USD','debit','100000','credit','0'),
                    jsonb_build_object('account_id','d6200000-0000-0000-0000-000000000009','currency','USD','debit','0','credit','100000')));

-- P1: 10 kettles at 300 from Supplier S, 1000 paid, 2000 owed.
insert into r select 'p1', public.record_shop_trade('a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','purchase',
  '96200000-0000-0000-0000-000000000001','USD','[{"product_id":"f6200000-0000-0000-0000-000000000001","qty_milli":"10000","unit_minor":"300"}]',
  '1000','f6210000-0000-0000-0000-000000000001','pr-test-buy-0001','2026-04-02');
select set_config('t.p1', (select v->>'invoice_id' from r where k = 'p1'), true);
select set_config('t.p1l', (select id::text from pline where invoice_id = current_setting('t.p1')::uuid), true);

select is((public.purchase_return_context(current_setting('t.p1')::uuid)->>'credit_room_minor'), '2000', 'the supplier is owed 2000 on P1');

-- Partial return of 3, all off the supplier balance.
insert into r select 'r1', public.record_purchase_return('a6200000-0000-0000-0000-000000000001', current_setting('t.p1')::uuid,
  jsonb_build_array(jsonb_build_object('invoice_line_id', current_setting('t.p1l'), 'qty_milli', '3000')), '0', null, 'pr-test-ret-0001', '2026-04-03');
select is((select v->>'total_minor' from r where k = 'r1'), '900', 'returning 3 of 10 at 300 is worth 900');
select is((select v->>'debit_minor' from r where k = 'r1'), '900', 'all of it comes off what the shop owes');
select alike((select v->>'number' from r where k = 'r1'), 'PR2026-%', 'numbered as a purchase return');
select is((public.purchase_return_context(current_setting('t.p1')::uuid)->>'credit_room_minor'), '1100', 'the supplier is now owed 1100');
select is((select sum(qty_milli)::bigint from stock_movements where product_id = 'f6200000-0000-0000-0000-000000000001'), 7000::bigint, '7 kettles left on the shelf');

-- Replays.
select is((public.record_purchase_return('a6200000-0000-0000-0000-000000000001', current_setting('t.p1')::uuid,
  jsonb_build_array(jsonb_build_object('invoice_line_id', current_setting('t.p1l'), 'qty_milli', '3000')), '0', null, 'pr-test-ret-0001', '2026-04-03')->>'replayed'),
  'true', 'the same request again is answered from the first one');
select throws_ok(format($$select public.record_purchase_return('a6200000-0000-0000-0000-000000000001', %L::uuid,
  jsonb_build_array(jsonb_build_object('invoice_line_id', %L, 'qty_milli', '2000')), '0', null, 'pr-test-ret-0001', '2026-04-03')$$,
  current_setting('t.p1'), current_setting('t.p1l')), '23505', null, 'the same key with other data is refused');

-- Too much, and debit beyond what is owed.
select throws_ok(format($$select public.record_purchase_return('a6200000-0000-0000-0000-000000000001', %L::uuid,
  jsonb_build_array(jsonb_build_object('invoice_line_id', %L, 'qty_milli', '8000')), '0', null, 'pr-test-ret-0002', '2026-04-03')$$,
  current_setting('t.p1'), current_setting('t.p1l')), '22023', 'return quantity exceeds what is left to return', 'cannot return more than is left');
select throws_ok(format($$select public.record_purchase_return('a6200000-0000-0000-0000-000000000001', %L::uuid,
  jsonb_build_array(jsonb_build_object('invoice_line_id', %L, 'qty_milli', '7000')), '0', null, 'pr-test-ret-0003', '2026-04-03')$$,
  current_setting('t.p1'), current_setting('t.p1l')), '22023', 'debit exceeds what the shop still owes on this purchase; take the rest in cash',
  'what was already paid comes back in cash, not as a debit');

-- Closing return of the remaining 7: 1100 off the balance, 1000 back in cash.
insert into r select 'r2', public.record_purchase_return('a6200000-0000-0000-0000-000000000001', current_setting('t.p1')::uuid,
  jsonb_build_array(jsonb_build_object('invoice_line_id', current_setting('t.p1l'), 'qty_milli', '7000')), '1000', 'f6210000-0000-0000-0000-000000000001', 'pr-test-ret-0004', '2026-04-04');
select is((select (v->>'total_minor') || '/' || (v->>'debit_minor') || '/' || (v->>'refund_minor') from r where k = 'r2'), '2100/1100/1000', 'closing return: 2100 = 1100 off the balance + 1000 cash');
select is((public.purchase_return_context(current_setting('t.p1')::uuid)->>'credit_room_minor'), '0', 'the shop owes nothing on P1 any more');
select is((select coalesce(sum(qty_milli), 0)::bigint from stock_movements where product_id = 'f6200000-0000-0000-0000-000000000001'), 0::bigint, 'no kettles left');
select is((select coalesce(round(sum(qty_milli::numeric * unit_cost_minor) / 1000), 0)::bigint from stock_movements where product_id = 'f6200000-0000-0000-0000-000000000001'),
  0::bigint, 'and no stock value left: out at exactly the purchase value');
select is((select count(*)::int from public.purchase_return_remaining(current_setting('t.p1')::uuid) where qty_left > 0), 0, 'P1 is fully returned');

-- Cancel is no longer possible after a return.
select throws_ok(format($$select public.cancel_purchase('a6200000-0000-0000-0000-000000000001', %L::uuid, 'pr-test-cancel-01', '2026-04-04')$$,
  current_setting('t.p1')), '55000', 'a purchase with returns is cancelled by returning what is left', 'no cancel after a return');

-- Rounding closure: 1.5 at 333 = 500 (499.5 rounded); three returns of 0.5 = 167 + 167 + the 166 left.
insert into r select 'p2', public.record_shop_trade('a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','purchase',
  null,'USD','[{"product_id":"f6200000-0000-0000-0000-000000000002","qty_milli":"1500","unit_minor":"333"}]',
  '500','f6210000-0000-0000-0000-000000000001','pr-test-buy-0002','2026-04-05');
select set_config('t.p2', (select v->>'invoice_id' from r where k = 'p2'), true);
select set_config('t.p2l', (select id::text from pline where invoice_id = current_setting('t.p2')::uuid), true);
select throws_ok(format($$select public.record_purchase_return('a6200000-0000-0000-0000-000000000001', %L::uuid,
  jsonb_build_array(jsonb_build_object('invoice_line_id', %L, 'qty_milli', '500')), '0', null, 'pr-test-ret-0010', '2026-04-05')$$,
  current_setting('t.p2'), current_setting('t.p2l')), '22023', 'a cash purchase is returned with a full cash refund', 'a cash purchase comes back in cash');
select public.record_purchase_return('a6200000-0000-0000-0000-000000000001', current_setting('t.p2')::uuid,
  jsonb_build_array(jsonb_build_object('invoice_line_id', current_setting('t.p2l'), 'qty_milli', '500')), '167', 'f6210000-0000-0000-0000-000000000001', 'pr-test-ret-0011', '2026-04-05');
select public.record_purchase_return('a6200000-0000-0000-0000-000000000001', current_setting('t.p2')::uuid,
  jsonb_build_array(jsonb_build_object('invoice_line_id', current_setting('t.p2l'), 'qty_milli', '500')), '167', 'f6210000-0000-0000-0000-000000000001', 'pr-test-ret-0012', '2026-04-05');
select public.record_purchase_return('a6200000-0000-0000-0000-000000000001', current_setting('t.p2')::uuid,
  jsonb_build_array(jsonb_build_object('invoice_line_id', current_setting('t.p2l'), 'qty_milli', '500')), '166', 'f6210000-0000-0000-0000-000000000001', 'pr-test-ret-0013', '2026-04-05');
select is((select sum(total_minor)::bigint from purchase_returns where invoice_id = current_setting('t.p2')::uuid),
  (select total_minor from invoices where id = current_setting('t.p2')::uuid), 'three returns sum to the purchase total exactly');
select is((select string_agg(total_minor::text, ',' order by number) from purchase_returns where invoice_id = current_setting('t.p2')::uuid), '167,167,166', 'the last return takes exactly what is left');

-- Goods already sold cannot go back.
insert into r select 'p3', public.record_shop_trade('a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','purchase',
  null,'USD','[{"product_id":"f6200000-0000-0000-0000-000000000001","qty_milli":"5000","unit_minor":"300"}]',
  '1500','f6210000-0000-0000-0000-000000000001','pr-test-buy-0003','2026-04-06');
select set_config('t.p3', (select v->>'invoice_id' from r where k = 'p3'), true);
select set_config('t.p3l', (select id::text from pline where invoice_id = current_setting('t.p3')::uuid), true);
select public.record_shop_trade('a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','sales',
  null,'USD','[{"product_id":"f6200000-0000-0000-0000-000000000001","qty_milli":"4000","unit_minor":"500"}]',
  '2000','f6210000-0000-0000-0000-000000000001','pr-test-sale-0001','2026-04-06');
select throws_ok(format($$select public.record_purchase_return('a6200000-0000-0000-0000-000000000001', %L::uuid,
  jsonb_build_array(jsonb_build_object('invoice_line_id', %L, 'qty_milli', '3000')), '900', 'f6210000-0000-0000-0000-000000000001', 'pr-test-ret-0020', '2026-04-06')$$,
  current_setting('t.p3'), current_setting('t.p3l')), '22023', 'insufficient stock to return to the supplier', 'goods already sold cannot go back to the supplier');

-- Unstocked line: back to the purchase expense account, no stock movement.
insert into r select 'p4', public.record_shop_trade('a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','purchase',
  null,'USD','[{"product_id":"f6200000-0000-0000-0000-000000000003","qty_milli":"2000","unit_minor":"250"}]',
  '500','f6210000-0000-0000-0000-000000000001','pr-test-buy-0004','2026-04-07');
select set_config('t.p4', (select v->>'invoice_id' from r where k = 'p4'), true);
select set_config('t.p4l', (select id::text from pline where invoice_id = current_setting('t.p4')::uuid), true);
insert into r select 'r4', public.record_purchase_return('a6200000-0000-0000-0000-000000000001', current_setting('t.p4')::uuid,
  jsonb_build_array(jsonb_build_object('invoice_line_id', current_setting('t.p4l'), 'qty_milli', '2000')), '500', 'f6210000-0000-0000-0000-000000000001', 'pr-test-ret-0030', '2026-04-07');
select is((select count(*)::int from stock_movements where purchase_return_id = (select (v->>'return_id')::uuid from r where k = 'r4')), 0, 'an unstocked item moves no stock');
select is((select credit from journal_lines where entry_id = (select (v->>'journal_entry_id')::uuid from r where k = 'r4') and account_id = 'd6200000-0000-0000-0000-000000000005'),
  500::bigint, 'its value comes off the purchase expense account');

-- Roles and tenants.
select public.test_as('c6200000-0000-0000-0000-000000000002');
select throws_ok(format($$select public.record_purchase_return('a6200000-0000-0000-0000-000000000001', %L::uuid,
  jsonb_build_array(jsonb_build_object('invoice_line_id', %L, 'qty_milli', '1000')), '300', 'f6210000-0000-0000-0000-000000000001', 'pr-test-ret-0040', '2026-04-06')$$,
  current_setting('t.p3'), current_setting('t.p3l')), '42501', null, 'a cashier cannot return purchases');
select public.test_as('c6200000-0000-0000-0000-000000000004');
select throws_ok(format($$select public.record_purchase_return('a6200000-0000-0000-0000-000000000001', %L::uuid,
  jsonb_build_array(jsonb_build_object('invoice_line_id', %L, 'qty_milli', '1000')), '300', null, 'pr-test-ret-0041', '2026-04-06')$$,
  current_setting('t.p3'), current_setting('t.p3l')), '42501', null, 'another shop cannot return this purchase');
select is((select count(*)::int from purchase_returns), 0, 'another shop sees no purchase returns');

-- Books.
reset role;
select is((select count(*)::int from (select entry_id from journal_lines where org_id = 'a6200000-0000-0000-0000-000000000001'
  group by entry_id, currency having sum(debit) <> sum(credit)) x), 0, 'every entry is balanced');
select is((select coalesce(sum(credit - debit), 0)::bigint from journal_lines where account_id = 'd6200000-0000-0000-0000-000000000006'),
  (select coalesce(sum(amount_minor * direction), 0)::bigint from contact_transactions where org_id = 'a6200000-0000-0000-0000-000000000001' and account_side = 'payable'),
  'what the books say the shop owes suppliers equals the supplier ledger');
select is((select coalesce(sum(debit - credit), 0)::bigint from journal_lines where account_id = 'd6200000-0000-0000-0000-000000000004'),
  (select coalesce(round(sum(qty_milli::numeric * unit_cost_minor) / 1000), 0)::bigint from stock_movements where org_id = 'a6200000-0000-0000-0000-000000000001'),
  'the inventory account equals the value of the stock');
select throws_ok($$update purchase_returns set reason = 'x'$$, '55000', null, 'purchase returns cannot be changed');
select throws_ok($$delete from purchase_return_lines$$, '55000', null, 'nor their lines deleted');


-- Review finding: returning after the average cost changed takes goods out at the current average,
-- not the purchase price, so the stock left keeps the right value and the item can still be sold.
reset role;
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock) values
 ('f6200000-0000-0000-0000-000000000004','a6200000-0000-0000-0000-000000000001','P-4','Avg','USD',1000,0,0,true),
 ('f6200000-0000-0000-0000-000000000005','a6200000-0000-0000-0000-000000000001','P-5','Switch','USD',1000,0,0,false);
select public.test_as('c6200000-0000-0000-0000-000000000001');
insert into r select 'a1', public.record_shop_trade('a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','purchase',
  null,'USD','[{"product_id":"f6200000-0000-0000-0000-000000000004","qty_milli":"1000","unit_minor":"1000"}]',
  '1000','f6210000-0000-0000-0000-000000000001','pr-avg-buy-0001','2026-04-10');
insert into r select 'a2', public.record_shop_trade('a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','purchase',
  null,'USD','[{"product_id":"f6200000-0000-0000-0000-000000000004","qty_milli":"1000","unit_minor":"200"}]',
  '200','f6210000-0000-0000-0000-000000000001','pr-avg-buy-0002','2026-04-10');
insert into r select 'a3', public.record_shop_trade('a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','sales',
  null,'USD','[{"product_id":"f6200000-0000-0000-0000-000000000004","qty_milli":"1000","unit_minor":"1000"}]',
  '1000','f6210000-0000-0000-0000-000000000001','pr-avg-sell-0001','2026-04-10');
select set_config('t.a1', (select v->>'invoice_id' from r where k = 'a1'), true);
select set_config('t.cogs0', (select (sum(debit) - sum(credit))::text from journal_lines where account_id = 'd6200000-0000-0000-0000-000000000005'), true);
insert into r select 'a4', public.record_purchase_return('a6200000-0000-0000-0000-000000000001', current_setting('t.a1')::uuid,
  jsonb_build_array(jsonb_build_object('invoice_line_id', (select id::text from pline where invoice_id = current_setting('t.a1')::uuid), 'qty_milli', '1000')),
  '1000', 'f6210000-0000-0000-0000-000000000001', 'pr-avg-ret-0001', '2026-04-11');
select is((select v->>'refund_minor' from r where k = 'a4'), '1000', 'the supplier refunds the 1000 paid');
select is((select (sum(qty_milli)::bigint, round(sum(qty_milli::numeric * unit_cost_minor) / 1000)::bigint)::text
           from stock_movements where product_id = 'f6200000-0000-0000-0000-000000000004'), '(0,0)',
          'no units and no value are left: the unit left at the average cost (600), not at 1000');
select is((select (sum(debit) - sum(credit))::bigint from journal_lines where account_id = 'd6200000-0000-0000-0000-000000000005'),
          current_setting('t.cogs0')::bigint - 400, 'the 400 refunded above the shelf value lowers cost of goods sold');
insert into r select 'a5', public.record_shop_trade('a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','purchase',
  null,'USD','[{"product_id":"f6200000-0000-0000-0000-000000000004","qty_milli":"1000","unit_minor":"300"}]',
  '300','f6210000-0000-0000-0000-000000000001','pr-avg-buy-0003','2026-04-12');
select lives_ok($$ select public.record_shop_trade('a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','sales',
  null,'USD','[{"product_id":"f6200000-0000-0000-0000-000000000004","qty_milli":"1000","unit_minor":"1000"}]',
  '1000','f6210000-0000-0000-0000-000000000001','pr-avg-sell-0002','2026-04-12') $$, 'the item can still be sold afterwards');

-- Review finding: an item bought untracked and tracked since goes back to expense, and the stock
-- bought after the switch is not touched.
insert into r select 's1', public.record_shop_trade('a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','purchase',
  null,'USD','[{"product_id":"f6200000-0000-0000-0000-000000000005","qty_milli":"2000","unit_minor":"100"}]',
  '200','f6210000-0000-0000-0000-000000000001','pr-sw-buy-0001','2026-04-13');
reset role;
update products set track_stock = true where id = 'f6200000-0000-0000-0000-000000000005';
select public.test_as('c6200000-0000-0000-0000-000000000001');
insert into r select 's2', public.record_shop_trade('a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','purchase',
  null,'USD','[{"product_id":"f6200000-0000-0000-0000-000000000005","qty_milli":"5000","unit_minor":"100"}]',
  '500','f6210000-0000-0000-0000-000000000001','pr-sw-buy-0002','2026-04-13');
select set_config('t.s1', (select v->>'invoice_id' from r where k = 's1'), true);
insert into r select 's3', public.record_purchase_return('a6200000-0000-0000-0000-000000000001', current_setting('t.s1')::uuid,
  jsonb_build_array(jsonb_build_object('invoice_line_id', (select id::text from pline where invoice_id = current_setting('t.s1')::uuid), 'qty_milli', '2000')),
  '200', 'f6210000-0000-0000-0000-000000000001', 'pr-sw-ret-0001', '2026-04-13');
select is((select sum(qty_milli)::bigint from stock_movements where product_id = 'f6200000-0000-0000-0000-000000000005'), 5000::bigint,
          'the 5 tracked units bought later stay on the shelf');
select is((select count(*)::int from journal_lines jl join purchase_returns pr on pr.journal_entry_id = jl.entry_id
           where pr.id = (select (v->>'return_id')::uuid from r where k = 's3') and jl.account_id = 'd6200000-0000-0000-0000-000000000004'), 0,
          'the return of the untracked purchase does not touch inventory');

reset role;
select is((select sum(debit) - sum(credit) from journal_lines where account_id = 'd6200000-0000-0000-0000-000000000004'),
          (select round(sum(qty_milli::numeric * unit_cost_minor) / 1000) from stock_movements where org_id = 'a6200000-0000-0000-0000-000000000001'),
          'after everything, the inventory account equals the stock value exactly');
select is((select count(*)::int from (select 1 from journal_lines where org_id = 'a6200000-0000-0000-0000-000000000001'
           group by entry_id, currency having sum(debit) <> sum(credit)) x), 0, 'every entry is balanced');

select * from finish();
rollback;
