-- pgTAP: faster reads (0073) keep the same answers: activity feed, cash shift groups, cash book.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
insert into auth.users(id, email) values
  ('e3500000-0000-0000-0000-000000000001', 'own-035@test.local'),
  ('e3500000-0000-0000-0000-000000000002', 'cash-035@test.local');
create function public.as_035(u uuid) returns void language plpgsql as $$ begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', u::text, true);
  set local role authenticated; end $$;
create function public.line_035(p_product uuid, p_qty int, p_unit int) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('product_id', p_product, 'qty_milli', (p_qty * 1000)::text, 'unit_minor', p_unit::text)) $$;

-- Indexes the hot reads rely on.
select has_index('public', 'invoices', 'invoices_org_created_idx', 'invoices by shop and time');
select has_index('public', 'journal_entries', 'journal_entries_org_created_idx', 'entries by shop and time');
select has_index('public', 'journal_entries', 'journal_entries_org_date_idx', 'entries by shop and day');
select has_index('public', 'contact_transactions', 'contact_tx_org_payment_created_idx', 'payments by shop and time');
select has_index('public', 'sales_returns', 'sales_returns_org_created_idx', 'returns by shop and time');
select has_index('public', 'journal_lines', 'journal_lines_org_account_currency_idx', 'cash lines by account');

select public.as_035('e3500000-0000-0000-0000-000000000001');
select set_config('t.org', public.create_organization('Speed 035', 'SYP')::text, true);
select set_config('t.br', (select id::text from public.branches where org_id = current_setting('t.org')::uuid limit 1), true);
select set_config('t.cb', (select id::text from public.cashboxes where org_id = current_setting('t.org')::uuid limit 1), true);
reset role;
insert into public.products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp)
  values ('f3500000-0000-0000-0000-000000000001', current_setting('t.org')::uuid, 'P-35', 'Cable', 'SYP', 2000, 1000, 0);
insert into public.contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash) values
  ('c3500000-0000-0000-0000-000000000001', current_setting('t.org')::uuid, 'Customer', 'customer', 'SYP', 'e3500000-0000-0000-0000-000000000001', 'k035-c', '\x00'),
  ('c3500000-0000-0000-0000-000000000002', current_setting('t.org')::uuid, 'Supplier', 'supplier', 'SYP', 'e3500000-0000-0000-0000-000000000001', 'k035-s', '\x00');
select public.as_035('e3500000-0000-0000-0000-000000000001');
select public.add_member(current_setting('t.org')::uuid, 'e3500000-0000-0000-0000-000000000002', 'cashier');
select public.post_journal_entry_safe(current_setting('t.org')::uuid, current_setting('t.br')::uuid, current_date, 'opening cash', 'k035-open',
  jsonb_build_array(
    jsonb_build_object('account_id', (select id from public.accounts where org_id = current_setting('t.org')::uuid and code = '1000'), 'currency', 'SYP', 'debit', '100000', 'credit', '0'),
    jsonb_build_object('account_id', (select id from public.accounts where org_id = current_setting('t.org')::uuid and code = '3000'), 'currency', 'SYP', 'debit', '0', 'credit', '100000')));

-- One of every kind of cash movement.
select public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'purchase', 'c3500000-0000-0000-0000-000000000002', 'SYP',
  public.line_035('f3500000-0000-0000-0000-000000000001', 10, 1000), '4000', current_setting('t.cb')::uuid, 'k035-buy', current_date);
select public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'sales', null, 'SYP',
  public.line_035('f3500000-0000-0000-0000-000000000001', 3, 2000), '6000', current_setting('t.cb')::uuid, 'k035-sale-cash', current_date);
select public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'sales', 'c3500000-0000-0000-0000-000000000001', 'SYP',
  public.line_035('f3500000-0000-0000-0000-000000000001', 2, 2000), '0', null, 'k035-sale-credit', current_date);
select public.post_smart_expense(current_setting('t.org')::uuid, current_setting('t.br')::uuid, current_date, 'SYP', '700', 'نقل', 'k035-exp');
select public.post_contact_payment('c3500000-0000-0000-0000-000000000001', 'receivable', current_setting('t.br')::uuid, current_setting('t.cb')::uuid,
  'SYP', '1500', current_date, 'k035-recv');
select public.post_contact_payment('c3500000-0000-0000-0000-000000000002', 'payable', current_setting('t.br')::uuid, current_setting('t.cb')::uuid,
  'SYP', '2500', current_date, 'k035-pay');

create temp table r(k text, v jsonb) on commit drop;
insert into r select 'shift', public.get_cash_shift(current_setting('t.org')::uuid, current_setting('t.cb')::uuid);
select is((select v->'groups'->'sales'->>'in' from r), '6000', 'shift: cash sale');
select is((select v->'groups'->'purchases'->>'out' from r), '4000', 'shift: cash paid for a purchase');
select is((select v->'groups'->'expenses'->>'out' from r), '700', 'shift: expense');
select is((select v->'groups'->'collections'->>'in' from r), '1500', 'shift: received from a customer');
select is((select v->'groups'->'supplier_payments'->>'out' from r), '2500', 'shift: paid to a supplier');
select is((select v->>'expected_minor' from r), '100300', 'shift: expected cash = 100000 + 6000 - 4000 - 700 + 1500 - 2500');
select is((select (v->'groups'->'other'->>'in')::bigint from r), 100000::bigint, 'shift: the opening cash is the only unexplained amount');
select is((select (v->>'sales_count')::int from r), 2, 'shift: both sales counted');

insert into r select 'book', public.get_cash_book(current_setting('t.org')::uuid, 'SYP', null, 30, current_date);
select is((select v->'days'->0->>'in_minor' from r where k = 'book'), '107500', 'book: money in today');
select is((select v->'days'->0->>'out_minor' from r where k = 'book'), '7200', 'book: money out today');
select is((select v->'days'->0->>'closing_minor' from r where k = 'book'), '100300', 'book: closing balance');
select is((select (v->'days'->0->>'operations')::int from r where k = 'book'), 6, 'book: six cash operations');

-- The feed merges four sources; a limit applies to the merged list, not to each source.
select is(jsonb_array_length(public.get_activity_feed(current_setting('t.org')::uuid)), 6, 'feed: 3 invoices + expense + 2 payments');
select is(jsonb_array_length(public.get_activity_feed(current_setting('t.org')::uuid, null, 4)), 4, 'feed: limit 4 gives 4');
select is(jsonb_array_length(public.get_activity_feed(current_setting('t.org')::uuid, null, 1)), 1, 'feed: limit 1 gives 1');
select is((select array_agg(distinct x->>'kind' order by x->>'kind') from jsonb_array_elements(public.get_activity_feed(current_setting('t.org')::uuid)) x),
  array['expense','paid','purchase','received','sale'], 'feed: every kind is there');
select is(jsonb_array_length(public.get_activity_feed(current_setting('t.org')::uuid, now() - interval '1 second')), 0, 'feed: paging by time');
select public.as_035('e3500000-0000-0000-0000-000000000002');
select is(jsonb_array_length(public.get_activity_feed(current_setting('t.org')::uuid)), 0, 'feed: a cashier sees only own operations');
reset role;
select * from finish();
rollback;
