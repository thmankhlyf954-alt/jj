-- pgTAP: an item sold before it was in the stock, with its cost; and barcodes held by another currency (0100).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
create function public.test_as_063(p_user uuid) returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  set local role authenticated;
end $$;
insert into auth.users(id, email) values ('e6300000-0000-0000-0000-000000000001', 'owner-063@test.local'), ('e6300000-0000-0000-0000-000000000003', 'cashier-063@test.local'), ('e6300000-0000-0000-0000-000000000004', 'other-063@test.local');
select public.test_as_063('e6300000-0000-0000-0000-000000000001');
select set_config('t.a', public.create_organization('Shop 063', 'SYP')::text, true);
select set_config('t.br', (select id::text from branches where org_id = current_setting('t.a')::uuid limit 1), true);
select set_config('t.box', (select id::text from cashboxes where org_id = current_setting('t.a')::uuid and currency = 'SYP' limit 1), true);
reset role;
insert into memberships(org_id, user_id, role) values (current_setting('t.a')::uuid, 'e6300000-0000-0000-0000-000000000003', 'cashier');
insert into organization_currencies(org_id, currency_code, enabled) values (current_setting('t.a')::uuid, 'USD', true) on conflict do nothing;
create function public.sell_063(p_lines jsonb, p_paid text, p_key text) returns jsonb language sql as $$
  select public.record_shop_sale_with_costs(current_setting('t.a')::uuid, current_setting('t.br')::uuid, null, 'SYP', p_lines, p_paid, current_setting('t.box')::uuid, p_key, public.shop_today()) $$;
create function public.line_063(p_product text, p_qty text, p_unit text, p_cost text default null) returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object('product_id', p_product, 'qty_milli', p_qty, 'unit_minor', p_unit, 'cost_minor', p_cost)) $$;
create view public.fig_063 as select
  (select coalesce(sum(l.credit - l.debit), 0) from journal_lines l join accounts a on a.id = l.account_id where l.org_id = current_setting('t.a')::uuid and a.type = 'revenue')::bigint as revenue,
  (select coalesce(sum(l.debit - l.credit), 0) from journal_lines l join accounts a on a.id = l.account_id where l.org_id = current_setting('t.a')::uuid and a.type = 'expense')::bigint as costs,
  (select coalesce(sum(l.debit - l.credit), 0) from journal_lines l join accounts a on a.id = l.account_id join org_settings s on s.inventory_account_id = a.id where l.org_id = current_setting('t.a')::uuid)::bigint as goods,
  (select coalesce(sum(debit), 0) - coalesce(sum(credit), 0) from journal_lines where org_id = current_setting('t.a')::uuid)::bigint as unbalanced,
  (select count(*) from invoices where org_id = current_setting('t.a')::uuid)::int as invoices;
grant select on public.fig_063 to authenticated;

select public.test_as_063('e6300000-0000-0000-0000-000000000001');
select set_config('t.p', public.upsert_quick_product(current_setting('t.a')::uuid, 'سماعة', 'SYP', '10000', '6000', false)->>'id', true);
select set_config('t.s', public.sell_063(jsonb_build_array(public.line_063(current_setting('t.p'), '2000', '10000', '6000')), '20000', 'n63-sale-0001')::text, true);
select is((select row(revenue, costs, goods, unbalanced, invoices)::text from fig_063), '(20000,12000,0,0,1)', 'sold 2 at 100 that cost 60: a profit of 80, nothing left on the shelf, balanced');
select is((select sum(qty_milli)::bigint from stock_movements where product_id = current_setting('t.p')::uuid), 0::bigint, 'in and out');
select is((select row(track_stock, stock_undecided)::text from products where id = current_setting('t.p')::uuid), '(t,f)', 'the item is counted from now on');
select is(public.sell_063(jsonb_build_array(public.line_063(current_setting('t.p'), '2000', '10000', '6000')), '20000', 'n63-sale-0001')->>'replayed', 'true', 'a resend is answered');
select is(public.sell_063(jsonb_build_array(public.line_063(current_setting('t.p'), '2000', '10000', '6000')), '20000', 'n63-sale-0001')->>'invoice_id', current_setting('t.s')::jsonb->>'invoice_id', 'with the same invoice');
select is((select row(revenue, costs, goods, unbalanced, invoices)::text from fig_063), '(20000,12000,0,0,1)', 'and nothing is recorded twice, the goods neither');
select throws_ok(format($$select public.sell_063(jsonb_build_array(public.line_063(%L, '3000', '10000', '6000')), '20000', 'n63-sale-0001')$$, current_setting('t.p')), '23505', null, 'the key cannot be used for another sale');

