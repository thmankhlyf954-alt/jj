-- pgTAP (0094): the customer debt page shows one customer's own figures to whoever holds the link,
-- they always add up, and nothing else of the shop is in it.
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
 ('c9400000-0000-0000-0000-000000000001', 'owner@t94.local'),
 ('c9400000-0000-0000-0000-000000000002', 'cashier@t94.local'),
 ('c9400000-0000-0000-0000-000000000003', 'owner-b@t94.local');
insert into organizations(id, name, base_currency) values
 ('a9400000-0000-0000-0000-000000000001', 'Lira shop', 'SYP'), ('b9400000-0000-0000-0000-000000000001', 'Other', 'SYP');
insert into organization_currencies(org_id, currency_code, enabled) values
 ('a9400000-0000-0000-0000-000000000001', 'SYP', true), ('a9400000-0000-0000-0000-000000000001', 'USD', true) on conflict do nothing;
insert into memberships(org_id, user_id, role) values
 ('a9400000-0000-0000-0000-000000000001', 'c9400000-0000-0000-0000-000000000001', 'owner'),
 ('a9400000-0000-0000-0000-000000000001', 'c9400000-0000-0000-0000-000000000002', 'cashier'),
 ('b9400000-0000-0000-0000-000000000001', 'c9400000-0000-0000-0000-000000000003', 'owner');
insert into subscriptions(org_id, plan_code) values ('a9400000-0000-0000-0000-000000000001', 'free'), ('b9400000-0000-0000-0000-000000000001', 'free');
insert into branches(id, org_id, name) values ('e9400000-0000-0000-0000-000000000001', 'a9400000-0000-0000-0000-000000000001', 'Main');
insert into accounts(id, org_id, code, name, type) values
 ('d9400000-0000-0000-0000-000000000001','a9400000-0000-0000-0000-000000000001','1200','AR','asset'),
 ('d9400000-0000-0000-0000-000000000002','a9400000-0000-0000-0000-000000000001','4000','Sales','revenue'),
 ('d9400000-0000-0000-0000-000000000003','a9400000-0000-0000-0000-000000000001','2100','Tax','liability'),
 ('d9400000-0000-0000-0000-000000000004','a9400000-0000-0000-0000-000000000001','1300','Inventory','asset'),
 ('d9400000-0000-0000-0000-000000000005','a9400000-0000-0000-0000-000000000001','5000','COGS','expense'),
 ('d9400000-0000-0000-0000-000000000006','a9400000-0000-0000-0000-000000000001','2000','AP','liability'),
 ('d9400000-0000-0000-0000-000000000007','a9400000-0000-0000-0000-000000000001','1000','Cash','asset'),
 ('d9400000-0000-0000-0000-000000000008','a9400000-0000-0000-0000-000000000001','1400','Input tax','asset');
insert into cashboxes(id, org_id, branch_id, name, currency, account_id) values
 ('f9410000-0000-0000-0000-000000000001','a9400000-0000-0000-0000-000000000001','e9400000-0000-0000-0000-000000000001','Main','SYP','d9400000-0000-0000-0000-000000000007');
insert into org_settings(org_id, receivable_account_id, sales_account_id, tax_account_id, inventory_account_id, cogs_account_id, payable_account_id, input_tax_account_id) values
 ('a9400000-0000-0000-0000-000000000001','d9400000-0000-0000-0000-000000000001','d9400000-0000-0000-0000-000000000002','d9400000-0000-0000-0000-000000000003',
  'd9400000-0000-0000-0000-000000000004','d9400000-0000-0000-0000-000000000005','d9400000-0000-0000-0000-000000000006','d9400000-0000-0000-0000-000000000008');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock) values
 ('f9400000-0000-0000-0000-000000000001','a9400000-0000-0000-0000-000000000001','D-1','Phone case','SYP',650000,0,0,false);
insert into contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash) values
 ('99400000-0000-0000-0000-000000000001','a9400000-0000-0000-0000-000000000001','Rana','customer','SYP','c9400000-0000-0000-0000-000000000001','fixture-rana','\x00'),
 ('99400000-0000-0000-0000-000000000002','a9400000-0000-0000-0000-000000000001','Omar','customer','SYP','c9400000-0000-0000-0000-000000000001','fixture-omar','\x00');

update products set price_minor = 100000, cost_minor = 77777 where id = 'f9400000-0000-0000-0000-000000000001';
update contacts set phone = '0999888777', notes = 'secret note' where id = '99400000-0000-0000-0000-000000000001';
insert into contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash) values
 ('99400000-0000-0000-0000-000000000003','a9400000-0000-0000-0000-000000000001','Supplier','supplier','SYP','c9400000-0000-0000-0000-000000000001','fixture-sup','\x00');
create temp table l(k text primary key, t text);
grant all on l to authenticated, anon;
create function pg_temp.as_anon() returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', '{"role":"anon"}', true); perform set_config('request.jwt.claim.sub', '', true);
  set local role anon;
end $$;
create temp view v as select public.debt_page((select t from l where k='rana')) as p;
grant select on v to authenticated, anon;

