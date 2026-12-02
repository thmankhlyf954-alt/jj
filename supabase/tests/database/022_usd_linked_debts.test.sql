-- pgTAP: dollar-linked customer debt — linked value at the day's rate, payment revalues first,
-- gains and losses booked, returns credited at the sale's rate, exact settlement to zero,
-- linking an existing balance, idempotency, roles and tenant scope.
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

select public.test_as('c6200000-0000-0000-0000-000000000001');
select public.set_exchange_rate('a6200000-0000-0000-0000-000000000001','USD','SYP','13000', current_date, 'manual');
select is((public.set_contact_debt_link('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000001','USD',null))->>'link_currency', 'USD', 'the owner links Rana to the dollar');

-- 1. Credit sale of 32,500 SYP at 13000 = $250.00.
insert into r select 'sale', public.record_shop_trade('a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','sales','96200000-0000-0000-0000-000000000001','SYP',
  '[{"product_id":"f6200000-0000-0000-0000-000000000001","qty_milli":"5000","unit_minor":"650000"}]','0',null,'link-test-sale-1',current_date);
select is((select public.get_linked_debt('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000001')->>'linked_minor'), '250', 'the debt is $250.00');

-- 2. The lira weakens to 15000: the customer now owes 37,500 SYP.
select public.set_exchange_rate('a6200000-0000-0000-0000-000000000001','USD','SYP','15000', current_date, 'manual');
insert into r select 'd1', public.get_linked_debt('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000001');
select is((select v->>'due_minor' || '/' || (v->>'book_minor') from r where k='d1'), '3750000/3250000', 'due today 37,500 while the books say 32,500');

-- 3. Cashier takes 15,000 SYP ($100): revaluation +5,000 first, then the payment.
select public.test_as('c6200000-0000-0000-0000-000000000002');
insert into r select 'p1', public.receive_linked_payment('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000001',
  'e6200000-0000-0000-0000-000000000001','f6210000-0000-0000-0000-000000000001','1500000',current_date,'link-test-pay-0001');
select is((select v->>'revaluation_minor' || '|' || (v->>'linked_left_minor') || '|' || (v->>'due_left_minor') from r where k='p1'),
  '500000|150|2250000', 'gain of 5,000 booked; $150 left = 22,500 SYP');
select is((public.receive_linked_payment('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000001',
  'e6200000-0000-0000-0000-000000000001','f6210000-0000-0000-0000-000000000001','1500000',current_date,'link-test-pay-0001'))->>'replayed', 'true', 'a retry is replayed');
select throws_ok($$select public.receive_linked_payment('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000001',
  'e6200000-0000-0000-0000-000000000001','f6210000-0000-0000-0000-000000000001','1400000',current_date,'link-test-pay-0001')$$, '23505', null, 'the same key with another amount is refused');

-- 4. The lira strengthens to 12000: revaluation is a loss of 4,500.
select public.test_as('c6200000-0000-0000-0000-000000000001');
select public.set_exchange_rate('a6200000-0000-0000-0000-000000000001','USD','SYP','12000', current_date, 'manual');
insert into r select 'rv', public.revalue_linked_debt('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000001',null,'link-test-reval-01');
select is((select v->>'difference_minor' from r where k='rv'), '-450000', 'loss of 4,500');
reset role;
select is((select sum(debit) - sum(credit) from journal_lines where account_id = (select fx_gain_loss_account_id from org_settings where org_id='a6200000-0000-0000-0000-000000000001')),
  -50000::numeric, 'net exchange gain 500 (5,000 gain - 4,500 loss)');
select is((select code || ':' || type from accounts where id = (select fx_gain_loss_account_id from org_settings where org_id='a6200000-0000-0000-0000-000000000001')),
  '4300:revenue', 'the exchange differences account is created once');

