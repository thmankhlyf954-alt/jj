-- pgTAP: one full shop day kept like a ledger book (دفتر المعلم).
-- Opening cash and stock, cash sale, credit sale with a part paid, debt collection,
-- cash and credit purchases, supplier payment, expense. Then every book must agree:
-- the daily till, the trial balance, customer and supplier balances, stock value and profit.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function public.test_as_017(p_user uuid) returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  set local role authenticated;
end $$;

create function public.test_balance_017(p_code text) returns text language sql as $$
  select coalesce(sum(jl.debit - jl.credit), 0)::text
  from public.journal_lines jl join public.accounts a on a.id = jl.account_id and a.org_id = jl.org_id
  where jl.org_id = current_setting('test.org')::uuid and a.code = p_code
$$;

insert into auth.users(id, email) values
  ('e1700000-0000-0000-0000-000000000001', 'owner-017@test.local'),
  ('e1700000-0000-0000-0000-000000000002', 'cashier-017@test.local'),
  ('e1700000-0000-0000-0000-000000000003', 'stranger-017@test.local');

select public.test_as_017('e1700000-0000-0000-0000-000000000001');
select set_config('test.org', public.create_organization('Day Book Shop 017', 'USD')::text, true);
select set_config('test.branch', (select id::text from public.branches where org_id = current_setting('test.org')::uuid limit 1), true);
select set_config('test.box', (select id::text from public.cashboxes where org_id = current_setting('test.org')::uuid limit 1), true);
select set_config('test.cash', (select account_id::text from public.cashboxes where id = current_setting('test.box')::uuid), true);
select set_config('test.opening', (select id::text from public.accounts where org_id = current_setting('test.org')::uuid and code = '3000'), true);

-- Yesterday: 1000.00 already in the drawer when the shop started.
select lives_ok(
  $$select public.post_journal_entry_safe(current_setting('test.org')::uuid, current_setting('test.branch')::uuid, current_date - 1,
      'رصيد الصندوق عند البدء', 'k017-open-cash', jsonb_build_array(
        jsonb_build_object('account_id', current_setting('test.cash'), 'currency', 'USD', 'debit', '100000', 'credit', '0'),
        jsonb_build_object('account_id', current_setting('test.opening'), 'currency', 'USD', 'debit', '0', 'credit', '100000')))$$,
  'opening cash is recorded yesterday'
);

-- Items: A sells at 100.00 and was bought at 50.00; B is bought at 40.00.
select set_config('test.a', public.save_product(current_setting('test.org')::uuid, null, 'Item A', 'A-017', 'قسم', 'unit',
  'USD', '10000', '5000', true, null)::text, true);
select set_config('test.b', public.save_product(current_setting('test.org')::uuid, null, 'Item B', 'B-017', 'قسم', 'unit',
  'USD', '8000', '4000', true, null)::text, true);
select lives_ok(
  $$select public.record_opening_stock(current_setting('test.org')::uuid, current_setting('test.branch')::uuid,
      current_setting('test.a')::uuid, '10000', '5000', current_date, 'k017-open-stock')$$,
  'ten units of A already on the shelf'
);

select set_config('test.customer', public.create_contact(current_setting('test.org')::uuid, 'Ahmad', 'customer', 'USD',
  null, null, null, null, null, null, null, current_setting('test.branch')::uuid, 'k017-customer')::text, true);
select set_config('test.supplier', public.create_contact(current_setting('test.org')::uuid, 'Wholesaler', 'supplier', 'USD',
  null, null, null, null, null, null, null, current_setting('test.branch')::uuid, 'k017-supplier')::text, true);
reset role;

