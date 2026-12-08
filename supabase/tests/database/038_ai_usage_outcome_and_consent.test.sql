-- pgTAP: AI requests need the owner's consent, record how they ended, and a failed one gives
-- its quota back (0076). Only the Edge Function (service_role) can close a reservation.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
insert into auth.users(id, email) values
  ('e3800000-0000-0000-0000-000000000001', 'own-038@test.local'),
  ('e3800000-0000-0000-0000-000000000002', 'cash-038@test.local'),
  ('e3800000-0000-0000-0000-000000000003', 'out-038@test.local');
create function public.as_038(u uuid) returns void language plpgsql as $$ begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', u::text, true);
  set local role authenticated; end $$;

select public.as_038('e3800000-0000-0000-0000-000000000001');
select set_config('t.org', public.create_organization('AI 038', 'USD')::text, true);
select public.add_member(current_setting('t.org')::uuid, 'e3800000-0000-0000-0000-000000000002', 'cashier');
reset role;
-- Two requests a month for this test (rolled back at the end).
update public.plans set ai_monthly_quota = 2
 where code = (select plan_code from public.subscriptions where org_id = current_setting('t.org')::uuid);

-- Consent
select public.as_038('e3800000-0000-0000-0000-000000000001');
select is(public.consume_ai_quota(current_setting('t.org')::uuid, 'cfo', 'gemini-test')->>'reason', 'consent_required',
  'no request before the owner agrees');
select is((select count(*)::integer from public.ai_usage_logs where org_id = current_setting('t.org')::uuid), 0,
  'a refused request leaves no reservation');
select public.as_038('e3800000-0000-0000-0000-000000000002');
select throws_ok($$select public.set_ai_consent(current_setting('t.org')::uuid, true)$$, '42501', null,
  'a cashier cannot agree for the owner');
select public.as_038('e3800000-0000-0000-0000-000000000003');
select throws_ok($$select public.set_ai_consent(current_setting('t.org')::uuid, true)$$, '42501', null,
  'an outsider cannot agree');
select public.as_038('e3800000-0000-0000-0000-000000000001');
select lives_ok($$select public.set_ai_consent(current_setting('t.org')::uuid, true)$$, 'the owner agrees');
select is((select granted_by from public.ai_consents where org_id = current_setting('t.org')::uuid), 'e3800000-0000-0000-0000-000000000001'::uuid,
  'who agreed is kept');
select public.as_038('e3800000-0000-0000-0000-000000000002');
select is((select count(*)::integer from public.ai_consents where org_id = current_setting('t.org')::uuid), 1,
  'members can see that the owner agreed');
select throws_ok($$insert into public.ai_consents(org_id, granted_by) values (gen_random_uuid(), auth.uid())$$, '42501', null,
  'nobody writes consent directly');

-- Reservations and outcomes
select set_config('t.u1', (public.consume_ai_quota(current_setting('t.org')::uuid, 'cfo', 'gemini-test')->>'usage_id'), true);
select ok(current_setting('t.u1') ~ '^\d+$', 'an allowed request returns its reservation id');
select throws_ok(format('select public.finish_ai_usage(%s, false)', current_setting('t.u1')), '42501', null,
  'a user cannot close a reservation (no quota refunds by hand)');
select throws_ok($$update public.ai_usage_logs set status = 'failed'$$, '42501', null, 'nor edit the log');

reset role;
set local role service_role;
select is(public.finish_ai_usage(current_setting('t.u1')::bigint, false), true, 'the Edge Function marks a failed request');
select is(public.finish_ai_usage(current_setting('t.u1')::bigint, true), false, 'a closed reservation cannot be changed again');
reset role;
select is((select status from public.ai_usage_logs where id = current_setting('t.u1')::bigint), 'failed', 'stored as failed');
select isnt((select finished_at from public.ai_usage_logs where id = current_setting('t.u1')::bigint), null, 'with the time it ended');

-- A failed request does not use the quota: two more fit in a quota of two.
select public.as_038('e3800000-0000-0000-0000-000000000002');
select set_config('t.u2', (public.consume_ai_quota(current_setting('t.org')::uuid, 'cfo', 'gemini-test')->>'usage_id'), true);
select is(public.consume_ai_quota(current_setting('t.org')::uuid, 'command', 'gemini-test')->>'allowed', 'true',
  'the failed request gave its quota back');
select is(public.consume_ai_quota(current_setting('t.org')::uuid, 'command', 'gemini-test')->>'reason', 'quota_exceeded',
  'reserved and answered requests count toward the limit');
reset role;
set local role service_role;
select is(public.finish_ai_usage(current_setting('t.u2')::bigint, true), true, 'a successful request is marked ok');
reset role;
select is((select status from public.ai_usage_logs where id = current_setting('t.u2')::bigint), 'ok', 'stored as ok');

-- Withdrawing consent stops requests again.
select public.as_038('e3800000-0000-0000-0000-000000000001');
select lives_ok($$select public.set_ai_consent(current_setting('t.org')::uuid, false)$$, 'the owner can withdraw');
select is(public.consume_ai_quota(current_setting('t.org')::uuid, 'cfo', 'gemini-test')->>'reason', 'consent_required',
  'after withdrawing, no request is allowed');
reset role;

-- anon has nothing
select ok(not has_function_privilege('anon', 'public.finish_ai_usage(bigint,boolean)', 'execute'), 'anon cannot close reservations');
select ok(not has_function_privilege('authenticated', 'public.finish_ai_usage(bigint,boolean)', 'execute'), 'signed-in users cannot either');
select ok(not has_function_privilege('anon', 'public.set_ai_consent(uuid,boolean)', 'execute'), 'anon cannot agree');
select ok(not has_table_privilege('anon', 'public.ai_consents', 'select'), 'anon cannot read consents');

select * from finish();
rollback;
