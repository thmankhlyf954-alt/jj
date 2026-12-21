-- pgTAP: get_product_sales_activity (0085): last sale and first stock-in per item, members only.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function public.test_as_046(u uuid) returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', u::text, true);
  set local role authenticated;
end $$;

insert into auth.users(id, email) values
 ('c4600000-0000-0000-0000-000000000001', 'cashier@t46.local'), ('c4600000-0000-0000-0000-000000000002', 'other@t46.local');
insert into organizations(id, name, base_currency) values
 ('a4600000-0000-0000-0000-000000000001', 'Activity', 'USD'), ('b4600000-0000-0000-0000-000000000001', 'Other', 'USD');
insert into memberships(org_id, user_id, role) values
 ('a4600000-0000-0000-0000-000000000001', 'c4600000-0000-0000-0000-000000000001', 'cashier'),
 ('b4600000-0000-0000-0000-000000000001', 'c4600000-0000-0000-0000-000000000002', 'owner');
insert into products (id, org_id, sku, name, currency, price_minor) values
 ('f4600000-0000-0000-0000-000000000001', 'a4600000-0000-0000-0000-000000000001', 'A', 'sold', 'USD', 100),
 ('f4600000-0000-0000-0000-000000000002', 'a4600000-0000-0000-0000-000000000001', 'B', 'never sold', 'USD', 100),
 ('f4600000-0000-0000-0000-000000000003', 'a4600000-0000-0000-0000-000000000001', 'C', 'no movement', 'USD', 100);
insert into invoices (id, org_id, kind, number, currency, issue_date, created_by) values
 ('1a460000-0000-0000-0000-000000000001', 'a4600000-0000-0000-0000-000000000001', 'sales', 'S46-1', 'USD', current_date, 'c4600000-0000-0000-0000-000000000001'),
 ('1a460000-0000-0000-0000-000000000002', 'a4600000-0000-0000-0000-000000000001', 'sales', 'S46-2', 'USD', current_date, 'c4600000-0000-0000-0000-000000000001'),
 ('1a460000-0000-0000-0000-000000000003', 'a4600000-0000-0000-0000-000000000001', 'purchase', 'P46-1', 'USD', current_date, 'c4600000-0000-0000-0000-000000000001'),
 ('1a460000-0000-0000-0000-000000000004', 'a4600000-0000-0000-0000-000000000001', 'purchase', 'P46-2', 'USD', current_date, 'c4600000-0000-0000-0000-000000000001');
insert into stock_movements (org_id, product_id, qty_milli, unit_cost_minor, invoice_id, created_by, created_at) values
 -- A: opening stock 60 days ago, a purchase 20 days ago, sales 40 and 10 days ago.
 ('a4600000-0000-0000-0000-000000000001', 'f4600000-0000-0000-0000-000000000001', 10000, 50, null, 'c4600000-0000-0000-0000-000000000001', now() - interval '60 days'),
 ('a4600000-0000-0000-0000-000000000001', 'f4600000-0000-0000-0000-000000000001', 5000, 50, '1a460000-0000-0000-0000-000000000003', 'c4600000-0000-0000-0000-000000000001', now() - interval '20 days'),
 ('a4600000-0000-0000-0000-000000000001', 'f4600000-0000-0000-0000-000000000001', -1000, 50, '1a460000-0000-0000-0000-000000000001', 'c4600000-0000-0000-0000-000000000001', now() - interval '40 days'),
 ('a4600000-0000-0000-0000-000000000001', 'f4600000-0000-0000-0000-000000000001', -2000, 50, '1a460000-0000-0000-0000-000000000002', 'c4600000-0000-0000-0000-000000000001', now() - interval '10 days'),
 -- A: a purchase 5 days ago, then cancelled the same day: the cancel takes stock out with the
 -- purchase invoice id and must not count as a sale.
 ('a4600000-0000-0000-0000-000000000001', 'f4600000-0000-0000-0000-000000000001', 3000, 50, '1a460000-0000-0000-0000-000000000004', 'c4600000-0000-0000-0000-000000000001', now() - interval '5 days'),
 ('a4600000-0000-0000-0000-000000000001', 'f4600000-0000-0000-0000-000000000001', -3000, 50, '1a460000-0000-0000-0000-000000000004', 'c4600000-0000-0000-0000-000000000001', now() - interval '4 days'),
 -- B: received 45 days ago, a stock count took one out (no invoice): not a sale.
 ('a4600000-0000-0000-0000-000000000001', 'f4600000-0000-0000-0000-000000000002', 4000, 50, null, 'c4600000-0000-0000-0000-000000000001', now() - interval '45 days'),
 ('a4600000-0000-0000-0000-000000000001', 'f4600000-0000-0000-0000-000000000002', -1000, 50, null, 'c4600000-0000-0000-0000-000000000001', now() - interval '5 days');

create temp table r46 as select * from public.get_product_sales_activity('a4600000-0000-0000-0000-000000000001') limit 0;
grant all on r46 to authenticated;
select public.test_as_046('c4600000-0000-0000-0000-000000000001');
insert into r46 select * from public.get_product_sales_activity('a4600000-0000-0000-0000-000000000001');
reset role;

select is((select count(*)::int from r46), 2, 'one row per item that moved; none for an item with no movement');
select ok((select abs(extract(epoch from (now() - interval '10 days' - last_sold_at))) < 1 from r46 where product_id = 'f4600000-0000-0000-0000-000000000001'), 'A: last sale = the newest SALE (10 days), not the cancelled purchase (4 days)');
select ok((select abs(extract(epoch from (now() - interval '5 days' - last_in_at))) < 1 from r46 where product_id = 'f4600000-0000-0000-0000-000000000001'), 'A: last restock = the newest stock-in (5 days)');
select is((select last_sold_at from r46 where product_id = 'f4600000-0000-0000-0000-000000000002'), null, 'B: a stock count is not a sale');
select ok((select abs(extract(epoch from (now() - interval '45 days' - last_in_at))) < 1 from r46 where product_id = 'f4600000-0000-0000-0000-000000000002'), 'B: last restock 45 days ago');

select public.test_as_046('c4600000-0000-0000-0000-000000000002');
select throws_ok($$select * from public.get_product_sales_activity('a4600000-0000-0000-0000-000000000001')$$, '42501', null, 'another company cannot read it');
reset role;
select throws_ok($$select * from public.get_product_sales_activity('a4600000-0000-0000-0000-000000000001')$$, '42501', null, 'no signed-in user: refused');
select ok(not has_function_privilege('anon', 'public.get_product_sales_activity(uuid)', 'execute'), 'anon cannot call it');

select * from finish();
rollback;
