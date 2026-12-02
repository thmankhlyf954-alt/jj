-- pgTAP: client error log — signed-in users write only through the function (capped, rate
-- limited, organization kept only for members), only the platform owner reads, anon nothing.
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
 ('c6200000-0000-0000-0000-000000000001', 'user@t62.local'),
 ('c6200000-0000-0000-0000-000000000002', 'other@t62.local');
insert into organizations(id, name, base_currency) values
 ('a6200000-0000-0000-0000-000000000001', 'Shop', 'USD'), ('b6200000-0000-0000-0000-000000000001', 'Other', 'USD');
insert into memberships(org_id, user_id, role) values
 ('a6200000-0000-0000-0000-000000000001', 'c6200000-0000-0000-0000-000000000001', 'cashier'),
 ('b6200000-0000-0000-0000-000000000001', 'c6200000-0000-0000-0000-000000000002', 'owner');

select public.test_as('c6200000-0000-0000-0000-000000000001');
select is(public.log_client_error('TypeError: x is undefined', 'at f (a.js:1:2)', '/jj/?code=secret', '45', 'a6200000-0000-0000-0000-000000000001'), true, 'a member logs an error');
select is(public.log_client_error('boom', null, '/', null, 'b6200000-0000-0000-0000-000000000001'), true, 'an error naming another org is logged');
select is(public.log_client_error('   ', null, '/', null, null), false, 'an empty message is ignored');
select throws_ok($$insert into public.client_errors(user_id, message) values ('c6200000-0000-0000-0000-000000000001', 'x')$$, '42501', null, 'no direct insert');
select is((select count(*) from public.client_errors), 0::bigint, 'a normal user cannot read the log');
reset role;
select is((select path from client_errors where message like 'TypeError%'), '/jj/', 'the query string is never stored');
select is((select org_id from client_errors where message like 'TypeError%'), 'a6200000-0000-0000-0000-000000000001'::uuid, 'own organization kept');
select is((select org_id from client_errors where message = 'boom'), null::uuid, 'a foreign organization is dropped');
select public.test_as('c6200000-0000-0000-0000-000000000002');
select public.log_client_error(repeat('x', 900), repeat('s', 5000), '/' || repeat('p', 400), '1234567890123456789012345', null);
reset role;
select is((select length(message) || ':' || length(stack) || ':' || length(path) || ':' || length(app_build) from client_errors where user_id = 'c6200000-0000-0000-0000-000000000002'),
  '500:2000:200:20', 'every field is capped');

-- Rate limit: 30 per user per hour.
select public.test_as('c6200000-0000-0000-0000-000000000001');
select public.log_client_error('loop ' || g, null, '/', null, null) from generate_series(1, 40) g;
reset role;
select is((select count(*) from client_errors where user_id = 'c6200000-0000-0000-0000-000000000001'), 30::bigint, 'at most 30 per hour');

reset role;
set local role anon;
select throws_ok($$select public.log_client_error('x', null, null, null, null)$$, '42501', null, 'anon cannot log');
reset role;
select ok(not has_table_privilege('anon', 'public.client_errors', 'select'), 'anon cannot read');

select * from finish();
rollback;
