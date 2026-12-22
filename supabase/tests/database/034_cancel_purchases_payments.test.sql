-- pgTAP: cancelling a purchase or a payment (0072).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
insert into auth.users(id, email) values
  ('e3410000-0000-0000-0000-000000000001', 'own-034@test.local'),
  ('e3410000-0000-0000-0000-000000000002', 'cashier-034@test.local'),
  ('e3410000-0000-0000-0000-000000000003', 'other-034@test.local');
create function public.as_034(u uuid) returns void language plpgsql as $$ begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', u::text, true);
  set local role authenticated; end $$;
create function public.acct_034(p_code text) returns numeric language sql as $$
  select coalesce(sum(l.debit - l.credit), 0) from public.journal_lines l join public.accounts a on a.id = l.account_id
  where a.org_id = current_setting('t.org')::uuid and a.code = p_code $$;
create function public.bal_034(p_contact uuid) returns bigint language sql as $$
  select coalesce(sum(direction::bigint * amount_minor), 0)::bigint from public.contact_transactions where contact_id = p_contact $$;
create function public.stock_034() returns numeric language sql as $$
  select coalesce(sum(qty_milli), 0) from public.stock_movements where product_id = 'f3400000-0000-0000-0000-000000000001' $$;
create function public.line_034(p_qty int, p_unit int) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('product_id', 'f3400000-0000-0000-0000-000000000001', 'qty_milli', (p_qty * 1000)::text, 'unit_minor', p_unit::text)) $$;

select public.as_034('e3410000-0000-0000-0000-000000000003');
select set_config('t.other', public.create_organization('Other 034', 'SYP')::text, true);
select public.as_034('e3410000-0000-0000-0000-000000000001');
select set_config('t.org', public.create_organization('Cancel 034', 'SYP')::text, true);
select set_config('t.br', (select id::text from public.branches where org_id = current_setting('t.org')::uuid limit 1), true);
select set_config('t.cb', (select id::text from public.cashboxes where org_id = current_setting('t.org')::uuid limit 1), true);
select public.set_exchange_rate(current_setting('t.org')::uuid, 'USD', 'SYP', '13000', public.shop_today(), 'manual');
reset role;
insert into public.memberships(org_id, user_id, role) values (current_setting('t.org')::uuid, 'e3410000-0000-0000-0000-000000000002', 'cashier');
insert into public.products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp)
  values ('f3400000-0000-0000-0000-000000000001', current_setting('t.org')::uuid, 'P-34', 'Cable', 'SYP', 2000, 1000, 0),
         ('f3400000-0000-0000-0000-000000000002', current_setting('t.org')::uuid, 'P-34b', 'Charger', 'SYP', 300, 100, 0);
insert into public.contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash) values
  ('c3400000-0000-0000-0000-000000000001', current_setting('t.org')::uuid, 'Supplier', 'supplier', 'SYP', 'e3410000-0000-0000-0000-000000000001', 'k034-sup', '\x00'),
  ('c3400000-0000-0000-0000-000000000002', current_setting('t.org')::uuid, 'Customer', 'customer', 'SYP', 'e3410000-0000-0000-0000-000000000001', 'k034-cus', '\x00'),
  ('c3400000-0000-0000-0000-000000000003', current_setting('t.org')::uuid, 'Dollar customer', 'customer', 'SYP', 'e3410000-0000-0000-0000-000000000001', 'k034-usd', '\x00');
select public.as_034('e3410000-0000-0000-0000-000000000001');
select public.post_journal_entry_safe(current_setting('t.org')::uuid, current_setting('t.br')::uuid, public.shop_today(), 'opening cash', 'k034-open',
  jsonb_build_array(
    jsonb_build_object('account_id', (select id from public.accounts where org_id = current_setting('t.org')::uuid and code = '1000'), 'currency', 'SYP', 'debit', '50000', 'credit', '0'),
    jsonb_build_object('account_id', (select id from public.accounts where org_id = current_setting('t.org')::uuid and code = '3000'), 'currency', 'SYP', 'debit', '0', 'credit', '50000')));

-- 1. Purchase from a supplier, part paid; cancel it.
select set_config('t.p1', (public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'purchase',
  'c3400000-0000-0000-0000-000000000001', 'SYP', public.line_034(10, 1000), '4000', current_setting('t.cb')::uuid, 'k034-buy-1', public.shop_today())->>'invoice_id'), true);
