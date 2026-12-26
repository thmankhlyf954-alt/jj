-- pgTAP: a slip in a count among goods of another cost, and a purchase cancelled or returned after a count took its goods (0106).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
insert into auth.users(id, email) values ('c6900000-0000-0000-0000-000000000001', 'owner@t69.local');
select set_config('request.jwt.claims', '{"sub":"c6900000-0000-0000-0000-000000000001","role":"authenticated"}', true), set_config('request.jwt.claim.sub', 'c6900000-0000-0000-0000-000000000001', true);
set local role authenticated;
select set_config('t.org', public.create_organization('Count 069', 'SYP')::text, true);
create function pg_temp.o() returns uuid language sql as $$select current_setting('t.org')::uuid$$;
create temp table k as select (select id from public.branches where org_id = pg_temp.o() limit 1) b,
  public.create_contact(pg_temp.o(), 'Supp', 'supplier', 'SYP', null, null, '0', null, null, null, null, (select id from public.branches where org_id = pg_temp.o() limit 1), 'contact-069-1') v;
create function pg_temp.item(n text) returns uuid language sql as $$select public.save_product(pg_temp.o(), null, n, n, null, 'unit', 'SYP', '30000', '5000', true, null)$$;
create function pg_temp.cnt(p uuid, qty text, cost text, key text, day int) returns jsonb language sql as $$
  select public.record_inventory_adjustment(pg_temp.o(), (select b from k), p, qty, cost, 'count', public.shop_today() + day, key)$$;
create function pg_temp.buy(p uuid, key text) returns uuid language sql as $$
  select (public.record_shop_trade(pg_temp.o(), (select b from k), 'purchase', (select v from k), 'SYP',
    jsonb_build_array(jsonb_build_object('product_id', p, 'qty_milli', '10000', 'unit_minor', '20000')), '0', null, key) ->> 'invoice_id')::uuid$$;
create function pg_temp.profit() returns text language sql as $$select public.get_shop_boxes(pg_temp.o(), 'SYP') ->> 'profit_minor'$$;
create function pg_temp.sound() returns boolean language sql as $$
  select (public.get_shop_boxes(pg_temp.o(), 'SYP') ->> 'stock_minor')::numeric = (select coalesce(round(sum(qty_milli::numeric * unit_cost_minor) / 1000), 0) from public.stock_movements where org_id = pg_temp.o())$$;

-- A hundred typed for ten, over older and dearer goods.
create temp table a as select pg_temp.item('A') p;
select public.record_opening_stock(pg_temp.o(), (select b from k), p, '10000', '20000', public.shop_today() - 1, 'open-069-1') from a;
select pg_temp.cnt(p, '100000', '5000', 'slip-069-1', 0) from a;
select pg_temp.cnt(p, '-90000', null, 'slip-069-2', 0) from a;
select is(pg_temp.profit(), '0', 'the slip leaves neither loss nor profit');

-- The goods of a purchase counted off by a slip; then the purchase is cancelled.
create temp table c as select pg_temp.item('C') p;
create temp table ci as select pg_temp.buy(p, 'buy-069-1') i from c;
select public.record_opening_stock(pg_temp.o(), (select b from k), p, '40000', '5000', public.shop_today(), 'open-069-2') from c;
select pg_temp.cnt(p, '-10000', null, 'slip-069-3', 0) from c;
select is(pg_temp.profit(), '0', 'a slip again');
select public.cancel_purchase(pg_temp.o(), i, 'cancel-069-1', public.shop_today()) from ci;
select is(pg_temp.profit(), '0', 'the purchase cancelled: no profit without a sale');
select is((public.cancel_purchase(pg_temp.o(), i, 'cancel-069-1', public.shop_today()) ->> 'replayed'), 'true', 'sent again') from ci;
select is(pg_temp.profit(), '0', 'and nothing twice');

-- Really lost: the loss stands, at what is truly missing.
create temp table d as select pg_temp.item('D') p;
create temp table di as select pg_temp.buy(p, 'buy-069-2') i from d;
select public.record_opening_stock(pg_temp.o(), (select b from k), p, '40000', '5000', public.shop_today(), 'open-069-3') from d;
select pg_temp.cnt(p, '-10000', null, 'lost-069-1', 1) from d;
select is(pg_temp.profit(), '-200000', 'ten lost the next day, of the dearer ones');
select public.cancel_purchase(pg_temp.o(), i, 'cancel-069-2', public.shop_today() + 1) from di;
select is(pg_temp.profit(), '-50000', 'the dear ones went back to the supplier: ten of the others are what is lost');
select pg_temp.cnt(p, '20000', '5000', 'found-069-1', 1) from d;
select is(pg_temp.profit(), '0', 'found, and ten more: the loss is gone and nothing beyond it');

