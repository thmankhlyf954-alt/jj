-- pgTAP (0088): a dollar loss followed by a cancelled payment, a return or a draft posted late, and many
-- losses. Each step checks how much profit in the debts / collected profit moved, worked out by hand.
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
 ('c6300000-0000-0000-0000-000000000001', 'owner@t63.local'),
 ('c6300000-0000-0000-0000-000000000002', 'cashier@t63.local'),
 ('c6300000-0000-0000-0000-000000000003', 'owner-b@t63.local');
insert into organizations(id, name, base_currency) values
 ('a6300000-0000-0000-0000-000000000001', 'Lira shop', 'SYP'), ('b6300000-0000-0000-0000-000000000001', 'Other', 'SYP');
insert into organization_currencies(org_id, currency_code, enabled) values
 ('a6300000-0000-0000-0000-000000000001', 'SYP', true), ('a6300000-0000-0000-0000-000000000001', 'USD', true) on conflict do nothing;
insert into memberships(org_id, user_id, role) values
 ('a6300000-0000-0000-0000-000000000001', 'c6300000-0000-0000-0000-000000000001', 'owner'),
 ('a6300000-0000-0000-0000-000000000001', 'c6300000-0000-0000-0000-000000000002', 'cashier'),
 ('b6300000-0000-0000-0000-000000000001', 'c6300000-0000-0000-0000-000000000003', 'owner');
insert into subscriptions(org_id, plan_code) values ('a6300000-0000-0000-0000-000000000001', 'free'), ('b6300000-0000-0000-0000-000000000001', 'free');
insert into branches(id, org_id, name) values ('e6300000-0000-0000-0000-000000000001', 'a6300000-0000-0000-0000-000000000001', 'Main');
insert into accounts(id, org_id, code, name, type) values
 ('d6300000-0000-0000-0000-000000000001','a6300000-0000-0000-0000-000000000001','1200','AR','asset'),
 ('d6300000-0000-0000-0000-000000000002','a6300000-0000-0000-0000-000000000001','4000','Sales','revenue'),
 ('d6300000-0000-0000-0000-000000000003','a6300000-0000-0000-0000-000000000001','2100','Tax','liability'),
 ('d6300000-0000-0000-0000-000000000004','a6300000-0000-0000-0000-000000000001','1300','Inventory','asset'),
 ('d6300000-0000-0000-0000-000000000005','a6300000-0000-0000-0000-000000000001','5000','COGS','expense'),
 ('d6300000-0000-0000-0000-000000000006','a6300000-0000-0000-0000-000000000001','2000','AP','liability'),
 ('d6300000-0000-0000-0000-000000000007','a6300000-0000-0000-0000-000000000001','1000','Cash','asset'),
 ('d6300000-0000-0000-0000-000000000008','a6300000-0000-0000-0000-000000000001','1400','Input tax','asset');
insert into cashboxes(id, org_id, branch_id, name, currency, account_id) values
 ('f6310000-0000-0000-0000-000000000001','a6300000-0000-0000-0000-000000000001','e6300000-0000-0000-0000-000000000001','Main','SYP','d6300000-0000-0000-0000-000000000007');
insert into org_settings(org_id, receivable_account_id, sales_account_id, tax_account_id, inventory_account_id, cogs_account_id, payable_account_id, input_tax_account_id) values
 ('a6300000-0000-0000-0000-000000000001','d6300000-0000-0000-0000-000000000001','d6300000-0000-0000-0000-000000000002','d6300000-0000-0000-0000-000000000003',
  'd6300000-0000-0000-0000-000000000004','d6300000-0000-0000-0000-000000000005','d6300000-0000-0000-0000-000000000006','d6300000-0000-0000-0000-000000000008');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock) values
 ('f6300000-0000-0000-0000-000000000002','a6300000-0000-0000-0000-000000000001','D-2','Rice','SYP',100000,80000,0,true);
