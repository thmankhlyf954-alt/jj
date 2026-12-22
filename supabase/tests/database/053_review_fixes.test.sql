-- 0091: goods come back with their own cost and purchase, the switch to the lira keeps each receipt's cost,
-- the shop's day is Damascus's day everywhere, and a returned sale leaves no profit in dollars.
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
 ('c7300000-0000-0000-0000-000000000001', 'owner@t73.local'), ('c7300000-0000-0000-0000-000000000002', 'other@t73.local'), ('c7300000-0000-0000-0000-000000000003', 'cashier@t73.local');
insert into organizations(id, name, base_currency) values
 ('a7300000-0000-0000-0000-000000000001', 'Reports A', 'SYP'), ('b7300000-0000-0000-0000-000000000001', 'Reports B', 'SYP');
insert into memberships(org_id, user_id, role) values
 ('a7300000-0000-0000-0000-000000000001', 'c7300000-0000-0000-0000-000000000001', 'owner'),
 ('b7300000-0000-0000-0000-000000000001', 'c7300000-0000-0000-0000-000000000002', 'owner'),
 ('a7300000-0000-0000-0000-000000000001', 'c7300000-0000-0000-0000-000000000003', 'cashier');
insert into subscriptions(org_id, plan_code) values ('a7300000-0000-0000-0000-000000000001', 'free'), ('b7300000-0000-0000-0000-000000000001', 'free');
insert into branches(id, org_id, name) values
 ('e7300000-0000-0000-0000-000000000001', 'a7300000-0000-0000-0000-000000000001', 'Main'),
 ('e7300000-0000-0000-0000-000000000002', 'a7300000-0000-0000-0000-000000000001', 'Second');
insert into accounts(id, org_id, code, name, type) values
 ('d7300000-0000-0000-0000-000000000001','a7300000-0000-0000-0000-000000000001','1100','AR','asset'),
 ('d7300000-0000-0000-0000-000000000002','a7300000-0000-0000-0000-000000000001','4000','Sales','revenue'),
 ('d7300000-0000-0000-0000-000000000003','a7300000-0000-0000-0000-000000000001','2200','Output tax','liability'),
 ('d7300000-0000-0000-0000-000000000004','a7300000-0000-0000-0000-000000000001','1300','Inventory','asset'),
 ('d7300000-0000-0000-0000-000000000005','a7300000-0000-0000-0000-000000000001','5000','COGS','expense'),
 ('d7300000-0000-0000-0000-000000000006','a7300000-0000-0000-0000-000000000001','2100','AP','liability'),
 ('d7300000-0000-0000-0000-000000000007','a7300000-0000-0000-0000-000000000001','1000','Cash','asset'),
 ('d7300000-0000-0000-0000-000000000008','a7300000-0000-0000-0000-000000000001','1410','Input tax','asset'),
 ('d7300000-0000-0000-0000-000000000009','a7300000-0000-0000-0000-000000000001','3100','Capital','equity'),
 ('d7300000-0000-0000-0000-00000000000a','a7300000-0000-0000-0000-000000000001','6000','Expenses','expense');
insert into cashboxes(id, org_id, branch_id, name, currency, account_id) values
 ('f7310000-0000-0000-0000-000000000001','a7300000-0000-0000-0000-000000000001','e7300000-0000-0000-0000-000000000001','Main','SYP','d7300000-0000-0000-0000-000000000007');
insert into org_settings(org_id, receivable_account_id, sales_account_id, tax_account_id, inventory_account_id, cogs_account_id, payable_account_id, input_tax_account_id) values
 ('a7300000-0000-0000-0000-000000000001','d7300000-0000-0000-0000-000000000001','d7300000-0000-0000-0000-000000000002','d7300000-0000-0000-0000-000000000003',
  'd7300000-0000-0000-0000-000000000004','d7300000-0000-0000-0000-000000000005','d7300000-0000-0000-0000-000000000006','d7300000-0000-0000-0000-000000000008');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock)
  select ('f7300000-0000-0000-0000-00000000000' || i)::uuid, 'a7300000-0000-0000-0000-000000000001', 'R-' || i, 'Item ' || i, 'SYP', 500, 0, 0, true
  from generate_series(1, 9) i;

