-- pgTAP: product categories, save_product, opening stock that is not profit, tracking switch.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function public.test_as_015(p_user uuid) returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  set local role authenticated;
end $$;

insert into auth.users(id, email) values ('e1500000-0000-0000-0000-000000000001', 'owner-015@test.local');
select public.test_as_015('e1500000-0000-0000-0000-000000000001');
select set_config('test.org', public.create_organization('Inventory Shop 015', 'USD')::text, true);
select set_config('test.branch', (select id::text from public.branches where org_id = current_setting('test.org')::uuid limit 1), true);

select set_config('test.p1', public.save_product(current_setting('test.org')::uuid, null, 'Rice 1kg', '6280000000011', 'مواد غذائية', 'unit',
  'USD', '300', '220', true, '5000')::text, true);
select is(
  (select category || '|' || unit || '|' || price_minor || '|' || cost_minor || '|' || min_qty_milli
   from public.v_products_safe where id = current_setting('test.p1')::uuid),
  'مواد غذائية|unit|300|220|5000',
  'save_product stores category, unit, prices and low-stock level'
);
select throws_ok(
  $$select public.save_product(current_setting('test.org')::uuid, null, 'Other', '6280000000011', null, null, 'USD', '1', '0', true, null)$$,
  '23505', 'barcode already used by another item',
  'a barcode belongs to one item only'
);

-- Opening stock: inventory up, opening balances credited, no profit.
select lives_ok(
  $$select public.record_opening_stock(current_setting('test.org')::uuid, current_setting('test.branch')::uuid,
      current_setting('test.p1')::uuid, '10000', '220', current_date, 'k015-open')$$,
  'opening stock is recorded'
);
select is(
  (select sum(qty_milli)::text from public.stock_movements where product_id = current_setting('test.p1')::uuid),
  '10000',
  'ten units are on the shelf'
);
select is(
  (select coalesce(sum(jl.debit - jl.credit), 0)::text from public.journal_lines jl join public.accounts a on a.id = jl.account_id
   where jl.org_id = current_setting('test.org')::uuid and a.code = '5000'),
  '0',
  'opening stock does not touch cost of goods, so profit is unchanged'
);
select is(
  (select coalesce(sum(jl.credit - jl.debit), 0)::text from public.journal_lines jl join public.accounts a on a.id = jl.account_id
   where jl.org_id = current_setting('test.org')::uuid and a.code = '3000'),
  '2200',
  'the value goes to opening balances'
);
select is(
  (select coalesce(sum(jl.debit - jl.credit), 0)::text from public.journal_lines jl join public.accounts a on a.id = jl.account_id
   where jl.org_id = current_setting('test.org')::uuid and a.code = '1300'),
  '2200',
  'inventory carries the opening value'
);
select lives_ok(
  $$select public.record_opening_stock(current_setting('test.org')::uuid, current_setting('test.branch')::uuid,
      current_setting('test.p1')::uuid, '10000', '220', current_date, 'k015-open')$$,
  'repeating the same request is harmless'
);
select is(
  (select sum(qty_milli)::text from public.stock_movements where product_id = current_setting('test.p1')::uuid),
  '10000',
  'a repeated request does not add stock twice'
);
reset role;

-- An item sold before tracking (invoice line, no stock movement) may switch tracking on.
insert into public.products(id, org_id, sku, name, currency, price_minor, cost_minor, track_stock)
values ('e1500000-0000-0000-0000-0000000000a2', current_setting('test.org')::uuid, 'QK-T015', 'Tea', 'USD', 100, 0, false);
insert into public.invoices(id, org_id, branch_id, kind, number, currency, issue_date, status, total_minor, paid_minor, created_by)
values ('e1500000-0000-0000-0000-0000000000b1', current_setting('test.org')::uuid, current_setting('test.branch')::uuid,
        'sales', 'T-015', 'USD', current_date, 'draft', 100, 100, 'e1500000-0000-0000-0000-000000000001');
insert into public.invoice_lines(invoice_id, org_id, product_id, qty_milli, unit_minor)
values ('e1500000-0000-0000-0000-0000000000b1', current_setting('test.org')::uuid, 'e1500000-0000-0000-0000-0000000000a2', 1000, 100);
select lives_ok(
  $$update public.products set track_stock = true where id = 'e1500000-0000-0000-0000-0000000000a2'$$,
  'tracking can be switched on for an item that never moved stock'
);
select throws_ok(
  $$update public.products set track_stock = false where id = 'e1500000-0000-0000-0000-0000000000a2'$$,
  '55000', null,
  'tracking cannot be switched off once the item has invoice history'
);

select * from finish();
rollback;