-- Part of it is on the shelf: only what is missing enters.
select public.record_opening_stock(current_setting('t.a')::uuid, current_setting('t.br')::uuid, current_setting('t.p')::uuid, '1000', '5000', public.shop_today(), 'n63-open-1');
select public.sell_063(jsonb_build_array(public.line_063(current_setting('t.p'), '3000', '10000', '7000')), '30000', 'n63-sale-0002');
select is((select row(revenue, costs, goods, unbalanced)::text from fig_063), '(50000,31000,0,0)', 'one at its own cost of 50 and two at 70');
select throws_ok(format($$select public.sell_063(jsonb_build_array(public.line_063(%L, '1000', '10000')), '10000', 'n63-sale-0003')$$, current_setting('t.p')), null, null, 'without a cost an empty shelf still refuses');
-- The same item on two lines, and a refusal at the end takes everything back.
select public.sell_063(jsonb_build_array(public.line_063(current_setting('t.p'), '1000', '10000', '6000'), public.line_063(current_setting('t.p'), '1000', '9000', '6500')), '19000', 'n63-sale-0004');
select is((select row(costs, goods, unbalanced)::text from fig_063), '(43500,0,0)', 'two lines, each at its own cost');
select set_config('t.f', (select fig_063::text from fig_063), true);
select throws_ok(format($$select public.sell_063(jsonb_build_array(public.line_063(%L, '1000', '10000', '6000')), '99999', 'n63-sale-0005')$$, current_setting('t.p')), null, null, 'paid more than the total is refused');
select is((select fig_063::text from fig_063), current_setting('t.f'), 'and the goods did not stay behind');

-- A service stays a service; a mixed invoice; an item without a cost sells as before.
reset role;
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock) values ('f6300000-0000-0000-0000-000000000063', current_setting('t.a')::uuid, 'SRV', 'صيانة', 'SYP', 500, 0, 0, false);
select public.test_as_063('e6300000-0000-0000-0000-000000000001');
select public.sell_063(jsonb_build_array(public.line_063('f6300000-0000-0000-0000-000000000063', '1000', '500', '100')), '500', 'n63-sale-0006');
select is((select track_stock from products where sku = 'SRV' and org_id = current_setting('t.a')::uuid), false, 'an item kept out of the stock on purpose stays out');
select is((select row(goods, unbalanced)::text from fig_063), '(0,0)', 'the books agree');

-- Who may: not a cashier (a cost is not his to say), not another user, not without signing in.
select public.test_as_063('e6300000-0000-0000-0000-000000000003');
select throws_ok(format($$select public.sell_063(jsonb_build_array(public.line_063(%L, '1000', '10000', '6000')), '10000', 'n63-sale-0007')$$, current_setting('t.p')), '42501', null, 'a cashier');
select public.test_as_063('e6300000-0000-0000-0000-000000000004');
select throws_ok(format($$select public.sell_063(jsonb_build_array(public.line_063(%L, '1000', '10000', '6000')), '10000', 'n63-sale-0008')$$, current_setting('t.p')), '42501', null, 'another user');
select throws_ok(format($$select public.free_foreign_code(%L, 'X', 'SYP')$$, current_setting('t.a')), '42501', null, 'the helper is not callable');
reset role; set local role anon;
select throws_ok($$select public.record_shop_sale_with_costs(null, null, null, 'SYP', '[]', '0', null, 'n63-sale-0009', current_date)$$, '42501', null, 'nobody signed out');

-- Barcodes.
reset role;
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock) values ('f6300000-0000-0000-0000-000000000064', current_setting('t.a')::uuid, '48503136', 'Aktmiar', 'USD', 100, 80, 0, true);
select public.test_as_063('e6300000-0000-0000-0000-000000000001');
select set_config('t.n', public.upsert_quick_product(current_setting('t.a')::uuid, 'اختمار', 'SYP', '80000', '50000', true)->>'id', true);
select is(public.upsert_barcode_product(current_setting('t.a')::uuid, '48503136', 'اختمار', 'SYP', '10000', '0', false)->>'id', current_setting('t.n'), 'the scanned code goes to the item of that name');
select is((select row(sku, currency, price_minor, cost_minor, track_stock)::text from products where id = current_setting('t.n')::uuid), '(48503136,SYP,80000,50000,t)', 'which keeps its price, cost and stock');
select is((select row(name, currency, price_minor, is_active)::text from products where id = 'f6300000-0000-0000-0000-000000000064'), '(Aktmiar,USD,100,t)', 'the old item keeps everything but the code');
select ok((select sku like 'OLD-USD-%' from products where id = 'f6300000-0000-0000-0000-000000000064'), 'its code is free');
select is(public.upsert_barcode_product(current_setting('t.a')::uuid, '48503136', 'any', 'SYP', '1', '1', false)->>'id', current_setting('t.n'), 'the next scan finds the item');
select isnt(public.upsert_barcode_product(current_setting('t.a')::uuid, '999000111', 'جديد', 'SYP', '100', '0', false)->>'id', current_setting('t.n'), 'another code is another item');
reset role;
update products set sku = '777000777' where id = 'f6300000-0000-0000-0000-000000000064';
select public.test_as_063('e6300000-0000-0000-0000-000000000001');
select lives_ok(format($$select public.save_product(%L, null, 'شاحن', '777000777', null, 'unit', 'SYP', '5', '3', true, null)$$, current_setting('t.a')), 'the item sheet can take such a code too');
select throws_ok(format($$select public.save_product(%L, null, 'آخر', '777000777', null, 'unit', 'SYP', '5', '3', true, null)$$, current_setting('t.a')), '23505', null, 'a code of an item of this currency stays refused');
reset role;
select * from finish();
rollback;