insert into contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash) values
 ('97300000-0000-0000-0000-000000000001','a7300000-0000-0000-0000-000000000001','Rana','customer','SYP','c7300000-0000-0000-0000-000000000001','fixture-r73','\x00');
-- 1 USD = 100 pounds in April, 200 from 1 May.
insert into exchange_rates(org_id, base_currency, quote_currency, rate, rate_date, source, created_by) values
 ('a7300000-0000-0000-0000-000000000001','USD','SYP',100,'2026-04-01','manual','c7300000-0000-0000-0000-000000000001'),
 ('a7300000-0000-0000-0000-000000000001','USD','SYP',200,'2026-05-01','manual','c7300000-0000-0000-0000-000000000001');

create function pg_temp.entry(p_date date, p_debit int, p_credit int, p_amount bigint, p_key text) returns uuid language sql as $$
  select public.post_journal_entry_safe('a7300000-0000-0000-0000-000000000001', 'e7300000-0000-0000-0000-000000000001', p_date, p_key, p_key, jsonb_build_array(
    jsonb_build_object('account_id', 'd7300000-0000-0000-0000-00000000000' || to_hex(p_debit), 'currency', 'SYP', 'debit', p_amount::text, 'credit', '0'),
    jsonb_build_object('account_id', 'd7300000-0000-0000-0000-00000000000' || to_hex(p_credit), 'currency', 'SYP', 'debit', '0', 'credit', p_amount::text))) $$;
create function pg_temp.trade(p_kind text, p_contact uuid, p_qty bigint, p_unit bigint, p_paid bigint, p_date date, p_key text) returns uuid language sql as $$
  select (public.record_shop_trade('a7300000-0000-0000-0000-000000000001', 'e7300000-0000-0000-0000-000000000001', p_kind, p_contact, 'SYP',
    jsonb_build_array(jsonb_build_object('product_id', 'f7300000-0000-0000-0000-000000000001', 'qty_milli', p_qty::text, 'unit_minor', p_unit::text)),
    p_paid::text, case when p_paid > 0 then 'f7310000-0000-0000-0000-000000000001'::uuid end, p_key, p_date)->>'invoice_id')::uuid $$;
create function pg_temp.sale(p_item int, p_qty bigint, p_unit bigint, p_kind text, p_date date, p_key text) returns uuid language sql as $$
  select (public.record_shop_trade('a7300000-0000-0000-0000-000000000001', 'e7300000-0000-0000-0000-000000000001', p_kind, null, 'SYP',
    jsonb_build_array(jsonb_build_object('product_id', 'f7300000-0000-0000-0000-00000000000' || p_item, 'qty_milli', p_qty::text, 'unit_minor', p_unit::text)),
    round(p_qty::numeric * p_unit / 1000)::text, 'f7310000-0000-0000-0000-000000000001', p_key, p_date)->>'invoice_id')::uuid $$;
create function pg_temp.back(p_kind text, p_invoice uuid, p_qty bigint, p_refund bigint, p_date date, p_key text) returns void language plpgsql as $$
declare l jsonb := (select jsonb_build_array(jsonb_build_object('invoice_line_id', id::text, 'qty_milli', p_qty::text)) from public.invoice_lines where invoice_id = p_invoice);
begin
  if p_kind = 'sales' then
    perform public.record_sales_return('a7300000-0000-0000-0000-000000000001', p_invoice, l, p_refund::text, 'f7310000-0000-0000-0000-000000000001', p_key, p_date);
  else
    perform public.record_purchase_return('a7300000-0000-0000-0000-000000000001', p_invoice, l, p_refund::text, 'f7310000-0000-0000-0000-000000000001', p_key, p_date);
  end if;
