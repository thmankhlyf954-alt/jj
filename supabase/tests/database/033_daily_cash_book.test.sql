-- pgTAP: the day's dollar rate saved with every operation, and the daily cash book (0071).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
insert into auth.users(id, email) values
  ('e3310000-0000-0000-0000-000000000001', 'own-033@test.local'),
  ('e3310000-0000-0000-0000-000000000002', 'viewer-033@test.local'),
  ('e3310000-0000-0000-0000-000000000003', 'other-033@test.local');
create function public.as_033(u uuid) returns void language plpgsql as $$ begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', u::text, true);
  set local role authenticated; end $$;

create function public.cash_033() returns uuid language sql as $$
  select id from public.accounts where org_id = current_setting('t.org')::uuid and code = '1000' $$;
create function public.post_033(p_key text, p_cash bigint, p_date date) returns uuid language sql as $$
  select public.post_journal_entry_safe(current_setting('t.org')::uuid, current_setting('t.br')::uuid, p_date, 'test ' || p_key, p_key,
    case when p_cash > 0 then jsonb_build_array(
      jsonb_build_object('account_id', public.cash_033(), 'currency', 'SYP', 'debit', p_cash::text, 'credit', '0'),
      jsonb_build_object('account_id', (select id from public.accounts where org_id = current_setting('t.org')::uuid and code = '3000'), 'currency', 'SYP', 'debit', '0', 'credit', p_cash::text))
    else jsonb_build_array(
      jsonb_build_object('account_id', public.cash_033(), 'currency', 'SYP', 'debit', '0', 'credit', (-p_cash)::text),
      jsonb_build_object('account_id', (select id from public.accounts where org_id = current_setting('t.org')::uuid and code = '3000'), 'currency', 'SYP', 'debit', (-p_cash)::text, 'credit', '0')) end) $$;

select public.as_033('e3310000-0000-0000-0000-000000000003');
select set_config('t.other', public.create_organization('Other 033', 'SYP')::text, true);
select public.as_033('e3310000-0000-0000-0000-000000000001');
select set_config('t.org', public.create_organization('Cash 033', 'SYP')::text, true);
select set_config('t.br', (select id::text from public.branches where org_id = current_setting('t.org')::uuid limit 1), true);
reset role;
insert into public.memberships(org_id, user_id, role) values (current_setting('t.org')::uuid, 'e3310000-0000-0000-0000-000000000002', 'viewer');
select public.as_033('e3310000-0000-0000-0000-000000000001');

-- No rate yet: the entry keeps no rate, the cash book shows no dollar value.
select set_config('t.e0', public.post_033('k033-none', 100000, public.shop_today() - 2)::text, true);
select is((select fx_rate from public.journal_entries where id = current_setting('t.e0')::uuid), null, 'no rate set: no rate saved');

-- Rates: 12000 two days ago... set yesterday 13000, then 14000 today, then 15000 later today.
select public.set_exchange_rate(current_setting('t.org')::uuid, 'USD', 'SYP', '13000', public.shop_today() - 1, 'manual');
select set_config('t.e1', public.post_033('k033-y', 2600000, public.shop_today() - 1)::text, true);
select is((select fx_rate from public.journal_entries where id = current_setting('t.e1')::uuid), 13000::numeric, 'yesterday''s entry keeps yesterday''s rate');
select is((select fx_quote from public.journal_entries where id = current_setting('t.e1')::uuid), 'SYP', 'the rate is per shop currency');
select public.set_exchange_rate(current_setting('t.org')::uuid, 'USD', 'SYP', '14000', public.shop_today(), 'manual');
select set_config('t.e2', public.post_033('k033-t1', 1400000, public.shop_today())::text, true);
select public.set_exchange_rate(current_setting('t.org')::uuid, 'USD', 'SYP', '15000', public.shop_today(), 'manual');
select set_config('t.e3', public.post_033('k033-t2', -300000, public.shop_today())::text, true);
select is((select fx_rate from public.journal_entries where id = current_setting('t.e2')::uuid), 14000::numeric, 'a morning sale keeps the morning rate');
select is((select fx_rate from public.journal_entries where id = current_setting('t.e3')::uuid), 15000::numeric, 'a later operation keeps the newer rate');
select throws_ok($$update public.journal_entries set fx_rate = 1 where id = current_setting('t.e2')::uuid$$, null, null, 'the saved rate cannot be edited');

