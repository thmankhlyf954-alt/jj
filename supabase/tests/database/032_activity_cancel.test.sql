-- pgTAP: «سجل العمليات» cancel (0070). The feed returns each operation's id and whether it was
-- cancelled; cancelling uses the existing workflows (full sales return, journal reversal).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
insert into auth.users(id, email) values ('e3300000-0000-0000-0000-000000000001', 'own-032@test.local');
create function public.as_032(u uuid) returns void language plpgsql as $$ begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', u::text, true);
  set local role authenticated; end $$;
select public.as_032('e3300000-0000-0000-0000-000000000001');
select set_config('t.org', public.create_organization('Cancel 032', 'USD')::text, true);
select set_config('t.br', (select id::text from public.branches where org_id = current_setting('t.org')::uuid limit 1), true);
select set_config('t.cb', (select id::text from public.cashboxes where org_id = current_setting('t.org')::uuid and currency = 'USD' limit 1), true);

select public.post_journal_entry_safe(current_setting('t.org')::uuid, current_setting('t.br')::uuid, current_date, 'opening cash', 'k032-open',
  jsonb_build_array(
    jsonb_build_object('account_id', (select id from public.accounts where org_id = current_setting('t.org')::uuid and code = '1000'), 'currency', 'USD', 'debit', '5000', 'credit', '0'),
    jsonb_build_object('account_id', (select id from public.accounts where org_id = current_setting('t.org')::uuid and code = '3000'), 'currency', 'USD', 'debit', '0', 'credit', '5000')));

-- Expense: listed with the journal entry's id, cancelled by reversal.
select public.post_smart_expense(current_setting('t.org')::uuid, current_setting('t.br')::uuid, current_date, 'USD', '1200', 'كهرباء', 'k032-exp');
select set_config('t.exp', (select id::text from public.journal_entries where org_id = current_setting('t.org')::uuid and memo like '%كهرباء%' order by created_at desc limit 1), true);
select is((public.get_activity_feed(current_setting('t.org')::uuid)->0->>'id'), current_setting('t.exp'), 'the expense carries its entry id');
select is((public.get_activity_feed(current_setting('t.org')::uuid)->0->>'voided'), 'false', 'not cancelled yet');
select lives_ok($$select public.reverse_journal_entry(current_setting('t.exp')::uuid, 'k032-cancel-exp', 'إلغاء: كهرباء', null)$$, 'the owner cancels the expense');
select is((public.get_activity_feed(current_setting('t.org')::uuid)->0->>'voided'), 'true', 'the expense now shows as cancelled');
select is(jsonb_array_length(public.get_activity_feed(current_setting('t.org')::uuid)), 1, 'the reversal itself is not a new row');
select throws_ok($$select public.reverse_journal_entry(current_setting('t.exp')::uuid, 'k032-cancel-exp-2', null, null)$$, '23505', null, 'it cannot be cancelled twice');

-- Sale: cancelled by a full return; the sale shows as cancelled, stock and cash are back.
reset role;
insert into public.products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp)
values ('f3300000-0000-0000-0000-000000000001', current_setting('t.org')::uuid, 'C-1', 'Tea', 'USD', 500, 300, 0);
insert into public.stock_movements(org_id, product_id, branch_id, qty_milli, unit_cost_minor, created_by)
values (current_setting('t.org')::uuid, 'f3300000-0000-0000-0000-000000000001', current_setting('t.br')::uuid, 10000, 300, 'e3300000-0000-0000-0000-000000000001');
select public.as_032('e3300000-0000-0000-0000-000000000001');
select set_config('t.sale', (public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'sales', null, 'USD',
  '[{"product_id":"f3300000-0000-0000-0000-000000000001","qty_milli":"2000","unit_minor":"500"}]', '1000', current_setting('t.cb')::uuid, 'k032-sale', current_date)->>'invoice_id'), true);
select is((select f->>'voided' from jsonb_array_elements(public.get_activity_feed(current_setting('t.org')::uuid)) f where f->>'id' = current_setting('t.sale')), 'false', 'the sale is listed with its invoice id');
select lives_ok($$select public.record_sales_return(current_setting('t.org')::uuid, current_setting('t.sale')::uuid,
  (select jsonb_agg(jsonb_build_object('invoice_line_id', il.id, 'qty_milli', il.qty_milli::text)) from public.invoice_lines il where il.invoice_id = current_setting('t.sale')::uuid),
  '1000', current_setting('t.cb')::uuid, 'k032-cancel-sale', current_date, 'إلغاء الفاتورة')$$, 'a full return cancels the sale');
select is((select f->>'voided' from jsonb_array_elements(public.get_activity_feed(current_setting('t.org')::uuid)) f where f->>'id' = current_setting('t.sale')), 'true', 'the sale now shows as cancelled');
reset role;
select is((select sum(qty_milli) from public.stock_movements where product_id = 'f3300000-0000-0000-0000-000000000001'), 10000::numeric, 'all stock is back');
select is((select sum(debit) - sum(credit) from public.journal_lines where org_id = current_setting('t.org')::uuid), 0::numeric, 'the books stay balanced');
select * from finish();
rollback;
