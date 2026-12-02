-- pgTAP: the inventory screen's stock value equals the dashboard's, per branch, after purchases at
-- different prices and a sale; anon cannot read it; another organization sees nothing.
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
 ('c6100000-0000-0000-0000-0000000000a1', 'owner@t61v.local'),
 ('c6100000-0000-0000-0000-0000000000a2', 'other@t61v.local');
insert into organizations(id, name, base_currency) values
 ('a6100000-0000-0000-0000-0000000000a1', 'Value shop', 'USD'),
 ('b6100000-0000-0000-0000-0000000000a1', 'Other', 'USD');
insert into memberships(org_id, user_id, role) values
 ('a6100000-0000-0000-0000-0000000000a1', 'c6100000-0000-0000-0000-0000000000a1', 'owner'),
 ('b6100000-0000-0000-0000-0000000000a1', 'c6100000-0000-0000-0000-0000000000a2', 'owner');
insert into branches(id, org_id, name) values
 ('e6100000-0000-0000-0000-0000000000a1', 'a6100000-0000-0000-0000-0000000000a1', 'Main'),
 ('e6100000-0000-0000-0000-0000000000a2', 'a6100000-0000-0000-0000-0000000000a1', 'Second');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock) values
 ('f6100000-0000-0000-0000-0000000000a1', 'a6100000-0000-0000-0000-0000000000a1', 'V-1', 'Tea', 'USD', 900, 500, 0, true);
-- Bought 10 at 5.00 and 10 at 6.00 in Main, sold 4 at the average (5.50); 3 at 7.00 in Second.
insert into stock_movements(org_id, product_id, branch_id, qty_milli, unit_cost_minor, created_by) values
 ('a6100000-0000-0000-0000-0000000000a1', 'f6100000-0000-0000-0000-0000000000a1', 'e6100000-0000-0000-0000-0000000000a1', 10000, 500, 'c6100000-0000-0000-0000-0000000000a1'),
 ('a6100000-0000-0000-0000-0000000000a1', 'f6100000-0000-0000-0000-0000000000a1', 'e6100000-0000-0000-0000-0000000000a1', 10000, 600, 'c6100000-0000-0000-0000-0000000000a1'),
 ('a6100000-0000-0000-0000-0000000000a1', 'f6100000-0000-0000-0000-0000000000a1', 'e6100000-0000-0000-0000-0000000000a1', -4000, 550, 'c6100000-0000-0000-0000-0000000000a1'),
 ('a6100000-0000-0000-0000-0000000000a1', 'f6100000-0000-0000-0000-0000000000a1', 'e6100000-0000-0000-0000-0000000000a2', 3000, 700, 'c6100000-0000-0000-0000-0000000000a1');

select public.test_as('c6100000-0000-0000-0000-0000000000a1');
select is((select qty_milli || ':' || value_minor from v_stock_value_by_branch where branch_id='e6100000-0000-0000-0000-0000000000a1'),
  '16000:8800', 'Main: 16 left worth 50+60-22 = 88.00, not 16 × the card cost (80.00)');
select is((select qty_milli || ':' || value_minor from v_stock_value_by_branch where branch_id='e6100000-0000-0000-0000-0000000000a2'),
  '3000:2100', 'Second branch on its own');
select is((select sum(value_minor::bigint) from v_stock_value_by_branch where org_id='a6100000-0000-0000-0000-0000000000a1'),
  ((public.get_executive_dashboard('a6100000-0000-0000-0000-0000000000a1', 30))->'store_financials'->0->>'inventory_value')::numeric,
  'the screen total equals the dashboard inventory value');

select public.test_as('c6100000-0000-0000-0000-0000000000a2');
select is((select count(*) from v_stock_value_by_branch), 0::bigint, 'another organization sees nothing');
reset role;
select ok(not has_table_privilege('anon', 'public.v_stock_value_by_branch', 'select'), 'anon cannot read it');

select * from finish();
rollback;
