-- 0092: a cashier, an accountant and another shop calling the API directly.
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
create function pg_temp.lines(a int, b int, n bigint) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('account_id', 'd7400000-0000-0000-0000-00000000000' || to_hex(a), 'currency', 'SYP', 'debit', n::text, 'credit', '0'),
                           jsonb_build_object('account_id', 'd7400000-0000-0000-0000-00000000000' || to_hex(b), 'currency', 'SYP', 'debit', '0', 'credit', n::text)) $$;
create function pg_temp.contact(p_name text, p_kind text, p_open text, p_side text) returns uuid language sql as $$
  select public.create_contact('a7400000-0000-0000-0000-000000000001', p_name, p_kind, 'SYP', null, null, '0', null, p_open, p_side, null, 'e7400000-0000-0000-0000-000000000001', 'new-name-' || p_name) $$;
create function pg_temp.trade(p_kind text, p_qty bigint, p_unit bigint, p_key text) returns uuid language sql as $$
  select (public.record_shop_trade('a7400000-0000-0000-0000-000000000001', 'e7400000-0000-0000-0000-000000000001', p_kind, null, 'SYP',
    jsonb_build_array(jsonb_build_object('product_id', 'f7400000-0000-0000-0000-0000000000a1', 'qty_milli', p_qty::text, 'unit_minor', p_unit::text)),
    round(p_qty::numeric * p_unit / 1000)::text, 'f7410000-0000-0000-0000-000000000001', p_key, public.shop_today())->>'invoice_id')::uuid $$;

-- The owner's normal day.
select public.test_as('c7400000-0000-0000-0000-000000000001');
select public.post_journal_entry_safe('a7400000-0000-0000-0000-000000000001', 'e7400000-0000-0000-0000-000000000001', public.shop_today(), 'capital', 'capital-74', pg_temp.lines(7, 9, 1000000));
select set_config('t.buy', pg_temp.trade('purchase', 10000, 500, 'lim-buy-001')::text, true);
select set_config('t.sell', pg_temp.trade('sales', 2000, 900, 'lim-sell-001')::text, true);

-- 1-3. The cashier.
select public.test_as('c7400000-0000-0000-0000-000000000003');
select throws_ok($$select public.post_journal_entry('a7400000-0000-0000-0000-000000000001', 'e7400000-0000-0000-0000-000000000001', public.shop_today(), 'x', 'steal-01', pg_temp.lines(10, 7, 50000))$$, '42501', null, 'no free entry');
select throws_ok($$select public.post_journal_entry_safe('a7400000-0000-0000-0000-000000000001', 'e7400000-0000-0000-0000-000000000001', public.shop_today(), 'x', 'steal-02', pg_temp.lines(10, 7, 50000))$$, '42501', null, 'nor through the safe one');
select throws_ok($$select public.barcode_stock_in('a7400000-0000-0000-0000-000000000001', 'e7400000-0000-0000-0000-000000000001', 'P-1', 'Renamed', 'SYP', '1', '5000', '100000', false, 'steal-03')$$, '42501', null, 'no stock from nothing');
select throws_ok($$select pg_temp.contact('Ghost', 'supplier', '70000', 'payable')$$, '42501', null, 'no invented debt to a supplier');
select throws_ok($$select pg_temp.contact('Ghost2', 'customer', '70000', 'receivable')$$, '42501', null, 'nor of a customer');
select lives_ok($$select pg_temp.contact('Walk-in', 'customer', '0', null)$$, 'a new customer without a debt is fine');
select lives_ok($$select public.upsert_quick_product('a7400000-0000-0000-0000-000000000001', 'priced', 'SYP', '1', '1', false)$$, 'typing the name of a known item');
select lives_ok($$select public.upsert_quick_product('a7400000-0000-0000-0000-000000000001', 'service', 'SYP', '1', '999999', true)$$, 'nor turns a service into goods');
select lives_ok($$select public.upsert_quick_product('a7400000-0000-0000-0000-000000000001', 'unpriced', 'SYP', '700', '0', false)$$, 'and of one without a price');
reset role;
select is((select string_agg(price_minor || '/' || cost_minor, ' ' order by sku) from products where sku in ('P-1', 'P-2') and org_id = 'a7400000-0000-0000-0000-000000000001'), '900/500 700/0', 'the known price stays; the missing one is filled in');
select is((select track_stock || '/' || cost_minor from products where sku = 'S-1' and org_id = 'a7400000-0000-0000-0000-000000000001'), 'false/0', 'the service stays a service');
select public.test_as('c7400000-0000-0000-0000-000000000003');
select lives_ok($$select pg_temp.trade('sales', 1000, 900, 'lim-sell-002')$$, 'the cashier still sells');
select lives_ok($$select public.record_cash_count('a7400000-0000-0000-0000-000000000001', 'f7410000-0000-0000-0000-000000000001', '1000', 'lim-count-01', 'short')$$, 'and counts the till');