select public.test_as('c9400000-0000-0000-0000-000000000001');
select public.record_shop_trade('a9400000-0000-0000-0000-000000000001','e9400000-0000-0000-0000-000000000001','sales','99400000-0000-0000-0000-000000000001','SYP',
  '[{"product_id":"f9400000-0000-0000-0000-000000000001","qty_milli":"3000","unit_minor":"100000"}]','50000','f9410000-0000-0000-0000-000000000001','t94-sale-1',current_date);
select public.record_shop_trade('a9400000-0000-0000-0000-000000000001','e9400000-0000-0000-0000-000000000001','sales','99400000-0000-0000-0000-000000000002','SYP',
  '[{"product_id":"f9400000-0000-0000-0000-000000000001","qty_milli":"9000","unit_minor":"100000"}]','0',null,'t94-sale-omar',current_date);

-- Making the link.
insert into l select 'rana', public.contact_debt_link('a9400000-0000-0000-0000-000000000001','99400000-0000-0000-0000-000000000001')->>'token';
select matches((select t from l where k='rana'), '^[0-9a-f]{32}$', 'the link holds a random 128-bit token');
select is(public.contact_debt_link('a9400000-0000-0000-0000-000000000001','99400000-0000-0000-0000-000000000001')->>'token', (select t from l where k='rana'), 'opening it again gives the same link');
select throws_ok($$select public.contact_debt_link('a9400000-0000-0000-0000-000000000001','99400000-0000-0000-0000-000000000003')$$, 'P0002', null, 'no link for a supplier');
select throws_ok($$select public.contact_debt_link('a9400000-0000-0000-0000-000000000001','99400000-0000-0000-0000-000000000001','x')$$, '22023', null, 'unknown action refused');
select throws_ok($$select * from public.contact_debt_links$$, '42501', null, 'the tokens cannot be listed, even by the owner');

select public.test_as('c9400000-0000-0000-0000-000000000002');
select is(public.contact_debt_link('a9400000-0000-0000-0000-000000000001','99400000-0000-0000-0000-000000000001')->>'token', (select t from l where k='rana'), 'a cashier can send the link');
select throws_ok($$select public.contact_debt_link('a9400000-0000-0000-0000-000000000001','99400000-0000-0000-0000-000000000001','stop')$$, '42501', null, 'a cashier cannot stop it');
select public.test_as('c9400000-0000-0000-0000-000000000003');
select throws_ok($$select public.contact_debt_link('a9400000-0000-0000-0000-000000000001','99400000-0000-0000-0000-000000000001')$$, '42501', null, 'another shop cannot');

