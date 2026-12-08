-- pgTAP: goods bought with the owner's own money (0083) and the four boxes: cash, stock,
-- profit (collected / still in debts, in proportion to payments) and what the shop is worth.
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
 ('c6300000-0000-0000-0000-000000000001', 'owner@t63.local'),
 ('c6300000-0000-0000-0000-000000000002', 'cashier@t63.local'),
 ('c6300000-0000-0000-0000-000000000004', 'owner-b@t63.local');
insert into organizations(id, name, base_currency) values
 ('a6300000-0000-0000-0000-000000000001', 'Boxes A', 'USD'), ('b6300000-0000-0000-0000-000000000001', 'Boxes B', 'USD');
insert into memberships(org_id, user_id, role) values
 ('a6300000-0000-0000-0000-000000000001', 'c6300000-0000-0000-0000-000000000001', 'owner'),
 ('a6300000-0000-0000-0000-000000000001', 'c6300000-0000-0000-0000-000000000002', 'cashier'),
 ('b6300000-0000-0000-0000-000000000001', 'c6300000-0000-0000-0000-000000000004', 'owner');
insert into subscriptions(org_id, plan_code) values ('a6300000-0000-0000-0000-000000000001', 'free'), ('b6300000-0000-0000-0000-000000000001', 'free');
insert into branches(id, org_id, name) values ('e6300000-0000-0000-0000-000000000001', 'a6300000-0000-0000-0000-000000000001', 'Main');
insert into accounts(id, org_id, code, name, type) values
 ('d6300000-0000-0000-0000-000000000001','a6300000-0000-0000-0000-000000000001','1100','AR','asset'),
 ('d6300000-0000-0000-0000-000000000002','a6300000-0000-0000-0000-000000000001','4000','Sales','revenue'),
 ('d6300000-0000-0000-0000-000000000003','a6300000-0000-0000-0000-000000000001','2200','Output tax','liability'),
 ('d6300000-0000-0000-0000-000000000004','a6300000-0000-0000-0000-000000000001','1300','Inventory','asset'),
 ('d6300000-0000-0000-0000-000000000005','a6300000-0000-0000-0000-000000000001','5000','COGS','expense'),
 ('d6300000-0000-0000-0000-000000000006','a6300000-0000-0000-0000-000000000001','2100','AP','liability'),
 ('d6300000-0000-0000-0000-000000000007','a6300000-0000-0000-0000-000000000001','1000','Cash','asset'),
 ('d6300000-0000-0000-0000-000000000008','a6300000-0000-0000-0000-000000000001','1410','Input tax','asset'),
 ('d6300000-0000-0000-0000-000000000009','a6300000-0000-0000-0000-000000000001','3000','Equity','equity');
insert into cashboxes(id, org_id, branch_id, name, currency, account_id) values
 ('f6310000-0000-0000-0000-000000000001','a6300000-0000-0000-0000-000000000001','e6300000-0000-0000-0000-000000000001','Main','USD','d6300000-0000-0000-0000-000000000007');
insert into org_settings(org_id, receivable_account_id, sales_account_id, tax_account_id, inventory_account_id, cogs_account_id, payable_account_id, input_tax_account_id) values
 ('a6300000-0000-0000-0000-000000000001','d6300000-0000-0000-0000-000000000001','d6300000-0000-0000-0000-000000000002','d6300000-0000-0000-0000-000000000003',
  'd6300000-0000-0000-0000-000000000004','d6300000-0000-0000-0000-000000000005','d6300000-0000-0000-0000-000000000006','d6300000-0000-0000-0000-000000000008');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock) values
 ('f6300000-0000-0000-0000-000000000001','a6300000-0000-0000-0000-000000000001','P-1','Kettle','USD',500,300,0,true),
 ('f6300000-0000-0000-0000-000000000002','a6300000-0000-0000-0000-000000000001','P-2','Taxed','USD',500,333,1000,true),
 ('f6300000-0000-0000-0000-000000000003','a6300000-0000-0000-0000-000000000001','P-3','Service','USD',0,250,0,false);
insert into contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash) values
 ('96300000-0000-0000-0000-000000000001','a6300000-0000-0000-0000-000000000001','Supplier S','supplier','USD','c6300000-0000-0000-0000-000000000001','fixture-s63','\x00');

create temp view pline as select il.id, i.id as invoice_id, il.product_id, i.number from invoice_lines il join invoices i on i.id = il.invoice_id;
grant select on pline to authenticated;

select public.test_as('c6300000-0000-0000-0000-000000000001');


create temp table r(k text primary key, v jsonb);
grant all on r to authenticated;

