-- pgTAP: activity feed and latest build (0069).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
insert into auth.users(id, email) values ('e3200000-0000-0000-0000-000000000001', 'own-031@test.local'), ('e3200000-0000-0000-0000-000000000002', 'cash-031@test.local'), ('e3200000-0000-0000-0000-000000000003', 'out-031@test.local');
create function public.as_031(u uuid) returns void language plpgsql as $$ begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', u::text, true);
  set local role authenticated; end $$;
select public.as_031('e3200000-0000-0000-0000-000000000001');
select set_config('t.org', public.create_organization('Feed 031', 'USD')::text, true);
select set_config('t.br', (select id::text from public.branches where org_id = current_setting('t.org')::uuid limit 1), true);
select public.post_journal_entry_safe(current_setting('t.org')::uuid, current_setting('t.br')::uuid, current_date, 'opening cash', 'k031-open',
  jsonb_build_array(
    jsonb_build_object('account_id', (select id from public.accounts where org_id = current_setting('t.org')::uuid and code = '1000'), 'currency', 'USD', 'debit', '5000', 'credit', '0'),
    jsonb_build_object('account_id', (select id from public.accounts where org_id = current_setting('t.org')::uuid and code = '3000'), 'currency', 'USD', 'debit', '0', 'credit', '5000')));
select public.post_smart_expense(current_setting('t.org')::uuid, current_setting('t.br')::uuid, current_date, 'USD', '1200', 'إيجار المحل', 'k031-exp');
select is((public.get_activity_feed(current_setting('t.org')::uuid)->0->>'kind'), 'expense', 'the expense is in the feed');
select is((public.get_activity_feed(current_setting('t.org')::uuid)->0->>'amount_minor'), '1200', 'with its amount');
select is(jsonb_array_length(public.get_activity_feed(current_setting('t.org')::uuid)), 1, 'opening cash is not shown as an operation');
select is(jsonb_array_length(public.get_activity_feed(current_setting('t.org')::uuid, now() - interval '1 day')), 0, 'paging by time works');
select public.add_member(current_setting('t.org')::uuid, 'e3200000-0000-0000-0000-000000000002', 'cashier');
select public.as_031('e3200000-0000-0000-0000-000000000002');
select is(jsonb_array_length(public.get_activity_feed(current_setting('t.org')::uuid)), 0, 'a cashier sees only own operations');
select public.as_031('e3200000-0000-0000-0000-000000000003');
select throws_ok($$select public.get_activity_feed(current_setting('t.org')::uuid)$$, '42501', null, 'another shop is refused');
reset role;
update public.platform_settings set latest_build = 77;
select public.as_031('e3200000-0000-0000-0000-000000000003');
select is(public.get_latest_build(), 77, 'a signed-in user reads the latest app build');
reset role;
select * from finish();
rollback;
