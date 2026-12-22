-- 0090: cash flow, profit in dollars at each day's rate, and one account's statement; checked against the ledger.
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
 ('c7200000-0000-0000-0000-000000000001', 'owner@t72.local'), ('c7200000-0000-0000-0000-000000000002', 'other@t72.local'), ('c7200000-0000-0000-0000-000000000003', 'cashier@t72.local');
insert into organizations(id, name, base_currency) values
 ('a7200000-0000-0000-0000-000000000001', 'Reports A', 'SYP'), ('b7200000-0000-0000-0000-000000000001', 'Reports B', 'SYP');
insert into memberships(org_id, user_id, role) values
 ('a7200000-0000-0000-0000-000000000001', 'c7200000-0000-0000-0000-000000000001', 'owner'),
 ('b7200000-0000-0000-0000-000000000001', 'c7200000-0000-0000-0000-000000000002', 'owner'),
 ('a7200000-0000-0000-0000-000000000001', 'c7200000-0000-0000-0000-000000000003', 'cashier');
insert into subscriptions(org_id, plan_code) values ('a7200000-0000-0000-0000-000000000001', 'free'), ('b7200000-0000-0000-0000-000000000001', 'free');
insert into branches(id, org_id, name) values
 ('e7200000-0000-0000-0000-000000000001', 'a7200000-0000-0000-0000-000000000001', 'Main'),
 ('e7200000-0000-0000-0000-000000000002', 'a7200000-0000-0000-0000-000000000001', 'Second');
insert into accounts(id, org_id, code, name, type) values
 ('d7200000-0000-0000-0000-000000000001','a7200000-0000-0000-0000-000000000001','1100','AR','asset'),
 ('d7200000-0000-0000-0000-000000000002','a7200000-0000-0000-0000-000000000001','4000','Sales','revenue'),
 ('d7200000-0000-0000-0000-000000000003','a7200000-0000-0000-0000-000000000001','2200','Output tax','liability'),
 ('d7200000-0000-0000-0000-000000000004','a7200000-0000-0000-0000-000000000001','1300','Inventory','asset'),
 ('d7200000-0000-0000-0000-000000000005','a7200000-0000-0000-0000-000000000001','5000','COGS','expense'),
 ('d7200000-0000-0000-0000-000000000006','a7200000-0000-0000-0000-000000000001','2100','AP','liability'),
 ('d7200000-0000-0000-0000-000000000007','a7200000-0000-0000-0000-000000000001','1000','Cash','asset'),
 ('d7200000-0000-0000-0000-000000000008','a7200000-0000-0000-0000-000000000001','1410','Input tax','asset'),
 ('d7200000-0000-0000-0000-000000000009','a7200000-0000-0000-0000-000000000001','3100','Capital','equity'),
 ('d7200000-0000-0000-0000-00000000000a','a7200000-0000-0000-0000-000000000001','6000','Expenses','expense');
insert into cashboxes(id, org_id, branch_id, name, currency, account_id) values
 ('f7210000-0000-0000-0000-000000000001','a7200000-0000-0000-0000-000000000001','e7200000-0000-0000-0000-000000000001','Main','SYP','d7200000-0000-0000-0000-000000000007');
insert into org_settings(org_id, receivable_account_id, sales_account_id, tax_account_id, inventory_account_id, cogs_account_id, payable_account_id, input_tax_account_id) values
 ('a7200000-0000-0000-0000-000000000001','d7200000-0000-0000-0000-000000000001','d7200000-0000-0000-0000-000000000002','d7200000-0000-0000-0000-000000000003',
  'd7200000-0000-0000-0000-000000000004','d7200000-0000-0000-0000-000000000005','d7200000-0000-0000-0000-000000000006','d7200000-0000-0000-0000-000000000008');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock)
  select ('f7200000-0000-0000-0000-00000000000' || i)::uuid, 'a7200000-0000-0000-0000-000000000001', 'R-' || i, 'Item ' || i, 'SYP', 500, 0, 0, true
  from generate_series(1, 9) i;

