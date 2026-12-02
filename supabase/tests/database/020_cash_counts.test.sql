-- pgTAP: closing the till — expected from the ledger, shortage/overage posted, shift summary
-- reconciles, idempotency, roles and tenant scope.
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
 ('c6000000-0000-0000-0000-000000000001', 'owner@t60.local'),
 ('c6000000-0000-0000-0000-000000000002', 'cashier@t60.local'),
 ('c6000000-0000-0000-0000-000000000003', 'viewer@t60.local'),
 ('c6000000-0000-0000-0000-000000000004', 'owner-b@t60.local');
insert into organizations(id, name, base_currency) values
 ('a6000000-0000-0000-0000-000000000001', 'Till A', 'USD'), ('b6000000-0000-0000-0000-000000000001', 'Till B', 'USD');
insert into memberships(org_id, user_id, role) values
 ('a6000000-0000-0000-0000-000000000001', 'c6000000-0000-0000-0000-000000000001', 'owner'),
 ('a6000000-0000-0000-0000-000000000001', 'c6000000-0000-0000-0000-000000000002', 'cashier'),
 ('a6000000-0000-0000-0000-000000000001', 'c6000000-0000-0000-0000-000000000003', 'viewer'),
 ('b6000000-0000-0000-0000-000000000001', 'c6000000-0000-0000-0000-000000000004', 'owner');
insert into subscriptions(org_id, plan_code) values ('a6000000-0000-0000-0000-000000000001', 'free'), ('b6000000-0000-0000-0000-000000000001', 'free');
insert into branches(id, org_id, name) values ('e6000000-0000-0000-0000-000000000001', 'a6000000-0000-0000-0000-000000000001', 'Main');
insert into accounts(id, org_id, code, name, type) values
 ('d6000000-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','1100','AR','asset'),
 ('d6000000-0000-0000-0000-000000000002','a6000000-0000-0000-0000-000000000001','4000','Sales','revenue'),
 ('d6000000-0000-0000-0000-000000000003','a6000000-0000-0000-0000-000000000001','2200','Output tax','liability'),
 ('d6000000-0000-0000-0000-000000000004','a6000000-0000-0000-0000-000000000001','1300','Inventory','asset'),
 ('d6000000-0000-0000-0000-000000000005','a6000000-0000-0000-0000-000000000001','5000','COGS','expense'),
 ('d6000000-0000-0000-0000-000000000006','a6000000-0000-0000-0000-000000000001','2100','AP','liability'),
 ('d6000000-0000-0000-0000-000000000007','a6000000-0000-0000-0000-000000000001','1000','Cash','asset'),
 ('d6000000-0000-0000-0000-000000000008','a6000000-0000-0000-0000-000000000001','1410','Input tax','asset');
insert into cashboxes(id, org_id, branch_id, name, currency, account_id) values
 ('f6010000-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','e6000000-0000-0000-0000-000000000001','Main','USD','d6000000-0000-0000-0000-000000000007');
insert into org_settings(org_id, receivable_account_id, sales_account_id, tax_account_id, inventory_account_id, cogs_account_id, payable_account_id, input_tax_account_id) values
 ('a6000000-0000-0000-0000-000000000001','d6000000-0000-0000-0000-000000000001','d6000000-0000-0000-0000-000000000002','d6000000-0000-0000-0000-000000000003',
  'd6000000-0000-0000-0000-000000000004','d6000000-0000-0000-0000-000000000005','d6000000-0000-0000-0000-000000000006','d6000000-0000-0000-0000-000000000008');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp) values
 ('f6000000-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','T-1','Kettle','USD',1000,600,0);
insert into stock_movements(org_id, product_id, branch_id, qty_milli, unit_cost_minor, created_by) values
 ('a6000000-0000-0000-0000-000000000001','f6000000-0000-0000-0000-000000000001','e6000000-0000-0000-0000-000000000001',20000,600,'c6000000-0000-0000-0000-000000000001');

create temp table r(k text primary key, v jsonb);
grant all on r to authenticated;

-- Two cash sales: drawer should hold 3000.
select public.test_as('c6000000-0000-0000-0000-000000000002');
select public.record_shop_trade('a6000000-0000-0000-0000-000000000001','e6000000-0000-0000-0000-000000000001','sales',null,'USD',
  '[{"product_id":"f6000000-0000-0000-0000-000000000001","qty_milli":"1000","unit_minor":"1000"}]','1000','f6010000-0000-0000-0000-000000000001','till-test-sale-1','2026-05-01');
select public.record_shop_trade('a6000000-0000-0000-0000-000000000001','e6000000-0000-0000-0000-000000000001','sales',null,'USD',
  '[{"product_id":"f6000000-0000-0000-0000-000000000001","qty_milli":"2000","unit_minor":"1000"}]','2000','f6010000-0000-0000-0000-000000000001','till-test-sale-2','2026-05-01');

insert into r select 'shift1', public.get_cash_shift('a6000000-0000-0000-0000-000000000001','f6010000-0000-0000-0000-000000000001');
select is((select v->>'expected_minor' from r where k='shift1'), '3000', 'expected cash comes from the ledger');
select is((select v->'groups'->'sales'->>'in' from r where k='shift1'), '3000', 'the shift shows cash from sales');
select is((select (v->>'sales_count')::int from r where k='shift1'), 2, 'and the number of sales');

