-- 0096: items first typed in a sale, wrong phone dates, closing the books, stock without a supplier.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create function public.test_as(p uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p::text, true);
  execute 'set local role authenticated';
end $$;

insert into auth.users(id, email) values
 ('c7400000-0000-0000-0000-000000000001', 'owner@t74.local'), ('c7400000-0000-0000-0000-000000000002', 'other@t74.local'), ('c7400000-0000-0000-0000-000000000003', 'cashier@t74.local');
insert into organizations(id, name, base_currency) values
 ('a7400000-0000-0000-0000-000000000001', 'Reports A', 'SYP'), ('b7400000-0000-0000-0000-000000000001', 'Reports B', 'SYP');
insert into memberships(org_id, user_id, role) values
 ('a7400000-0000-0000-0000-000000000001', 'c7400000-0000-0000-0000-000000000001', 'owner'),
 ('b7400000-0000-0000-0000-000000000001', 'c7400000-0000-0000-0000-000000000002', 'owner'),
 ('a7400000-0000-0000-0000-000000000001', 'c7400000-0000-0000-0000-000000000003', 'cashier');
insert into subscriptions(org_id, plan_code) values ('a7400000-0000-0000-0000-000000000001', 'free'), ('b7400000-0000-0000-0000-000000000001', 'free');
insert into branches(id, org_id, name) values
 ('e7400000-0000-0000-0000-000000000001', 'a7400000-0000-0000-0000-000000000001', 'Main'),
 ('e7400000-0000-0000-0000-000000000002', 'a7400000-0000-0000-0000-000000000001', 'Second');
insert into accounts(id, org_id, code, name, type) values
 ('d7400000-0000-0000-0000-000000000001','a7400000-0000-0000-0000-000000000001','1100','AR','asset'),
 ('d7400000-0000-0000-0000-000000000002','a7400000-0000-0000-0000-000000000001','4000','Sales','revenue'),
 ('d7400000-0000-0000-0000-000000000003','a7400000-0000-0000-0000-000000000001','2200','Output tax','liability'),
 ('d7400000-0000-0000-0000-000000000004','a7400000-0000-0000-0000-000000000001','1300','Inventory','asset'),
 ('d7400000-0000-0000-0000-000000000005','a7400000-0000-0000-0000-000000000001','5000','COGS','expense'),
 ('d7400000-0000-0000-0000-000000000006','a7400000-0000-0000-0000-000000000001','2100','AP','liability'),
 ('d7400000-0000-0000-0000-000000000007','a7400000-0000-0000-0000-000000000001','1000','Cash','asset'),
 ('d7400000-0000-0000-0000-000000000008','a7400000-0000-0000-0000-000000000001','1410','Input tax','asset'),
 ('d7400000-0000-0000-0000-000000000009','a7400000-0000-0000-0000-000000000001','3100','Capital','equity'),
 ('d7400000-0000-0000-0000-00000000000a','a7400000-0000-0000-0000-000000000001','6000','Expenses','expense');
insert into cashboxes(id, org_id, branch_id, name, currency, account_id) values
 ('f7410000-0000-0000-0000-000000000001','a7400000-0000-0000-0000-000000000001','e7400000-0000-0000-0000-000000000001','Main','SYP','d7400000-0000-0000-0000-000000000007');
insert into org_settings(org_id, receivable_account_id, sales_account_id, tax_account_id, inventory_account_id, cogs_account_id, payable_account_id, input_tax_account_id) values
 ('a7400000-0000-0000-0000-000000000001','d7400000-0000-0000-0000-000000000001','d7400000-0000-0000-0000-000000000002','d7400000-0000-0000-0000-000000000003',
  'd7400000-0000-0000-0000-000000000004','d7400000-0000-0000-0000-000000000005','d7400000-0000-0000-0000-000000000006','d7400000-0000-0000-0000-000000000008');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock)
  select ('f7400000-0000-0000-0000-00000000000' || i)::uuid, 'a7400000-0000-0000-0000-000000000001', 'R-' || i, 'Item ' || i, 'SYP', 500, 0, 0, true
  from generate_series(1, 9) i;

insert into contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash) values
 ('97400000-0000-0000-0000-000000000001','a7400000-0000-0000-0000-000000000001','Rana','customer','SYP','c7400000-0000-0000-0000-000000000001','fixture-r74','\x00');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock) values
 ('f7400000-0000-0000-0000-0000000000a1', 'a7400000-0000-0000-0000-000000000001', 'P-1', 'Priced', 'SYP', 900, 500, 0, true),
 ('f7400000-0000-0000-0000-0000000000a2', 'a7400000-0000-0000-0000-000000000001', 'P-2', 'Unpriced', 'SYP', 0, 0, 0, true),
 ('f7400000-0000-0000-0000-0000000000a3', 'a7400000-0000-0000-0000-000000000001', 'S-1', 'Service', 'SYP', 100, 0, 0, false);
