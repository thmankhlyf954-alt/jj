-- pgTAP (0088): one customer payment is recorded once whichever of the two payment calls a retry
-- goes through, and a dollar-linked loss is profit lost in the debt, not a payment.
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
 ('c6200000-0000-0000-0000-000000000001', 'owner@t62.local'),
 ('c6200000-0000-0000-0000-000000000002', 'cashier@t62.local'),
 ('c6200000-0000-0000-0000-000000000003', 'owner-b@t62.local');
insert into organizations(id, name, base_currency) values
 ('a6200000-0000-0000-0000-000000000001', 'Lira shop', 'SYP'), ('b6200000-0000-0000-0000-000000000001', 'Other', 'SYP');
insert into organization_currencies(org_id, currency_code, enabled) values
 ('a6200000-0000-0000-0000-000000000001', 'SYP', true), ('a6200000-0000-0000-0000-000000000001', 'USD', true) on conflict do nothing;
insert into memberships(org_id, user_id, role) values
 ('a6200000-0000-0000-0000-000000000001', 'c6200000-0000-0000-0000-000000000001', 'owner'),
 ('a6200000-0000-0000-0000-000000000001', 'c6200000-0000-0000-0000-000000000002', 'cashier'),
 ('b6200000-0000-0000-0000-000000000001', 'c6200000-0000-0000-0000-000000000003', 'owner');
insert into subscriptions(org_id, plan_code) values ('a6200000-0000-0000-0000-000000000001', 'free'), ('b6200000-0000-0000-0000-000000000001', 'free');
insert into branches(id, org_id, name) values ('e6200000-0000-0000-0000-000000000001', 'a6200000-0000-0000-0000-000000000001', 'Main');
insert into accounts(id, org_id, code, name, type) values
 ('d6200000-0000-0000-0000-000000000001','a6200000-0000-0000-0000-000000000001','1200','AR','asset'),
 ('d6200000-0000-0000-0000-000000000002','a6200000-0000-0000-0000-000000000001','4000','Sales','revenue'),
 ('d6200000-0000-0000-0000-000000000003','a6200000-0000-0000-0000-000000000001','2100','Tax','liability'),
 ('d6200000-0000-0000-0000-000000000004','a6200000-0000-0000-0000-000000000001','1300','Inventory','asset'),
 ('d6200000-0000-0000-0000-000000000005','a6200000-0000-0000-0000-000000000001','5000','COGS','expense'),
 ('d6200000-0000-0000-0000-000000000006','a6200000-0000-0000-0000-000000000001','2000','AP','liability'),
 ('d6200000-0000-0000-0000-000000000007','a6200000-0000-0000-0000-000000000001','1000','Cash','asset'),
 ('d6200000-0000-0000-0000-000000000008','a6200000-0000-0000-0000-000000000001','1400','Input tax','asset');
insert into cashboxes(id, org_id, branch_id, name, currency, account_id) values
 ('f6210000-0000-0000-0000-000000000001','a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','Main','SYP','d6200000-0000-0000-0000-000000000007');
insert into org_settings(org_id, receivable_account_id, sales_account_id, tax_account_id, inventory_account_id, cogs_account_id, payable_account_id, input_tax_account_id) values
 ('a6200000-0000-0000-0000-000000000001','d6200000-0000-0000-0000-000000000001','d6200000-0000-0000-0000-000000000002','d6200000-0000-0000-0000-000000000003',
  'd6200000-0000-0000-0000-000000000004','d6200000-0000-0000-0000-000000000005','d6200000-0000-0000-0000-000000000006','d6200000-0000-0000-0000-000000000008');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock) values
 ('f6200000-0000-0000-0000-000000000001','a6200000-0000-0000-0000-000000000001','D-1','Phone case','SYP',650000,0,0,false);
insert into contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash) values
 ('96200000-0000-0000-0000-000000000001','a6200000-0000-0000-0000-000000000001','Rana','customer','SYP','c6200000-0000-0000-0000-000000000001','fixture-rana','\x00'),
 ('96200000-0000-0000-0000-000000000002','a6200000-0000-0000-0000-000000000001','Omar','customer','SYP','c6200000-0000-0000-0000-000000000001','fixture-omar','\x00');

create temp table r(k text primary key, v jsonb);
grant all on r to authenticated;


create function pg_temp.earlier() returns void language plpgsql security definer as $$
begin
  alter table public.contact_transactions disable trigger user;
  update public.contact_transactions set created_at = created_at - interval '1 hour';
  alter table public.contact_transactions enable trigger user;
  alter table public.invoices disable trigger user;
  update public.invoices set created_at = created_at - interval '1 hour';
  alter table public.invoices enable trigger user;
