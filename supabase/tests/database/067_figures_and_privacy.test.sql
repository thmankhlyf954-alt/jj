-- pgTAP: the day's sales without what came back, no profit on a cashier's wire, and what is really left on each invoice (0104).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
insert into auth.users(id, email) values ('c6700000-0000-0000-0000-000000000001', 'owner@t67.local'), ('c6700000-0000-0000-0000-000000000002', 'cashier@t67.local'), ('c6700000-0000-0000-0000-000000000003', 'other@t67.local');
create function public.test_as(u uuid) returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', u::text, true);
  set local role authenticated;
end $$;
grant execute on function public.test_as(uuid) to authenticated;
select public.test_as('c6700000-0000-0000-0000-000000000001');
select set_config('t.org', public.create_organization('Figures 067', 'SYP')::text, true);
reset role;
insert into memberships(org_id, user_id, role) values (current_setting('t.org')::uuid, 'c6700000-0000-0000-0000-000000000002', 'cashier');
create temp table k as select (select id from public.branches where org_id = current_setting('t.org')::uuid limit 1) b, (select id from public.cashboxes where org_id = current_setting('t.org')::uuid and currency = 'SYP' limit 1) x;
grant select on k to authenticated;
select public.test_as('c6700000-0000-0000-0000-000000000001');
create function pg_temp.o() returns uuid language sql as $$select current_setting('t.org')::uuid$$;
create temp table t as select public.save_product(pg_temp.o(), null, 'Tea', 'TEA', null, 'unit', 'SYP', '9000', '5000', true, null) as p,
  public.create_contact(pg_temp.o(), 'Rana', 'customer', 'SYP', null, null, '0', null, null, null, null, (select b from k), 'contact-067-1') as c;
select public.record_opening_stock(pg_temp.o(), (select b from k), p, '50000', '5000', public.shop_today(), 'open-067-1') from t;
create function pg_temp.sell(who uuid, qty text, paid text, key text) returns uuid language sql as $$
  select (public.record_shop_trade(pg_temp.o(), (select b from k), 'sales', who, 'SYP',
    jsonb_build_array(jsonb_build_object('product_id', (select p from t), 'qty_milli', qty, 'unit_minor', '9000')), paid, case when paid <> '0' then (select x from k) end, key) ->> 'invoice_id')::uuid$$;
create function pg_temp.back(i uuid, qty text, refund text, key text) returns jsonb language sql as $$
  select public.record_sales_return(pg_temp.o(), i, jsonb_build_array(jsonb_build_object('invoice_line_id', (select l.id from public.invoice_lines l where l.invoice_id = i limit 1), 'qty_milli', qty)),
    refund, case when refund <> '0' then (select x from k) end, key, public.shop_today())$$;
create function pg_temp.home(f text) returns text language sql as $$select public.get_shop_home(pg_temp.o(), 'SYP', public.shop_today()) ->> f$$;
create function pg_temp.left_on(i uuid) returns text language sql as $$select public.contact_invoice_rooms(pg_temp.o(), (select c from t), 'receivable', 'SYP') ->> i::text$$;

create temp table s as select pg_temp.sell(null, '1000', '9000', 'sale-067-1') as cash, pg_temp.sell((select c from t), '2000', '0', 'sale-067-2') as debt, pg_temp.sell((select c from t), '1000', '4000', 'sale-067-3') as part;
select is(pg_temp.home('sales_minor') || '/' || pg_temp.home('sales_count'), '36000/3', 'three sales');
select pg_temp.back(cash, '1000', '9000', 'back-067-1') from s;
select is(pg_temp.home('sales_minor') || '/' || pg_temp.home('sales_count'), '27000/2', 'one of them came back whole');
select is((select sum((a->>'credit')::bigint - (a->>'debit')::bigint)::text from jsonb_array_elements(public.get_shop_home(pg_temp.o(), 'SYP', public.shop_today()) -> 'accounts') a where a->>'type' = 'revenue'),
  '27000', 'the same as the revenue the profit is made from');

-- What is left on each invoice.
select is(pg_temp.left_on(debt) || ' ' || pg_temp.left_on(part), '18000 5000', 'on credit, and partly paid') from s;
create temp table pay as select public.post_contact_payment((select c from t), 'receivable', (select b from k), (select x from k), 'SYP', '20000', public.shop_today(), 'pay-067-0001') as r;
select is((pg_temp.left_on(debt)::bigint + pg_temp.left_on(part)::bigint)::text, '3000', 'a later payment is taken off them') from s;
select public.cancel_contact_payment(pg_temp.o(), (select id from public.contact_transactions where org_id = pg_temp.o() and source_type = 'payment' limit 1), 'cancel-067-1', public.shop_today());
select is(pg_temp.left_on(debt) || ' ' || pg_temp.left_on(part), '18000 5000', 'the payment cancelled: both are owed again') from s;
select pg_temp.back(debt, '1000', '0', 'back-067-2') from s;
select is(pg_temp.left_on(debt) || ' ' || pg_temp.left_on(part), '9000 5000', 'half of one came back') from s;
select is((select sum(amount_minor * direction)::text from public.contact_transactions where contact_id = (select c from t)), '14000', 'together: the balance');

-- The cashier.
select public.test_as('c6700000-0000-0000-0000-000000000002');
select ok(public.get_shop_home(pg_temp.o(), 'SYP', public.shop_today())::text !~ '(net_profit|revenue|expense|inventory_value)', 'no profit in the home data');
select is((select string_agg(key, ',' order by key) from jsonb_object_keys(public.get_executive_dashboard(pg_temp.o(), 30) #> '{store_financials,0}') key), 'cash,currency,imbalance,receivables', 'the cash is still there');
select is((select count(*) from public.journal_lines), 0::bigint, 'no ledger lines');
select is((select count(*) from public.stock_cost_layers), 0::bigint, 'no cost layers');
select ok((select sum(qty_milli::bigint) from public.v_stock_on_hand where org_id = pg_temp.o()) = 48000, 'he still sees the quantities');
-- With the checks that otherwise wait for the commit.
set constraints all immediate;
select lives_ok($$select pg_temp.sell(null, '1000', '9000', 'sale-067-9')$$, 'and sells');
select lives_ok($$select pg_temp.sell((select c from t), '1000', '1000', 'sale-067-10')$$, 'and sells on credit');
select lives_ok($$select public.post_contact_payment((select c from t), 'receivable', (select b from k), (select x from k), 'SYP', '500', public.shop_today(), 'pay-067-0002')$$, 'and takes a payment');
select lives_ok($$select public.record_cash_count(pg_temp.o(), (select x from k), '100', 'count-067-1', null)$$, 'and closes the till, short');
reset role;
select throws_ok($$insert into public.journal_lines(entry_id, org_id, account_id, currency, debit, credit)
  select entry_id, org_id, account_id, currency, 5, 0 from public.journal_lines where org_id = pg_temp.o() limit 1$$, null, null, 'an entry out of balance is still refused');
select public.test_as('c6700000-0000-0000-0000-000000000002');
select is(pg_temp.left_on(debt), '9000', 'and sees what is left on an invoice') from s;
select public.test_as('c6700000-0000-0000-0000-000000000003');
select throws_ok($$select public.contact_invoice_rooms(pg_temp.o(), (select c from t), 'receivable', 'SYP')$$, '42501', null, 'another shop sees nothing');
reset role;
select ok(not has_function_privilege('anon', 'public.contact_invoice_rooms(uuid,uuid,text,text)', 'execute'), 'nor a visitor');
select * from finish();
rollback;