-- A sale on credit to an invented name, returned with the «refund» in cash.
select set_config('t.ghost', pg_temp.contact('Ghost3', 'customer', '0', null)::text, true);
select set_config('t.gs', (public.record_shop_trade('a7400000-0000-0000-0000-000000000001', 'e7400000-0000-0000-0000-000000000001', 'sales', current_setting('t.ghost')::uuid, 'SYP',
  '[{"product_id":"f7400000-0000-0000-0000-0000000000a1","qty_milli":"2000","unit_minor":"900"}]', '500', 'f7410000-0000-0000-0000-000000000001', 'lim-ghost-01', public.shop_today())->>'invoice_id'), true);
create function pg_temp.giveback(q text, cash text, k text) returns jsonb language sql as $$
  select public.record_sales_return('a7400000-0000-0000-0000-000000000001', current_setting('t.gs')::uuid,
    (select jsonb_build_array(jsonb_build_object('invoice_line_id', id::text, 'qty_milli', q)) from public.invoice_lines where invoice_id = current_setting('t.gs')::uuid), cash, 'f7410000-0000-0000-0000-000000000001', k) $$;
select throws_ok($$select pg_temp.giveback('1000', '501', 'lim-gb-001')$$, '42501', null, 'no more cash than was paid on it');
select lives_ok($$select pg_temp.giveback('1000', '500', 'lim-gb-002')$$, 'what was paid can go back');
select throws_ok($$select pg_temp.giveback('1000', '1', 'lim-gb-003')$$, '42501', null, 'once');
select lives_ok($$select public.record_sales_return('a7400000-0000-0000-0000-000000000001', (select id from public.invoices where contact_id is null and kind = 'sales' and org_id = 'a7400000-0000-0000-0000-000000000001' order by created_at desc, number desc limit 1),
  (select jsonb_build_array(jsonb_build_object('invoice_line_id', l.id::text, 'qty_milli', '500')) from public.invoice_lines l where l.invoice_id = (select id from public.invoices where contact_id is null and kind = 'sales' and org_id = 'a7400000-0000-0000-0000-000000000001' order by created_at desc, number desc limit 1)),
  '450', 'f7410000-0000-0000-0000-000000000001', 'lim-gb-004')$$, 'a cash sale is refunded as before');
-- A payment that was cancelled is not paid any more.
select set_config('t.gs', (public.record_shop_trade('a7400000-0000-0000-0000-000000000001', 'e7400000-0000-0000-0000-000000000001', 'sales', current_setting('t.ghost')::uuid, 'SYP',
  '[{"product_id":"f7400000-0000-0000-0000-0000000000a3","qty_milli":"1000","unit_minor":"300"}]', '0', null, 'lim-ghost-02', public.shop_today())->>'invoice_id'), true);
select public.post_contact_payment(p_contact => current_setting('t.ghost')::uuid, p_side => 'receivable', p_branch => 'e7400000-0000-0000-0000-000000000001',
  p_cashbox => 'f7410000-0000-0000-0000-000000000001', p_currency => 'SYP', p_amount_minor => '1200', p_date => public.shop_today(), p_key => 'lim-pay-0002');
select public.test_as('c7400000-0000-0000-0000-000000000001');
select public.cancel_contact_payment(p_org => 'a7400000-0000-0000-0000-000000000001', p_transaction => (select id from public.contact_transactions where source_type = 'payment' and amount_minor = 1200 and contact_id = current_setting('t.ghost')::uuid), p_key => 'lim-pay-cancel', p_date => public.shop_today());
select public.test_as('c7400000-0000-0000-0000-000000000003');
select throws_ok($$select pg_temp.giveback('1000', '300', 'lim-gb-005')$$, '42501', null, 'a cancelled payment gives nothing back');
select throws_ok($$insert into public.invoices(org_id, kind, number, currency, issue_date, status, total_minor, created_by, journal_entry_id) values
  ('a7400000-0000-0000-0000-000000000001', 'sales', 'BLOCK-1', 'SYP', public.shop_today(), 'draft', 1, 'c7400000-0000-0000-0000-000000000003', (select id from public.journal_entries limit 1))$$, '42501', null, 'a draft cannot point at an entry');
select lives_ok($$insert into public.invoices(org_id, kind, number, currency, issue_date, status, total_minor, created_by) values
  ('a7400000-0000-0000-0000-000000000001', 'sales', 'DRAFT-1', 'SYP', public.shop_today(), 'draft', 1, 'c7400000-0000-0000-0000-000000000003')$$, 'an ordinary draft is saved');

