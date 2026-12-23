-- pgTAP: new-shop alerts and test shops (0098).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
create function public.test_as_061(p_user uuid) returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  set local role authenticated;
end $$;
insert into auth.users(id, email) values
  ('e6100000-0000-0000-0000-000000000001', 'platform-061@test.local'),
  ('e6100000-0000-0000-0000-000000000002', 'shop-a-061@test.local'),
  ('e6100000-0000-0000-0000-000000000003', 'shop-b-061@test.local');
insert into public.platform_owners(user_id) values ('e6100000-0000-0000-0000-000000000001');
-- Anything another test left behind is old news here.
insert into public.platform_shop_marks(org_id, announced_at) select id, now() from public.organizations on conflict (org_id) do update set announced_at = now();
delete from public.support_alert_devices;
insert into public.support_alert_devices(user_id, endpoint, p256dh, auth)
  values ('e6100000-0000-0000-0000-000000000001', 'https://fcm.googleapis.com/fcm/send/061', repeat('A', 87), repeat('B', 22));

select public.test_as_061('e6100000-0000-0000-0000-000000000001');
select set_config('t.base', (public.owner_sales_summary()->>'trial'), true);
select set_config('t.own', public.create_organization('Owner shop', 'USD')::text, true);
select public.test_as_061('e6100000-0000-0000-0000-000000000002');
select set_config('t.a', public.create_organization('Shop A', 'USD')::text, true);
select throws_ok($$select public.owner_test_shops()$$, '42501', null, 'a shop cannot list the test shops');
select throws_ok(format($$select public.owner_mark_test(%L, true)$$, current_setting('t.a')), '42501', null, 'a shop cannot mark itself');
select throws_ok($$select * from public.platform_shop_marks$$, '42501', null, 'the marks are not readable');
select throws_ok(format($$select public.new_shop_push_job('e6100000-0000-0000-0000-000000000002', %L)$$, current_setting('t.a')), '42501', null, 'a user cannot take the alert job');
select public.test_as_061('e6100000-0000-0000-0000-000000000003');
select set_config('t.b', public.create_organization('Shop B', 'USD')::text, true);

reset role; set local role service_role;
select is(public.new_shop_push_job('e6100000-0000-0000-0000-000000000003', current_setting('t.a')::uuid), null, 'only the shop''s own owner announces it');
select set_config('t.job', public.new_shop_push_job('e6100000-0000-0000-0000-000000000003', current_setting('t.b')::uuid)::text, true);
select is(current_setting('t.job')::jsonb->>'count', '2', 'a shop whose alert never went out goes with the next; the platform owner''s own shop does not');
select is(current_setting('t.job')::jsonb->>'shop', 'Shop B', 'the caller''s shop is named');
select is(current_setting('t.job')::jsonb->>'email', 'shop-b-061@test.local', 'with its e-mail');
select is(jsonb_array_length(current_setting('t.job')::jsonb->'devices'), 1, 'for the owner''s phone');
select is(public.new_shop_push_job('e6100000-0000-0000-0000-000000000003', current_setting('t.b')::uuid), null, 'announced once');
select public.new_shop_push_failed(array[current_setting('t.b')::uuid]);
select is(public.new_shop_push_job('e6100000-0000-0000-0000-000000000003', current_setting('t.b')::uuid)->>'count', '1', 'a lost alert is sent again');

select public.test_as_061('e6100000-0000-0000-0000-000000000001');
select is((public.owner_sales_summary()->>'trial')::int, current_setting('t.base')::int + 3, 'the new shops are on trial');
select public.owner_grant_subscription(current_setting('t.a')::uuid, 'yearly', 'x');
select set_config('t.paid', public.owner_sales_summary()->>'payments', true);
select public.owner_mark_test(current_setting('t.a')::uuid, true);
select ok(current_setting('t.a')::uuid = any(public.owner_test_shops()), 'marked as a test');
select is((public.owner_sales_summary()->>'payments')::int, current_setting('t.paid')::int - 1, 'its payment leaves the figures');
select is((select count(*)::int from public.owner_subscriptions() where org_id = current_setting('t.a')::uuid), 1, 'but the shop itself stays listed');
select public.owner_mark_test(current_setting('t.a')::uuid, false);
select is(public.owner_sales_summary()->>'payments', current_setting('t.paid'), 'and comes back');
select throws_ok($$select public.owner_mark_test(gen_random_uuid(), true)$$, 'P0002', null, 'an unknown shop is refused');
reset role;
select * from finish();
rollback;