insert into public.invoices(id, org_id, branch_id, kind, number, currency, issue_date, status, created_by) values
  ('e1700000-0000-0000-0000-0000000000c1', current_setting('test.org')::uuid, current_setting('test.branch')::uuid, 'sales', 'S-017-1', 'USD', current_date, 'draft', 'e1700000-0000-0000-0000-000000000001'),
  ('e1700000-0000-0000-0000-0000000000c2', current_setting('test.org')::uuid, current_setting('test.branch')::uuid, 'sales', 'S-017-2', 'USD', current_date, 'draft', 'e1700000-0000-0000-0000-000000000001'),
  ('e1700000-0000-0000-0000-0000000000d1', current_setting('test.org')::uuid, current_setting('test.branch')::uuid, 'purchase', 'P-017-1', 'USD', current_date, 'draft', 'e1700000-0000-0000-0000-000000000001'),
  ('e1700000-0000-0000-0000-0000000000d2', current_setting('test.org')::uuid, current_setting('test.branch')::uuid, 'purchase', 'P-017-2', 'USD', current_date, 'draft', 'e1700000-0000-0000-0000-000000000001');
insert into public.invoice_lines(invoice_id, org_id, product_id, qty_milli, unit_minor) values
  ('e1700000-0000-0000-0000-0000000000c1', current_setting('test.org')::uuid, current_setting('test.a')::uuid, 2000, 10000),
  ('e1700000-0000-0000-0000-0000000000c2', current_setting('test.org')::uuid, current_setting('test.a')::uuid, 3000, 10000),
  ('e1700000-0000-0000-0000-0000000000d1', current_setting('test.org')::uuid, current_setting('test.b')::uuid, 5000, 4000),
  ('e1700000-0000-0000-0000-0000000000d2', current_setting('test.org')::uuid, current_setting('test.b')::uuid, 4000, 4000);

select public.test_as_017('e1700000-0000-0000-0000-000000000001');
select lives_ok(
  $$select public.post_sales_invoice_pro('e1700000-0000-0000-0000-0000000000c1', '20000', null, null, 'k017-sale-cash', current_setting('test.box')::uuid)$$,
  'cash sale: 2 A for 200.00'
);
select lives_ok(
  $$select public.post_sales_invoice_pro('e1700000-0000-0000-0000-0000000000c2', '5000', current_setting('test.customer')::uuid, null, 'k017-sale-credit', current_setting('test.box')::uuid)$$,
  'credit sale: 3 A for 300.00, 50.00 paid now'
);
select lives_ok(
  $$select public.post_contact_payment(current_setting('test.customer')::uuid, 'receivable', current_setting('test.branch')::uuid,
      current_setting('test.box')::uuid, 'USD', '10000', current_date, 'k017-collect')$$,
  'Ahmad pays 100.00 of his debt'
);
select lives_ok(
  $$select public.post_purchase_invoice('e1700000-0000-0000-0000-0000000000d1', 'k017-buy-cash', '20000', null, null, current_setting('test.box')::uuid)$$,
  'cash purchase: 5 B for 200.00'
);
select lives_ok(
  $$select public.post_purchase_invoice('e1700000-0000-0000-0000-0000000000d2', 'k017-buy-credit', '0', current_setting('test.supplier')::uuid, null, null)$$,
  'credit purchase: 4 B for 160.00, nothing paid'
);
select lives_ok(
  $$select public.post_contact_payment(current_setting('test.supplier')::uuid, 'payable', current_setting('test.branch')::uuid,
      current_setting('test.box')::uuid, 'USD', '6000', current_date, 'k017-pay-supplier')$$,
  'the wholesaler is paid 60.00'
);
select lives_ok(
  $$select public.post_smart_expense(current_setting('test.org')::uuid, current_setting('test.branch')::uuid, current_date, 'USD', '3000', 'كهرباء', 'k017-expense')$$,
  'electricity 30.00'
);