select is(public.stock_034(), 10000::numeric, 'purchase: 10 in stock');
select is(public.bal_034('c3400000-0000-0000-0000-000000000001'), 6000::bigint, 'purchase: supplier owed 6000');
select is(public.acct_034('1000'), 46000::numeric, 'purchase: 4000 paid from the box');
select is((select fx_rate from public.journal_entries where id = (select journal_entry_id from public.invoices where id = current_setting('t.p1')::uuid)),
  13000::numeric, 'the purchase keeps the day''s rate');

select public.as_034('e3410000-0000-0000-0000-000000000002');
select throws_ok($$select public.cancel_purchase(current_setting('t.org')::uuid, current_setting('t.p1')::uuid, 'k034-cancel-cashier')$$, '42501', null, 'a cashier cannot cancel a purchase');
select public.as_034('e3410000-0000-0000-0000-000000000003');
select throws_ok($$select public.cancel_purchase(current_setting('t.org')::uuid, current_setting('t.p1')::uuid, 'k034-cancel-other')$$, '42501', null, 'another shop cannot cancel it');
select throws_ok($$select public.cancel_purchase(current_setting('t.other')::uuid, current_setting('t.p1')::uuid, 'k034-cancel-other2')$$, '22023', null, 'nor through its own shop id');
select public.as_034('e3410000-0000-0000-0000-000000000001');

select is((public.cancel_purchase(current_setting('t.org')::uuid, current_setting('t.p1')::uuid, 'k034-cancel-1')->>'replayed'), 'false', 'the owner cancels the purchase');
select is(public.stock_034(), 0::numeric, 'cancel: the goods left stock');
select is((select round(sum(qty_milli::numeric * unit_cost_minor) / 1000) from public.stock_movements where product_id = 'f3400000-0000-0000-0000-000000000001'), 0::numeric, 'cancel: stock value back to zero');
select is(public.acct_034('1300'), 0::numeric, 'cancel: inventory account back to zero');
select is(public.acct_034('2000'), 0::numeric, 'cancel: payables back to zero');
select is(public.acct_034('1000'), 50000::numeric, 'cancel: the 4000 came back to the box');
select is(public.bal_034('c3400000-0000-0000-0000-000000000001'), 0::bigint, 'cancel: the supplier is owed nothing');
select is((select status from public.invoices where id = current_setting('t.p1')::uuid), 'cancelled', 'the invoice is cancelled');
select is((select f->>'voided' from jsonb_array_elements(public.get_activity_feed(current_setting('t.org')::uuid)) f where f->>'id' = current_setting('t.p1')), 'true', 'the history shows it cancelled');
select ok((select f->>'fx_rate' from jsonb_array_elements(public.get_activity_feed(current_setting('t.org')::uuid)) f where f->>'id' = current_setting('t.p1')) = '13000', 'the history carries the saved rate');
select is((select count(*)::int from jsonb_array_elements(public.get_activity_feed(current_setting('t.org')::uuid)) f where f->>'kind' = 'expense'), 0, 'the cancel entries are not new rows');
select is((public.cancel_purchase(current_setting('t.org')::uuid, current_setting('t.p1')::uuid, 'k034-cancel-1')->>'replayed'), 'true', 'a retry with the same key replays');
select throws_ok($$select public.cancel_purchase(current_setting('t.org')::uuid, current_setting('t.p1')::uuid, 'k034-cancel-1b')$$, '23505', null, 'it cannot be cancelled twice');
select throws_ok($$select public.cancel_purchase(current_setting('t.org')::uuid, current_setting('t.org')::uuid, 'k034-cancel-1')$$, '23505', null, 'the same key with other data is refused');

-- 2. Goods already sold: the purchase cannot be cancelled.
select set_config('t.p2', (public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'purchase',
  null, 'SYP', public.line_034(5, 1000), '5000', current_setting('t.cb')::uuid, 'k034-buy-2', public.shop_today())->>'invoice_id'), true);
select public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'sales', null, 'SYP',
  public.line_034(2, 2000), '4000', current_setting('t.cb')::uuid, 'k034-sell-2', public.shop_today());
