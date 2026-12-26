-- pgTAP: goods found by a stock count are not profit (0105).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
insert into auth.users(id, email) values ('c6800000-0000-0000-0000-000000000001', 'owner@t68.local'), ('c6800000-0000-0000-0000-000000000002', 'cashier@t68.local');
create function public.test_as(u uuid) returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', u::text, true);
  set local role authenticated;
end $$;
grant execute on function public.test_as(uuid) to authenticated;
select public.test_as('c6800000-0000-0000-0000-000000000001');
select set_config('t.org', public.create_organization('Count 068', 'SYP')::text, true);
reset role;
insert into memberships(org_id, user_id, role) values (current_setting('t.org')::uuid, 'c6800000-0000-0000-0000-000000000002', 'cashier');
create temp table k as select (select id from public.branches where org_id = current_setting('t.org')::uuid limit 1) b, (select id from public.cashboxes where org_id = current_setting('t.org')::uuid and currency = 'SYP' limit 1) x;
grant select on k to authenticated;
select public.test_as('c6800000-0000-0000-0000-000000000001');
create function pg_temp.o() returns uuid language sql as $$select current_setting('t.org')::uuid$$;
create temp table t as select public.save_product(pg_temp.o(), null, 'Cover', 'CVR', null, 'unit', 'SYP', '10000', '5000', true, null) as p,
  public.save_product(pg_temp.o(), null, 'Case', 'CSE', null, 'unit', 'SYP', '10000', '5000', true, null) as q;
create function pg_temp.adj(what uuid, qty text, cost text, key text, day int default 0) returns jsonb language sql as $$
  select public.record_inventory_adjustment(pg_temp.o(), (select b from k), what, qty, cost, 'count', public.shop_today() + day, key)$$;
create function pg_temp.box() returns text language sql as $$
  select concat_ws('/', b ->> 'stock_minor', b ->> 'profit_minor', b ->> 'collected_profit_minor', b ->> 'worth_minor') from (select public.get_shop_boxes(pg_temp.o(), 'SYP') b) z$$;

select pg_temp.adj(p, '10000', '5000', 'count-068-1') from t;
select is(pg_temp.box(), '50000/0/0/50000', 'goods entered by a count: on the shelf, no profit');
select is((pg_temp.adj(p, '10000', '5000', 'count-068-1') ->> 'replayed'), 'true', 'sent again: the first answer') from t;
select is(pg_temp.box(), '50000/0/0/50000', 'and nothing twice');
select public.record_opening_stock(pg_temp.o(), (select b from k), q, '10000', '5000', public.shop_today(), 'open-068-1') from t;
select is(pg_temp.box(), '100000/0/0/100000', 'goods entered with a new item: the same');
select public.record_shop_trade(pg_temp.o(), (select b from k), 'sales', null, 'SYP',
  jsonb_build_array(jsonb_build_object('product_id', p, 'qty_milli', '1000', 'unit_minor', '10000')), '10000', x, 'sale-068-1') from t, k;
select is(pg_temp.box(), '95000/5000/5000/105000', 'the profit is of the sale alone');

-- A shortage is a loss; finding the goods again takes the loss back, and no more than it.
select pg_temp.adj(p, '-2000', null, 'count-068-2', 1) from t;
select is(pg_temp.box(), '85000/-5000/-5000/95000', 'two missing: a loss');
select pg_temp.adj(p, '1000', '5000', 'count-068-3') from t;
select is(pg_temp.box(), '90000/0/0/100000', 'one found');
select pg_temp.adj(p, '3000', '5000', 'count-068-4') from t;
select is(pg_temp.box(), '105000/5000/5000/115000', 'three more: the other one, and two that are new goods');
select pg_temp.adj(p, '1000', '5000', 'count-068-5') from t;
select is(pg_temp.box(), '110000/5000/5000/120000', 'after that, new goods only');
select pg_temp.adj(q, '1000', '5000', 'count-068-6') from t;
select is(pg_temp.box(), '115000/5000/5000/125000', 'another item is not mixed with it');

-- A slip: a hundred typed for ten, put right the same day. On another day the same shortage is a loss.
create temp table u as select public.save_product(pg_temp.o(), null, 'Slip', 'SLP', null, 'unit', 'SYP', '10000', '5000', true, null) as s,
  public.save_product(pg_temp.o(), null, 'New', 'NEW', null, 'unit', 'SYP', '10000', '5000', true, null) as n;
