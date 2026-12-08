-- pgTAP (0083 review): profit in a dollar-linked debt. A revaluation gain is profit still owed;
-- after a payment, "collected" equals the cash actually received, never more.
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
 ('c6200000-0000-0000-0000-000000000003', 'owner-b@t62.local');
insert into organizations(id, name, base_currency) values
 ('a6200000-0000-0000-0000-000000000001', 'Lira shop', 'SYP'), ('b6200000-0000-0000-0000-000000000001', 'Other', 'SYP');
insert into organization_currencies(org_id, currency_code, enabled) values
 ('a6200000-0000-0000-0000-000000000001', 'SYP', true), ('a6200000-0000-0000-0000-000000000001', 'USD', true) on conflict do nothing;
insert into memberships(org_id, user_id, role) values
 ('a6200000-0000-0000-0000-000000000001', 'c6200000-0000-0000-0000-000000000001', 'owner'),
 ('a6200000-0000-0000-0000-000000000001', 'c6200000-0000-0000-0000-000000000002', 'cashier'),
 ('b6200000-0000-0000-0000-000000000001', 'c6200000-0000-0000-0000-000000000003', 'owner');
insert into subscriptions(org_id, plan_code) values ('a6200000-0000-0000-0000-000000000001', 'free'), ('b6200000-0000-0000-0000-000000000001', 'free');
insert into branches(id, org_id, name) values ('e6200000-0000-0000-0000-000000000001', 'a6200000-0000-0000-0000-000000000001', 'Main');
insert into accounts(id, org_id, code, name, type) values
 ('d6200000-0000-0000-0000-000000000001','a6200000-0000-0000-0000-000000000001','1200','AR','asset'),
 ('d6200000-0000-0000-0000-000000000002','a6200000-0000-0000-0000-000000000001','4000','Sales','revenue'),
 ('d6200000-0000-0000-0000-000000000003','a6200000-0000-0000-0000-000000000001','2100','Tax','liability'),
 ('d6200000-0000-0000-0000-000000000004','a6200000-0000-0000-0000-000000000001','1300','Inventory','asset'),
 ('d6200000-0000-0000-0000-000000000005','a6200000-0000-0000-0000-000000000001','5000','COGS','expense'),
 ('d6200000-0000-0000-0000-000000000006','a6200000-0000-0000-0000-000000000001','2000','AP','liability'),
 ('d6200000-0000-0000-0000-000000000007','a6200000-0000-0000-0000-000000000001','1000','Cash','asset'),
 ('d6200000-0000-0000-0000-000000000008','a6200000-0000-0000-0000-000000000001','1400','Input tax','asset');
insert into cashboxes(id, org_id, branch_id, name, currency, account_id) values
 ('f6210000-0000-0000-0000-000000000001','a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','Main','SYP','d6200000-0000-0000-0000-000000000007');
insert into org_settings(org_id, receivable_account_id, sales_account_id, tax_account_id, inventory_account_id, cogs_account_id, payable_account_id, input_tax_account_id) values
 ('a6200000-0000-0000-0000-000000000001','d6200000-0000-0000-0000-000000000001','d6200000-0000-0000-0000-000000000002','d6200000-0000-0000-0000-000000000003',
  'd6200000-0000-0000-0000-000000000004','d6200000-0000-0000-0000-000000000005','d6200000-0000-0000-0000-000000000006','d6200000-0000-0000-0000-000000000008');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock) values
 ('f6200000-0000-0000-0000-000000000001','a6200000-0000-0000-0000-000000000001','D-1','Phone case','SYP',650000,0,0,false);
insert into contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash) values
 ('96200000-0000-0000-0000-000000000001','a6200000-0000-0000-0000-000000000001','Rana','customer','SYP','c6200000-0000-0000-0000-000000000001','fixture-rana','\x00'),
 ('96200000-0000-0000-0000-000000000002','a6200000-0000-0000-0000-000000000001','Omar','customer','SYP','c6200000-0000-0000-0000-000000000001','fixture-omar','\x00');

create temp table r(k text primary key, v jsonb);
grant all on r to authenticated;

select public.test_as('c6200000-0000-0000-0000-000000000001');
select public.set_exchange_rate('a6200000-0000-0000-0000-000000000001','USD','SYP','13000', current_date, 'manual');
select public.set_contact_debt_link('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000001','USD',null);

-- 1. Credit sale of 32,500 SYP at 13000 = $250.00.
insert into r select 'sale', public.record_shop_trade('a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','sales','96200000-0000-0000-0000-000000000001','SYP',
  '[{"product_id":"f6200000-0000-0000-0000-000000000001","qty_milli":"5000","unit_minor":"650000"}]','0',null,'link-test-sale-1',current_date);

-- 2. The lira weakens to 15000: the customer now owes 37,500 SYP.
select public.set_exchange_rate('a6200000-0000-0000-0000-000000000001','USD','SYP','15000', current_date, 'manual');
insert into r select 'd1', public.get_linked_debt('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000001');
reset role;
alter table contact_transactions disable trigger user;
update contact_transactions set created_at = now() - interval '1 day' where contact_id='96200000-0000-0000-0000-000000000001';
alter table contact_transactions enable trigger user;
select public.test_as('c6200000-0000-0000-0000-000000000001');
select public.receive_linked_payment('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000001',
  'e6200000-0000-0000-0000-000000000001','f6210000-0000-0000-0000-000000000001','1500000',current_date,'rv-linkpay-0001')->>'revaluation_minor';
select is((public.get_shop_boxes('a6200000-0000-0000-0000-000000000001')->>'profit_minor'), '3750000',
  'profit: the sale (32,500, cost 0) and the revaluation gain (5,000)');
select is((public.get_shop_boxes('a6200000-0000-0000-0000-000000000001')->>'cash_minor'), '1500000', '15,000 came in');
select is((public.get_shop_boxes('a6200000-0000-0000-0000-000000000001')->>'collected_profit_minor'), '1500000',
  'collected = what came in, not more');
select is((public.get_shop_boxes('a6200000-0000-0000-0000-000000000001')->>'pending_profit_minor'), '2250000',
  'the rest (22,500, gain included) is still in the debt');
select is((public.get_shop_boxes('a6200000-0000-0000-0000-000000000001')->>'receivable_minor'), '2250000', 'which is what the customer still owes');
select * from finish();
rollback;