-- 4-5. The accountant.
select public.test_as('c7400000-0000-0000-0000-000000000005');
select throws_ok($$select public.barcode_stock_in('a7400000-0000-0000-0000-000000000001', 'e7400000-0000-0000-0000-000000000001', 'P-1', 'Priced', 'SYP', '900', '500', '1000', false, 'lim-bar-001')$$, '22023', null, 'stock always with its entry');
select lives_ok($$select public.barcode_stock_in('a7400000-0000-0000-0000-000000000001', 'e7400000-0000-0000-0000-000000000001', 'P-1', 'Priced', 'SYP', '900', '500', '1000', true, 'lim-bar-002')$$, 'received by barcode');
select public.record_opening_stock('a7400000-0000-0000-0000-000000000001', 'e7400000-0000-0000-0000-000000000001', 'f7400000-0000-0000-0000-0000000000a2', '1000', '300', public.shop_today(), 'lim-open-001');
select public.record_sales_return('a7400000-0000-0000-0000-000000000001', current_setting('t.sell')::uuid,
  (select jsonb_build_array(jsonb_build_object('invoice_line_id', id::text, 'qty_milli', '1000')) from public.invoice_lines where invoice_id = current_setting('t.sell')::uuid), '900', 'f7410000-0000-0000-0000-000000000001', 'lim-sret-001');
select public.record_purchase_return('a7400000-0000-0000-0000-000000000001', current_setting('t.buy')::uuid,
  (select jsonb_build_array(jsonb_build_object('invoice_line_id', id::text, 'qty_milli', '1000')) from public.invoice_lines where invoice_id = current_setting('t.buy')::uuid), '500', 'f7410000-0000-0000-0000-000000000001', 'lim-pret-001');
select throws_ok(format('select public.reverse_journal_entry(%L, %L)', id, 'undo-' || id), '55000', null, 'cannot be undone alone: ' || memo)
  from public.journal_entries where org_id = 'a7400000-0000-0000-0000-000000000001' and idempotency_key ~ '^lim-(sret|pret|bar|open|count)' order by id;
select is((select count(*)::int from public.journal_entries where org_id = 'a7400000-0000-0000-0000-000000000001' and idempotency_key ~ '^lim-(sret|pret|bar|open|count)'), 6, 'all six kinds were tried');
select public.post_smart_expense('a7400000-0000-0000-0000-000000000001', 'e7400000-0000-0000-0000-000000000001', public.shop_today(), 'SYP', '400', 'tea', 'lim-exp-001');
select lives_ok($$select public.reverse_journal_entry((select id from public.journal_entries where org_id = 'a7400000-0000-0000-0000-000000000001' and memo ~ 'tea' limit 1), 'lim-undo-exp')$$, 'an expense is still cancelled');
select throws_ok($$update public.contacts set debt_link_opening = 0 where id = '97400000-0000-0000-0000-000000000001'$$, '42501', null, 'the dollar link of a debt is not edited by hand');
select throws_ok($$update public.contacts set currency = 'USD' where id = '97400000-0000-0000-0000-000000000001'$$, '42501', null, 'nor the currency');
select lives_ok($$update public.contacts set phone = '0999', notes = 'n' where id = '97400000-0000-0000-0000-000000000001'$$, 'a phone number is');

-- 6. Another shop's owner.
select public.test_as('c7400000-0000-0000-0000-000000000002');
select throws_ok($$select public.add_member_by_email('b7400000-0000-0000-0000-000000000001', 'ali@staff.sama.invalid', 'cashier')$$, 'P0002', 'no account uses this email yet', 'cannot attach this shop''s employee');
select throws_ok($$select public.add_member('b7400000-0000-0000-0000-000000000001', 'c7400000-0000-0000-0000-000000000006', 'cashier')$$, 'P0002', null, 'by id neither');
select public.test_as('c7400000-0000-0000-0000-000000000006');
select throws_ok($$select public.create_organization('My own', 'SYP')$$, '23505', null, 'an employee''s account does not open a shop');
select public.test_as('c7400000-0000-0000-0000-000000000001');
select ok(public.staff_reset_check('a7400000-0000-0000-0000-000000000001', 'c7400000-0000-0000-0000-000000000006'), 'the owner can still change his employee''s password');

reset role;
select is((select round(sum(qty_milli::numeric * unit_cost_minor) / 1000) from stock_movements where org_id = 'a7400000-0000-0000-0000-000000000001'),
  (select sum(debit - credit) from journal_lines where account_id = 'd7400000-0000-0000-0000-000000000004'), 'inventory account = stock value');
select is((select string_agg(proname, ', ') from pg_proc where pronamespace = 'public'::regnamespace and not prosecdef and prosrc ~ '\mpost_journal_entry\s*\('), null, 'every caller of the internal entry function runs as its owner');
select * from finish();
rollback;
