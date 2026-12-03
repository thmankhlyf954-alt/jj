-- pgTAP: owner-set trial length, owner never blocked, shops read their own subscription (0065).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function public.test_as_029(p_user uuid) returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  set local role authenticated;
end $$;

insert into auth.users(id, email) values
  ('e2900000-0000-0000-0000-000000000001', 'platform-029@test.local'),
  ('e2900000-0000-0000-0000-000000000002', 'shop-029@test.local'),
  ('e2900000-0000-0000-0000-000000000003', 'shop2-029@test.local');
insert into public.platform_owners(user_id) values ('e2900000-0000-0000-0000-000000000001');

-- Default: a new shop gets a 3-day trial and can read its own subscription row.
select public.test_as_029('e2900000-0000-0000-0000-000000000002');
select set_config('test.org', public.create_organization('Shop 029', 'USD')::text, true);
select ok((select period_end between now() + interval '71 hours' and now() + interval '73 hours' from public.subscriptions where org_id = current_setting('test.org')::uuid),
  'a new shop starts with a 3-day trial it can read');
select throws_ok($$select public.owner_set_trial_days(30)$$, '42501', null, 'a shop cannot change the trial length');
select is((select count(*)::int from public.subscriptions), 1, 'a shop reads only its own subscription');

-- The owner sets 7 days; the next shop gets 7.
select public.test_as_029('e2900000-0000-0000-0000-000000000001');
select throws_ok($$select public.owner_set_trial_days(0)$$, '22023', null, 'trial days are validated');
select lives_ok($$select public.owner_set_trial_days(7)$$, 'owner sets a 7-day trial');
select is((public.owner_list_packages()->>'trial_days')::int, 7, 'owner sees the trial length');
select is(public.owner_list_packages()->'owner_emails', '["platform-029@test.local"]'::jsonb, 'owner sees the owner e-mails');
select is((select owner_email from public.owner_subscriptions() where org_id = current_setting('test.org')::uuid), 'shop-029@test.local', 'owner sees each shop owner e-mail');
select set_config('test.org.own', public.create_organization('Owner Shop 029', 'USD')::text, true);

select public.test_as_029('e2900000-0000-0000-0000-000000000003');
select set_config('test.org2', public.create_organization('Shop2 029', 'USD')::text, true);
select ok((select period_end between now() + interval '6 days' and now() + interval '8 days' from public.subscriptions where org_id = current_setting('test.org2')::uuid),
  'the next shop gets the new 7-day trial');
reset role;

-- An ended subscription blocks a shop but never the platform owner.
update public.subscriptions set period_end = now() - interval '1 minute' where org_id in (current_setting('test.org')::uuid, current_setting('test.org.own')::uuid);
select set_config('test.branch.own', (select id::text from public.branches where org_id = current_setting('test.org.own')::uuid limit 1), true);
select set_config('test.branch', (select id::text from public.branches where org_id = current_setting('test.org')::uuid limit 1), true);
select public.test_as_029('e2900000-0000-0000-0000-000000000001');
select lives_ok($$select public.post_journal_entry_safe(current_setting('test.org.own')::uuid, current_setting('test.branch.own')::uuid, current_date, 'opening cash', 'k029-own',
      jsonb_build_array(
        jsonb_build_object('account_id', (select id from public.accounts where org_id = current_setting('test.org.own')::uuid and code = '1000'), 'currency', 'USD', 'debit', '100', 'credit', '0'),
        jsonb_build_object('account_id', (select id from public.accounts where org_id = current_setting('test.org.own')::uuid and code = '3000'), 'currency', 'USD', 'debit', '0', 'credit', '100')))$$,
  'the platform owner is not blocked by an ended subscription');
select public.test_as_029('e2900000-0000-0000-0000-000000000002');
select throws_ok($$select public.post_smart_expense(current_setting('test.org')::uuid, current_setting('test.branch')::uuid, current_date, 'USD', '100', 'shop', 'k029-shop')$$, 'P0001', 'subscription expired', 'an ended shop is still blocked');
reset role;

select * from finish();
rollback;