end $$;
create function pg_temp.layers(p_product uuid) returns text language sql as $$
  select coalesce(string_agg(remaining_milli || '@' || trim_scale(remaining_value / remaining_milli), ' ' order by queue_no, age_no, id), '-')
  from public.stock_cost_layers where product_id = p_product and remaining_milli > 0 $$;
create function pg_temp.item(i int) returns uuid language sql as $$ select ('f7300000-0000-0000-0000-00000000000' || i)::uuid $$;
create function pg_temp.acct(p_n int) returns bigint language sql as $$
  select coalesce(sum(debit - credit), 0)::bigint from public.journal_lines where account_id = ('d7300000-0000-0000-0000-00000000000' || p_n)::uuid $$;
create function pg_temp.drift() returns bigint language sql as $$
  select count(*) from (select product_id, branch_id, sum(qty_milli) q, sum(qty_milli::numeric * unit_cost_minor) v from public.stock_movements group by 1, 2) m
  full join (select product_id, branch_id, sum(remaining_milli) q, sum(remaining_value) v from public.stock_cost_layers group by 1, 2) l
    on l.product_id = m.product_id and l.branch_id is not distinct from m.branch_id
  where coalesce(m.q, 0) <> coalesce(l.q, 0) or coalesce(m.v, 0) <> coalesce(l.v, 0) $$;

select public.test_as('c7300000-0000-0000-0000-000000000001');
select pg_temp.entry('2026-04-01', 7, 9, 5000000, 'capital-0001');

-- 1. Goods a customer brought back still belong to the purchase they came from.
select set_config('t.pa', pg_temp.sale(1, 1000, 50, 'purchase', '2026-05-01', 'fix-buy-001')::text, true);
select set_config('t.sa', pg_temp.sale(1, 1000, 900, 'sales', '2026-05-01', 'fix-sell-001')::text, true);
select set_config('t.pb', pg_temp.sale(1, 1000, 300, 'purchase', '2026-05-01', 'fix-buy-002')::text, true);
select set_config('t.sb', pg_temp.sale(1, 1000, 900, 'sales', '2026-05-01', 'fix-sell-002')::text, true);
select pg_temp.back('sales', current_setting('t.sa')::uuid, 1000, 900, '2026-05-02', 'fix-sret-001');
select pg_temp.back('sales', current_setting('t.sb')::uuid, 1000, 900, '2026-05-02', 'fix-sret-002');
select set_config('t.c', pg_temp.acct(5)::text, true);
select pg_temp.back('purchase', current_setting('t.pb')::uuid, 1000, 300, '2026-05-02', 'fix-pret-001');
select is(pg_temp.layers(pg_temp.item(1)), '1000@50', 'the second purchase went back to its supplier; the first stays');
select is(pg_temp.acct(5), current_setting('t.c')::bigint, 'at its own cost: no profit or loss');

-- 2. A sale over two receipts, returned in part: as if only the rest had been sold.
select pg_temp.sale(2, 10000, 100, 'purchase', '2026-05-01', 'fix-buy-003');
select pg_temp.sale(2, 10000, 200, 'purchase', '2026-05-01', 'fix-buy-004');
select set_config('t.s2', pg_temp.sale(2, 20000, 900, 'sales', '2026-05-01', 'fix-sell-003')::text, true);
select set_config('t.c', pg_temp.acct(5)::text, true);
select pg_temp.back('sales', current_setting('t.s2')::uuid, 10000, 9000, '2026-05-02', 'fix-sret-003');
select is(pg_temp.layers(pg_temp.item(2)), '10000@200', 'the last goods to leave come back first, at what they cost');
select is(pg_temp.acct(5) - current_setting('t.c')::bigint, -2000::bigint, 'and the ledger says the same');
select pg_temp.back('sales', current_setting('t.s2')::uuid, 4000, 3600, '2026-05-02', 'fix-sret-004');
select is(pg_temp.layers(pg_temp.item(2)), '4000@100 10000@200', 'then the older ones, which leave first again');
select pg_temp.back('sales', current_setting('t.s2')::uuid, 6000, 5400, '2026-05-02', 'fix-sret-005');
select is(pg_temp.layers(pg_temp.item(2)), '4000@100 6000@100 10000@200', 'returned in full: every receipt is back');
select is(pg_temp.acct(5), current_setting('t.c')::bigint - 3000, 'the whole cost is back');

