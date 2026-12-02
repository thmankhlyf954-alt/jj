-- pgTAP: cartons — pieces per carton on a product (set, clear, validate, roles, tenant scope,
-- audit) and an exact carton purchase: N cartons sent as pieces with the carton price spread
-- over them (integer piece price + a "+1" line) posts exactly cartons × carton price.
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
 ('c6000000-0000-0000-0000-000000000001', 'owner@t60.local'),
 ('c6000000-0000-0000-0000-000000000002', 'cashier@t60.local'),
 ('c6000000-0000-0000-0000-000000000003', 'viewer@t60.local'),
 ('c6000000-0000-0000-0000-000000000004', 'owner-b@t60.local');
insert into organizations(id, name, base_currency) values
 ('a6000000-0000-0000-0000-000000000001', 'Carton shop', 'USD'),
 ('b6000000-0000-0000-0000-000000000001', 'Other', 'USD');
insert into memberships(org_id, user_id, role) values
 ('a6000000-0000-0000-0000-000000000001', 'c6000000-0000-0000-0000-000000000001', 'owner'),
 ('a6000000-0000-0000-0000-000000000001', 'c6000000-0000-0000-0000-000000000002', 'cashier'),
 ('a6000000-0000-0000-0000-000000000001', 'c6000000-0000-0000-0000-000000000003', 'viewer'),
 ('b6000000-0000-0000-0000-000000000001', 'c6000000-0000-0000-0000-000000000004', 'owner');
insert into subscriptions(org_id, plan_code) values
 ('a6000000-0000-0000-0000-000000000001', 'free'), ('b6000000-0000-0000-0000-000000000001', 'free');
insert into branches(id, org_id, name) values
 ('e6000000-0000-0000-0000-000000000001', 'a6000000-0000-0000-0000-000000000001', 'Main');
insert into accounts(id, org_id, code, name, type) values
 ('d6000000-0000-0000-0000-000000000001', 'a6000000-0000-0000-0000-000000000001', '1100', 'Receivables', 'asset'),
 ('d6000000-0000-0000-0000-000000000002', 'a6000000-0000-0000-0000-000000000001', '4000', 'Sales', 'revenue'),
 ('d6000000-0000-0000-0000-000000000003', 'a6000000-0000-0000-0000-000000000001', '2200', 'Output Tax', 'liability'),
 ('d6000000-0000-0000-0000-000000000004', 'a6000000-0000-0000-0000-000000000001', '1300', 'Inventory', 'asset'),
 ('d6000000-0000-0000-0000-000000000005', 'a6000000-0000-0000-0000-000000000001', '5000', 'COGS', 'expense'),
 ('d6000000-0000-0000-0000-000000000006', 'a6000000-0000-0000-0000-000000000001', '2100', 'Payables', 'liability'),
 ('d6000000-0000-0000-0000-000000000007', 'a6000000-0000-0000-0000-000000000001', '1000', 'Cash', 'asset'),
 ('d6000000-0000-0000-0000-000000000008', 'a6000000-0000-0000-0000-000000000001', '1410', 'Input Tax', 'asset');
insert into cashboxes(id, org_id, branch_id, name, currency, account_id) values
 ('f6010000-0000-0000-0000-000000000001', 'a6000000-0000-0000-0000-000000000001', 'e6000000-0000-0000-0000-000000000001', 'Main USD', 'USD', 'd6000000-0000-0000-0000-000000000007');
insert into org_settings(org_id, receivable_account_id, sales_account_id, tax_account_id,
  inventory_account_id, cogs_account_id, payable_account_id, input_tax_account_id) values
 ('a6000000-0000-0000-0000-000000000001', 'd6000000-0000-0000-0000-000000000001', 'd6000000-0000-0000-0000-000000000002',
  'd6000000-0000-0000-0000-000000000003', 'd6000000-0000-0000-0000-000000000004', 'd6000000-0000-0000-0000-000000000005',
  'd6000000-0000-0000-0000-000000000006', 'd6000000-0000-0000-0000-000000000008');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock) values
 ('f6000000-0000-0000-0000-000000000001', 'a6000000-0000-0000-0000-000000000001', 'W-1', 'Water', 'USD', 60, 0, 0, true),
 ('f6000000-0000-0000-0000-000000000009', 'b6000000-0000-0000-0000-000000000001', 'B-1', 'Foreign', 'USD', 100, 0, 0, true);
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock, unit) values
 ('f6000000-0000-0000-0000-000000000002', 'a6000000-0000-0000-0000-000000000001', 'C-1', 'Juice box', 'USD', 900, 0, 0, true, 'carton');
insert into contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash) values
 ('96000000-0000-0000-0000-000000000001', 'a6000000-0000-0000-0000-000000000001', 'Wholesaler', 'supplier', 'USD', 'c6000000-0000-0000-0000-000000000001', 'fixture-wholesaler', '\x00');

-- 1. The owner sets 24 pieces per carton; it is exposed and audited.
select public.test_as('c6000000-0000-0000-0000-000000000001');
select is((public.set_product_pack('a6000000-0000-0000-0000-000000000001','f6000000-0000-0000-0000-000000000001','24'))->>'pack_size',
  '24', 'owner sets 24 pieces per carton');
select is((select pack_size from v_products_safe where id='f6000000-0000-0000-0000-000000000001'), 24, 'the view exposes the carton size');
select is((public.set_product_pack('a6000000-0000-0000-0000-000000000001','f6000000-0000-0000-0000-000000000001','24'))->>'changed',
  'false', 'setting the same size again changes nothing');