-- 1. Shortage of 200, recorded by the cashier.
insert into r select 'c1', public.record_cash_count('a6000000-0000-0000-0000-000000000001','f6010000-0000-0000-0000-000000000001','2800','till-test-count-01','fifty short');
select is((select v->>'difference_minor' from r where k='c1'), '-200', 'shortage = counted - expected');
reset role;
select is((select coalesce(sum(debit - credit), 0) from journal_lines where account_id='d6000000-0000-0000-0000-000000000007'), 2800::numeric, 'after the count the ledger equals the drawer');
select is((select a.code || ':' || a.type from org_settings s join accounts a on a.id = s.cash_over_short_account_id where s.org_id='a6000000-0000-0000-0000-000000000001'),
  '6100:expense', 'the over/short account is created once and remembered');
select is((select sum(debit) - sum(credit) from journal_lines where account_id=(select cash_over_short_account_id from org_settings where org_id='a6000000-0000-0000-0000-000000000001')),
  200::numeric, 'the shortage is an expense of 200');

-- 2. Replay and reuse.
select public.test_as('c6000000-0000-0000-0000-000000000002');
select is((public.record_cash_count('a6000000-0000-0000-0000-000000000001','f6010000-0000-0000-0000-000000000001','2800','till-test-count-01','fifty short'))->>'replayed', 'true', 'a retry is replayed');
select throws_ok($$select public.record_cash_count('a6000000-0000-0000-0000-000000000001','f6010000-0000-0000-0000-000000000001','2700','till-test-count-01','fifty short')$$,
  '23505', null, 'the same key with another amount is refused');
reset role;
select is((select count(*) from cash_counts where cashbox_id='f6010000-0000-0000-0000-000000000001'), 1::bigint, 'the retry created nothing');

-- 3. Next shift starts from the counted amount; an exact count posts nothing; overage posts a gain.
select public.test_as('c6000000-0000-0000-0000-000000000002');
select public.record_shop_trade('a6000000-0000-0000-0000-000000000001','e6000000-0000-0000-0000-000000000001','sales',null,'USD',
  '[{"product_id":"f6000000-0000-0000-0000-000000000001","qty_milli":"1000","unit_minor":"1000"}]','1000','f6010000-0000-0000-0000-000000000001','till-test-sale-3','2026-05-02');
insert into r select 'shift2', public.get_cash_shift('a6000000-0000-0000-0000-000000000001','f6010000-0000-0000-0000-000000000001');
select is((select v->>'opening_minor' || '/' || (v->>'expected_minor') from r where k='shift2'), '2800/3800', 'the new shift opens at the counted amount');
select is((select v->'groups'->'sales'->>'in' from r where k='shift2'), '1000', 'only this shift''s sales are listed');
select is((select v->'groups' ? 'other' from r where k='shift2'), false, 'nothing unexplained');
select is((select (v->>'sales_count')::int from r where k='shift2'), 1, 'and counts only this shift''s sales');
insert into r select 'c2', public.record_cash_count('a6000000-0000-0000-0000-000000000001','f6010000-0000-0000-0000-000000000001','3800','till-test-count-02',null);
select is((select (v->>'journal_entry_id') is null from r where k='c2'), true, 'an exact count posts no entry');
insert into r select 'c3', public.record_cash_count('a6000000-0000-0000-0000-000000000001','f6010000-0000-0000-0000-000000000001','3850','till-test-count-03',null);
reset role;
select is((select difference_minor from cash_counts where id=(select (v->>'count_id')::uuid from r where k='c3')), 50::bigint, 'an overage is recorded');
select is((select sum(debit) - sum(credit) from journal_lines where account_id=(select cash_over_short_account_id from org_settings where org_id='a6000000-0000-0000-0000-000000000001')),
  150::numeric, 'overage offsets the earlier shortage');
select is((select count(*) from (select 1 from journal_lines where org_id='a6000000-0000-0000-0000-000000000001' group by entry_id, currency having sum(debit) <> sum(credit)) x),
  0::bigint, 'every entry is balanced');

-- 4. Guards.
select public.test_as('c6000000-0000-0000-0000-000000000002');
select throws_ok($$select public.record_cash_count('a6000000-0000-0000-0000-000000000001','f6010000-0000-0000-0000-000000000001','-5','till-test-count-neg',null)$$,
  '22023', null, 'a negative count is refused');
select throws_ok($$select public.record_cash_count('a6000000-0000-0000-0000-000000000001','f6010000-0000-0000-0000-000000000001','1.5','till-test-count-dec',null)$$,
  '22023', null, 'a fractional minor amount is refused');
select public.test_as('c6000000-0000-0000-0000-000000000003');
select throws_ok($$select public.record_cash_count('a6000000-0000-0000-0000-000000000001','f6010000-0000-0000-0000-000000000001','100','till-test-count-view',null)$$,
  '42501', null, 'a viewer cannot close the till');
select lives_ok($$select public.get_cash_shift('a6000000-0000-0000-0000-000000000001','f6010000-0000-0000-0000-000000000001')$$, 'a viewer can read the shift');
select public.test_as('c6000000-0000-0000-0000-000000000004');
select throws_ok($$select public.record_cash_count('a6000000-0000-0000-0000-000000000001','f6010000-0000-0000-0000-000000000001','100','till-test-count-forn',null)$$,
  '42501', null, 'another organization cannot count this drawer');
select throws_ok($$select public.get_cash_shift('a6000000-0000-0000-0000-000000000001','f6010000-0000-0000-0000-000000000001')$$,
  '42501', null, 'nor read its shift');
select is((select count(*) from public.cash_counts), 0::bigint, 'RLS hides other organizations'' counts');
reset role;
select throws_ok($$update public.cash_counts set counted_minor = 0$$, '55000', null, 'counts are append-only');
select throws_ok($$select public.ensure_system_account('a6000000-0000-0000-0000-000000000001','1000','x','expense')$$, '22023', null, 'a code of another type is never reused');

select * from finish();
rollback;
