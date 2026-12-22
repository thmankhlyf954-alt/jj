-- pgTAP: a package that lasts for ever (0097).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
create function public.test_as_060(p_user uuid) returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  set local role authenticated;
end $$;
insert into auth.users(id, email) values
  ('e6000000-0000-0000-0000-000000000001', 'platform-060@test.local'),
  ('e6000000-0000-0000-0000-000000000002', 'shop-060@test.local'),
  ('e6000000-0000-0000-0000-000000000003', 'cash-060@test.local');
insert into public.platform_owners(user_id) values ('e6000000-0000-0000-0000-000000000001');
select public.test_as_060('e6000000-0000-0000-0000-000000000002');
select set_config('test.a', public.create_organization('Shop A', 'USD')::text, true);
select throws_ok($$select public.owner_save_package('life','x','x','shop',1200,'0',null,null,1,true)$$, '42501', null, 'a shop cannot make itself a lifetime package');
select public.test_as_060('e6000000-0000-0000-0000-000000000003');
select set_config('test.b', public.create_organization('Shop B', 'USD')::text, true);

select public.test_as_060('e6000000-0000-0000-0000-000000000001');
select lives_ok($$select public.owner_save_package('life','دائم','Permanent','shop',1200,'1500',null,null,4,true)$$, 'the owner saves a lifetime package');
select throws_ok(format($$select public.owner_save_package('bad','x','x','shop',%s,'1',null,null,1,true)$$, m), '22023', null, 'months ' || m || ' is refused')
  from unnest(array[0, 37, 1199, 1201]) m;
select set_config('test.code', (public.owner_issue_package_code('life', 1))[1], true);
select ok(public.owner_grant_subscription(current_setting('test.b')::uuid, 'life', 'cash') > now() + interval '99 years', 'a lifetime grant by hand');
select is((select paid_minor from public.owner_subscriptions() where org_id = current_setting('test.b')::uuid), 1500::bigint, 'it is logged once at its price');
-- Another month on top does not bring the end nearer.
select ok(public.owner_grant_subscription(current_setting('test.b')::uuid, 'monthly', null) > now() + interval '99 years', 'a lifetime shop stays so');
-- Changing the package back by the same window leaves the sold ones alone.
select lives_ok($$select public.owner_save_package('life','دائم','Permanent','shop',12,'1500',null,null,4,true)$$, 'the package can go back to months');

select public.test_as_060('e6000000-0000-0000-0000-000000000002');
select ok(public.redeem_activation_code(current_setting('test.a')::uuid, current_setting('test.code')) > now() + interval '99 years', 'a lifetime code keeps the length it was issued with');
select is((select months || ':' || price_minor || ':' || source from public.subscription_payments where org_id = current_setting('test.a')::uuid), '1200:1500:code', 'the shop sees it in its history');
select is((public.redeem_activation_code(current_setting('test.a')::uuid, current_setting('test.code'))), null, 'the code works once');
reset role;
select * from finish();
rollback;