reset role;
select is((select count(*) from audit_logs where entity_id='f6000000-0000-0000-0000-000000000001' and action='set_pack_size'),
  1::bigint, 'only the real change is audited');

-- 2. Validation.
select public.test_as('c6000000-0000-0000-0000-000000000001');
select throws_ok($$select public.set_product_pack('a6000000-0000-0000-0000-000000000001','f6000000-0000-0000-0000-000000000001','1')$$,
  '22023', null, 'a carton of one piece is rejected');
select throws_ok($$select public.set_product_pack('a6000000-0000-0000-0000-000000000001','f6000000-0000-0000-0000-000000000001','0')$$,
  '22023', null, 'zero is rejected');
select throws_ok($$select public.set_product_pack('a6000000-0000-0000-0000-000000000001','f6000000-0000-0000-0000-000000000001','12.5')$$,
  '22023', null, 'fractions are rejected');
select throws_ok($$select public.set_product_pack('a6000000-0000-0000-0000-000000000001','f6000000-0000-0000-0000-000000000001','-6')$$,
  '22023', null, 'negative sizes are rejected');
select throws_ok($$select public.set_product_pack('a6000000-0000-0000-0000-000000000001','f6000000-0000-0000-0000-000000000001','100001')$$,
  '22023', null, 'more than 100000 pieces is rejected');
select throws_ok($$select public.set_product_pack('a6000000-0000-0000-0000-000000000001','f6000000-0000-0000-0000-000000000002','12')$$,
  '22023', 'an item counted in cartons cannot have a carton size', 'an item counted in cartons gets no carton size');
select throws_ok($$select public.set_product_pack('a6000000-0000-0000-0000-000000000001','f6000000-0000-0000-0000-000000000009','6')$$,
  'P0002', null, 'a product of another organization is not found');

-- 3. Roles and tenant scope.
select public.test_as('c6000000-0000-0000-0000-000000000002');
select throws_ok($$select public.set_product_pack('a6000000-0000-0000-0000-000000000001','f6000000-0000-0000-0000-000000000001','6')$$,
  '42501', null, 'a cashier cannot change the carton size');
select public.test_as('c6000000-0000-0000-0000-000000000003');
select throws_ok($$select public.set_product_pack('a6000000-0000-0000-0000-000000000001','f6000000-0000-0000-0000-000000000001','6')$$,
  '42501', null, 'a viewer cannot change the carton size');
select public.test_as('c6000000-0000-0000-0000-000000000004');
select throws_ok($$select public.set_product_pack('a6000000-0000-0000-0000-000000000001','f6000000-0000-0000-0000-000000000001','6')$$,
  '42501', null, 'another organization cannot change it');
select is((select count(*) from v_products_safe where id='f6000000-0000-0000-0000-000000000001'), 0::bigint, 'nor see the product');
-- Managers may already edit products directly (products_update policy); the range still holds.
select public.test_as('c6000000-0000-0000-0000-000000000001');
select throws_ok($$update public.products set pack_size = 1 where id='f6000000-0000-0000-0000-000000000001'$$,
  '23514', null, 'a direct write cannot store an invalid size');
select public.test_as('c6000000-0000-0000-0000-000000000002');
update public.products set pack_size = 6 where id='f6000000-0000-0000-0000-000000000001';
reset role;
select is((select pack_size from products where id='f6000000-0000-0000-0000-000000000001'), 24, 'a cashier cannot change it directly');

-- 4. Buying 3 cartons at 10.00 (1000 minor) each on credit = 72 pieces for exactly 30.00.
--    3000 / 72 = 41 rem 48 -> 24 pieces at 41 + 48 pieces at 42 = 984 + 2016 = 3000.
select public.test_as('c6000000-0000-0000-0000-000000000001');
select is((public.record_shop_trade(
  'a6000000-0000-0000-0000-000000000001', 'e6000000-0000-0000-0000-000000000001', 'purchase', '96000000-0000-0000-0000-000000000001', 'USD',
  '[{"product_id":"f6000000-0000-0000-0000-000000000001","qty_milli":"24000","unit_minor":"41"},
    {"product_id":"f6000000-0000-0000-0000-000000000001","qty_milli":"48000","unit_minor":"42"}]',
  '0', null, 'test-carton-buy-0001', '2026-12-02'))->>'total_minor',
  '3000', 'the carton purchase totals exactly 3 × 10.00');
reset role;
select is((select sum(qty_milli) from stock_movements where product_id='f6000000-0000-0000-0000-000000000001'),
  72000::numeric, 'stock rises by 72 pieces');
select is((select sum(round(qty_milli::numeric * unit_cost_minor / 1000)) from stock_movements where product_id='f6000000-0000-0000-0000-000000000001'),
  3000::numeric, 'the stock value equals the amount paid');
select is((select sum(jl.debit) - sum(jl.credit) from journal_lines jl
           where jl.account_id='d6000000-0000-0000-0000-000000000004'),
  3000::numeric, 'the inventory account is debited exactly 3000');
select is((select sum(jl.credit) - sum(jl.debit) from journal_lines jl
           where jl.account_id='d6000000-0000-0000-0000-000000000006'),
  3000::numeric, 'the supplier is owed exactly 3000');

-- 5. Clearing the size.
select public.test_as('c6000000-0000-0000-0000-000000000001');
select is((public.set_product_pack('a6000000-0000-0000-0000-000000000001','f6000000-0000-0000-0000-000000000001',null))->>'pack_size',
  null, 'the carton size can be cleared');
reset role;
select is((select pack_size from products where id='f6000000-0000-0000-0000-000000000001'), null::integer, 'and is null again');

select * from finish();
rollback;
