-- pgTAP: expenses and debt collection use the branch's own box first; a purchase typed by name
-- never wipes the item's selling price (0075).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
insert into auth.users(id, email) values ('e3700000-0000-0000-0000-000000000001', 'own-037@test.local');
create function public.as_037(u uuid) returns void language plpgsql as $$ begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', u::text, true);
  set local role authenticated; end $$;
create function public.box_bal_037(p_box uuid) returns numeric language sql as $$
  select coalesce(sum(l.debit - l.credit), 0) from public.journal_lines l
  where l.account_id = (select account_id from public.cashboxes where id = p_box) $$;
create function public.fund_037(p_box uuid, p_amount text, p_key text) returns uuid language sql as $$
  select public.post_journal_entry_safe(current_setting('t.org')::uuid, current_setting('t.br')::uuid, current_date, 'opening cash', p_key,
    jsonb_build_array(
      jsonb_build_object('account_id', (select account_id from public.cashboxes where id = p_box), 'currency', 'USD', 'debit', p_amount, 'credit', '0'),
      jsonb_build_object('account_id', (select id from public.accounts where org_id = current_setting('t.org')::uuid and code = '3000'), 'currency', 'USD', 'debit', '0', 'credit', p_amount))) $$;

select public.as_037('e3700000-0000-0000-0000-000000000001');
select set_config('t.org', public.create_organization('Boxes 037', 'USD')::text, true);
select set_config('t.br', (select id::text from public.branches where org_id = current_setting('t.org')::uuid limit 1), true);
select set_config('t.branch_box', (select id::text from public.cashboxes where org_id = current_setting('t.org')::uuid limit 1), true);
reset role;
-- A shop-wide box (no branch) next to the branch's own box, as older shops have.
insert into public.accounts(id, org_id, code, name, type) values ('a3700000-0000-0000-0000-000000000001', current_setting('t.org')::uuid, '1010', 'صندوق عام', 'asset');
insert into public.cashboxes(id, org_id, branch_id, name, currency, account_id)
  values ('cb370000-0000-0000-0000-000000000001', current_setting('t.org')::uuid, null, 'عام', 'USD', 'a3700000-0000-0000-0000-000000000001');
insert into public.contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash) values
  ('c3700000-0000-0000-0000-000000000001', current_setting('t.org')::uuid, 'Customer', 'customer', 'USD', 'e3700000-0000-0000-0000-000000000001', 'k037-c', '\x00');
insert into public.products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock)
  values ('f3700000-0000-0000-0000-000000000001', current_setting('t.org')::uuid, 'P-37', 'Sugar 1kg', 'USD', 300, 200, 0, false);
select public.as_037('e3700000-0000-0000-0000-000000000001');
select public.fund_037(current_setting('t.branch_box')::uuid, '1000', 'k037-f1');
select public.fund_037('cb370000-0000-0000-0000-000000000001', '1000', 'k037-f2');

select public.post_smart_expense(current_setting('t.org')::uuid, current_setting('t.br')::uuid, current_date, 'USD', '250', 'نقل', 'k037-exp');
select is(public.box_bal_037(current_setting('t.branch_box')::uuid), 750::numeric, 'the expense leaves the branch''s own box');
select is(public.box_bal_037('cb370000-0000-0000-0000-000000000001'), 1000::numeric, 'the shop-wide box is untouched');

select public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'sales', 'c3700000-0000-0000-0000-000000000001', 'USD',
  jsonb_build_array(jsonb_build_object('product_id', 'f3700000-0000-0000-0000-000000000001', 'qty_milli', '2000', 'unit_minor', '300')), '0', null, 'k037-sale', current_date);
select public.post_debt_collection(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'c3700000-0000-0000-0000-000000000001', current_date, '400', 'k037-col');
select is(public.box_bal_037(current_setting('t.branch_box')::uuid), 1150::numeric, 'a debt collection enters the branch''s own box');
select is(public.box_bal_037('cb370000-0000-0000-0000-000000000001'), 1000::numeric, 'still nothing in the shop-wide box');

-- Buying by name sends price 0: the selling price must stay.
select is((public.upsert_quick_product(current_setting('t.org')::uuid, ' sugar 1KG ', 'USD', '0', '250', true)->>'id')::uuid,
  'f3700000-0000-0000-0000-000000000001'::uuid, 'the typed name finds the saved item');
select is((select price_minor from public.products where id = 'f3700000-0000-0000-0000-000000000001'), 300::bigint, 'its selling price is kept');
select is((select cost_minor from public.products where id = 'f3700000-0000-0000-0000-000000000001'), 250::bigint, 'its cost follows the purchase');
select public.upsert_quick_product(current_setting('t.org')::uuid, 'Sugar 1kg', 'USD', '350', '0', false);
select is((select price_minor from public.products where id = 'f3700000-0000-0000-0000-000000000001'), 300::bigint, 'the price of one sale does not replace the saved one (0103)');
select is((select cost_minor from public.products where id = 'f3700000-0000-0000-0000-000000000001'), 250::bigint, 'and a 0 cost keeps the cost');
reset role;
select * from finish();
rollback;