reset role;
insert into accounts(id, org_id, code, name, type) values ('d6300000-0000-0000-0000-000000000010','a6300000-0000-0000-0000-000000000001','6000','Expenses','expense');
insert into contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash) values
 ('96300000-0000-0000-0000-000000000002','a6300000-0000-0000-0000-000000000001','Customer C','customer','USD','c6300000-0000-0000-0000-000000000001','fixture-c63','\x00');
select public.test_as('c6300000-0000-0000-0000-000000000001');

-- 1) Goods bought with the owner's own money: an empty box stays at zero.
select is((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'cash_minor'), '0', 'the box starts empty');
insert into r select 'o1', public.record_owner_funded_purchase('a6300000-0000-0000-0000-000000000001','e6300000-0000-0000-0000-000000000001',null,'USD',
  '[{"product_id":"f6300000-0000-0000-0000-000000000001","qty_milli":"10000","unit_minor":"300"}]','f6310000-0000-0000-0000-000000000001','bx-owner-0001','2026-05-01');
select is((select v->>'owner_funded_minor' from r where k = 'o1'), '3000', 'the owner put in 3000 for 10 kettles at 300');
select is((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'cash_minor'), '0', 'the box is not touched: in 3000 from the owner, out 3000 to the supplier');
select is((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'stock_minor'), '3000', 'the goods are on the shelf at 3000');
select is((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'worth_minor'), '3000', 'the shop is worth the goods');
select is((select (sum(credit) - sum(debit))::bigint from journal_lines where account_id = 'd6300000-0000-0000-0000-000000000009'), 3000::bigint, 'owner''s equity grew by 3000');
select set_config('t.n', (select count(*)::text from journal_entries where org_id = 'a6300000-0000-0000-0000-000000000001'), true);
select is((public.record_owner_funded_purchase('a6300000-0000-0000-0000-000000000001','e6300000-0000-0000-0000-000000000001',null,'USD',
  '[{"product_id":"f6300000-0000-0000-0000-000000000001","qty_milli":"10000","unit_minor":"300"}]','f6310000-0000-0000-0000-000000000001','bx-owner-0001','2026-05-01')->>'replayed'), 'true',
  'a retry is answered from the first result');
select is((select count(*)::text from journal_entries where org_id = 'a6300000-0000-0000-0000-000000000001'), current_setting('t.n'), 'and nothing is recorded twice');
select throws_ok($$select public.record_owner_funded_purchase('a6300000-0000-0000-0000-000000000001','e6300000-0000-0000-0000-000000000001',null,'USD',
  '[{"product_id":"f6300000-0000-0000-0000-000000000001","qty_milli":"1000","unit_minor":"300"}]','f6310000-0000-0000-0000-000000000001','bx-owner-0001','2026-05-01')$$,
  '23505', null, 'the same key with different goods is refused');
select public.test_as('c6300000-0000-0000-0000-000000000002');
select throws_ok($$select public.record_owner_funded_purchase('a6300000-0000-0000-0000-000000000001','e6300000-0000-0000-0000-000000000001',null,'USD',
  '[{"product_id":"f6300000-0000-0000-0000-000000000001","qty_milli":"1000","unit_minor":"300"}]','f6310000-0000-0000-0000-000000000001','bx-owner-cash1','2026-05-01')$$,
  '42501', null, 'a cashier cannot buy');
select throws_ok($$select public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')$$, '42501', null, 'a cashier does not see the boxes');
select public.test_as('c6300000-0000-0000-0000-000000000004');
select throws_ok($$select public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')$$, '42501', null, 'another shop cannot see them');
select throws_ok($$select public.record_owner_funded_purchase('a6300000-0000-0000-0000-000000000001','e6300000-0000-0000-0000-000000000001',null,'USD',
  '[{"product_id":"f6300000-0000-0000-0000-000000000001","qty_milli":"1000","unit_minor":"300"}]','f6310000-0000-0000-0000-000000000001','bx-owner-other','2026-05-01')$$,
  '42501', null, 'another shop cannot buy here');
select public.test_as('c6300000-0000-0000-0000-000000000001');

-- 2) A cash sale: its profit is collected at once.
insert into r select 's1', public.record_shop_trade('a6300000-0000-0000-0000-000000000001','e6300000-0000-0000-0000-000000000001','sales',null,'USD',
  '[{"product_id":"f6300000-0000-0000-0000-000000000001","qty_milli":"1000","unit_minor":"500"}]','500','f6310000-0000-0000-0000-000000000001','bx-sale-0001','2026-05-02');
select is((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'profit_minor'), '200', 'sold one at 500 that cost 300: profit 200');
select is((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'collected_profit_minor'), '200', 'all of it collected (cash sale)');
select is((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'pending_profit_minor'), '0', 'nothing in debts');

-- 3) A sale on credit: its profit waits in the debt and comes in with each payment, in proportion.
insert into r select 's2', public.record_shop_trade('a6300000-0000-0000-0000-000000000001','e6300000-0000-0000-0000-000000000001','sales','96300000-0000-0000-0000-000000000002','USD',
  '[{"product_id":"f6300000-0000-0000-0000-000000000001","qty_milli":"3000","unit_minor":"500"}]','0',null,'bx-sale-0002','2026-05-02');
