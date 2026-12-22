-- pgTAP (0095): support conversations are private to their user and the platform owner, a repeated
-- tap is one message, and alerts are prepared once for the owner's registered phones only.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
create function public.test_as(u uuid) returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', u::text, true);
  set local role authenticated;
end $$;
insert into auth.users(id, email) values
 ('c9500000-0000-0000-0000-000000000001', 'shop@t95.local'), ('c9500000-0000-0000-0000-000000000002', 'cashier@t95.local'),
 ('c9500000-0000-0000-0000-000000000003', 'other@t95.local'), ('c9500000-0000-0000-0000-000000000009', 'platform@t95.local');
insert into platform_owners(user_id) values ('c9500000-0000-0000-0000-000000000009');
insert into organizations(id, name, base_currency) values ('a9500000-0000-0000-0000-000000000001', 'Shop A', 'SYP'), ('b9500000-0000-0000-0000-000000000001', 'Shop B', 'SYP');
insert into memberships(org_id, user_id, role) values
 ('a9500000-0000-0000-0000-000000000001', 'c9500000-0000-0000-0000-000000000001', 'owner'), ('a9500000-0000-0000-0000-000000000001', 'c9500000-0000-0000-0000-000000000002', 'cashier'),
 ('b9500000-0000-0000-0000-000000000001', 'c9500000-0000-0000-0000-000000000003', 'owner');
insert into subscriptions(org_id, plan_code, period_end) values ('a9500000-0000-0000-0000-000000000001', 'free', now() - interval '1 day');
create temp table k(n text primary key, v text); grant all on k to authenticated, service_role;

select public.test_as('c9500000-0000-0000-0000-000000000001');
insert into k select 'm1', public.support_send('a9500000-0000-0000-0000-000000000001', '  The app shows an error  ', '95000000-0000-0000-0000-000000000001', '1.0.90')::text;
select pass('a shop whose subscription ended can still ask for help');
select is(public.support_send('a9500000-0000-0000-0000-000000000001', 'The app shows an error', '95000000-0000-0000-0000-000000000001')::text, (select v from k where n='m1'), 'a repeated tap is one message');
select is(jsonb_array_length(public.support_thread('a9500000-0000-0000-0000-000000000001')), 1, 'one message');
select is(public.support_thread('a9500000-0000-0000-0000-000000000001')->0->>'body', 'The app shows an error', 'trimmed');
select throws_ok($$select public.support_send('b9500000-0000-0000-0000-000000000001', 'x', gen_random_uuid())$$, '42501', null, 'not for another shop');
select throws_ok($$select public.support_send('a9500000-0000-0000-0000-000000000001', '   ', gen_random_uuid())$$, '22023', null, 'not empty');
select throws_ok($$select public.support_inbox()$$, '42501', null, 'a user has no inbox');
select throws_ok($$select public.support_alert_code()$$, '42501', null, 'nor alerts');
select throws_ok($$select * from public.support_messages$$, '42501', null, 'no direct reading');
select throws_ok($$select public.support_push_key_pair()$$, '42501', null, 'the push key is out of reach');
select throws_ok($$select public.support_push_job('c9500000-0000-0000-0000-000000000001', 'a9500000-0000-0000-0000-000000000001')$$, '42501', null, 'and so is the push job');

select public.test_as('c9500000-0000-0000-0000-000000000002');
select is(public.support_thread('a9500000-0000-0000-0000-000000000001'), '[]'::jsonb, 'a colleague does not see the conversation');

select public.test_as('c9500000-0000-0000-0000-000000000009');
select is((public.support_unread(null)->>'inbox'), '1', 'the platform owner has one waiting');
insert into k select 't', public.support_inbox()->0->>'id';
select is(public.support_inbox()->0->>'shop', 'Shop A', 'from this shop');
select is(public.support_thread(null, (select v from k where n='t')::uuid)->0->>'build', '1.0.90', 'the owner sees the app version');
select is((public.support_unread(null)->>'inbox'), '0', 'reading clears it');
select lives_ok($$select public.support_reply((select v from k where n='t')::uuid, 'Fixed', '95000000-0000-0000-0000-000000000002')$$, 'and answers');
insert into k select 'code', public.support_alert_code();

select public.test_as('c9500000-0000-0000-0000-000000000003');
select throws_ok($$select public.support_thread(null, (select v from k where n='t')::uuid)$$, '42501', null, 'another shop cannot open it');
select throws_ok($$select public.support_reply((select v from k where n='t')::uuid, 'x', gen_random_uuid())$$, '42501', null, 'nor answer in it');

select public.test_as('c9500000-0000-0000-0000-000000000001');
select is(public.support_unread('a9500000-0000-0000-0000-000000000001')->>'mine', '1', 'the user has a new answer');
select is(public.support_thread('a9500000-0000-0000-0000-000000000001')->1->>'body', 'Fixed', 'reads it');
select is(public.support_unread('a9500000-0000-0000-0000-000000000001')->>'mine', '0', 'and it is seen');
select throws_ok($q$do $x$ begin for i in 1..25 loop perform public.support_send('a9500000-0000-0000-0000-000000000001', 'm' || i, gen_random_uuid()); end loop; end $x$ $q$, '54000', null, 'a flood is refused');

-- The function's side.
reset role; set local role service_role;
select is(public.support_push_key_pair('pub', 'priv')->>'public', 'pub', 'the key is kept');
select is(public.support_push_key_pair('pub2', 'priv2')->>'public', 'pub', 'and never replaced');
select ok(not public.support_alert_register('wrong', 'https://fcm.googleapis.com/fcm/send/a', repeat('A', 87), repeat('B', 22)), 'a wrong code registers nothing');
select throws_ok($$select public.support_alert_register((select v from k where n='code'), 'https://evil.example/fcm.googleapis.com/', repeat('A', 87), repeat('B', 22))$$, '23514', null, 'only browser push services');
select ok(public.support_alert_register((select v from k where n='code'), 'https://fcm.googleapis.com/fcm/send/a', repeat('A', 87), repeat('B', 22)), 'the right code registers the phone');
select ok(not public.support_alert_register((select v from k where n='code'), 'https://fcm.googleapis.com/fcm/send/b', repeat('A', 87), repeat('B', 22)), 'once only');
insert into k select 'job', public.support_push_job('c9500000-0000-0000-0000-000000000001', 'a9500000-0000-0000-0000-000000000001')::text;
select is((select (v::jsonb->>'shop') || '/' || (v::jsonb->>'text') || '/' || jsonb_array_length(v::jsonb->'devices') from k where n='job'), 'Shop A/The app shows an error/1', 'the alert names the shop and the message');
select is(public.support_push_job('c9500000-0000-0000-0000-000000000001', 'a9500000-0000-0000-0000-000000000001'), null, 'and is prepared once');
select public.support_push_failed(array(select jsonb_array_elements_text(v::jsonb->'ids')::bigint from k where n='job'));
select is(public.support_push_job('c9500000-0000-0000-0000-000000000001', 'a9500000-0000-0000-0000-000000000001')->>'text', 'The app shows an error', 'unless no phone could be reached');
reset role;
delete from platform_owners where user_id = 'c9500000-0000-0000-0000-000000000009';
insert into support_messages(thread_id, from_support, body, client_key) select v::uuid, false, 'later', gen_random_uuid() from k where n='t';
select is(jsonb_array_length(public.support_push_job('c9500000-0000-0000-0000-000000000001', 'a9500000-0000-0000-0000-000000000001')->'devices'), 0, 'someone who is no longer the platform owner gets no alerts');
select * from finish();
rollback;