-- 3. Fractions: many small returns give back exactly what left.
select pg_temp.sale(3, 3000, 7, 'purchase', '2026-05-01', 'fix-buy-005');
select pg_temp.sale(3, 4000, 11, 'purchase', '2026-05-01', 'fix-buy-006');
select set_config('t.c', pg_temp.acct(5)::text, true);
select set_config('t.s3', pg_temp.sale(3, 6500, 1000, 'sales', '2026-05-01', 'fix-sell-004')::text, true);
select pg_temp.back('sales', current_setting('t.s3')::uuid, 650, 650, '2026-05-02', 'fix-sret-1' || lpad(i::text, 2, '0')) from generate_series(1, 10) i;
select is(pg_temp.acct(5), current_setting('t.c')::bigint, 'ten returns of a tenth: the cost is back to the last unit');

-- 4. Barcode receipts of a fraction of a cheap item keep the inventory account equal to the stock.
select public.barcode_stock_in('a7300000-0000-0000-0000-000000000001', 'e7300000-0000-0000-0000-000000000001', 'BC-1', 'Cheap', 'SYP', '5', '1', '1500', true, 'fix-bar-' || i) from generate_series(1, 20) i;
select is(pg_temp.acct(4)::numeric, (select sum(qty_milli::numeric * unit_cost_minor) / 1000 from public.stock_movements where org_id = 'a7300000-0000-0000-0000-000000000001'), 'inventory account = stock value');
select is(pg_temp.drift(), 0::bigint, 'layers = movements');

-- 5. A sale at 100 to the dollar, returned in full at 200: nothing earned, in dollars too. The same for a cancelled expense.
select pg_temp.sale(4, 1000, 10000, 'purchase', '2026-04-02', 'fix-buy-007');
select set_config('t.s4', pg_temp.sale(4, 1000, 30000, 'sales', '2026-04-03', 'fix-sell-005')::text, true);
select pg_temp.back('sales', current_setting('t.s4')::uuid, 1000, 30000, '2026-06-01', 'fix-sret-006');
select set_config('t.x', pg_temp.entry('2026-04-04', 10, 7, 4000, 'expense-0001')::text, true);
select public.reverse_journal_entry(current_setting('t.x')::uuid, 'fix-cancel-001', 'cancelled', '2026-06-01');
select is((select jsonb_object_agg(a->>'code', a->>'usd_minor') from jsonb_array_elements(public.get_profit_loss_usd('a7300000-0000-0000-0000-000000000001', 'SYP', '2026-04-01', '2026-04-30')->'accounts') a),
  '{"4000": "300", "5000": "100", "6000": "40"}'::jsonb, 'April in dollars, at 100');
select is((select jsonb_object_agg(a->>'code', a->>'usd_minor') from jsonb_array_elements(public.get_profit_loss_usd('a7300000-0000-0000-0000-000000000001', 'SYP', '2026-06-01', '2026-06-30')->'accounts') a),
  '{"4000": "-300", "5000": "-100", "6000": "-40"}'::jsonb, 'June takes back the same dollars');