insert into contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash) values
 ('97200000-0000-0000-0000-000000000001','a7200000-0000-0000-0000-000000000001','Rana','customer','SYP','c7200000-0000-0000-0000-000000000001','fixture-r72','\x00');
-- 1 USD = 100 pounds in April, 200 from 1 May.
insert into exchange_rates(org_id, base_currency, quote_currency, rate, rate_date, source, created_by) values
 ('a7200000-0000-0000-0000-000000000001','USD','SYP',100,'2026-04-01','manual','c7200000-0000-0000-0000-000000000001'),
 ('a7200000-0000-0000-0000-000000000001','USD','SYP',200,'2026-05-01','manual','c7200000-0000-0000-0000-000000000001');

create function pg_temp.entry(p_date date, p_debit int, p_credit int, p_amount bigint, p_key text) returns uuid language sql as $$
  select public.post_journal_entry_safe('a7200000-0000-0000-0000-000000000001', 'e7200000-0000-0000-0000-000000000001', p_date, p_key, p_key, jsonb_build_array(
    jsonb_build_object('account_id', 'd7200000-0000-0000-0000-00000000000' || to_hex(p_debit), 'currency', 'SYP', 'debit', p_amount::text, 'credit', '0'),
    jsonb_build_object('account_id', 'd7200000-0000-0000-0000-00000000000' || to_hex(p_credit), 'currency', 'SYP', 'debit', '0', 'credit', p_amount::text))) $$;
create function pg_temp.trade(p_kind text, p_contact uuid, p_qty bigint, p_unit bigint, p_paid bigint, p_date date, p_key text) returns uuid language sql as $$
  select (public.record_shop_trade('a7200000-0000-0000-0000-000000000001', 'e7200000-0000-0000-0000-000000000001', p_kind, p_contact, 'SYP',
    jsonb_build_array(jsonb_build_object('product_id', 'f7200000-0000-0000-0000-000000000001', 'qty_milli', p_qty::text, 'unit_minor', p_unit::text)),
    p_paid::text, case when p_paid > 0 then 'f7210000-0000-0000-0000-000000000001'::uuid end, p_key, p_date)->>'invoice_id')::uuid $$;
create function pg_temp.flow(p_from date, p_to date) returns jsonb language sql as $$
  select public.get_cash_flow('a7200000-0000-0000-0000-000000000001', 'SYP', p_from, p_to) $$;
create function pg_temp.g(p_flow jsonb, p_kind text) returns text language sql as $$
  select (x->>'in_minor') || '/' || (x->>'out_minor') from jsonb_array_elements(p_flow->'groups') x where x->>'kind' = p_kind $$;

select public.test_as('c7200000-0000-0000-0000-000000000001');
select pg_temp.entry('2026-04-01', 7, 9, 1000000, 'rep-capital-01');                                                     -- owner puts in 1,000,000
select pg_temp.trade('purchase', null, 100000, 1000, 100000, '2026-04-02', 'rep-buy-0001');                               -- buys 100 at 1,000
select set_config('t.sale', pg_temp.trade('sales', null, 10000, 3000, 30000, '2026-04-10', 'rep-sell-0001')::text, true); -- April: sells 10 at 3,000
select pg_temp.trade('sales', null, 10000, 6000, 60000, '2026-05-10', 'rep-sell-0002');                                   -- May: sells 10 at 6,000
select pg_temp.trade('sales', '97200000-0000-0000-0000-000000000001', 5000, 6000, 10000, '2026-05-11', 'rep-sell-0003');  -- 30,000, of which 10,000 paid
select public.post_contact_payment('97200000-0000-0000-0000-000000000001', 'receivable', 'e7200000-0000-0000-0000-000000000001',
  'f7210000-0000-0000-0000-000000000001', 'SYP', '5000', '2026-05-12', 'rep-pay-0001');                                   -- pays 5,000 of his debt
select public.post_smart_expense('a7200000-0000-0000-0000-000000000001', 'e7200000-0000-0000-0000-000000000001',
  '2026-05-13', 'SYP', '7000', 'rent', 'rep-exp-00001');