-- 5. Returning 2 cases credits $100 (the sale's rate), not today's lira value.
select public.test_as('c6200000-0000-0000-0000-000000000001');
insert into r select 'ret', public.record_sales_return('a6200000-0000-0000-0000-000000000001', (select (v->>'invoice_id')::uuid from r where k='sale'),
  jsonb_build_array(jsonb_build_object('invoice_line_id', (select id from invoice_lines where invoice_id = (select (v->>'invoice_id')::uuid from r where k='sale')), 'qty_milli', '2000')),
  '0', null, 'link-test-return-1', current_date, null);
insert into r select 'd2', public.get_linked_debt('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000001');
select is((select v->>'linked_minor' || '|' || (v->>'due_minor') from r where k='d2'), '50|600000', '$50 left = 6,000 SYP at 12000');

-- 6. Paying exactly what is due settles everything to zero.
select public.test_as('c6200000-0000-0000-0000-000000000002');
insert into r select 'p2', public.receive_linked_payment('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000001',
  'e6200000-0000-0000-0000-000000000001','f6210000-0000-0000-0000-000000000001','600000',current_date,'link-test-pay-0002');
select is((select v->>'linked_left_minor' || '|' || (v->>'due_left_minor') from r where k='p2'), '0|0', 'fully settled in dollars and lira');
reset role;
select is((select sum(amount_minor * direction) from contact_transactions where contact_id='96200000-0000-0000-0000-000000000001'), 0::numeric, 'the subledger is zero');
select is((select coalesce(sum(debit - credit), 0) from journal_lines where account_id='d6200000-0000-0000-0000-000000000001'), 0::numeric, 'receivables in the ledger are zero');
select is((select count(*) from (select 1 from journal_lines where org_id='a6200000-0000-0000-0000-000000000001' group by entry_id, currency having sum(debit) <> sum(credit)) x), 0::bigint, 'every entry is balanced');
select is((select sum(t.amount_minor) - coalesce(sum((select sum(a.amount_minor) from contact_allocations a where a.open_transaction_id = t.id)), 0)
           from contact_transactions t where t.contact_id='96200000-0000-0000-0000-000000000001' and t.direction = 1), 0::numeric, 'every open item is allocated');

-- 7. Linking a customer who already owes converts the balance at today's rate.
select public.test_as('c6200000-0000-0000-0000-000000000001');
select public.record_shop_trade('a6200000-0000-0000-0000-000000000001','e6200000-0000-0000-0000-000000000001','sales','96200000-0000-0000-0000-000000000002','SYP',
  '[{"product_id":"f6200000-0000-0000-0000-000000000001","qty_milli":"2000","unit_minor":"650000"}]','0',null,'link-test-sale-2',current_date);
select public.set_contact_debt_link('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000002','USD',null);
select is((select public.get_linked_debt('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000002')->>'linked_minor'), '108', '13,000 SYP / 12000 = $108.33 (shown in cents)');
select is((select public.get_linked_debt('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000002')->>'due_minor'), '1300000', 'and still exactly 13,000 SYP today');
select is((select jsonb_array_length(public.list_linked_debts('a6200000-0000-0000-0000-000000000001'))), 2, 'both linked customers are listed');

-- 8. Unlinking revalues first.
select public.set_exchange_rate('a6200000-0000-0000-0000-000000000001','USD','SYP','13000', current_date, 'manual');
select is((public.set_contact_debt_link('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000002',null,'link-test-unlink-1'))->>'revaluation_minor',
  '108333', '$108.33 at 13000 is 14,083.33 SYP: +1,083.33 booked before unlinking');
reset role;
select is((select debt_link_currency from contacts where id='96200000-0000-0000-0000-000000000002'), null, 'Omar is unlinked');
select is((select sum(amount_minor * direction) from contact_transactions where contact_id='96200000-0000-0000-0000-000000000002'), 1408333::numeric, 'his lira balance stays at today''s value');

-- 9. Guards.
select public.test_as('c6200000-0000-0000-0000-000000000002');
select throws_ok($$select public.set_contact_debt_link('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000002','USD',null)$$,
  '42501', null, 'a cashier cannot link a debt');
select throws_ok($$select public.receive_linked_payment('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000002',
  'e6200000-0000-0000-0000-000000000001','f6210000-0000-0000-0000-000000000001','100',current_date,'link-test-pay-unlk')$$,
  '22023', null, 'an unlinked customer is paid through the normal payment');
select public.test_as('c6200000-0000-0000-0000-000000000003');
select throws_ok($$select public.get_linked_debt('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000001')$$, '42501', null, 'another organization cannot read the debt');
select throws_ok($$select public.revalue_linked_debt('a6200000-0000-0000-0000-000000000001','96200000-0000-0000-0000-000000000001',null,'link-test-forn-01')$$, '42501', null, 'nor revalue it');
select is((select count(*) from public.contact_fx_links), 0::bigint, 'RLS hides other organizations'' links');
reset role;
select throws_ok($$update public.contact_fx_links set link_amount = 0$$, '55000', null, 'links are append-only');

select * from finish();
rollback;