-- What the customer sees, with no account.
select pg_temp.as_anon();
select is(p->>'name' || '/' || (p->>'shop'), 'Rana/Lira shop', 'the customer and the shop by name') from v;
select is((p->'accounts'->0->>'total') || '/' || (p->'accounts'->0->>'paid') || '/' || (p->'accounts'->0->>'left'), '300000/50000/250000', 'debt, settled, left') from v;
select is(p->'invoices'->0->'items'->0->>'price', '100000', 'the price of one piece') from v;
select is(p->'invoices'->0->'items'->0->>'qty', '3000', 'and the quantity') from v;
select is(jsonb_array_length(p->'invoices'), 1, 'only this customer''s sales') from v;
select ok(p::text !~ '77777|0999888777|secret|Omar|cost|phone|[0-9a-f]{8}-[0-9a-f]{4}-', 'no cost, phone, note, other customer or internal id') from v;
select is(public.debt_page(repeat('0', 32)), null, 'a wrong link shows nothing');
select is(public.debt_page(''' or 1=1'), null, 'nor does a malformed one');
select is(public.debt_page(null), null, 'nor an empty one');
select throws_ok($$select public.contact_debt_link('a9400000-0000-0000-0000-000000000001','99400000-0000-0000-0000-000000000001')$$, '42501', null, 'a visitor cannot make links');
select throws_ok($$select 1 from public.contacts$$, '42501', null, 'nor read the tables');

-- A payment, its cancel, and a return: total = paid + left throughout.
select public.test_as('c9400000-0000-0000-0000-000000000001');
insert into l select 'pay', public.post_contact_payment('99400000-0000-0000-0000-000000000001','receivable','e9400000-0000-0000-0000-000000000001','f9410000-0000-0000-0000-000000000001','SYP','100000',current_date,'t94-pay-1')::text;
select is((p->'accounts'->0->>'total') || '/' || (p->'accounts'->0->>'paid') || '/' || (p->'accounts'->0->>'left'), '300000/150000/150000', 'a payment is settled') from v;
select public.cancel_contact_payment('a9400000-0000-0000-0000-000000000001', (select t from l where k='pay')::uuid, 't94-cancel-1', current_date);
select is((p->'accounts'->0->>'total') || '/' || (p->'accounts'->0->>'paid') || '/' || (p->'accounts'->0->>'left'), '300000/50000/250000', 'a cancelled payment counts no more') from v;
select is((select count(*) from v, jsonb_array_elements(p->'payments') e where (e->>'cancelled')::boolean), 1::bigint, 'and is shown as cancelled');
do $$
declare v_inv uuid; v_line bigint;
begin
  select i.id, il.id into v_inv, v_line from public.invoices i join public.invoice_lines il on il.invoice_id = i.id
    where i.contact_id = '99400000-0000-0000-0000-000000000001';
  perform public.record_sales_return('a9400000-0000-0000-0000-000000000001', v_inv, jsonb_build_array(jsonb_build_object('invoice_line_id', v_line, 'qty_milli', '1000')), '0', null, 't94-ret-1', current_date);
end $$;
select is((p->'accounts'->0->>'total') || '/' || (p->'accounts'->0->>'paid') || '/' || (p->'accounts'->0->>'left') || '/' || (p->'accounts'->0->>'returned'), '200000/50000/150000/100000', 'a returned piece leaves the debt') from v;
select is(p->'invoices'->0->'items'->0->>'returned', '1000', 'and shows on its item') from v;

-- Omar pays all, then returns one piece for cash: what he got back counts neither as debt nor as paid.
insert into l select 'omar', public.contact_debt_link('a9400000-0000-0000-0000-000000000001','99400000-0000-0000-0000-000000000002')->>'token';
select public.post_contact_payment('99400000-0000-0000-0000-000000000002','receivable','e9400000-0000-0000-0000-000000000001','f9410000-0000-0000-0000-000000000001','SYP','900000',current_date,'t94-pay-omar');
do $$
declare v_inv uuid; v_line bigint;
begin
  select i.id, il.id into v_inv, v_line from public.invoices i join public.invoice_lines il on il.invoice_id = i.id
    where i.contact_id = '99400000-0000-0000-0000-000000000002';
  perform public.record_sales_return('a9400000-0000-0000-0000-000000000001', v_inv, jsonb_build_array(jsonb_build_object('invoice_line_id', v_line, 'qty_milli', '1000')), '100000', 'f9410000-0000-0000-0000-000000000001', 't94-ret-omar', current_date);
end $$;
select is((a->>'total') || '/' || (a->>'paid') || '/' || (a->>'left') || '/' || (a->>'returned') || '/' || (a->>'refunded'), '800000/800000/0/100000/100000', 'a cash refund leaves both the debt and the settled amount')
from (select public.debt_page((select t from l where k='omar'))->'accounts'->0 as a) q;

-- A dollar-linked debt shows today's value.
select public.set_exchange_rate('a9400000-0000-0000-0000-000000000001','USD','SYP','100', current_date, 'manual');
select public.set_contact_debt_link('a9400000-0000-0000-0000-000000000001','99400000-0000-0000-0000-000000000001','USD',null);
select public.set_exchange_rate('a9400000-0000-0000-0000-000000000001','USD','SYP','200', current_date, 'manual');
select is((p->'accounts'->0->>'total') || '/' || (p->'accounts'->0->>'paid') || '/' || (p->'accounts'->0->>'left') || '/' || (p->'accounts'->0->>'by_rate'), '350000/50000/300000/true', 'at the new rate') from v;

-- Replacing and stopping.
insert into l select 'new', public.contact_debt_link('a9400000-0000-0000-0000-000000000001','99400000-0000-0000-0000-000000000001','renew')->>'token';
select is((select p from v), null, 'the replaced link no longer opens');
select isnt(public.debt_page((select t from l where k='new')), null, 'the new one does');
select is(public.contact_debt_link('a9400000-0000-0000-0000-000000000001','99400000-0000-0000-0000-000000000001','stop')->>'token', null, 'stopped');
select is(public.debt_page((select t from l where k='new')), null, 'a stopped link does not open');
select is(public.contact_debt_link('a9400000-0000-0000-0000-000000000001','99400000-0000-0000-0000-000000000001')->>'token', null, 'opening the sheet does not switch it on again');

-- A dollar shop moves to lira: the link already sent follows the debt to the customer's new record.
reset role;
insert into organizations(id, name, base_currency) values ('a9400000-0000-0000-0000-000000000009', 'Dollar shop', 'USD');
insert into organization_currencies(org_id, currency_code, enabled) values ('a9400000-0000-0000-0000-000000000009','USD',true),('a9400000-0000-0000-0000-000000000009','SYP',true) on conflict do nothing;
insert into contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash) values
 ('99400000-0000-0000-0000-000000000009','a9400000-0000-0000-0000-000000000009','Sami','customer','USD','c9400000-0000-0000-0000-000000000001','fixture-sami','\x00');
insert into contact_debt_links(contact_id, org_id, token, created_by) values ('99400000-0000-0000-0000-000000000009','a9400000-0000-0000-0000-000000000009', repeat('a', 32),'c9400000-0000-0000-0000-000000000001');
insert into contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash) values
 ('99400000-0000-0000-0000-000000000010','a9400000-0000-0000-0000-000000000009','Sami','customer','SYP','c9400000-0000-0000-0000-000000000001','lira:a9400000-0000-0000-0000-000000000009:name:99400000-0000-0000-0000-000000000009','\x00');
select is((select contact_id from contact_debt_links where token = repeat('a', 32)), '99400000-0000-0000-0000-000000000010'::uuid, 'the link follows the customer into lira');

select * from finish();
rollback;