update org_settings set opening_balance_account_id = 'd7400000-0000-0000-0000-000000000009' where org_id = 'a7400000-0000-0000-0000-000000000001';
insert into auth.users(id, email) values ('c7400000-0000-0000-0000-000000000005', 'accountant@t74.local'), ('c7400000-0000-0000-0000-000000000006', 'ali@staff.sama.invalid'), ('c7400000-0000-0000-0000-000000000007', 'free@t74.local');
insert into memberships(org_id, user_id, role) values ('a7400000-0000-0000-0000-000000000001', 'c7400000-0000-0000-0000-000000000005', 'accountant'),
 ('a7400000-0000-0000-0000-000000000001', 'c7400000-0000-0000-0000-000000000006', 'cashier');
insert into staff_accounts(user_id, org_id, login, display_name, created_by) values
 ('c7400000-0000-0000-0000-000000000006', 'a7400000-0000-0000-0000-000000000001', 'ali', 'Ali', 'c7400000-0000-0000-0000-000000000001');

create function pg_temp.trade(p_kind text, p_product uuid, p_unit text, k text, d date default public.shop_today()) returns uuid language sql as $$
  select (public.record_shop_trade('a7400000-0000-0000-0000-000000000001', 'e7400000-0000-0000-0000-000000000001', p_kind, null, 'SYP',
    jsonb_build_array(jsonb_build_object('product_id', p_product, 'qty_milli', case p_kind when 'sales' then '1000' else '10000' end, 'unit_minor', p_unit)),
    case p_kind when 'sales' then p_unit else (p_unit::bigint * 10)::text end, 'f7410000-0000-0000-0000-000000000001', k, d)->>'invoice_id')::uuid $$;
create function pg_temp.gl(a text) returns numeric language sql as $$ select coalesce(sum(debit - credit), 0) from public.journal_lines where account_id = ('d7400000-0000-0000-0000-00000000000' || a)::uuid $$;
create function pg_temp.stock(p uuid) returns numeric language sql as $$ select coalesce(sum(qty_milli), 0) from public.stock_movements where product_id = p $$;

select public.test_as('c7400000-0000-0000-0000-000000000003');
select set_config('t.quick', public.upsert_quick_product('a7400000-0000-0000-0000-000000000001', 'Typed in a sale', 'SYP', '1000', '0', false)->>'id', true);
select set_config('t.code', public.upsert_barcode_product('a7400000-0000-0000-0000-000000000001', '62100001', 'Scanned in a sale', 'SYP', '1000', '0', false)->>'id', true);
select lives_ok($$select pg_temp.trade('sales', current_setting('t.quick')::uuid, '1000', 'fp-sale-01')$$, 'sold before it was ever bought');
select lives_ok($$select pg_temp.trade('sales', current_setting('t.code')::uuid, '1000', 'fp-sale-02')$$, 'also by barcode');

select public.test_as('c7400000-0000-0000-0000-000000000001');
select pg_temp.trade('purchase', current_setting('t.quick')::uuid, '700', 'fp-buy-01');
select pg_temp.trade('purchase', current_setting('t.code')::uuid, '700', 'fp-buy-02');
select is(pg_temp.stock(current_setting('t.quick')::uuid) || '/' || pg_temp.stock(current_setting('t.code')::uuid), '10000/10000', 'what was bought is in stock');
select is(pg_temp.gl('4') || '/' || pg_temp.gl('5'), '14000/0', 'its cost is stock, not a loss');
select pg_temp.trade('sales', current_setting('t.quick')::uuid, '1000', 'fp-sale-03');
select is(pg_temp.stock(current_setting('t.quick')::uuid) || '/' || pg_temp.gl('5'), '9000/700', 'the next sale takes from it at its cost');
-- Correcting the price of an item typed in a sale does not bring the false loss back.
select set_config('t.quick2', public.upsert_quick_product('a7400000-0000-0000-0000-000000000001', 'Typed too', 'SYP', '1000', '0', false)->>'id', true);
select public.save_product('a7400000-0000-0000-0000-000000000001', current_setting('t.quick2')::uuid, 'Typed too', null, null, null, 'SYP', '1100', '0', false, null);
select pg_temp.trade('purchase', current_setting('t.quick2')::uuid, '1', 'fp-buy-04');
select is(pg_temp.stock(current_setting('t.quick2')::uuid), 10000::numeric, 'its purchase is stock');
-- «Not counted» chosen by the owner stays.
select set_config('t.service', public.save_product('a7400000-0000-0000-0000-000000000001', null, 'Service', null, null, null, 'SYP', '500', '0', false, null)::text, true);
select pg_temp.trade('purchase', current_setting('t.service')::uuid, '100', 'fp-buy-03');
select is(pg_temp.stock(current_setting('t.service')::uuid) || '/' || pg_temp.gl('5'), '0/1700', 'an item the owner does not count is an expense, as before');

