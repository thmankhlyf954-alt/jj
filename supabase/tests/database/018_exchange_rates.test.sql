-- pgTAP: dated exchange rates — roles, tenant scope, validation, rate in force by date, append-only.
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
 ('c5800000-0000-0000-0000-000000000001', 'owner@t58.local'),
 ('c5800000-0000-0000-0000-000000000002', 'cashier@t58.local'),
 ('c5800000-0000-0000-0000-000000000003', 'owner-b@t58.local');
insert into organizations(id, name, base_currency) values
 ('a5800000-0000-0000-0000-000000000001', 'FX A', 'USD'), ('b5800000-0000-0000-0000-000000000001', 'FX B', 'USD');
insert into memberships(org_id, user_id, role) values
 ('a5800000-0000-0000-0000-000000000001', 'c5800000-0000-0000-0000-000000000001', 'owner'),
 ('a5800000-0000-0000-0000-000000000001', 'c5800000-0000-0000-0000-000000000002', 'cashier'),
 ('b5800000-0000-0000-0000-000000000001', 'c5800000-0000-0000-0000-000000000003', 'owner');

select public.test_as('c5800000-0000-0000-0000-000000000001');
select lives_ok($$select public.set_exchange_rate('a5800000-0000-0000-0000-000000000001', 'usd', 'syp', '13000', '2026-03-01', 'manual')$$, 'owner sets a rate');
select lives_ok($$select public.set_exchange_rate('a5800000-0000-0000-0000-000000000001', 'USD', 'SYP', '13250.5', '2026-03-10', 'market')$$, 'a newer dated rate');
select lives_ok($$select public.set_exchange_rate('a5800000-0000-0000-0000-000000000001', 'USD', 'EUR', '0.92', '2026-03-05', 'bank')$$, 'another quote currency');
select is((public.get_exchange_rates('a5800000-0000-0000-0000-000000000001', 'USD', '2026-03-05') -> 1 ->> 'rate'), '13000', 'rate in force on 5 March is the 1 March rate');
select is((public.get_exchange_rates('a5800000-0000-0000-0000-000000000001', 'USD', '2026-03-31') -> 1 ->> 'rate'), '13250.5', 'rate in force later is the 10 March rate, exact');
select is((public.get_exchange_rates('a5800000-0000-0000-0000-000000000001', 'USD', '2026-03-31') -> 1 ->> 'source'), 'market', 'source is kept');
select is(jsonb_array_length(public.get_exchange_rates('a5800000-0000-0000-0000-000000000001', 'USD', '2026-02-01')), 0, 'no rate before the first one');
select is((select count(*) from audit_logs where entity = 'exchange_rate' and org_id = 'a5800000-0000-0000-0000-000000000001'), 3::bigint, 'every rate change is audited');
select throws_ok($$select public.set_exchange_rate('a5800000-0000-0000-0000-000000000001', 'USD', 'SYP', '-5', null, 'manual')$$, '22023', null, 'negative rate refused');
select throws_ok($$select public.set_exchange_rate('a5800000-0000-0000-0000-000000000001', 'USD', 'SYP', '0', null, 'manual')$$, '22023', null, 'zero rate refused');
select throws_ok($$select public.set_exchange_rate('a5800000-0000-0000-0000-000000000001', 'USD', 'USD', '1', null, 'manual')$$, '22023', null, 'same currency refused');
select throws_ok($$select public.set_exchange_rate('a5800000-0000-0000-0000-000000000001', 'USD', 'XXX', '1', null, 'manual')$$, '22023', null, 'unknown currency refused');
select throws_ok($$update public.exchange_rates set rate = 1$$, '42501', null, 'history cannot be edited through the API');
select throws_ok($$delete from public.exchange_rates$$, '42501', null, 'history cannot be deleted through the API');

select public.test_as('c5800000-0000-0000-0000-000000000002');
select throws_ok($$select public.set_exchange_rate('a5800000-0000-0000-0000-000000000001', 'USD', 'SYP', '1', null, 'manual')$$, '42501', null, 'a cashier cannot change rates');
select is((public.get_exchange_rates('a5800000-0000-0000-0000-000000000001', 'USD', '2026-03-31') -> 1 ->> 'rate'), '13250.5', 'a cashier reads the shared rate');

select public.test_as('c5800000-0000-0000-0000-000000000003');
select throws_ok($$select public.get_exchange_rates('a5800000-0000-0000-0000-000000000001', 'USD', null)$$, '42501', null, 'another organization cannot read rates');
select throws_ok($$select public.set_exchange_rate('a5800000-0000-0000-0000-000000000001', 'USD', 'SYP', '1', null, 'manual')$$, '42501', null, 'another organization cannot set rates');
select is((select count(*) from public.exchange_rates), 0::bigint, 'RLS hides other organizations'' rates');

select * from finish();
rollback;