-- The daily till: opening + in − out = closing, with every movement in its own line.
select set_config('test.day', public.get_daily_cash(current_setting('test.org')::uuid, 'usd', current_date)::text, true);
select is(current_setting('test.day')::jsonb->>'opening', '100000', 'the till opens the day with yesterday''s 1000.00');
select is(current_setting('test.day')::jsonb->>'closing', '106000', 'the till closes at 1000 + 250 + 100 − 200 − 60 − 30 = 1060.00');
select is(current_setting('test.day')::jsonb->>'closing', public.test_balance_017('1000'), 'the till equals its ledger account');
select is(
  (select jsonb_object_agg(g->>'kind', (g->>'in') || '/' || (g->>'out'))
   from jsonb_array_elements(current_setting('test.day')::jsonb->'groups') g),
  jsonb_build_object('sales', '25000/0', 'collections', '10000/0', 'purchases', '0/20000',
                     'supplier_payments', '0/6000', 'expenses', '0/3000'),
  'each movement is in its own line: cash from sales, collections, purchases, supplier payment, expense'
);
select is(
  (select (current_setting('test.day')::jsonb->>'opening')::numeric
          + sum((g->>'in')::numeric) - sum((g->>'out')::numeric)
   from jsonb_array_elements(current_setting('test.day')::jsonb->'groups') g)::text,
  current_setting('test.day')::jsonb->>'closing',
  'opening + in − out = closing'
);
select is((current_setting('test.day')::jsonb->>'movement_count')::int, 6, 'six till movements today');
select is(current_setting('test.day')::jsonb->'sales', jsonb_build_object('count', 2, 'total', '50000', 'unpaid', '25000'),
  'sales today: 500.00 of which 250.00 on credit, which never entered the till');
select is(current_setting('test.day')::jsonb->'purchases', jsonb_build_object('count', 2, 'total', '36000', 'unpaid', '16000'),
  'purchases today: 360.00 of which 160.00 on credit');

select set_config('test.yesterday', public.get_daily_cash(current_setting('test.org')::uuid, 'USD', current_date - 1)::text, true);
select is(
  (current_setting('test.yesterday')::jsonb->>'opening') || '|' || (current_setting('test.yesterday')::jsonb->>'closing')
    || '|' || (current_setting('test.yesterday')::jsonb->'groups'->0->>'kind'),
  '0|100000|opening',
  'yesterday: empty till, the starting cash, closing 1000.00'
);

-- The other books.
reset role;
select is(
  (select (sum(debit) - sum(credit))::text from public.journal_lines where org_id = current_setting('test.org')::uuid),
  '0',
  'trial balance: total debits equal total credits'
);
select is(
  (select count(*)::int from (select entry_id from public.journal_lines where org_id = current_setting('test.org')::uuid
                               group by entry_id, currency having sum(debit) <> sum(credit)) x),
  0,
  'every single entry is balanced'
);
select is(public.test_balance_017('1200'), '15000', 'customers owe 300 − 50 − 100 = 150.00');
select is(
  (select sum(direction * amount_minor)::text from public.contact_transactions
   where org_id = current_setting('test.org')::uuid and account_side = 'receivable'),
  public.test_balance_017('1200'),
  'customer balances add up to the receivables account'
);
select is((-public.test_balance_017('2000')::numeric)::text, '10000', 'the shop owes suppliers 160 − 60 = 100.00');
select is(
  (select sum(direction * amount_minor)::text from public.contact_transactions
   where org_id = current_setting('test.org')::uuid and account_side = 'payable'),
  (-public.test_balance_017('2000')::numeric)::text,
  'supplier balances add up to the payables account'
);
select is(public.test_balance_017('1300'), '61000', 'stock: 5 A at 50 + 9 B at 40 = 610.00');
select is(
  (select round(sum(qty_milli::numeric * unit_cost_minor) / 1000)::text from public.stock_movements
   where org_id = current_setting('test.org')::uuid),
  public.test_balance_017('1300'),
  'shelf quantities at cost equal the inventory account'
);
select is(
  (select string_agg(p.name || ':' || s.q, ',' order by p.name)
   from (select product_id, sum(qty_milli)::text as q from public.stock_movements
         where org_id = current_setting('test.org')::uuid group by product_id) s
   join public.products p on p.id = s.product_id),
  'Item A:5000,Item B:9000',
  'shelf: 5 A and 9 B'
);

select public.test_as_017('e1700000-0000-0000-0000-000000000001');
select set_config('test.summary', public.get_financial_summary(current_setting('test.org')::uuid, current_date, current_date)::text, true);
select is(
  (select sum((a->>'credit')::numeric - (a->>'debit')::numeric)::text
   from jsonb_array_elements(current_setting('test.summary')::jsonb->'accounts') a
   where a->>'type' in ('revenue', 'expense')),
  '22000',
  'profit today: sales 500 − cost of 5 A 250 − expense 30 = 220.00; opening stock is not profit'
);
select is(
  (select ((a->>'debit')::numeric - (a->>'credit')::numeric)::text
   from jsonb_array_elements(current_setting('test.summary')::jsonb->'accounts') a where a->>'code' = '5000'),
  '25000',
  'cost of goods sold today is exactly 5 × 50.00'
);
reset role;
select is(
  (public.test_balance_017('1000')::numeric + public.test_balance_017('1200')::numeric + public.test_balance_017('1300')::numeric)::text,
  ((-public.test_balance_017('2000')::numeric) - public.test_balance_017('3000')::numeric + 22000)::text,
  'assets = liabilities + opening balances + profit'
);