select pg_temp.adj(s, '100000', '5000', 'slip-068-1') from u;
select pg_temp.adj(s, '-90000', null, 'slip-068-2') from u;
select is(pg_temp.box(), '165000/5000/5000/175000', 'the slip leaves no loss');
select is(pg_temp.adj(s, '-90000', null, 'slip-068-2') ->> 'replayed', 'true', 'sent again') from u;
select is(pg_temp.box(), '165000/5000/5000/175000', 'and nothing twice');
select public.record_opening_stock(pg_temp.o(), (select b from k), n, '50000', '5000', public.shop_today(), 'open-068-2') from u;
select pg_temp.adj(n, '-40000', null, 'slip-068-3') from u;
select is(pg_temp.box(), '215000/5000/5000/225000', 'the same for the quantity of a new item');
select pg_temp.adj(n, '-10000', null, 'slip-068-4', 1) from u;
select is(pg_temp.box(), '165000/-45000/-45000/175000', 'missing the next day: a loss');
select pg_temp.adj(n, '10000', '5000', 'slip-068-5', 1) from u;
select is(pg_temp.box(), '215000/5000/5000/225000', 'found: no loss');
select pg_temp.adj(n, '-10000', null, 'slip-068-6', 1) from u;
select pg_temp.adj(n, '10000', '5000', 'slip-068-7', 1) from u;
select is(pg_temp.box(), '215000/5000/5000/225000', 'again, the same');

-- What a cancelled purchase has settled of a loss is not given back a second time.
create temp table w as select public.save_product(pg_temp.o(), null, 'Bought', 'BGT', null, 'unit', 'SYP', '30000', '20000', true, null) as g;
create temp table inv as select (public.record_shop_trade(pg_temp.o(), (select b from k), 'purchase', null, 'SYP',
  jsonb_build_array(jsonb_build_object('product_id', g, 'qty_milli', '1000', 'unit_minor', '10000')), '10000', x, 'buy-068-1') ->> 'invoice_id')::uuid i from w, k;
select public.record_opening_stock(pg_temp.o(), (select b from k), g, '1000', '5000', public.shop_today(), 'open-068-3') from w;
select pg_temp.adj(g, '-1000', null, 'canc-068-1', 1) from w;
select public.cancel_purchase(pg_temp.o(), i, 'cancel-068-1', public.shop_today() + 1) from inv;
select is(split_part(pg_temp.box(), '/', 2), '0', 'one missing, at what it is worth now: 5000 lost of the 5000 earned');
select pg_temp.adj(g, '3000', '5000', 'canc-068-2', 1) from w;
select is(split_part(pg_temp.box(), '/', 2), '5000', 'found again after the cancellation: that loss is gone, and nothing beyond it');
set constraints all immediate;

select is((select count(*) from (select 1 from public.journal_lines where org_id = pg_temp.o() group by entry_id having sum(debit) <> sum(credit)) z), 0::bigint, 'every entry balanced');

-- The counts recorded before the fix.
reset role;
create function pg_temp.old(what uuid, qty text, cost text, key text) returns jsonb language sql security definer as $$
  select public.inventory_adjustment_core(current_setting('t.org')::uuid, (select b from k), what, qty, cost, 'جرد: زيادة', public.shop_today(), key)$$;
select pg_temp.old(q, '10000', '5000', 'old-068-1') from t;
select public.test_as('c6800000-0000-0000-0000-000000000001');
select is(pg_temp.box(), '280000/55000/55000/290000', 'as it was: a profit without a sale');
reset role;
select is(public.move_counted_gains(), 1, 'moved');
select is(public.move_counted_gains(), 0, 'once');
select public.test_as('c6800000-0000-0000-0000-000000000001');
select is(pg_temp.box(), '280000/5000/5000/290000', 'the profit is as before it; goods and worth did not move');

select throws_ok($$select public.inventory_adjustment_core(pg_temp.o(), (select b from k), (select p from t), '1000', '1', 'x', public.shop_today(), 'inner-068')$$, '42501', null, 'the inner function is closed');
select throws_ok($$select public.move_counted_gains()$$, '42501', null, 'and the correction');
select public.test_as('c6800000-0000-0000-0000-000000000002');
select throws_ok($$select pg_temp.adj((select p from t), '1000', '1', 'cashier-068')$$, '42501', null, 'a cashier does not count');
reset role;
select ok(not has_function_privilege('anon', 'public.record_inventory_adjustment(uuid,uuid,uuid,text,text,text,date,text)', 'execute'), 'nor a visitor');
select * from finish();
rollback;