select throws_ok($$select public.cancel_purchase(current_setting('t.org')::uuid, current_setting('t.p2')::uuid, 'k034-cancel-2')$$, '22023', 'purchased goods were already sold', 'sold goods block the cancel');
select is((select status from public.invoices where id = current_setting('t.p2')::uuid), 'posted', 'the purchase stays posted');

-- 3. Credit purchase, then a separate payment, then cancel both.
select set_config('t.p3', (public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'purchase',
  'c3400000-0000-0000-0000-000000000001', 'SYP', public.line_034(4, 1000), '0', null, 'k034-buy-3', public.shop_today())->>'invoice_id'), true);
select set_config('t.pay3', public.post_contact_payment('c3400000-0000-0000-0000-000000000001', 'payable', current_setting('t.br')::uuid,
  current_setting('t.cb')::uuid, 'SYP', '3000', public.shop_today(), 'k034-pay-3')::text, true);
select is(public.bal_034('c3400000-0000-0000-0000-000000000001'), 1000::bigint, 'supplier owed 1000 after the payment');
select lives_ok($$select public.cancel_purchase(current_setting('t.org')::uuid, current_setting('t.p3')::uuid, 'k034-cancel-3')$$, 'the credit purchase is cancelled');
select is(public.bal_034('c3400000-0000-0000-0000-000000000001'), -3000::bigint, 'the supplier now owes the shop the 3000 paid');
select is(public.acct_034('2000'), 3000::numeric, 'payables agree with the supplier ledger (a debit balance: owed to the shop)');
select lives_ok($$select public.cancel_contact_payment(current_setting('t.org')::uuid, current_setting('t.pay3')::uuid, 'k034-cancel-pay-3')$$, 'the supplier payment is cancelled');
select is(public.bal_034('c3400000-0000-0000-0000-000000000001'), 0::bigint, 'supplier settled');
select is(public.acct_034('2000'), 0::numeric, 'payables zero');

-- 4. Customer: credit sale, payment, cancel the payment.
select public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'sales', 'c3400000-0000-0000-0000-000000000002', 'SYP',
  public.line_034(1, 2000), '0', null, 'k034-sell-4', public.shop_today());
select set_config('t.pay4', public.post_contact_payment('c3400000-0000-0000-0000-000000000002', 'receivable', current_setting('t.br')::uuid,
  current_setting('t.cb')::uuid, 'SYP', '1500', public.shop_today(), 'k034-pay-4')::text, true);
select set_config('t.cash4', public.acct_034('1000')::text, true);
select public.as_034('e3410000-0000-0000-0000-000000000002');
select throws_ok($$select public.cancel_contact_payment(current_setting('t.org')::uuid, current_setting('t.pay4')::uuid, 'k034-cp-cashier')$$, '42501', null, 'a cashier cannot cancel a payment');
select public.as_034('e3410000-0000-0000-0000-000000000001');
select is((select f->>'voided' from jsonb_array_elements(public.get_activity_feed(current_setting('t.org')::uuid)) f where f->>'id' = current_setting('t.pay4')), 'false', 'the payment is listed, not cancelled');
select lives_ok($$select public.cancel_contact_payment(current_setting('t.org')::uuid, current_setting('t.pay4')::uuid, 'k034-cp-4')$$, 'the owner cancels it');
select is(public.bal_034('c3400000-0000-0000-0000-000000000002'), 2000::bigint, 'the customer owes the full sale again');
select is(public.acct_034('1000'), current_setting('t.cash4')::numeric - 1500, 'the 1500 left the box');
select is((select f->>'voided' from jsonb_array_elements(public.get_activity_feed(current_setting('t.org')::uuid)) f where f->>'id' = current_setting('t.pay4')), 'true', 'the history shows it cancelled');
select throws_ok($$select public.cancel_contact_payment(current_setting('t.org')::uuid, current_setting('t.pay4')::uuid, 'k034-cp-4b')$$, '23505', null, 'it cannot be cancelled twice');
select throws_ok($$select public.cancel_contact_payment(current_setting('t.org')::uuid, current_setting('t.p3')::uuid, 'k034-cp-x')$$, '22023', null, 'an invoice id is not a payment');
-- A later payment settles the restored debt.
select lives_ok($$select public.post_contact_payment('c3400000-0000-0000-0000-000000000002', 'receivable', current_setting('t.br')::uuid,
  current_setting('t.cb')::uuid, 'SYP', '2000', public.shop_today(), 'k034-pay-4b')$$, 'the restored debt can be paid');