-- Dates.
select lives_ok($$select pg_temp.trade('sales', current_setting('t.quick')::uuid, '1000', 'fp-date-01', public.shop_today() + 1)$$, 'a phone a few hours ahead');
select throws_ok($$select pg_temp.trade('sales', current_setting('t.quick')::uuid, '1000', 'fp-date-02', public.shop_today() + 2)$$, '22023', null, 'a phone with a wrong date is refused');
select throws_ok($$select public.set_exchange_rate('a7400000-0000-0000-0000-000000000001', 'USD', 'SYP', '150', public.shop_today() + 30)$$, '22023', null, 'so is a rate of next month');

select throws_ok($$select public.reverse_journal_entry((select journal_entry_id from public.invoices where org_id = 'a7400000-0000-0000-0000-000000000001' limit 1), 'fp-rev-01', null, public.shop_today() + 5)$$, '22023', null, 'and a reversal');
reset role;
select is(public.cancel_date(null, public.shop_today() + 90), public.shop_today() + 1, 'an old purchase dated far ahead can still be cancelled');
select public.test_as('c7400000-0000-0000-0000-000000000001');

-- Stock by barcode without a supplier.
select set_config('t.ap', pg_temp.gl('6')::text, true);
select public.barcode_stock_in('a7400000-0000-0000-0000-000000000001', 'e7400000-0000-0000-0000-000000000001', '62100002', 'Received', 'SYP', '900', '500', '2000', true, 'fp-bar-01');
select is(pg_temp.gl('6'), current_setting('t.ap')::numeric, 'owes nobody anything');
select is((select sum(credit) from public.journal_lines l join public.accounts a on a.id = l.account_id where a.org_id = 'a7400000-0000-0000-0000-000000000001' and a.code = '3000'), 1000::numeric, 'it is the owner''s money');

-- Search.
select is((public.list_journal_entries_page('a7400000-0000-0000-0000-000000000001', p_search => 'Inventory')->>'total')::int,
  (select count(distinct entry_id)::int from public.journal_lines where account_id = 'd7400000-0000-0000-0000-000000000004'), 'entries are found by the name of an account');
select is((public.list_journal_entries_page('a7400000-0000-0000-0000-000000000001', p_search => 'nothing like it')->>'total')::int, 0, 'and nothing else');

-- A new item whose answer was lost.
select set_config('t.item', public.save_product('a7400000-0000-0000-0000-000000000001', null, 'Twice', null, null, null, 'SYP', '500', '0', true, null, 'fp-item-01')::text, true);
select is(public.save_product('a7400000-0000-0000-0000-000000000001', null, 'Twice', null, null, null, 'SYP', '500', '0', true, null, 'fp-item-01')::text, current_setting('t.item'), 'sent again: the same item');
select is((select count(*)::int from public.products where name = 'Twice' and org_id = 'a7400000-0000-0000-0000-000000000001'), 1, 'one item');
select public.record_opening_stock('a7400000-0000-0000-0000-000000000001', 'e7400000-0000-0000-0000-000000000001', current_setting('t.item')::uuid, '1000', '300', public.shop_today(), 'fp-open-01');
select ok(public.get_operation_result('a7400000-0000-0000-0000-000000000001', 'fp-open-01') is not null, 'the server knows an operation recorded in the ledger');
select ok(public.get_operation_result('a7400000-0000-0000-0000-000000000001', 'fp-open-0') is null, 'and only that one');

-- Closing.
select throws_ok($$select public.close_books('a7400000-0000-0000-0000-000000000001', public.shop_today())$$, '22023', null, 'today cannot be closed');
select lives_ok($$select public.close_books('a7400000-0000-0000-0000-000000000001', public.shop_today() - 1)$$, 'yesterday can');
select lives_ok($$select pg_temp.trade('sales', current_setting('t.quick')::uuid, '1000', 'fp-close-01')$$, 'and today goes on');
select throws_ok($$select pg_temp.trade('sales', current_setting('t.quick')::uuid, '1000', 'fp-close-02', public.shop_today() - 1)$$, '55000', null, 'an offline sale of yesterday is refused');
select lives_ok($$select pg_temp.trade('sales', current_setting('t.quick')::uuid, '1000', 'fp-close-02')$$, 'and accepted under the same key with today''s date');
select * from finish();
rollback;