-- 5b. A sale from before the first saved rate, returned later: the period still has its dollars.
select pg_temp.sale(6, 1000, 10000, 'purchase', '2026-03-02', 'fix-buy-009');
select set_config('t.s6', pg_temp.sale(6, 1000, 30000, 'sales', '2026-03-03', 'fix-sell-006')::text, true);
reset role;
alter table public.journal_entries disable trigger user;
update public.journal_entries set fx_rate = null, fx_quote = null where org_id = 'a7300000-0000-0000-0000-000000000001' and entry_date < '2026-04-01';
alter table public.journal_entries enable trigger user;
select public.test_as('c7300000-0000-0000-0000-000000000001');
select pg_temp.back('sales', current_setting('t.s6')::uuid, 1000, 30000, '2026-07-01', 'fix-sret-007');
select is(public.get_profit_loss_usd('a7300000-0000-0000-0000-000000000001', 'SYP', '2026-07-01', '2026-07-31')->>'unrated', '0', 'the return counts at its own day when the sale has no rate');

-- 5c. A purchase of something not kept in stock is an expense; cancelled at another rate it leaves nothing.
reset role;
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock) values
 ('f7300000-0000-0000-0000-0000000000aa', 'a7300000-0000-0000-0000-000000000001', 'R-S', 'Service', 'SYP', 500, 0, 0, false);
select public.test_as('c7300000-0000-0000-0000-000000000001');
select set_config('t.p9', (public.record_shop_trade('a7300000-0000-0000-0000-000000000001', 'e7300000-0000-0000-0000-000000000001', 'purchase', null, 'SYP',
  '[{"product_id":"f7300000-0000-0000-0000-0000000000aa","qty_milli":"1000","unit_minor":"10000"}]', '10000', 'f7310000-0000-0000-0000-000000000001', 'fix-buy-010', '2026-04-20')->>'invoice_id'), true);
reset role;
create temp table before5c as select id from journal_entries;
grant select on before5c to authenticated;
select public.test_as('c7300000-0000-0000-0000-000000000001');
select public.cancel_purchase('a7300000-0000-0000-0000-000000000001', current_setting('t.p9')::uuid, 'fix-cancel-003', public.shop_today());
select is((select a->>'usd_minor' from jsonb_array_elements(public.get_profit_loss_usd('a7300000-0000-0000-0000-000000000001', 'SYP', public.shop_today(), public.shop_today())->'accounts') a where a->>'code' = '5000'),
  '-100', 'a purchase of 10,000 at 100, cancelled at 200: 1.00 dollar comes back, as it went');

-- 5d. A first return recorded at the average, before 0091: the rest is spread evenly, never at zero.
select pg_temp.sale(7, 10000, 100, 'purchase', '2026-05-01', 'fix-buy-011');
select pg_temp.sale(7, 10000, 1, 'purchase', '2026-05-01', 'fix-buy-012');
select set_config('t.s7', pg_temp.sale(7, 20000, 900, 'sales', '2026-05-01', 'fix-sell-007')::text, true);
select pg_temp.back('sales', current_setting('t.s7')::uuid, 10000, 9000, '2026-05-02', 'fix-sret-008');
reset role;
do $$ declare t text; begin
  for t in select tgname from pg_trigger where tgrelid = 'public.sales_return_lines'::regclass and not tgisinternal loop execute format('alter table public.sales_return_lines disable trigger %I', t); end loop;
end $$;
update public.sales_return_lines set cost_minor = 505 where product_id = pg_temp.item(7);
select public.test_as('c7300000-0000-0000-0000-000000000001');
select pg_temp.back('sales', current_setting('t.s7')::uuid, 4000, 3600, '2026-05-02', 'fix-sret-009');
select is((select cost_minor from public.sales_return_lines where product_id = pg_temp.item(7) order by id desc limit 1), 202::bigint, '4 of the 10 left: 4/10 of the 505 left');

-- 6. The switch to the lira keeps what each receipt cost.
reset role;
insert into auth.users(id, email) values ('c7300000-0000-0000-0000-000000000004', 'dollar@t73.local');
select public.test_as('c7300000-0000-0000-0000-000000000004');
select set_config('t.org', public.create_organization('Dollar shop 053', 'USD')::text, true);
select set_config('t.br', (select id::text from public.branches where org_id = current_setting('t.org')::uuid), true);
reset role;
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor) values
 ('f7320000-0000-0000-0000-000000000001', current_setting('t.org')::uuid, 'L-1', 'Two receipts', 'USD', 1000, 700),
 ('f7320000-0000-0000-0000-000000000002', current_setting('t.org')::uuid, 'L-2', 'Fractions', 'USD', 1000, 700);
