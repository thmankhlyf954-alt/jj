-- pgTAP: an untouched price stays the server's; one sale's price does not replace the saved one;
-- the home figures are the same as before (0103).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
insert into auth.users(id, email) values ('c6600000-0000-0000-0000-000000000001', 'owner@t66.local');
select set_config('request.jwt.claims', '{"sub":"c6600000-0000-0000-0000-000000000001","role":"authenticated"}', true), set_config('request.jwt.claim.sub', 'c6600000-0000-0000-0000-000000000001', true);
set local role authenticated;
select set_config('t.org', public.create_organization('Ready 066', 'SYP')::text, true);
create function pg_temp.o() returns uuid language sql as $$select current_setting('t.org')::uuid$$;
create function pg_temp.p(i uuid) returns text language sql as $$select price_minor from public.v_products_safe where id = i$$;
create temp table t as select public.save_product(pg_temp.o(), null, 'Tea', 'TEA', null, 'unit', 'SYP', '10000', '5000', true, null) as id;
select public.set_exchange_rate(pg_temp.o(), 'USD', 'SYP', '100', public.shop_today(), 'manual');
select public.set_exchange_rate(pg_temp.o(), 'USD', 'SYP', '120', public.shop_today(), 'manual');
select is(pg_temp.p(id), '12000', 'the new rate moved the price') from t;
select public.save_product(pg_temp.o(), id, 'Tea', 'TEA', 'Drinks', 'unit', 'SYP', null, '5000', true, null) from t;
select is(pg_temp.p(id), '12000', 'its category saved from an old list: the price stays the new one') from t;
select is((select category from public.v_products_safe where id = t.id), 'Drinks', 'and the category is saved') from t;
select public.save_product(pg_temp.o(), id, 'Tea', 'TEA', 'Drinks', 'unit', 'SYP', '13000', '5000', true, null) from t;
select is(pg_temp.p(id), '13000', 'a typed price is saved') from t;
select throws_ok($$select public.save_product(pg_temp.o(), null, 'New', 'NEW', null, 'unit', 'SYP', null, '0', true, null)$$, '22023', null, 'a new item needs a price, even zero');
select public.upsert_quick_product(pg_temp.o(), 'tea', 'SYP', '9000', '0', false);
select is(pg_temp.p(id), '13000', 'the price of one sale does not replace the saved one') from t;
-- Home: «estimated» only when an uncounted item was sold that day.
create function pg_temp.sell(i uuid, k text) returns jsonb language sql as $$
  select public.record_shop_trade(pg_temp.o(), (select id from public.branches where org_id = pg_temp.o() limit 1), 'sales', null, 'SYP',
    jsonb_build_array(jsonb_build_object('product_id', i, 'qty_milli', '1000', 'unit_minor', '9000')), '9000',
    (select id from public.cashboxes where org_id = pg_temp.o() and currency = 'SYP' limit 1), k)$$;
select public.record_opening_stock(pg_temp.o(), (select id from public.branches where org_id = pg_temp.o() limit 1), id, '5000', '5000', public.shop_today(), 'open-066-1') from t;
select pg_temp.sell(id, 'sale-066-1') from t;
select is(public.get_shop_home(pg_temp.o(), 'SYP', public.shop_today()) ->> 'estimated', 'false', 'counted goods only: the profit is exact');
select pg_temp.sell((public.upsert_quick_product(pg_temp.o(), 'Loose', 'SYP', '9000', '0', false) ->> 'id')::uuid, 'sale-066-2');
select is(public.get_shop_home(pg_temp.o(), 'SYP', public.shop_today()) ->> 'estimated', 'true', 'an uncounted item sold: the profit is an estimate');
select is(public.get_shop_home(pg_temp.o(), 'SYP', public.shop_today()) ->> 'sales_minor', '18000', 'the sales of the day');
select is(public.get_shop_home(pg_temp.o(), 'SYP', public.shop_today() - 1) ->> 'estimated', 'false', 'another day is not touched by it');
select * from finish();
rollback;