end $$;
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock) values
 ('f6200000-0000-0000-0000-000000000002','a6200000-0000-0000-0000-000000000001','D-2','Rice','SYP',100000,80000,0,true);

select public.test_as('c6200000-0000-0000-0000-000000000001');
select public.set_exchange_rate('a6200000-0000-0000-0000-000000000001','USD','SYP','100', current_date, 'manual');
select public.record_shop_trade('a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','purchase',null,'SYP',
  '[{"product_id":"f6200000-0000-0000-0000-000000000002","qty_milli":"100000","unit_minor":"80000"}]','8000000','f6210000-0000-0000-0000-000000000001','t88-buy-1',current_date);
select public.set_contact_debt_link('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000001','USD',null);
select public.record_shop_trade('a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','sales','96200000-0000-0000-0000-000000000001','SYP',
  '[{"product_id":"f6200000-0000-0000-0000-000000000002","qty_milli":"10000","unit_minor":"100000"}]','0',null,'t88-sale-1',current_date);
select is((select (b->>'pending_profit_minor')||'/'||(b->>'collected_profit_minor') from public.get_shop_boxes('a6200000-0000-0000-0000-000000000001','SYP') b), '200000/0', 'a credit sale of 10,000 that cost 8,000: 2,000 profit, all in the debt');

-- 1. The dollar falls 10%: 1,000 is lost in the debt. Nobody paid, so nothing is "collected".
select pg_temp.earlier();
select public.set_exchange_rate('a6200000-0000-0000-0000-000000000001','USD','SYP','90', current_date, 'manual');
select is(public.revalue_linked_debt('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','t88-reval-1')->>'difference_minor', '-100000', 'the loss is booked');
select is((select (b->>'pending_profit_minor')||'/'||(b->>'collected_profit_minor') from public.get_shop_boxes('a6200000-0000-0000-0000-000000000001','SYP') b), '100000/0', 'the loss comes off the profit in the debt; collected stays zero');

-- 2. Half is paid: half of what profit is left comes in.
select pg_temp.earlier();
select public.receive_linked_payment('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','f6210000-0000-0000-0000-000000000001','450000',current_date,'t88-half-1');
select is((select (b->>'pending_profit_minor')||'/'||(b->>'collected_profit_minor') from public.get_shop_boxes('a6200000-0000-0000-0000-000000000001','SYP') b), '50000/50000', 'half paid, half of the remaining profit collected');

-- 3. A second fall after a part payment touches only what is still owed.
select pg_temp.earlier();
select public.set_exchange_rate('a6200000-0000-0000-0000-000000000001','USD','SYP','80', current_date, 'manual');
select public.revalue_linked_debt('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','t88-reval-2');
select is((select (b->>'pending_profit_minor')||'/'||(b->>'collected_profit_minor') from public.get_shop_boxes('a6200000-0000-0000-0000-000000000001','SYP') b), '0/50000', 'a later loss leaves the profit already collected as it is');

-- 4. A deeper fall: the debt now carries a loss, still not a negative collection.
select pg_temp.earlier();
select public.set_exchange_rate('a6200000-0000-0000-0000-000000000001','USD','SYP','60', current_date, 'manual');
select public.revalue_linked_debt('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','t88-reval-3');
select is((select (b->>'pending_profit_minor')||'/'||(b->>'collected_profit_minor') from public.get_shop_boxes('a6200000-0000-0000-0000-000000000001','SYP') b), '-100000/50000', 'a loss larger than the profit shows as a loss in the debt');

-- 5. A gain after losses, then a new sale: only older debts carry the losses.
select pg_temp.earlier();
select public.set_exchange_rate('a6200000-0000-0000-0000-000000000001','USD','SYP','100', current_date, 'manual');
select public.revalue_linked_debt('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','t88-reval-4');
select is((select (b->>'pending_profit_minor')||'/'||(b->>'collected_profit_minor') from public.get_shop_boxes('a6200000-0000-0000-0000-000000000001','SYP') b), '100000/50000', 'a gain comes back as profit in the debt');

select pg_temp.earlier();
select public.record_shop_trade('a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','sales','96200000-0000-0000-0000-000000000001','SYP',
  '[{"product_id":"f6200000-0000-0000-0000-000000000002","qty_milli":"1000","unit_minor":"100000"}]','0',null,'t88-sale-2',current_date);
select is((select (b->>'pending_profit_minor')||'/'||(b->>'collected_profit_minor') from public.get_shop_boxes('a6200000-0000-0000-0000-000000000001','SYP') b), '120000/50000', 'the new sale adds its own profit only');