select public.record_sales_return('a7200000-0000-0000-0000-000000000001', current_setting('t.sale')::uuid,
  (select jsonb_build_array(jsonb_build_object('invoice_line_id', id::text, 'qty_milli', '1000')) from public.invoice_lines where invoice_id = current_setting('t.sale')::uuid),
  '3000', 'f7210000-0000-0000-0000-000000000001', 'rep-ret-00001', '2026-05-14');
select pg_temp.entry('2026-05-20', 9, 7, 50000, 'rep-draw-0001');                                                        -- owner takes 50,000

-- 1. Cash flow in May.
select set_config('t.may', pg_temp.flow('2026-05-01', '2026-05-31')::text, true);
select is(current_setting('t.may')::jsonb->>'opening_minor', '930000', 'opens with what April left: 1,000,000 - 100,000 + 30,000');
select is(current_setting('t.may')::jsonb->>'closing_minor', '945000', 'closes at the balance of the cash account');
select is(pg_temp.g(current_setting('t.may')::jsonb, 'sales'), '70000/0', 'cash taken with sales, the paid part of a credit sale too');
select is(pg_temp.g(current_setting('t.may')::jsonb, 'collections'), '5000/0', 'debts collected');
select is(pg_temp.g(current_setting('t.may')::jsonb, 'expenses'), '0/7000', 'expenses');
select is(pg_temp.g(current_setting('t.may')::jsonb, 'sales_returns'), '0/3000', 'refunds');
select is(pg_temp.g(current_setting('t.may')::jsonb, 'owner'), '0/50000', 'the owner took money: not an expense');
select is((select x->>'in_usd_minor' from jsonb_array_elements(current_setting('t.may')::jsonb->'groups') x where x->>'kind' = 'sales'), '350', 'in dollars at the rate of May');
select is(pg_temp.g(pg_temp.flow('2026-04-01', '2026-04-30'), 'purchases'), '0/100000', 'cash purchases in April');
select is(pg_temp.g(pg_temp.flow('2026-04-01', '2026-04-30'), 'owner'), '1000000/0', 'the owner''s capital');
select is((select (f->>'opening_minor')::numeric + sum((x->>'in_minor')::numeric - (x->>'out_minor')::numeric) - (f->>'closing_minor')::numeric
           from pg_temp.flow('2026-04-05', '2026-05-12') f, jsonb_array_elements(f->'groups') x group by f), 0::numeric, 'opening + in - out = closing for any period');
select is(pg_temp.flow('2026-07-01', '2026-07-31')->'groups', '[]'::jsonb, 'a quiet month has no groups');
select is(pg_temp.flow('2026-07-01', '2026-07-31')->>'opening_minor', '945000', 'and keeps its balance');

-- 2. A cancelled purchase gives its cash back under purchases.
select set_config('t.p', pg_temp.trade('purchase', null, 1000, 2000, 2000, '2026-06-01', 'rep-buy-0002')::text, true);
select public.cancel_purchase('a7200000-0000-0000-0000-000000000001', current_setting('t.p')::uuid, 'rep-cancel-01', '2026-06-02');
select is(pg_temp.g(pg_temp.flow('2026-06-01', '2026-12-31'), 'purchases'), '2000/2000', 'bought and cancelled');

-- 3. Profit in dollars: April at 100, May at 200.
select set_config('t.usd', public.get_profit_loss_usd('a7200000-0000-0000-0000-000000000001', 'SYP', '2026-04-01', '2026-05-31')::text, true);
select is((select x->>'usd_minor' from jsonb_array_elements(current_setting('t.usd')::jsonb->'accounts') x where x->>'code' = '4000'), '720',
  'sales: (30,000 - 3,000)/100 + (60,000 + 30,000)/200 = 720: the return counts at the rate of its sale (0091)');
select is((select x->>'usd_minor' from jsonb_array_elements(current_setting('t.usd')::jsonb->'accounts') x where x->>'code' = '6000'), '35', 'expenses: 7,000/200');
select is(current_setting('t.usd')::jsonb->>'unrated', '0', 'every entry has its rate');

