-- pgTAP: shop exchange rate, exact conversion, strict converted invoice lines, tills on demand, shop name.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function public.test_as_016(p_user uuid) returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  set local role authenticated;
end $$;

insert into auth.users(id, email) values
  ('e1600000-0000-0000-0000-000000000001', 'owner-016@test.local'),
  ('e1600000-0000-0000-0000-000000000002', 'cashier-016@test.local');

select public.test_as_016('e1600000-0000-0000-0000-000000000001');
select set_config('test.org', public.create_organization('Syrian Shop 016', 'SYP')::text, true);
select set_config('test.branch', (select id::text from public.branches where org_id = current_setting('test.org')::uuid limit 1), true);

-- Exact conversion: 1.30 USD at 12000 SYP = 15600.00 SYP; halves round away from zero.
select is(public.fx_convert_minor(130, 'USD', 'SYP', 12000), 1560000::bigint, '1.30 USD at 12000 is 15600.00 SYP');
select is(public.fx_convert_minor(1, 'USD', 'SYP', 0.5), 1::bigint, 'half a minor unit rounds up');
select is(public.fx_convert_minor(3, 'USD', 'SYP', 0.5), 2::bigint, '1.5 minor units rounds away from zero');
select is(public.fx_convert_minor(333, 'USD', 'SYP', 11950.25), 3979433::bigint, 'decimal rates stay exact');

-- The owner sets the rate; the latest one applies.
select lives_ok($$select public.set_exchange_rate(current_setting('test.org')::uuid, 'USD', 'SYP', '11000')$$, 'the owner sets a rate');
select lives_ok($$select public.set_exchange_rate(current_setting('test.org')::uuid, 'usd', 'syp', '12000')$$, 'and changes it');
select is(public.get_exchange_rate(current_setting('test.org')::uuid, 'USD', 'SYP')->>'rate', '12000.00000000', 'the latest rate applies');
select throws_ok($$select public.set_exchange_rate(current_setting('test.org')::uuid, 'USD', 'SYP', '-5')$$, '22023', null, 'negative rates are refused');
select throws_ok($$select public.set_exchange_rate(current_setting('test.org')::uuid, 'USD', 'SYP', '1e3')$$, '22023', null, 'only plain decimal rates are accepted');

-- Till in the shop currency: created once, then reused.
select set_config('test.box', public.ensure_cashbox(current_setting('test.org')::uuid, current_setting('test.branch')::uuid, 'SYP')::text, true);
select is(public.ensure_cashbox(current_setting('test.org')::uuid, current_setting('test.branch')::uuid, 'SYP')::text,
          current_setting('test.box'), 'an existing till is reused');
select set_config('test.usdbox', public.ensure_cashbox(current_setting('test.org')::uuid, current_setting('test.branch')::uuid, 'USD')::text, true);
select isnt(
  (select account_id from public.cashboxes where id = current_setting('test.usdbox')::uuid),
  (select account_id from public.cashboxes where id = current_setting('test.box')::uuid),
  'a till in another currency gets its own cash account'
);

-- A dollar-priced item sold at the shop rate.
select set_config('test.p1', public.save_product(current_setting('test.org')::uuid, null, 'Ghee 1kg', null, 'مواد غذائية', 'kg',
  'SYP', '1560000', '1440000', false, null, 'USD', '130', '120')::text, true);
select is(
  (select ref_currency || '|' || ref_price_minor || '|' || ref_cost_minor from public.v_products_safe where id = current_setting('test.p1')::uuid),
  'USD|130|120', 'the item keeps its dollar price and cost'
);
reset role;
insert into public.invoices(id, org_id, branch_id, kind, number, currency, issue_date, status, total_minor, paid_minor, created_by, fx_base, fx_rate)
values ('e1600000-0000-0000-0000-0000000000a1', current_setting('test.org')::uuid, current_setting('test.branch')::uuid,
        'sales', 'S-016', 'SYP', current_date, 'draft', 3120000, 3120000, 'e1600000-0000-0000-0000-000000000001', 'USD', 12000);
select lives_ok(
  $$insert into public.invoice_lines(invoice_id, org_id, product_id, qty_milli, unit_minor, ref_unit_minor)
    values ('e1600000-0000-0000-0000-0000000000a1', current_setting('test.org')::uuid, current_setting('test.p1')::uuid, 2000, 1560000, 130)$$,
  'a converted line with the exact price is accepted'
);
select throws_ok(
  $$insert into public.invoice_lines(invoice_id, org_id, product_id, qty_milli, unit_minor, ref_unit_minor)
    values ('e1600000-0000-0000-0000-0000000000a1', current_setting('test.org')::uuid, current_setting('test.p1')::uuid, 1000, 1500000, 130)$$,
  '22023', 'converted price does not match the invoice exchange rate',
  'a converted line with another price is refused'
);
select throws_ok(
  $$update public.invoices set fx_rate = 13000 where id = 'e1600000-0000-0000-0000-0000000000a1'$$,
  '55000', null,
  'the rate of an invoice with converted lines cannot change'
);
insert into public.invoices(id, org_id, branch_id, kind, number, currency, issue_date, status, total_minor, paid_minor, created_by)
values ('e1600000-0000-0000-0000-0000000000a2', current_setting('test.org')::uuid, current_setting('test.branch')::uuid,
        'sales', 'S-016b', 'SYP', current_date, 'draft', 0, 0, 'e1600000-0000-0000-0000-000000000001');
select throws_ok(
  $$insert into public.invoice_lines(invoice_id, org_id, product_id, qty_milli, unit_minor, ref_unit_minor)
    values ('e1600000-0000-0000-0000-0000000000a2', current_setting('test.org')::uuid, current_setting('test.p1')::uuid, 1000, 1560000, 130)$$,
  '22023', 'a converted price needs the invoice exchange rate',
  'a converted line needs the invoice rate'
);

-- Shop name: owner only.
select public.test_as_016('e1600000-0000-0000-0000-000000000001');
select lives_ok($$select public.rename_organization(current_setting('test.org')::uuid, 'سمانة الخير')$$, 'the owner renames the shop');
select is((select name from public.organizations where id = current_setting('test.org')::uuid), 'سمانة الخير', 'the new name is saved');
select public.add_member_by_email(current_setting('test.org')::uuid, 'cashier-016@test.local', 'cashier');
select public.test_as_016('e1600000-0000-0000-0000-000000000002');
select throws_ok($$select public.rename_organization(current_setting('test.org')::uuid, 'x shop')$$, '42501', null, 'a cashier cannot rename the shop');
select throws_ok($$select public.set_exchange_rate(current_setting('test.org')::uuid, 'USD', 'SYP', '1')$$, '42501', null, 'a cashier cannot set the rate');
select is(public.get_exchange_rate(current_setting('test.org')::uuid, 'USD', 'SYP')->>'rate', '12000.00000000', 'a cashier reads the shop rate');

select * from finish();
rollback;