insert into contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash)
select ('96300000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid, 'a6300000-0000-0000-0000-000000000001', 'Customer ' || i, 'customer', 'SYP',
       'c6300000-0000-0000-0000-000000000001', 'fixture-' || i, '\x00' from generate_series(1, 10) i;

create temp table r(k text primary key, v jsonb);
grant all on r to authenticated;
create temp table seen(pending bigint, collected bigint);
insert into seen values (0, 0);
grant all on seen to authenticated;

-- Everything so far happened an hour earlier (a test is one transaction, so now() never moves).
create function pg_temp.earlier() returns void language plpgsql security definer as $$
begin
  alter table public.contact_transactions disable trigger user;
  update public.contact_transactions set created_at = created_at - interval '1 hour';
  alter table public.contact_transactions enable trigger user;
  alter table public.invoices disable trigger user;
  update public.invoices set created_at = created_at - interval '1 hour';
  alter table public.invoices enable trigger user;
end $$;
-- How much «profit in debts / collected» moved since the last call.
create function pg_temp.moved() returns text language plpgsql as $$
declare b jsonb := public.get_shop_boxes('a6300000-0000-0000-0000-000000000001', 'SYP'); o seen%rowtype;
begin
  select * into o from seen;
  update seen set pending = (b->>'pending_profit_minor')::bigint, collected = (b->>'collected_profit_minor')::bigint;
  return ((b->>'pending_profit_minor')::bigint - o.pending) || '/' || ((b->>'collected_profit_minor')::bigint - o.collected);
end $$;
create function pg_temp.rate(p text) returns void language sql as $$
  select public.set_exchange_rate('a6300000-0000-0000-0000-000000000001', 'USD', 'SYP', p, current_date, 'manual') $$;
create function pg_temp.c(i int) returns uuid language sql as $$ select ('96300000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid $$;
-- A credit sale of n kilos at 1,000 that cost 800 each.
create function pg_temp.sell(i int, n int, k text) returns uuid language sql as $$
  select (public.record_shop_trade('a6300000-0000-0000-0000-000000000001', 'e6300000-0000-0000-0000-000000000001', 'sales', pg_temp.c(i), 'SYP',
    jsonb_build_array(jsonb_build_object('product_id', 'f6300000-0000-0000-0000-000000000002', 'qty_milli', (n * 1000)::text, 'unit_minor', '100000')),
    '0', null, k, current_date)->>'invoice_id')::uuid $$;
create function pg_temp.link(i int) returns void language sql as $$
  select public.set_contact_debt_link('a6300000-0000-0000-0000-000000000001', pg_temp.c(i), 'USD', null) $$;
create function pg_temp.reval(i int, k text) returns text language sql as $$
  select public.revalue_linked_debt('a6300000-0000-0000-0000-000000000001', pg_temp.c(i), 'e6300000-0000-0000-0000-000000000001', k)->>'difference_minor' $$;
create function pg_temp.pay(i int, amount text, k text) returns uuid language sql as $$
  select public.post_contact_payment(pg_temp.c(i), 'receivable', 'e6300000-0000-0000-0000-000000000001', 'f6310000-0000-0000-0000-000000000001', 'SYP', amount, current_date, k) $$;
create function pg_temp.back(inv uuid, n int, refund text, k text) returns jsonb language sql as $$
  select public.record_sales_return('a6300000-0000-0000-0000-000000000001', inv,
    jsonb_build_array(jsonb_build_object('invoice_line_id', (select id from public.invoice_lines where invoice_id = inv), 'qty_milli', (n * 1000)::text)),
    refund, 'f6310000-0000-0000-0000-000000000001', k) $$;

select public.test_as('c6300000-0000-0000-0000-000000000001');
select pg_temp.rate('100');
select public.record_shop_trade('a6300000-0000-0000-0000-000000000001','e6300000-0000-0000-0000-000000000001','purchase',null,'SYP',
  '[{"product_id":"f6300000-0000-0000-0000-000000000002","qty_milli":"1000000","unit_minor":"80000"}]','80000000','f6310000-0000-0000-0000-000000000001','t89-buy-1',current_date);
select is(pg_temp.moved(), '0/0', 'nothing sold yet');

-- 1. A payment taken before the loss, cancelled after it: its 100,000 of profit goes back into the debt.
select pg_temp.link(1);
select pg_temp.sell(1, 10, 't89-sale-1');
select pg_temp.earlier();
insert into r select 'pay1', to_jsonb(pg_temp.pay(1, '500000', 't89-pay-1'));
select is(pg_temp.moved(), '100000/100000', 'half paid: half of the 200,000 profit is collected');
select pg_temp.earlier();
select pg_temp.rate('90');
select is(pg_temp.reval(1, 't89-reval-1'), '-50000', 'the dollar falls: 50,000 lost on the 500,000 left');
select is(pg_temp.moved(), '-50000/0', 'the loss is in the debt');
select pg_temp.earlier();
select public.cancel_contact_payment('a6300000-0000-0000-0000-000000000001', (select (v#>>'{}')::uuid from r where k='pay1'), 't89-cancel-1');
select is(pg_temp.moved(), '100000/-100000', 'the payment is cancelled: exactly the profit it brought goes back into the debt');
select pg_temp.earlier();
select pg_temp.pay(1, '950000', 't89-pay-2');
select is(pg_temp.moved(), '-150000/150000', 'all paid: 950,000 came in for goods that cost 800,000');

-- 2. A payment taken after the loss, cancelled.
select pg_temp.rate('100');
select pg_temp.link(2);
select pg_temp.sell(2, 10, 't89-sale-2');
select pg_temp.earlier();
select pg_temp.rate('90');
select pg_temp.reval(2, 't89-reval-2');
select is(pg_temp.moved(), '100000/0', 'a sale of 200,000 profit less a loss of 100,000');
select pg_temp.earlier();
insert into r select 'pay2', to_jsonb(pg_temp.pay(2, '450000', 't89-pay-3'));
select is(pg_temp.moved(), '-50000/50000', 'half paid');
select pg_temp.earlier();
select public.cancel_contact_payment('a6300000-0000-0000-0000-000000000001', (select (v#>>'{}')::uuid from r where k='pay2'), 't89-cancel-2');
select is(pg_temp.moved(), '50000/-50000', 'and taken back in full');

-- 3. A draft made before the loss and posted after it did not lose anything.
reset role;
insert into invoices(id, org_id, branch_id, kind, number, currency, issue_date, status, total_minor, paid_minor, created_by, contact_id) values
 ('b6300000-0000-0000-0000-000000000001','a6300000-0000-0000-0000-000000000001','e6300000-0000-0000-0000-000000000001','sales','DRAFT-89','SYP',current_date,'draft',0,0,'c6300000-0000-0000-0000-000000000001',pg_temp.c(2));
insert into invoice_lines(invoice_id, org_id, product_id, qty_milli, unit_minor, discount_bp, tax_bp) values
 ('b6300000-0000-0000-0000-000000000001','a6300000-0000-0000-0000-000000000001','f6300000-0000-0000-0000-000000000002',1000,100000,0,0);
select public.test_as('c6300000-0000-0000-0000-000000000001');
select pg_temp.earlier(); select pg_temp.earlier();
select pg_temp.rate('80');
select is(pg_temp.reval(2, 't89-reval-3'), '-100000', 'another fall while the draft waits');
select is(pg_temp.moved(), '-100000/0', 'it is lost in the debt');
select pg_temp.earlier();
select public.post_sales_invoice_pro('b6300000-0000-0000-0000-000000000001', '0', pg_temp.c(2), null, 't89-draft-1', null);
select is(pg_temp.moved(), '20000/0', 'the draft is posted: its own 20,000 profit, untouched by the earlier loss');

-- 4. Goods returned after the loss: the sale's profit goes, the loss stays.
select pg_temp.rate('100');
select pg_temp.link(3);
insert into r select 'sale3', to_jsonb(pg_temp.sell(3, 10, 't89-sale-3'));
select pg_temp.earlier();
select pg_temp.rate('90');
select pg_temp.reval(3, 't89-reval-4');
select is(pg_temp.moved(), '100000/0', 'a sale of 200,000 profit less a loss of 100,000');
select pg_temp.earlier();
select pg_temp.back((select (v#>>'{}')::uuid from r where k='sale3'), 5, '0', 't89-back-1');
select is(pg_temp.moved(), '-100000/0', 'half returned: its 100,000 of profit goes; nobody paid, so nothing is collected');
select pg_temp.earlier();
select pg_temp.pay(3, '400000', 't89-pay-4');
select is(pg_temp.moved(), '0/0', '400,000 paid for goods that cost 400,000: no profit');

-- 4b. Two unpaid sales, a loss on both, and all of the second one comes back at its full price: goods
-- and debt are even again, 800,000 owed for goods that cost 800,000, and nobody paid anything.
select pg_temp.rate('100');
select pg_temp.link(7);
select pg_temp.sell(7, 10, 't89-sale-7');
select pg_temp.earlier();
insert into r select 'sale8', to_jsonb(pg_temp.sell(7, 10, 't89-sale-8'));
select pg_temp.earlier();
select pg_temp.rate('90');
select is(pg_temp.reval(7, 't89-reval-7'), '-200000', '200,000 lost on 2,000,000');
select is(pg_temp.moved(), '200000/0', '400,000 profit less 200,000');
select pg_temp.earlier();
select pg_temp.back((select (v#>>'{}')::uuid from r where k='sale8'), 10, '0', 't89-back-2');
select is(pg_temp.moved(), '-200000/0', 'its 200,000 of profit goes; nothing is «collected»');

-- 4c. Cash given back for goods never paid for: the customer owes money without a profit in it.
select pg_temp.rate('100');
select pg_temp.link(8);
insert into r select 'sale9', to_jsonb(pg_temp.sell(8, 10, 't89-sale-9'));
select pg_temp.earlier();
select pg_temp.back((select (v#>>'{}')::uuid from r where k='sale9'), 10, '1000000', 't89-back-3');
select is(pg_temp.moved(), '0/0', 'sold and returned: no profit anywhere');
select pg_temp.earlier();
select pg_temp.rate('90');
select is(pg_temp.reval(8, 't89-reval-8'), '-100000', 'the 1,000,000 still owed loses 100,000');
select is(pg_temp.moved(), '-100000/0', 'a loss in the debt, not in what was collected');

-- 4d. The same, returned in two goes: the second return finds a sale with nothing left of its worth.
select pg_temp.rate('100');
select pg_temp.link(10);
select pg_temp.sell(10, 20, 't89-sale-10');
select pg_temp.earlier();
insert into r select 'sale11', to_jsonb(pg_temp.sell(10, 20, 't89-sale-11'));
select pg_temp.earlier();
select pg_temp.rate('90');
select is(pg_temp.reval(10, 't89-reval-9'), '-400000', '400,000 lost on 4,000,000');
select is(pg_temp.moved(), '400000/0', '800,000 profit less 400,000');
select pg_temp.earlier();
select pg_temp.back((select (v#>>'{}')::uuid from r where k='sale11'), 19, '0', 't89-back-4');
select is(pg_temp.moved(), '-380000/0', '19 of 20 come back');
select pg_temp.earlier();
select pg_temp.back((select (v#>>'{}')::uuid from r where k='sale11'), 1, '0', 't89-back-5');
select is(pg_temp.moved(), '-20000/0', 'and the last one: nobody paid, nothing collected');

-- 4e. A customer whose old loss is settled; a sale of two goods with different profits, half paid, one
-- good returned: what is owed is only the later sale, with its own profit.
reset role;
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock) values
 ('f6300000-0000-0000-0000-000000000003','a6300000-0000-0000-0000-000000000001','D-3','Oil','SYP',100000,30000,0,true);
insert into stock_movements(org_id, product_id, branch_id, qty_milli, unit_cost_minor, created_by) values
 ('a6300000-0000-0000-0000-000000000001','f6300000-0000-0000-0000-000000000003','e6300000-0000-0000-0000-000000000001',100000,30000,'c6300000-0000-0000-0000-000000000001');
select public.test_as('c6300000-0000-0000-0000-000000000001');
select pg_temp.rate('100');
select pg_temp.link(9);
select pg_temp.sell(9, 1, 't89-sale-12');
select pg_temp.earlier();
select pg_temp.rate('90');
select pg_temp.reval(9, 't89-reval-10');
select pg_temp.earlier();
select pg_temp.pay(9, '90000', 't89-pay-8');
select pg_temp.earlier();
select pg_temp.moved();
insert into r select 'mixed', public.record_shop_trade('a6300000-0000-0000-0000-000000000001', 'e6300000-0000-0000-0000-000000000001', 'sales', pg_temp.c(9), 'SYP',
  '[{"product_id":"f6300000-0000-0000-0000-000000000002","qty_milli":"5000","unit_minor":"100000"},{"product_id":"f6300000-0000-0000-0000-000000000003","qty_milli":"5000","unit_minor":"100000"}]', '0', null, 't89-sale-13', current_date);
select pg_temp.earlier();
select pg_temp.sell(9, 1, 't89-sale-14');
select pg_temp.earlier();
select pg_temp.pay(9, '500000', 't89-pay-9');
select pg_temp.earlier();
select public.record_sales_return('a6300000-0000-0000-0000-000000000001', (select (v->>'invoice_id')::uuid from r where k='mixed'),
  jsonb_build_array(jsonb_build_object('invoice_line_id', (select il.id from public.invoice_lines il where il.invoice_id = (select (v->>'invoice_id')::uuid from r where k='mixed') and il.product_id = 'f6300000-0000-0000-0000-000000000002'), 'qty_milli', '5000')),
  '0', 'f6310000-0000-0000-0000-000000000001', 't89-back-6');
select is(pg_temp.moved(), '20000/350000', '500,000 paid for oil that cost 150,000; 20,000 profit still owed');
select pg_temp.earlier();
select pg_temp.pay(9, '100000', 't89-pay-10');
select is(pg_temp.moved(), '-20000/20000', 'and paid');

-- 4f. Half paid, everything returned for cash, then the payment is cancelled: a debt without a profit.
select pg_temp.earlier();
insert into r select 'sale15', to_jsonb(pg_temp.sell(9, 10, 't89-sale-15'));
select pg_temp.earlier();
insert into r select 'pay11', to_jsonb(pg_temp.pay(9, '500000', 't89-pay-11'));
select pg_temp.earlier();
select pg_temp.back((select (v#>>'{}')::uuid from r where k='sale15'), 10, '1000000', 't89-back-7');
select pg_temp.earlier();
select public.cancel_contact_payment('a6300000-0000-0000-0000-000000000001', (select (v#>>'{}')::uuid from r where k='pay11'), 't89-cancel-3');
select is(pg_temp.moved(), '0/0', 'sold, returned and unpaid again: no profit anywhere');

-- 5. The loss and the payment of one linked receipt carry the same moment: the loss comes first.
select pg_temp.rate('100');
select pg_temp.link(4);
select pg_temp.sell(4, 10, 't89-sale-4');
select pg_temp.earlier();
select pg_temp.rate('90');
select public.receive_linked_payment('a6300000-0000-0000-0000-000000000001', pg_temp.c(4), 'e6300000-0000-0000-0000-000000000001', 'f6310000-0000-0000-0000-000000000001', '450000', current_date, 't89-linked-1');
select is(pg_temp.moved(), '50000/50000', 'half of what is left after the loss');

-- 6. The oldest debt is paid first, each with its own profit, also after a loss.
select pg_temp.rate('100');
select pg_temp.link(5);
insert into r select 'old', to_jsonb(public.record_shop_trade('a6300000-0000-0000-0000-000000000001', 'e6300000-0000-0000-0000-000000000001', 'sales', pg_temp.c(5), 'SYP',
  '[{"product_id":"f6300000-0000-0000-0000-000000000002","qty_milli":"10000","unit_minor":"80000"}]', '0', null, 't89-sale-5', current_date));
select pg_temp.earlier();
select pg_temp.sell(5, 2, 't89-sale-6');
select pg_temp.earlier();
select pg_temp.rate('50');
select is(pg_temp.reval(5, 't89-reval-5'), '-500000', 'half of 1,000,000 is lost');
select is(pg_temp.moved(), '-460000/0', '40,000 profit less 500,000');
select pg_temp.earlier();
select pg_temp.pay(5, '400000', 't89-pay-5');
select is(pg_temp.moved(), '400000/-400000', 'the old sale is settled: 400,000 for goods that cost 800,000');
select pg_temp.earlier();
select pg_temp.pay(5, '100000', 't89-pay-6');
select is(pg_temp.moved(), '60000/-60000', 'then the new one: 100,000 for goods that cost 160,000');

-- 7. Thousands of losses: still quick, still exact.
reset role;
insert into contact_transactions(org_id, contact_id, account_side, kind, currency, amount_minor, direction, source_type, idempotency_key, request_hash, created_by, created_at)
select 'a6300000-0000-0000-0000-000000000001', pg_temp.c(6), 'receivable', 'adjustment', 'SYP', case when d = 1 then 100 else 10 end, d, 'fx_revaluation',
       't89-many-' || i || ':' || d, '\x00', 'c6300000-0000-0000-0000-000000000001', now() - interval '1 day' + (i * 2 + (d = -1)::int) * interval '1 second'
from generate_series(1, 5000) i, unnest(array[1, -1]) d;
analyze contact_transactions;
select public.test_as('c6300000-0000-0000-0000-000000000001');
create temp table t0 as select clock_timestamp() as at;
select is(pg_temp.moved(), '450000/-450000', '5,000 gains of 100 and 5,000 losses of 10: 450,000 in the debt');
select cmp_ok((select extract(epoch from clock_timestamp() - at) from t0), '<', 1.5::numeric, 'in well under two seconds');

select throws_ok($q$select public.pending_profit_after_losses('a6300000-0000-0000-0000-000000000001', 'SYP')$q$, '42501', null, 'the inner calculation cannot be called directly');
reset role;
select is((select count(*)::int from (select entry_id from public.journal_lines group by entry_id, currency having sum(debit) <> sum(credit)) x), 0, 'every entry balances');
select * from finish();
rollback;