select is(public.get_shop_boxes('a6200000-0000-0000-0000-000000000001'), public.get_shop_boxes('a6200000-0000-0000-0000-000000000001','SYP'), 'the older one-argument call gives the same boxes');
select pg_temp.earlier();
select public.receive_linked_payment('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','f6210000-0000-0000-0000-000000000001',(public.get_linked_debt('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000001')->>'due_minor'),current_date,'t88-all-1');
select is((select (b->>'pending_profit_minor')||'/'||(b->>'collected_profit_minor') from public.get_shop_boxes('a6200000-0000-0000-0000-000000000001','SYP') b), '0/170000', 'all paid: everything is collected');

select is((select (cash_in - 880000)::text from (select sum(amount_minor)::bigint as cash_in from public.contact_transactions where contact_id='96200000-0000-0000-0000-000000000001' and kind='receipt') q), '170000',
  'and equals the money that came in less the cost of the goods');

-- 6. Omar: a plain payment whose reply was lost, then he is linked, then the retry goes linked.
select pg_temp.earlier();
select public.record_shop_trade('a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','sales','96200000-0000-0000-0000-000000000002','SYP',
  '[{"product_id":"f6200000-0000-0000-0000-000000000002","qty_milli":"10000","unit_minor":"100000"}]','0',null,'t88-sale-3',current_date);
insert into r select 'plain', to_jsonb(public.post_contact_payment('96200000-0000-0000-0000-000000000002','receivable','e6200000-0000-0000-0000-000000000001','f6210000-0000-0000-0000-000000000001','SYP','200000',current_date,'t88-retry-1'));
select public.set_contact_debt_link('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000002','USD',null);
insert into r select 'retry', public.receive_linked_payment('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000002','e6200000-0000-0000-0000-000000000001','f6210000-0000-0000-0000-000000000001','200000',current_date,'t88-retry-1');
select is((select v->>'replayed' from r where k='retry'), 'true', 'the retry is answered as a replay');
select is((select v->>'payment_id' from r where k='retry'), (select v#>>'{}' from r where k='plain'), 'with the first payment');
select is((select count(*)::int from public.contact_transactions where contact_id='96200000-0000-0000-0000-000000000002' and kind='receipt'), 1, 'one payment only');
select is(public.get_linked_debt('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000002')->>'due_minor', '800000', 'and he owes 8,000');
select throws_ok($q$select public.receive_linked_payment('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000002','e6200000-0000-0000-0000-000000000001','f6210000-0000-0000-0000-000000000001','200001',current_date,'t88-retry-1')$q$, '23505', null, 'same key, other amount: refused');

-- 7. The other way round: a linked payment, then unlinked, then the retry goes plain.
insert into r select 'linked', public.receive_linked_payment('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000002','e6200000-0000-0000-0000-000000000001','f6210000-0000-0000-0000-000000000001','300000',current_date,'t88-retry-2');
select public.set_contact_debt_link('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000002',null,'t88-unlink-1');
select is(public.post_contact_payment('96200000-0000-0000-0000-000000000002','receivable','e6200000-0000-0000-0000-000000000001','f6210000-0000-0000-0000-000000000001','SYP','300000',current_date,'t88-retry-2')::text,
  (select v->>'payment_id' from r where k='linked'), 'the plain retry returns the linked payment');
select is(public.receive_linked_payment('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000002','e6200000-0000-0000-0000-000000000001','f6210000-0000-0000-0000-000000000001','300000',current_date,'t88-retry-2')->>'replayed', 'true', 'a linked retry after unlinking is a replay, not an error');
select is((select count(*)::int from public.contact_transactions where contact_id='96200000-0000-0000-0000-000000000002' and kind='receipt'), 2, 'still two payments');
select throws_ok($q$select public.post_contact_payment('96200000-0000-0000-0000-000000000002','receivable','e6200000-0000-0000-0000-000000000001','f6210000-0000-0000-0000-000000000001','SYP','300001',current_date,'t88-retry-2')$q$, '23505', null, 'same key, other amount: refused');
select throws_ok($q$select public.receive_linked_payment('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000002','e6200000-0000-0000-0000-000000000001','f6210000-0000-0000-0000-000000000001','1000',current_date,'t88-fresh-1')$q$, '22023', null, 'a new linked payment for an unlinked customer is still refused');

-- 8. Roles and tenants.
select public.test_as('c6200000-0000-0000-0000-000000000003');
select throws_ok($q$select public.receive_linked_payment('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000002','e6200000-0000-0000-0000-000000000001','f6210000-0000-0000-0000-000000000001','200000',current_date,'t88-retry-1')$q$, '42501', null, 'another shop cannot replay it');
select throws_ok($q$select public.get_shop_boxes('a6200000-0000-0000-0000-000000000001')$q$, '42501', null, 'nor read the boxes');
reset role;
select is((select count(*)::int from (select entry_id from public.journal_lines group by entry_id, currency having sum(debit) <> sum(credit)) x), 0, 'every entry balances');
select * from finish();
rollback;