-- Cash book.
select set_config('t.book', public.get_cash_book(current_setting('t.org')::uuid, 'SYP')::text, true);
select is(current_setting('t.book')::jsonb->>'rate', '15000', 'today''s rate is the latest one');
select is(current_setting('t.book')::jsonb->>'rate_date', public.shop_today()::text, 'and it was set today');
select is(current_setting('t.book')::jsonb->'days'->0->>'day', public.shop_today()::text, 'today first');
select is(current_setting('t.book')::jsonb->'days'->0->>'in_minor', '1400000', 'today: cash in');
select is(current_setting('t.book')::jsonb->'days'->0->>'out_minor', '300000', 'today: cash out');
select is(current_setting('t.book')::jsonb->'days'->0->>'in_usd_minor', '100', 'in: 14000 SYP at 14000 = $1.00');
select is(current_setting('t.book')::jsonb->'days'->0->>'out_usd_minor', '20', 'out: 3000 SYP at 15000 = $0.20');
select is(current_setting('t.book')::jsonb->'days'->0->>'operations', '2', 'two operations today');
select is(current_setting('t.book')::jsonb->'days'->0->>'closing_minor', '3800000', 'general box at end of today');
select is(current_setting('t.book')::jsonb->'days'->0->>'closing_usd_minor', '253', 'general box in dollars at today''s rate (38000/15000 = 2.53)');
select is(current_setting('t.book')::jsonb->'days'->1->>'closing_minor', '2700000', 'general box at end of yesterday');
select is(current_setting('t.book')::jsonb->'days'->1->>'rate', '13000', 'yesterday keeps its own rate');
select is(current_setting('t.book')::jsonb->'days'->1->>'in_usd_minor', '200', 'yesterday: 26000 at 13000 = $2.00');
select is(current_setting('t.book')::jsonb->'days'->2->>'in_usd_minor', null, 'a day with no rate shows no dollar value');
select is(current_setting('t.book')::jsonb->'days'->2->>'closing_minor', '100000', 'the first day');
select is(jsonb_array_length(public.get_cash_book(current_setting('t.org')::uuid, 'SYP', public.shop_today(), 30)->'days'), 2, 'paging: days before today');
select is((select sum(debit) - sum(credit) from public.journal_lines where org_id = current_setting('t.org')::uuid), 0::numeric, 'books balanced');
select is(public.get_cash_book(current_setting('t.org')::uuid, 'SYP', null, 30, public.shop_today() + 1)->>'today', (public.shop_today() + 1)::text, 'a device a few hours ahead of UTC gets its own date');
select is(public.get_cash_book(current_setting('t.org')::uuid, 'SYP', null, 30, public.shop_today() + 5)->>'today', public.shop_today()::text, 'a far-off device date is ignored');

-- A transfer between two cash boxes is not a movement of the box.
reset role;
insert into public.accounts(org_id, code, name, type) values (current_setting('t.org')::uuid, '1010', 'Second box', 'asset');
insert into public.cashboxes(org_id, branch_id, name, currency, account_id)
  values (current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'Second', 'SYP',
          (select id from public.accounts where org_id = current_setting('t.org')::uuid and code = '1010'));
select public.as_033('e3310000-0000-0000-0000-000000000001');
select public.post_journal_entry_safe(current_setting('t.org')::uuid, current_setting('t.br')::uuid, public.shop_today(), 'move', 'k033-move',
  jsonb_build_array(
    jsonb_build_object('account_id', (select id from public.accounts where org_id = current_setting('t.org')::uuid and code = '1010'), 'currency', 'SYP', 'debit', '50000', 'credit', '0'),
    jsonb_build_object('account_id', public.cash_033(), 'currency', 'SYP', 'debit', '0', 'credit', '50000')));
select is(public.get_cash_book(current_setting('t.org')::uuid, 'SYP')->'days'->0->>'operations', '2', 'a move between boxes is not counted');

-- Roles and isolation.
select public.as_033('e3310000-0000-0000-0000-000000000002');
select throws_ok($$select public.get_cash_book(current_setting('t.org')::uuid, 'SYP')$$, '42501', null, 'a viewer cannot read the cash book');
select public.as_033('e3310000-0000-0000-0000-000000000003');
select throws_ok($$select public.get_cash_book(current_setting('t.org')::uuid, 'SYP')$$, '42501', null, 'another shop cannot read it');
select is(public.get_cash_book(current_setting('t.other')::uuid, 'SYP')->'days'->0->>'closing_minor', '0', 'an empty shop has today at zero');
select throws_ok($$select public.get_cash_book(current_setting('t.other')::uuid, 'XXX')$$, '22023', null, 'an unknown currency is refused');
select is(public.get_cash_book(current_setting('t.other')::uuid, 'USD')->'days'->0->>'closing_usd_minor', null, 'a dollar book shows no second dollar figure');
reset role;
select is((select count(*)::int from public.journal_entries e join public.organizations o on o.id = e.org_id
           where o.base_currency = 'USD' and e.fx_rate is not null), 0, 'dollar shops keep no rate');
select * from finish();
rollback;