select public.test_as('c7300000-0000-0000-0000-000000000004');
select public.record_opening_stock(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'f7320000-0000-0000-0000-000000000001', '10000', '100', public.shop_today(), 'lira-open-1');
select public.record_opening_stock(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'f7320000-0000-0000-0000-000000000001', '10000', '200', public.shop_today(), 'lira-open-2');
select public.record_opening_stock(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'f7320000-0000-0000-0000-000000000002', q, c, public.shop_today(), 'lira-open-' || q)
  from (values ('1337', '101'), ('777', '3'), ('2501', '77')) x(q, c);
select is(public.switch_shop_to_lira(current_setting('t.org')::uuid, '100')->>'switched', 'true', 'switched');
select set_config('t.l1', (select id::text from public.products where org_id = current_setting('t.org')::uuid and sku = 'L-1'), true);
select is(pg_temp.layers(current_setting('t.l1')::uuid), '10000@10000 10000@20000', 'ten at the first price, ten at the second');
select is((select count(*) from (select public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'sales', null, 'SYP',
  jsonb_build_array(jsonb_build_object('product_id', current_setting('t.l1'), 'qty_milli', '10000', 'unit_minor', '50000')), '500000',
  public.ensure_shop_cashbox(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'SYP'), 'lira-sell-1', public.shop_today())) x), 1::bigint, 'ten sold');
select is((select sum(-qty_milli * unit_cost_minor) / 1000 from public.stock_movements where product_id = current_setting('t.l1')::uuid and invoice_id is not null)::bigint, 100000::bigint, 'they cost 10 x 1.00 dollar at 100, not the average');
select is(pg_temp.drift(), 0::bigint, 'layers = movements after the switch, fractions included');
reset role;
select is((select count(*) from public.stock_cost_layers where remaining_value < 0 or remaining_value <> trunc(remaining_value)), 0::bigint, 'whole, never negative');

-- 7. Between midnight and 3 in Damascus the UTC day is still yesterday. Every date the server fills in is the shop's day.
create or replace function public.shop_today() returns date language sql stable set search_path = pg_catalog as $$ select date '2031-01-05' $$;
select public.test_as('c7300000-0000-0000-0000-000000000001');
select public.record_cash_count('a7300000-0000-0000-0000-000000000001', 'f7310000-0000-0000-0000-000000000001', '100', 'fix-count-001', 'short');
select is((select max(entry_date) from public.journal_entries where org_id = 'a7300000-0000-0000-0000-000000000001'), '2031-01-05'::date, 'a till count');
select set_config('t.y', pg_temp.entry('2026-06-02', 10, 7, 50, 'expense-0002')::text, true);
select set_config('t.r', public.reverse_journal_entry(current_setting('t.y')::uuid, 'fix-cancel-002', 'cancelled', null)::text, true);
select is((select entry_date from public.journal_entries where reverses_entry_id = current_setting('t.y')::uuid), '2031-01-05'::date, 'a cancelled expense');
select set_config('t.nd', pg_temp.sale(5, 1000, 100, 'purchase', null, 'fix-buy-008')::text, true);
select is((select issue_date from public.invoices where id = current_setting('t.nd')::uuid), '2031-01-05'::date, 'a purchase without a date');
reset role;
select is((select string_agg(proname, ', ' order by proname) from pg_proc where pronamespace = 'public'::regnamespace
  and regexp_replace(prosrc, '--[^\n]*', '', 'g') ~* '\mcurrent_date\M|now\(\) at time zone ''utc''\)::date'), null, 'no function takes the UTC day');
select is((select count(*) from (select 1 from public.journal_lines group by entry_id, currency having sum(debit) <> sum(credit)) x), 0::bigint, 'every entry balances');
select * from finish();
rollback;
