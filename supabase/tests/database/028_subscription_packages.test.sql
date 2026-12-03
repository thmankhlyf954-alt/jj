-- pgTAP: subscription packages, owner controls, package codes and the payments log (0064).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function public.test_as_028(p_user uuid) returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  set local role authenticated;
end $$;

insert into auth.users(id, email) values
  ('e2800000-0000-0000-0000-000000000001', 'platform-028@test.local'),
  ('e2800000-0000-0000-0000-000000000002', 'shop-028@test.local'),
  ('e2800000-0000-0000-0000-000000000003', 'other-028@test.local');
insert into public.platform_owners(user_id) values ('e2800000-0000-0000-0000-000000000001');

select public.test_as_028('e2800000-0000-0000-0000-000000000002');
select set_config('test.org', public.create_organization('Shop 028', 'USD')::text, true);

-- A shop sees the three seeded packages with their prices.
select is(jsonb_array_length(public.get_subscription_offer()->'packages'), 3, 'a shop sees three active packages');
select is((select string_agg(p->>'code' || ':' || (p->>'months') || ':' || (p->>'price_minor'), ',')
           from jsonb_array_elements(public.get_subscription_offer()->'packages') p),
  'monthly:1:300,half_year:6:1000,yearly:12:1700', 'monthly $3, 6 months $10, yearly $17');
select is((select count(*)::int from public.subscription_packages), 3, 'packages are readable by RLS');

-- A shop cannot change prices, issue codes, grant itself time or see the owner tools.
select throws_ok($$update public.subscription_packages set price_minor = 0$$, '42501', null, 'no direct writes to packages');
select throws_ok($$select public.owner_save_package('monthly','x','x','shop',1,'0',null,null,1,true)$$, '42501', null, 'a shop cannot change a price');
select throws_ok($$select public.owner_issue_package_code('yearly', 1)$$, '42501', null, 'a shop cannot issue codes');
select throws_ok($$select public.owner_grant_subscription(current_setting('test.org')::uuid, 'yearly', null)$$, '42501', null, 'a shop cannot grant itself time');
select throws_ok($$select public.owner_set_subscription_end(current_setting('test.org')::uuid, now() + interval '9 years', null)$$, '42501', null, 'a shop cannot move its end date');
select throws_ok($$select * from public.owner_subscriptions()$$, '42501', null, 'a shop cannot list every shop');
select throws_ok($$select public.owner_sales_summary()$$, '42501', null, 'a shop cannot read platform revenue');
select throws_ok($$select count(*) from public.platform_settings$$, '42501', null, 'platform settings are not readable directly');

-- The platform owner edits a price, hides a package, sets WhatsApp, and issues package codes.
select public.test_as_028('e2800000-0000-0000-0000-000000000001');
select lives_ok($$select public.owner_save_package('monthly','شهري','Monthly','shop',1,'350','',null,1,true)$$, 'owner changes the monthly price');
select lives_ok($$select public.owner_save_package('promo','عرض','Promo','shop',2,'500','عرض','Offer',9,false)$$, 'owner adds a hidden package');
select throws_ok($$select public.owner_save_package('bad code','x','x','shop',1,'1',null,null,1,true)$$, '22023', null, 'package code is validated');
select throws_ok($$select public.owner_save_package('x1','x','x','shop',1,'-5',null,null,1,true)$$, '22023', null, 'price is validated');
select throws_ok($$select public.owner_set_support('call me', null)$$, '22023', null, 'phone is validated');
select lives_ok($$select public.owner_set_support('+963 944-123-456', 'Pay by cash or transfer')$$, 'owner sets WhatsApp');
select is(jsonb_array_length(public.owner_list_packages()->'packages'), 4, 'owner sees hidden packages too');
select set_config('test.codes', array_to_string(public.owner_issue_package_code('half_year', 2), ','), true);
select is(array_length(string_to_array(current_setting('test.codes'), ','), 1), 2, 'two package codes issued');

select public.test_as_028('e2800000-0000-0000-0000-000000000002');
select is(jsonb_array_length(public.get_subscription_offer()->'packages'), 3, 'the hidden package is not offered');
select is(public.get_subscription_offer()->>'whatsapp', '+963944123456', 'the WhatsApp number is offered, cleaned');
select is((select p->>'price_minor' from jsonb_array_elements(public.get_subscription_offer()->'packages') p where p->>'code' = 'monthly'), '350', 'the new price is offered');

-- Redeeming a package code extends by its months and logs the price fixed at issue time.
select diag(public.redeem_activation_code(current_setting('test.org')::uuid, split_part(current_setting('test.codes'), ',', 1))::text);
select ok((select period_end from public.subscriptions where org_id = current_setting('test.org')::uuid)
          between now() + interval '6 months' + interval '13 days' and now() + interval '6 months' + interval '15 days',
  'a 6-month code adds 6 months on top of the trial');
select is((select string_agg(package_code || ':' || price_minor || ':' || source, ',') from public.subscription_payments), 'half_year:1000:code',
  'the shop owner sees its payment history');
reset role;
select is((select plan_code from public.subscriptions where org_id = current_setting('test.org')::uuid), 'shop', 'the plan becomes shop');

-- Owner grants a year by hand, then stops the shop; summary adds up.
select public.test_as_028('e2800000-0000-0000-0000-000000000001');
select ok(public.owner_grant_subscription(current_setting('test.org')::uuid, 'yearly', 'cash') > now() + interval '18 months', 'a manual year is added on top');
select is((select paid_minor from public.owner_subscriptions() where org_id = current_setting('test.org')::uuid), 2700::bigint, 'the shop paid $27 in total');
select is((select last_package from public.owner_subscriptions() where org_id = current_setting('test.org')::uuid), 'yearly', 'last package is shown');
select is(public.owner_sales_summary()->>'month_minor', '2700', 'this month revenue');
select is((public.owner_sales_summary()->>'codes_unused')::int, 1, 'one code still unused');
select lives_ok($$select public.owner_set_subscription_end(current_setting('test.org')::uuid, now() - interval '1 minute', 'stopped')$$, 'owner stops a shop');
select throws_ok($$select public.owner_grant_subscription(gen_random_uuid(), 'yearly', null)$$, '22023', null, 'unknown shop is refused');

-- Another user's shop does not see this shop's payments.
select public.test_as_028('e2800000-0000-0000-0000-000000000003');
select is((select count(*)::int from public.subscription_payments), 0, 'other users cannot see payments');
reset role;
select ok((select count(*) from public.audit_logs where org_id = current_setting('test.org')::uuid and action in ('owner_grant','owner_set_end')) = 2, 'owner changes are audited');

select * from finish();
rollback;