-- Counting the drawer: the server posts only the difference.
select public.test_as_017('e1700000-0000-0000-0000-000000000001');
select is(
  public.record_cash_count(current_setting('test.org')::uuid, current_setting('test.box')::uuid, '106000', false, current_date, 'k017-count-0')->>'kind',
  'match', 'a count equal to the book posts nothing'
);
select is(
  public.record_cash_count(current_setting('test.org')::uuid, current_setting('test.box')::uuid, '105500', false, current_date, 'k017-count-1')->>'diff',
  '-500', 'five short: a shortage of 5.00 is recorded'
);
select is(public.test_balance_017('1000'), '105500', 'after the count the till equals the drawer');
select is(public.test_balance_017('6900'), '500', 'the shortage sits in its own account');
select is(
  public.record_cash_count(current_setting('test.org')::uuid, current_setting('test.box')::uuid, '105700', false, current_date, 'k017-count-2')->>'kind',
  'overage', 'two found later: an overage'
);
select is(public.test_balance_017('6900'), '300', 'the overage reduces the same account');
select throws_ok(
  $$select public.record_cash_count(current_setting('test.org')::uuid, current_setting('test.box')::uuid, '100', true, current_date, 'k017-count-3')$$,
  '22023', null, 'an opening balance cannot take cash out'
);
select is(
  (select jsonb_object_agg(g->>'kind', (g->>'in') || '/' || (g->>'out'))
   from jsonb_array_elements(public.get_daily_cash(current_setting('test.org')::uuid, 'USD', current_date)->'groups') g)->>'count',
  '200/500', 'the till shows the count differences on their own line'
);
select is(
  (select (d->>'opening')::numeric + sum((g->>'in')::numeric) - sum((g->>'out')::numeric)
   from (select public.get_daily_cash(current_setting('test.org')::uuid, 'USD', current_date) as d) x,
        jsonb_array_elements(x.d->'groups') g group by d)::text,
  '105700', 'opening + in − out still equals the till after the counts'
);
-- A new till (no history) takes the counted cash as its opening balance.
select set_config('test.syp_box', public.ensure_cashbox(current_setting('test.org')::uuid, current_setting('test.branch')::uuid, 'SYP')::text, true);
select is(
  public.record_cash_count(current_setting('test.org')::uuid, current_setting('test.syp_box')::uuid, '5000000', true, current_date, 'k017-count-syp')->>'kind',
  'opening', 'the first count of a new till is its opening balance'
);
select is(public.get_daily_cash(current_setting('test.org')::uuid, 'SYP', current_date)->>'closing', '5000000', 'the new till holds the counted cash');
reset role;

-- Who may read the till.
insert into public.memberships(org_id, user_id, role)
values (current_setting('test.org')::uuid, 'e1700000-0000-0000-0000-000000000002', 'cashier');
select public.test_as_017('e1700000-0000-0000-0000-000000000002');
select is(public.get_daily_cash(current_setting('test.org')::uuid, 'USD', current_date)->>'closing', '105700', 'the cashier sees the same till');
select throws_ok(
  $$select public.record_cash_count(current_setting('test.org')::uuid, current_setting('test.box')::uuid, '1', false, current_date, 'k017-count-cashier')$$,
  '42501', 'forbidden', 'a cashier cannot post a count difference'
);
select public.test_as_017('e1700000-0000-0000-0000-000000000003');
select throws_ok(
  $$select public.get_daily_cash(current_setting('test.org')::uuid, 'USD', current_date)$$,
  '42501', 'forbidden', 'a stranger cannot read the till'
);
reset role;

select * from finish();
rollback;