select is(public.bal_034('c3400000-0000-0000-0000-000000000002'), 0::bigint, 'customer settled');
select is((select coalesce(sum(a.amount_minor), 0)::int from public.contact_allocations a join public.contact_transactions t on t.id = a.open_transaction_id
           where t.contact_id = 'c3400000-0000-0000-0000-000000000002'), 3500, 'the new payment is allocated to the open items');

-- 5. Dollar-linked customer: the cancelled payment restores the same dollar debt.
select public.set_contact_debt_link(current_setting('t.org')::uuid, 'c3400000-0000-0000-0000-000000000003', 'USD', 'k034-link');
select public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'sales', 'c3400000-0000-0000-0000-000000000003', 'SYP',
  public.line_034(1, 2600000), '0', null, 'k034-sell-5', public.shop_today());
select set_config('t.lk0', public.get_linked_debt(current_setting('t.org')::uuid, 'c3400000-0000-0000-0000-000000000003')->>'linked_minor', true);
select is(current_setting('t.lk0'), '200', 'the dollar customer owes $2.00');
select set_config('t.pay5', (public.receive_linked_payment(current_setting('t.org')::uuid, 'c3400000-0000-0000-0000-000000000003', current_setting('t.br')::uuid,
  current_setting('t.cb')::uuid, '1300000', public.shop_today(), 'k034-pay-5')->>'payment_id'), true);
select isnt(public.get_linked_debt(current_setting('t.org')::uuid, 'c3400000-0000-0000-0000-000000000003')->>'linked_minor', current_setting('t.lk0'), 'the payment lowered the dollar debt');
select lives_ok($$select public.cancel_contact_payment(current_setting('t.org')::uuid, current_setting('t.pay5')::uuid, 'k034-cp-5')$$, 'the linked payment is cancelled');
select is(public.get_linked_debt(current_setting('t.org')::uuid, 'c3400000-0000-0000-0000-000000000003')->>'linked_minor', current_setting('t.lk0'), 'the dollar debt is exactly back');

-- 3b. After the two cancels the aging report has nothing open for the supplier.
select is((select count(*)::int from public.v_contact_open_items where contact_id = 'c3400000-0000-0000-0000-000000000001'), 0, 'no phantom debt in the aging report');

-- 7. A cancel cannot be undone by reversing its entries.
select set_config('t.p7', (public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'purchase',
  null, 'SYP', public.line_034(2, 1000), '2000', current_setting('t.cb')::uuid, 'k034-buy-7', public.shop_today())->>'invoice_id'), true);
select public.cancel_purchase(current_setting('t.org')::uuid, current_setting('t.p7')::uuid, 'k034-cancel-7');
select throws_ok($$select public.reverse_journal_entry((select journal_entry_id from public.operation_cancellations where source_id = current_setting('t.p7')::uuid), 'k034-rev-7a', null, null)$$,
  '55000', 'cancel entries cannot be reversed', 'the cancel entry cannot be reversed');
select throws_ok($$select public.reverse_journal_entry((select settlement_journal_entry_id from public.operation_cancellations where source_id = current_setting('t.p7')::uuid), 'k034-rev-7b', null, null)$$,
  '55000', 'cancel entries cannot be reversed', 'nor its cash entry');

-- 8. Dates: never before the purchase; a device a day ahead of UTC keeps its date.
select set_config('t.p8', (public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'purchase',
  null, 'SYP', public.line_034(1, 1000), '1000', current_setting('t.cb')::uuid, 'k034-buy-8', public.shop_today() + 1)->>'invoice_id'), true);
select public.cancel_purchase(current_setting('t.org')::uuid, current_setting('t.p8')::uuid, 'k034-cancel-8', public.shop_today() - 1);
select is((select entry_date from public.journal_entries where id = (select journal_entry_id from public.operation_cancellations where source_id = current_setting('t.p8')::uuid)),
  public.shop_today() + 1, 'a cancel is never dated before the purchase');
