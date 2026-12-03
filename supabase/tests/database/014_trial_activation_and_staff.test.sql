-- pgTAP: free trial, activation enforcement, staff by e-mail, barcode products for cashiers.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function public.test_as_014(p_user uuid) returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  set local role authenticated;
end $$;

insert into auth.users(id, email) values
  ('e1400000-0000-0000-0000-000000000001', 'owner-014@test.local'),
  ('e1400000-0000-0000-0000-000000000002', 'cashier-014@test.local'),
  ('e1400000-0000-0000-0000-000000000003', 'third-014@test.local');

select public.test_as_014('e1400000-0000-0000-0000-000000000001');
select set_config('test.org', public.create_organization('Trial Shop 014', 'USD')::text, true);
reset role;

select ok(
  (select period_end between now() + interval '2 days' and now() + interval '4 days'
   from public.subscriptions where org_id = current_setting('test.org')::uuid),
  'a new shop starts with a 3-day trial (platform_settings.trial_days)'
);
select set_config('test.branch', (select id::text from public.branches where org_id = current_setting('test.org')::uuid limit 1), true);

-- Trial active: posting works. The till starts with recorded opening cash, as a new shop does.
select public.test_as_014('e1400000-0000-0000-0000-000000000001');
select lives_ok(
  $$select public.post_journal_entry_safe(current_setting('test.org')::uuid, current_setting('test.branch')::uuid, current_date, 'opening cash', 'k014-open',
      jsonb_build_array(
        jsonb_build_object('account_id', (select id from public.accounts where org_id = current_setting('test.org')::uuid and code = '1000'), 'currency', 'USD', 'debit', '100000', 'credit', '0'),
        jsonb_build_object('account_id', (select id from public.accounts where org_id = current_setting('test.org')::uuid and code = '3000'), 'currency', 'USD', 'debit', '0', 'credit', '100000')))$$,
  'opening cash is recorded during the trial'
);
select lives_ok(
  $$select public.post_smart_expense(current_setting('test.org')::uuid, current_setting('test.branch')::uuid, current_date, 'USD', '100', 'trial expense', 'k014-1')$$,
  'an active trial allows new operations'
);
reset role;

-- Trial ended: new operations are refused, nothing is deleted.
update public.subscriptions set period_end = now() - interval '1 minute' where org_id = current_setting('test.org')::uuid;
select public.test_as_014('e1400000-0000-0000-0000-000000000001');
select throws_ok(
  $$select public.post_smart_expense(current_setting('test.org')::uuid, current_setting('test.branch')::uuid, current_date, 'USD', '100', 'after trial', 'k014-2')$$,
  'P0001', 'subscription expired',
  'an ended subscription refuses new operations'
);
select ok(
  (select count(*) from public.journal_entries where org_id = current_setting('test.org')::uuid) = 2,
  'the shop can still read its earlier entries'
);
reset role;

-- Without an end-user JWT (SQL editor, restore jobs) the guard does not apply.
select set_config('request.jwt.claims', '', true);
select set_config('request.jwt.claim.sub', '', true);
select lives_ok(
  $$insert into public.journal_entries(org_id, branch_id, entry_date, memo, idempotency_key, created_by)
    values (current_setting('test.org')::uuid, current_setting('test.branch')::uuid, current_date, 'admin restore', 'k014-admin',
            'e1400000-0000-0000-0000-000000000001')$$,
  'requests without an end-user JWT are not blocked'
);

-- No expiry (period_end null) keeps working, as for existing organizations.
update public.subscriptions set period_end = null where org_id = current_setting('test.org')::uuid;
select public.test_as_014('e1400000-0000-0000-0000-000000000001');
select lives_ok(
  $$select public.post_smart_expense(current_setting('test.org')::uuid, current_setting('test.branch')::uuid, current_date, 'USD', '100', 'no expiry', 'k014-3')$$,
  'a subscription without an end date never blocks'
);

-- Staff by e-mail.
select throws_ok(
  $$select public.add_member_by_email(current_setting('test.org')::uuid, 'nobody-014@test.local', 'cashier')$$,
  'P0002', 'no account uses this email yet',
  'an e-mail without an account is reported clearly'
);
select is(
  public.add_member_by_email(current_setting('test.org')::uuid, '  CASHIER-014@test.local ', 'cashier'),
  'e1400000-0000-0000-0000-000000000002'::uuid,
  'the owner adds an employee by e-mail, ignoring case and spaces'
);
select throws_ok(
  $$select public.add_member_by_email(current_setting('test.org')::uuid, 'cashier-014@test.local', 'cashier')$$,
  '23505', 'already a member of this organization',
  'the same employee cannot be added twice'
);
select throws_ok(
  $$select public.add_member_by_email(current_setting('test.org')::uuid, 'third-014@test.local', 'cashier')$$,
  '53400', 'member limit of the plan reached',
  'the trial plan keeps its member limit (owner plus one)'
);
select is(
  (select count(*)::int from public.list_members(current_setting('test.org')::uuid)),
  2,
  'the owner lists the shop staff'
);
select is(
  (select role::text from public.list_members(current_setting('test.org')::uuid) where email = 'cashier-014@test.local'),
  'cashier',
  'the employee has the cashier role'
);

-- The cashier cannot manage staff but can save a scanned item under its barcode.
select public.test_as_014('e1400000-0000-0000-0000-000000000002');
select throws_ok(
  $$select public.list_members(current_setting('test.org')::uuid)$$,
  '42501', null,
  'a cashier cannot list staff'
);
select throws_ok(
  $$select public.add_member_by_email(current_setting('test.org')::uuid, 'third-014@test.local', 'admin')$$,
  '42501', null,
  'a cashier cannot add staff'
);
select set_config('test.p1', (public.upsert_barcode_product(current_setting('test.org')::uuid, '6281100000017', 'Tea 500g', 'USD', '275', '0', false)->>'id'), true);
select is(
  (public.upsert_barcode_product(current_setting('test.org')::uuid, '6281100000017', 'Other name', 'USD', '999', '0', false)->>'id'),
  current_setting('test.p1'),
  'scanning the same barcode again returns the same item'
);
reset role;
select is(
  (select name || ' ' || price_minor from public.products where id = current_setting('test.p1')::uuid),
  'Tea 500g 275',
  'an existing barcode keeps its name and price'
);

select * from finish();
rollback;
