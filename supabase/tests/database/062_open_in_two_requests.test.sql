-- pgTAP: get_shop_start and get_shop_home (0099) give what the app read one by one, to the same people.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
create function public.test_as_062(p_user uuid) returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  set local role authenticated;
end $$;
insert into auth.users(id, email) values
  ('e6200000-0000-0000-0000-000000000001', 'owner-062@test.local'), ('e6200000-0000-0000-0000-000000000002', 'other-062@test.local'),
  ('e6200000-0000-0000-0000-000000000003', 'cashier-062@test.local'), ('e6200000-0000-0000-0000-000000000004', 'nobody-062@test.local');
select public.test_as_062('e6200000-0000-0000-0000-000000000002');
select set_config('t.b', public.create_organization('Other 062', 'SYP')::text, true);
select public.test_as_062('e6200000-0000-0000-0000-000000000001');
select set_config('t.a', public.create_organization('Shop 062', 'SYP')::text, true);
select set_config('t.br', (select id::text from branches where org_id = current_setting('t.a')::uuid order by name limit 1), true);
select set_config('t.box', (select id::text from cashboxes where org_id = current_setting('t.a')::uuid and currency = 'SYP' limit 1), true);
select set_config('t.d', public.shop_today()::text, true);
reset role;
insert into memberships(org_id, user_id, role) values (current_setting('t.a')::uuid, 'e6200000-0000-0000-0000-000000000003', 'cashier');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock) values
 ('f6200000-0000-0000-0000-000000000001', current_setting('t.a')::uuid, 'H-1', 'Soap', 'SYP', 500, 300, 0, true),
 ('f6200000-0000-0000-0000-000000000002', current_setting('t.a')::uuid, 'H-2', 'Rice', 'SYP', 700, 400, 0, true),
 ('f6200000-0000-0000-0000-000000000003', current_setting('t.a')::uuid, 'H-3', 'Service', 'SYP', 250, 0, 0, false),
 ('f6200000-0000-0000-0000-000000000004', current_setting('t.a')::uuid, 'H-4', 'Never bought', 'SYP', 250, 0, 0, true);
insert into contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash) values
 ('96200000-0000-0000-0000-000000000011', current_setting('t.a')::uuid, 'Abu', 'customer', 'SYP', 'e6200000-0000-0000-0000-000000000001', 'fixture-062a', '\x00'),
 ('96200000-0000-0000-0000-000000000012', current_setting('t.a')::uuid, 'Rana', 'customer', 'SYP', 'e6200000-0000-0000-0000-000000000001', 'fixture-062b', '\x00');

create function public.trade_062(p_kind text, p_contact uuid, p_product text, p_qty text, p_unit text, p_paid text, p_day date, p_key text) returns jsonb language sql as $$
  select public.record_shop_trade(current_setting('t.a')::uuid, current_setting('t.br')::uuid, p_kind, p_contact, 'SYP',
    jsonb_build_array(jsonb_build_object('product_id', p_product, 'qty_milli', p_qty, 'unit_minor', p_unit)), p_paid, current_setting('t.box')::uuid, p_key, p_day) $$;
grant execute on function public.trade_062(text, uuid, text, text, text, text, date, text) to authenticated;

select public.test_as_062('e6200000-0000-0000-0000-000000000001');
create temp view home_062 as select public.get_shop_home(current_setting('t.a')::uuid, 'SYP', current_setting('t.d')::date) as h;
select is((select h->>'sales_minor' from home_062), '0', 'a new shop has sold nothing');
select is((select h->'balances' from home_062), '[]'::jsonb, 'and nobody owes');

select public.record_owner_funded_purchase(current_setting('t.a')::uuid, current_setting('t.br')::uuid, null, 'SYP',
  '[{"product_id":"f6200000-0000-0000-0000-000000000001","qty_milli":"10000","unit_minor":"300"}]', current_setting('t.box')::uuid, 'h62-buy-000001', current_setting('t.d')::date);
select public.record_owner_funded_purchase(current_setting('t.a')::uuid, current_setting('t.br')::uuid, null, 'SYP',
  '[{"product_id":"f6200000-0000-0000-0000-000000000002","qty_milli":"3000","unit_minor":"400"}]', current_setting('t.box')::uuid, 'h62-buy-000002', current_setting('t.d')::date);