select is((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'profit_minor'), '800', '3 more at 500 (cost 900): profit 600, 800 in all');
select is((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'pending_profit_minor'), '600', 'the 600 of the credit sale waits in the debt');
select is((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'collected_profit_minor'), '200', 'collected is still 200');
select public.post_contact_payment('96300000-0000-0000-0000-000000000002','receivable','e6300000-0000-0000-0000-000000000001','f6310000-0000-0000-0000-000000000001','USD','500','2026-05-03','bx-pay-00001');
select is((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'pending_profit_minor'), '400', 'a third paid (500 of 1500): 600 × 1000/1500 = 400 left in the debt');
select is((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'collected_profit_minor'), '400', 'and 200 more collected');
select public.post_contact_payment('96300000-0000-0000-0000-000000000002','receivable','e6300000-0000-0000-0000-000000000001','f6310000-0000-0000-0000-000000000001','USD','333','2026-05-03','bx-pay-00002');
select is((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'pending_profit_minor'), '267', 'an uneven payment rounds exactly: 600 × 667/1500 = 266.8 → 267');
select is(((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'collected_profit_minor')::bigint + (public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'pending_profit_minor')::bigint), 800::bigint,
  'collected + in debts = profit, exactly');

-- 4) A partial return on the credit sale (taken off the debt) lowers the profit and the debt together.
insert into r select 'rt', public.record_sales_return('a6300000-0000-0000-0000-000000000001', (select (v->>'invoice_id')::uuid from r where k = 's2'),
  jsonb_build_array(jsonb_build_object('invoice_line_id', (select il.id::text from invoice_lines il where il.invoice_id = (select (v->>'invoice_id')::uuid from r where k = 's2')), 'qty_milli', '1000')),
  '0', null, 'bx-ret-00001', '2026-05-04', null);
select is((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'profit_minor'), '600', 'returning one (500, cost 300) takes 200 off the profit');
select is((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'pending_profit_minor'), '67', 'left owed 167 of 1000: 400 × 167/1000 = 66.8 → 67');
select public.post_contact_payment('96300000-0000-0000-0000-000000000002','receivable','e6300000-0000-0000-0000-000000000001','f6310000-0000-0000-0000-000000000001','USD','167','2026-05-05','bx-pay-00003');
select is((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'pending_profit_minor'), '0', 'fully paid: nothing left in debts');
select is((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'collected_profit_minor'), '600', 'all the profit is collected');

-- 5) An expense; the boxes add up and match the ledger.
select public.post_smart_expense('a6300000-0000-0000-0000-000000000001','e6300000-0000-0000-0000-000000000001','2026-05-05','USD','100','rent','bx-exp-00001');
select is((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'expenses_minor'), '100', 'expenses are shown apart');
select is((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'cash_minor'), (select (sum(debit) - sum(credit))::text from journal_lines where account_id = 'd6300000-0000-0000-0000-000000000007'), 'cash = the cash box account');
select is((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'stock_minor'), (select round(sum(qty_milli::numeric * unit_cost_minor) / 1000)::text from stock_movements where org_id = 'a6300000-0000-0000-0000-000000000001'), 'stock = the stock valuation');
select is((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'other_minor'), '0', 'general = cash + stock + owed to us − owed by us, nothing else');
select is((public.get_shop_boxes('a6300000-0000-0000-0000-000000000001')->>'worth_minor')::bigint,
  (select (sum(credit) - sum(debit))::bigint from journal_lines jl join accounts a on a.id = jl.account_id where jl.org_id = 'a6300000-0000-0000-0000-000000000001' and a.type in ('equity','revenue','expense')),
  'what the shop is worth = owner''s money + profit − expenses');
reset role;
select is((select count(*)::int from (select 1 from journal_lines where org_id = 'a6300000-0000-0000-0000-000000000001' group by entry_id, currency having sum(debit) <> sum(credit)) x), 0, 'every entry is balanced');
select is((select count(*)::int from journal_lines jl join cashboxes cb on cb.account_id = jl.account_id
           where jl.org_id = 'a6300000-0000-0000-0000-000000000001' group by cb.id having sum(jl.debit - jl.credit) < 0), null, 'the box never went below zero');

select * from finish();
rollback;
