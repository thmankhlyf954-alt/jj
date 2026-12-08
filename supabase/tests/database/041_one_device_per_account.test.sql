-- pgTAP: one account works on one device at a time (0079).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
insert into auth.users(id, email) values ('e4100000-0000-0000-0000-000000000001', 'own-041@test.local');

-- Acting as the owner from a given sign-in session (sid), or with no session in the token.
create function public.as_041(sid text) returns void language plpgsql as $$ begin
  reset role;
  perform set_config('request.jwt.claims', case when sid is null
    then json_build_object('sub', 'e4100000-0000-0000-0000-000000000001', 'role', 'authenticated')::text
    else json_build_object('sub', 'e4100000-0000-0000-0000-000000000001', 'role', 'authenticated', 'session_id', sid)::text end, true);
  perform set_config('request.jwt.claim.sub', 'e4100000-0000-0000-0000-000000000001', true);
  set local role authenticated; end $$;

select public.as_041('phone-session-aaaa');
select set_config('t.org', public.create_organization('One device 041', 'USD')::text, true);
select is((public.session_status()->>'current')::boolean, true, 'before any claim, the account works');
select is((public.claim_session('هاتف أحمد')->>'replaced')::boolean, false, 'the first device claims the account');
select ok((select count(*) from public.accounts where org_id = current_setting('t.org')::uuid) > 0, 'the claimed device reads the shop');

select public.as_041('tablet-session-bbbb');
select is((public.session_status()->>'current')::boolean, false, 'a second sign-in is not the account''s device yet');
select is((select count(*)::int from public.accounts where org_id = current_setting('t.org')::uuid), 0, 'and reads nothing before it claims');
select is(public.claim_session('تابلت') ->> 'previous_label', 'هاتف أحمد', 'signing in on the tablet replaces the phone and says which');

select public.as_041('phone-session-aaaa');
select is((public.session_status()->>'current')::boolean, false, 'the phone learns it was replaced');
select is(public.session_status()->>'other_label', 'تابلت', '… and by which device');
select is((select count(*)::int from public.accounts where org_id = current_setting('t.org')::uuid), 0, 'the phone reads nothing any more');
select throws_ok($$select public.post_smart_expense(current_setting('t.org')::uuid, (select id from public.branches where org_id = current_setting('t.org')::uuid limit 1),
  current_date, 'USD', '100', 'x', 'k041-old-device')$$, '42501', null, 'and cannot record anything');

select public.as_041('tablet-session-bbbb');
select ok((select count(*) from public.accounts where org_id = current_setting('t.org')::uuid) > 0, 'the tablet works');

select public.as_041(null);
select ok((select count(*) from public.accounts where org_id = current_setting('t.org')::uuid) > 0, 'a token without a session (service jobs) is not limited');

-- The newest sign-in wins: an older session cannot take the account back by itself.
-- (Needs rows in auth.sessions; where the test role may not write there, these checks are skipped.)
reset role;
do $s$ begin
  if to_regclass('auth.sessions') is null then
    create table auth.sessions (id uuid primary key, user_id uuid, created_at timestamptz);
  end if;
  insert into auth.sessions(id, user_id, created_at) values
    ('a4100000-0000-4000-8000-000000000001', 'e4100000-0000-0000-0000-000000000001', now() - interval '2 hours'),
    ('a4100000-0000-4000-8000-000000000002', 'e4100000-0000-0000-0000-000000000001', now() - interval '1 hour');
  perform set_config('t.sess', '1', true);
exception when others then perform set_config('t.sess', '0', true);
end $s$;
select public.as_041('a4100000-0000-4000-8000-000000000002');
select lives_ok($$select public.claim_session('الجهاز الأحدث')$$, 'the newer sign-in claims the account');
select public.as_041('a4100000-0000-4000-8000-000000000001');
select case when current_setting('t.sess') = '1'
  then throws_ok($$select public.claim_session('الجهاز الأقدم')$$, '42501', null, 'the older session cannot take it back without signing in again')
  else skip('auth.sessions is not writable here', 1) end;
select case when current_setting('t.sess') = '1'
  then is((public.session_status()->>'current')::boolean, false, 'and stays refused')
  else skip('auth.sessions is not writable here', 1) end;
-- Whatever the case above, the newer session is the account's device again for the next checks.
select public.as_041('a4100000-0000-4000-8000-000000000002');
select public.claim_session('الجهاز الأحدث');

-- The platform owner's powers follow the same rule.
reset role;
insert into public.platform_owners(user_id) values ('e4100000-0000-0000-0000-000000000001') on conflict do nothing;
select public.as_041('a4100000-0000-4000-8000-000000000001');
select is(public.is_platform_owner(), false, 'a replaced session loses the platform owner''s powers');
select public.as_041('a4100000-0000-4000-8000-000000000002');
select is(public.is_platform_owner(), true, 'the current session keeps them');

reset role;
select ok(not has_function_privilege('anon', 'public.claim_session(text)', 'execute'), 'anon cannot claim');
select ok(not has_table_privilege('authenticated', 'public.device_sessions', 'insert'), 'nobody writes device_sessions directly');

select * from finish();
rollback;