select public.trade_062('sales', null, 'f6200000-0000-0000-0000-000000000001', '2000', '500', '1000', current_setting('t.d')::date, 'h62-sale-00001');
select public.trade_062('sales', '96200000-0000-0000-0000-000000000011', 'f6200000-0000-0000-0000-000000000002', '1000', '700', '200', current_setting('t.d')::date, 'h62-sale-00002');
select public.trade_062('sales', null, 'f6200000-0000-0000-0000-000000000001', '1000', '500', '500', current_setting('t.d')::date - 1, 'h62-sale-00003');
select is((select h->>'sales_minor' from home_062), '1700', 'today''s sales, without yesterday''s');
select is((select (h->>'sales_count')::int from home_062), 2, 'two invoices today');
select is((select (h->>'estimated')::boolean from home_062), false, 'every item sold has a cost');
select public.trade_062('sales', null, 'f6200000-0000-0000-0000-000000000003', '1000', '250', '250', current_setting('t.d')::date, 'h62-sale-00004');
select is((select (h->>'estimated')::boolean from home_062), true, 'an item without a cost makes the profit an estimate');
select public.set_exchange_rate(current_setting('t.a')::uuid, 'USD', 'SYP', '150', current_setting('t.d')::date, 'manual');
select public.trade_062('sales', '96200000-0000-0000-0000-000000000012', 'f6200000-0000-0000-0000-000000000001', '1000', '500', '0', current_setting('t.d')::date, 'h62-sale-00005');
select public.set_contact_debt_link(current_setting('t.a')::uuid, '96200000-0000-0000-0000-000000000012', 'USD', null);

-- Part by part, the same as the separate requests.
select is((select h->'low_stock' from home_062),
  (select jsonb_agg(jsonb_build_object('name', p.name, 'qty_milli', coalesce(q.q, 0)::text) order by p.id) from v_products_safe p
   left join (select product_id, sum(qty_milli::numeric) q from v_stock_on_hand where org_id = current_setting('t.a')::uuid group by 1) q on q.product_id = p.id
   where p.org_id = current_setting('t.a')::uuid and p.is_active and p.track_stock and coalesce(q.q, 0) <= 2000), 'the items about to run out');
select is((select h->'low_stock' from home_062), '[{"name":"Rice","qty_milli":"2000"},{"name":"Never bought","qty_milli":"0"}]'::jsonb, 'by name and quantity');
select is((select h->'store_financials' from home_062), public.get_executive_dashboard(current_setting('t.a')::uuid, 30)->'store_financials', 'the cash');
select is((select h->'accounts' from home_062), public.get_financial_summary(current_setting('t.a')::uuid, current_setting('t.d')::date, current_setting('t.d')::date)->'accounts', 'the profit accounts');
select is((select h->'boxes' from home_062), public.get_shop_boxes(current_setting('t.a')::uuid, 'SYP'), 'the boxes');
select is((select h->'linked' from home_062), public.list_linked_debts(current_setting('t.a')::uuid), 'the dollar-linked debts');
select is((select jsonb_array_length(h->'linked') from home_062), 1, 'one of them');
select is((select sum((b->>'balance_minor')::numeric) from home_062, jsonb_array_elements(h->'balances') b),
  (select sum(balance_minor::numeric) from v_contact_balances where org_id = current_setting('t.a')::uuid and currency = 'SYP' and account_side is not null), 'the debts add up to the same');
select is((select jsonb_array_length(h->'balances') from home_062), 2, 'both customers');

-- The start.
select is(jsonb_array_length(public.get_shop_start()->'shops'), 1, 'only the shops of this user');
select is(public.get_shop_start()#>>'{shops,0,org_id}', current_setting('t.a'), 'this one');
select is(public.get_shop_start()#>>'{shops,0,role}', 'owner', 'with the role');
select is(public.get_shop_start()#>>'{shops,0,branches,0,id}', current_setting('t.br'), 'its branch');
select ok((public.get_shop_start()#>'{shops,0,cashboxes}') @> jsonb_build_array(jsonb_build_object('id', current_setting('t.box'), 'currency', 'SYP')), 'its box');
select is((public.get_shop_start()#>>'{shops,0,currencies,SYP}')::int, (select decimals::int from currencies where code = 'SYP'), 'the decimals');
select is(public.get_shop_start()#>>'{shops,0,subscription,plan_code}', (select plan_code from subscriptions where org_id = current_setting('t.a')::uuid), 'and the plan');
select is(public.get_shop_start()->>'is_owner', 'false', 'not the platform owner');
select throws_ok(format($$select public.get_shop_home(%L, 'SYP', current_date)$$, current_setting('t.b')), '42501', null, 'another shop is refused');
select throws_ok(format($$select public.get_shop_home(%L, 'SYP', null)$$, current_setting('t.a')), '22023', null, 'a day is needed');

-- A cashier: the day, without the profit and the boxes, exactly as with separate requests.
select public.test_as_062('e6200000-0000-0000-0000-000000000003');
select is((select h->>'accounts' from home_062), null, 'a cashier gets no profit');
select is((select h->>'boxes' from home_062), null, 'and no boxes');
select is((select h->>'sales_minor' from home_062), '2450', 'but the sales of the day');
select public.test_as_062('e6200000-0000-0000-0000-000000000004');
select is(public.get_shop_start()->'shops', '[]'::jsonb, 'a user without a shop has none');
select throws_ok($$select h from home_062$$, '42501', null, 'and sees no figures');
reset role; set local role anon;
select throws_ok($$select public.get_shop_start()$$, '42501', null, 'not without signing in');
select throws_ok(format($$select public.get_shop_home(%L, 'SYP', current_date)$$, current_setting('t.a')), '42501', null, 'nor the figures');
reset role;
select * from finish();
rollback;