select set_config('t.p9', (public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'purchase',
  null, 'SYP', public.line_034(1, 1000), '1000', current_setting('t.cb')::uuid, 'k034-buy-9', public.shop_today())->>'invoice_id'), true);
select public.cancel_purchase(current_setting('t.org')::uuid, current_setting('t.p9')::uuid, 'k034-cancel-9', public.shop_today() + 1);
select is((select entry_date from public.journal_entries where id = (select journal_entry_id from public.operation_cancellations where source_id = current_setting('t.p9')::uuid)),
  public.shop_today() + 1, 'the device''s date is used');
select public.cancel_purchase(current_setting('t.org')::uuid, (public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'purchase',
  null, 'SYP', public.line_034(1, 1000), '1000', current_setting('t.cb')::uuid, 'k034-buy-10', public.shop_today())->>'invoice_id')::uuid, 'k034-cancel-10', public.shop_today() + 9);
select is((select max(e.entry_date) from public.journal_entries e where e.idempotency_key = 'k034-cancel-10:ledger'), public.shop_today(), 'a far-off device date falls back to today');

-- 9. FIFO (0089): buy 10 at 100, 10 at 200, sell 10 (cost 1000), cancel the first purchase.
select set_config('t.q1', (public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'purchase', null, 'SYP',
  '[{"product_id":"f3400000-0000-0000-0000-000000000002","qty_milli":"10000","unit_minor":"100"}]', '1000', current_setting('t.cb')::uuid, 'k034-buy-q1', public.shop_today())->>'invoice_id'), true);
select public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'purchase', null, 'SYP',
  '[{"product_id":"f3400000-0000-0000-0000-000000000002","qty_milli":"10000","unit_minor":"200"}]', '2000', current_setting('t.cb')::uuid, 'k034-buy-q2', public.shop_today());
select public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'sales', null, 'SYP',
  '[{"product_id":"f3400000-0000-0000-0000-000000000002","qty_milli":"10000","unit_minor":"300"}]', '3000', current_setting('t.cb')::uuid, 'k034-sell-q3', public.shop_today());
select set_config('t.inv9', public.acct_034('1300')::text, true);
select set_config('t.cogs9', public.acct_034('5000')::text, true);
select lives_ok($$select public.cancel_purchase(current_setting('t.org')::uuid, current_setting('t.q1')::uuid, 'k034-cancel-q1')$$, 'the older purchase is cancelled');
select is((select sum(qty_milli) from public.stock_movements where product_id = 'f3400000-0000-0000-0000-000000000002'), 0::numeric, 'no units left');
select is((select sum(qty_milli::numeric * unit_cost_minor) from public.stock_movements where product_id = 'f3400000-0000-0000-0000-000000000002'), 0::numeric, 'and no value left behind');
select is(public.acct_034('1300') - current_setting('t.inv9')::numeric, -2000::numeric, 'inventory drops by the value that left (the 10 units at 200)');
select is(public.acct_034('5000') - current_setting('t.cogs9')::numeric, 1000::numeric, 'the goods sold really cost 2000: cost of goods rises by 1000');
select is(public.acct_034('1300'), (select round(sum(qty_milli::numeric * unit_cost_minor) / 1000) from public.stock_movements
  where org_id = current_setting('t.org')::uuid), 'inventory account equals stock value');

-- 6. Append-only and books.
reset role;
select throws_ok($$update public.operation_cancellations set created_by = created_by$$, '55000', null, 'cancellations cannot be edited');
select throws_ok($$delete from public.operation_cancellations$$, '55000', null, 'cancellations cannot be deleted');
select is((select sum(debit) - sum(credit) from public.journal_lines where org_id = current_setting('t.org')::uuid), 0::numeric, 'the books stay balanced');
select is((select count(*)::int from (select e.id from public.journal_entries e join public.journal_lines l on l.entry_id = e.id
           where e.org_id = current_setting('t.org')::uuid group by e.id, l.currency having sum(l.debit) <> sum(l.credit)) x), 0, 'every entry balances');
select is(public.acct_034('2000'), (select coalesce(sum(direction::numeric * amount_minor), 0) * -1 from public.contact_transactions
           where org_id = current_setting('t.org')::uuid and account_side = 'payable'), 'payables equal the supplier ledger');
select * from finish();
rollback;