-- Lost, found, and then returned to the supplier.
create temp table e as select pg_temp.item('E') p;
create temp table ei as select pg_temp.buy(p, 'buy-069-3') i from e;
select public.record_opening_stock(pg_temp.o(), (select b from k), p, '40000', '5000', public.shop_today(), 'open-069-4') from e;
select pg_temp.cnt(p, '-10000', null, 'lost-069-2', 1) from e;
select pg_temp.cnt(p, '10000', '20000', 'found-069-2', 1) from e;
select is(pg_temp.profit(), '0', 'lost and found');
select public.record_purchase_return(pg_temp.o(), i, jsonb_build_array(jsonb_build_object('invoice_line_id', (select id from public.invoice_lines where invoice_id = i), 'qty_milli', '10000')), '0', null, 'return-069-1', public.shop_today() + 1) from ei;
select is(pg_temp.profit(), '0', 'returned: still none');
select ok(pg_temp.sound(), 'the goods in the books are the goods on the shelf');

-- Two purchases cancelled one after the other: the second must not take the first one's goods for sold.
create temp table f as select pg_temp.item('F') p;
create temp table fa as select (public.record_shop_trade(pg_temp.o(), (select b from k), 'purchase', (select v from k), 'SYP', jsonb_build_array(jsonb_build_object('product_id', p, 'qty_milli', '10000', 'unit_minor', '5000')), '0', null, 'buy-069-4') ->> 'invoice_id')::uuid i from f;
create temp table fb as select pg_temp.buy(p, 'buy-069-5') i from f;
select public.record_opening_stock(pg_temp.o(), (select b from k), p, '10000', '1000', public.shop_today() - 1, 'open-069-5') from f;
select pg_temp.cnt(p, '-10000', null, 'lost-069-3', 0) from f;
select public.cancel_purchase(pg_temp.o(), i, 'cancel-069-3', public.shop_today()) from fa;
select public.cancel_purchase(pg_temp.o(), i, 'cancel-069-4', public.shop_today()) from fb;
select is(pg_temp.profit(), '-10000', 'what is missing is worth what the only goods left had cost');
select pg_temp.cnt(p, '100000', '30000', 'found-069-3', 0) from f;
select is(pg_temp.profit(), '0', 'found: nothing beyond it');

-- Goods moved to another branch, then their purchase cancelled.
reset role;
insert into public.branches(org_id, name) values (pg_temp.o(), 'B2');
set local role authenticated;
create temp table h as select pg_temp.item('H') p;
create temp table hi as select pg_temp.buy(p, 'buy-069-6') i from h;
select public.transfer_inventory_between_branches(pg_temp.o(), (select b from k), (select id from public.branches where org_id = pg_temp.o() and name = 'B2'), p, '10000', public.shop_today(), 'move', 'move-069-1') from h;
select public.record_opening_stock(pg_temp.o(), (select b from k), p, '10000', '5000', public.shop_today(), 'open-069-6') from h;
select public.cancel_purchase(pg_temp.o(), i, 'cancel-069-5', public.shop_today()) from hi;
select is(pg_temp.profit(), '0', 'moved, then cancelled: no profit');

-- Sold, the purchase cancelled, and the customer brings all of it back.
create temp table j as select pg_temp.item('J') p;
create temp table ji as select pg_temp.buy(p, 'buy-069-7') i from j;
select public.record_opening_stock(pg_temp.o(), (select b from k), p, '10000', '5000', public.shop_today(), 'open-069-7') from j;
create temp table js as select (public.record_shop_trade(pg_temp.o(), (select b from k), 'sales', public.create_contact(pg_temp.o(), 'Cust', 'customer', 'SYP', null, null, '0', null, null, null, null, (select b from k), 'contact-069-2'), 'SYP',
  jsonb_build_array(jsonb_build_object('product_id', p, 'qty_milli', '10000', 'unit_minor', '30000')), '0', null, 'sale-069-1') ->> 'invoice_id')::uuid i from j;
select public.cancel_purchase(pg_temp.o(), i, 'cancel-069-6', public.shop_today()) from ji;
select is(pg_temp.profit(), '250000', 'sold for 300000, and the pieces that are gone cost 5000 each');
select public.record_sales_return(pg_temp.o(), i, jsonb_build_array(jsonb_build_object('invoice_line_id', (select id from public.invoice_lines where invoice_id = i), 'qty_milli', '10000')), '0', null, 'back-069-1', public.shop_today()) from js;
select is(pg_temp.profit(), '0', 'all of it back: no profit');