-- 3b. Rates: an entry saved with another currency's rate uses its day's rate; small amounts are rounded once, together.
reset role;
insert into journal_entries(id, org_id, branch_id, entry_date, memo, idempotency_key, created_by, fx_quote, fx_rate) values
 ('37200000-0000-0000-0000-000000000001','a7200000-0000-0000-0000-000000000001','e7200000-0000-0000-0000-000000000001','2026-08-01','other rate','rep-fx-000001','c7200000-0000-0000-0000-000000000001','TRY',40);
insert into journal_lines(entry_id, org_id, account_id, currency, debit, credit) values
 ('37200000-0000-0000-0000-000000000001','a7200000-0000-0000-0000-000000000001','d7200000-0000-0000-0000-000000000007','SYP',40000,0),
 ('37200000-0000-0000-0000-000000000001','a7200000-0000-0000-0000-000000000001','d7200000-0000-0000-0000-000000000002','SYP',0,40000);
select public.test_as('c7200000-0000-0000-0000-000000000001');
select pg_temp.entry('2026-09-01', 7, 9, 80, 'rep-small-' || lpad(i::text, 4, '0')) from generate_series(1, 50) i;
select is((select x->>'in_usd_minor' from jsonb_array_elements(pg_temp.flow('2026-08-01', '2026-08-31')->'groups') x), '200', '40,000 at the 200 of its day, not at 40');
select is(public.get_profit_loss_usd('a7200000-0000-0000-0000-000000000001', 'SYP', '2026-08-01', '2026-08-31')->'accounts'->0->>'usd_minor', '200', 'the same in the profit report');
select is((select x->>'in_usd_minor' from jsonb_array_elements(pg_temp.flow('2026-09-01', '2026-09-30')->'groups') x), '20', '50 x 80 = 4,000 = 20 cents, not 50 x 0');

-- 4. One account's statement.
select set_config('t.st', public.get_account_statement('a7200000-0000-0000-0000-000000000001', 'd7200000-0000-0000-0000-000000000007', 'SYP', '2026-05-01', '2026-05-31', 3, 0)::text, true);
select is(current_setting('t.st')::jsonb->>'opening_minor', '930000', 'opening balance');
select is(current_setting('t.st')::jsonb->>'closing_minor', '945000', 'closing balance');
select is(jsonb_array_length(current_setting('t.st')::jsonb->'lines'), 3, 'one page');
select is(current_setting('t.st')::jsonb->>'total', '6', 'of six lines');
select is(current_setting('t.st')::jsonb->'lines'->0->>'balance_minor', '945000', 'the newest line ends at the closing balance');
select is(public.get_account_statement('a7200000-0000-0000-0000-000000000001', 'd7200000-0000-0000-0000-000000000007', 'SYP', '2026-05-01', '2026-05-31', 3, 3)->'lines'->2->>'balance_minor',
  '990000', 'the oldest line of the second page starts from the opening balance');

-- 5. Who may read, and bad input.
select throws_ok($$select pg_temp.flow('2026-05-31', '2026-05-01')$$, '22023', null, 'a reversed period is refused');
reset role; select public.test_as('c7200000-0000-0000-0000-000000000003');
select throws_ok($$select pg_temp.flow('2026-05-01', '2026-05-31')$$, '42501', null, 'a cashier cannot read the cash flow');
reset role; select public.test_as('c7200000-0000-0000-0000-000000000002');
select throws_ok($$select pg_temp.flow('2026-05-01', '2026-05-31')$$, '42501', null, 'nor another shop');
select throws_ok($$select public.get_profit_loss_usd('a7200000-0000-0000-0000-000000000001', 'SYP', '2026-05-01', '2026-05-31')$$, '42501', null, 'profit is private too');
select throws_ok($$select public.get_account_statement('b7200000-0000-0000-0000-000000000001', 'd7200000-0000-0000-0000-000000000007', 'SYP', null, null)$$, 'P0002', null, 'an account of another shop is not found');
reset role;
select ok(not has_function_privilege('anon', 'public.get_cash_flow(uuid,text,date,date)', 'execute'), 'closed to visitors');

select * from finish();
rollback;