-- Entered, sold, bought again, and then missing the same day: a loss, not a slip.
create temp table l as select pg_temp.item('L') p;
select public.record_opening_stock(pg_temp.o(), (select b from k), p, '10000', '5000', public.shop_today(), 'open-069-8') from l;
select public.record_shop_trade(pg_temp.o(), (select b from k), 'sales', null, 'SYP', jsonb_build_array(jsonb_build_object('product_id', p, 'qty_milli', '10000', 'unit_minor', '9000')), '90000',
  public.ensure_shop_cashbox(pg_temp.o(), (select b from k), 'SYP'), 'sale-069-2') from l;
select public.record_shop_trade(pg_temp.o(), (select b from k), 'purchase', (select v from k), 'SYP', jsonb_build_array(jsonb_build_object('product_id', p, 'qty_milli', '10000', 'unit_minor', '5000')), '0', null, 'buy-069-8') from l;
select pg_temp.cnt(p, '-10000', null, 'lost-069-4', 0) from l;
select is(pg_temp.profit(), '-10000', 'earned 40000, lost 50000');
select ok(pg_temp.sound(), 'and the shelf still agrees');
select throws_ok($$select public.settle_item_cost(pg_temp.o(), null, null, null, null)$$, '42501', null, 'the inner rule is closed');
select throws_ok($$select * from public.item_cost_position(pg_temp.o(), null, 'SYP')$$, '42501', null, 'and what it reads');

-- Sold before the item was tracked, and brought back after: another sale's cost is not touched.
create temp table q as select public.save_product(pg_temp.o(), null, 'U', 'U', null, 'unit', 'SYP', '9000', '0', false, null) p;
create temp table qs as select (public.record_shop_trade(pg_temp.o(), (select b from k), 'sales', null, 'SYP', jsonb_build_array(jsonb_build_object('product_id', p, 'qty_milli', '5000', 'unit_minor', '9000')), '45000',
  public.ensure_shop_cashbox(pg_temp.o(), (select b from k), 'SYP'), 'sale-069-3') ->> 'invoice_id')::uuid i from q;
select public.save_product(pg_temp.o(), p, 'U', 'U', null, 'unit', 'SYP', '9000', '5000', true, null) from q;
select public.record_shop_trade(pg_temp.o(), (select b from k), 'purchase', (select v from k), 'SYP', jsonb_build_array(jsonb_build_object('product_id', p, 'qty_milli', '10000', 'unit_minor', '5000')), '0', null, 'buy-069-9') from q;
select public.record_shop_trade(pg_temp.o(), (select b from k), 'sales', null, 'SYP', jsonb_build_array(jsonb_build_object('product_id', p, 'qty_milli', '5000', 'unit_minor', '9000')), '45000',
  public.ensure_shop_cashbox(pg_temp.o(), (select b from k), 'SYP'), 'sale-069-4') from q;
select is(pg_temp.profit(), '55000', '45000 of a service, 20000 of goods, on the 10000 lost above');
select public.record_sales_return(pg_temp.o(), i, jsonb_build_array(jsonb_build_object('invoice_line_id', (select id from public.invoice_lines where invoice_id = i), 'qty_milli', '5000')), '45000',
  public.ensure_shop_cashbox(pg_temp.o(), (select b from k), 'SYP'), 'back-069-2', public.shop_today()) from qs;
select is(pg_temp.profit(), '10000', 'the first came back: the second sale still cost what it cost');

-- A shortage recorded under 0105, whose note has no quantity.
create temp table w as select pg_temp.item('W') p;
select public.record_opening_stock(pg_temp.o(), (select b from k), p, '20000', '5000', public.shop_today() - 1, 'open-069-9') from w;
select pg_temp.cnt(p, '-10000', null, 'lost-069-5', 0) from w;
reset role;
do $$begin
  execute 'alter table public.audit_logs disable trigger user';
  update public.audit_logs set data = data - 'lost_milli' - 'entered_milli' where org_id = pg_temp.o() and action = 'stock_count_gain' and data ->> 'key' = 'lost-069-5';
  execute 'alter table public.audit_logs enable trigger user';
end$$;
set local role authenticated;
select pg_temp.cnt(p, '1000', '5000', 'found-069-4', 0) from w;
select is(pg_temp.profit(), '-35000', 'one of the ten found: nine are still missing');
select throws_ok($$select public.note_stock_entry(pg_temp.o(), null, 'x', 'SYP', null, 0, 0, null)$$, '42501', null, 'the inner note is closed');
set constraints all immediate;
select * from finish();
rollback;
