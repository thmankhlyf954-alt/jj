-- pgTAP: a dollar shop moves to the lira in one step (0086): what it holds is converted at the
-- owner's rate, the past is untouched, both ledgers balance, and the day is Syria's day.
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
grant execute on function public.test_as(uuid) to authenticated;

insert into auth.users(id, email) values
 ('c4700000-0000-0000-0000-000000000001', 'owner@t47.local'), ('c4700000-0000-0000-0000-000000000002', 'cashier@t47.local'),
 ('c4700000-0000-0000-0000-000000000003', 'other@t47.local');

select public.test_as('c4700000-0000-0000-0000-000000000001');
select set_config('t.org', public.create_organization('Dollar shop 047', 'USD')::text, true);
reset role;
insert into memberships(org_id, user_id, role) values (current_setting('t.org')::uuid, 'c4700000-0000-0000-0000-000000000002', 'cashier');
select set_config('t.br', (select id::text from branches where org_id = current_setting('t.org')::uuid), true);
select set_config('t.cb', (select id::text from cashboxes where org_id = current_setting('t.org')::uuid), true);
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, pack_size, category) values
 ('f4700000-0000-0000-0000-000000000001', current_setting('t.org')::uuid, 'A-1', 'Cable', 'USD', 1000, 700, 12, 'phones'),
 ('f4700000-0000-0000-0000-000000000002', current_setting('t.org')::uuid, 'A-2', 'Never moved', 'USD', 200, 100, null, null);
insert into contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash) values
 ('d4700000-0000-0000-0000-000000000001', current_setting('t.org')::uuid, 'Abu Ali', 'customer', 'USD', 'c4700000-0000-0000-0000-000000000001', 'k1', '\x00'),
 ('d4700000-0000-0000-0000-000000000002', current_setting('t.org')::uuid, 'New name', 'customer', 'USD', 'c4700000-0000-0000-0000-000000000001', 'k2', '\x00');

select public.test_as('c4700000-0000-0000-0000-000000000001');
-- 3 pieces for 20.01, then one sold for 10.00 in cash.
select lives_ok($$select public.record_opening_stock(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'f4700000-0000-0000-0000-000000000001', '3000', '667', public.shop_today(), 'op1')$$, 'opening stock in dollars');
select lives_ok($$select public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'sales', null, 'USD',
  jsonb_build_array(jsonb_build_object('product_id','f4700000-0000-0000-0000-000000000001','qty_milli','1000','unit_minor','1000')),
  '1000', current_setting('t.cb')::uuid, 'sale-47-1', public.shop_today())$$, 'a cash sale in dollars');
select lives_ok($$select public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'sales', 'd4700000-0000-0000-0000-000000000001', 'USD',
  jsonb_build_array(jsonb_build_object('product_id','f4700000-0000-0000-0000-000000000001','qty_milli','1000','unit_minor','1000')),
  '0', null, 'sale-47-2', public.shop_today())$$, 'a credit sale in dollars');
reset role;
create temp table before47 as select id, number, total_minor, currency, status from invoices where org_id = current_setting('t.org')::uuid;
create temp table lines47 as select l.* from journal_lines l where org_id = current_setting('t.org')::uuid;
grant select on before47, lines47 to authenticated;

select public.test_as('c4700000-0000-0000-0000-000000000002');
select throws_ok($$select public.switch_shop_to_lira(current_setting('t.org')::uuid, '153')$$, '42501', null, 'a cashier may not switch the shop');
select public.test_as('c4700000-0000-0000-0000-000000000003');
select throws_ok($$select public.switch_shop_to_lira(current_setting('t.org')::uuid, '153')$$, '42501', null, 'nor another shop''s owner');
select public.test_as('c4700000-0000-0000-0000-000000000001');
select throws_ok($$select public.switch_shop_to_lira(current_setting('t.org')::uuid, '0')$$, '22023', null, 'a zero rate is refused');
select lives_ok($$select public.post_contact_payment('d4700000-0000-0000-0000-000000000001', 'receivable', current_setting('t.br')::uuid, current_setting('t.cb')::uuid, 'USD', '400', public.shop_today(), 'pay-47')$$, 'the customer pays 4.00 of 10.00');
reset role;
-- A manager archived an item that still holds goods.
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor) values ('f4700000-0000-0000-0000-000000000003', current_setting('t.org')::uuid, 'A-3', 'Archived', 'USD', 500, 300);
select public.test_as('c4700000-0000-0000-0000-000000000001');
select public.record_opening_stock(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'f4700000-0000-0000-0000-000000000003', '2000', '300', public.shop_today(), 'op3');
update public.products set is_active = false where id = 'f4700000-0000-0000-0000-000000000003';
reset role;
insert into lines47 select l.* from journal_lines l where org_id = current_setting('t.org')::uuid and not exists (select 1 from lines47 x where x.id = l.id);
select public.test_as('c4700000-0000-0000-0000-000000000001');

select set_config('t.link', public.contact_debt_link(current_setting('t.org')::uuid, 'd4700000-0000-0000-0000-000000000001')->>'token', true);
create temp table res47 as select public.switch_shop_to_lira(current_setting('t.org')::uuid, '153') as r;
select is((select r->>'switched' from res47), 'true', 'the shop is switched');
select is((select default_currency from organizations where id = current_setting('t.org')::uuid), 'SYP', 'it now sells in lira');
select is((select currency_code from organization_currencies where org_id = current_setting('t.org')::uuid and is_default), 'SYP', 'one default currency');
select is((public.get_exchange_rates(current_setting('t.org')::uuid))->0->>'rate', '153', 'the confirmed rate is the shop''s rate');
select is(public.switch_shop_to_lira(current_setting('t.org')::uuid, '999')->>'switched', 'false', 'a second press changes nothing');
select is((public.get_exchange_rates(current_setting('t.org')::uuid))->0->>'rate', '153', 'not even the rate');

-- 14.00 in the box = 2,142.00; one piece at 6.67 and two at 3.00 = 1,938.51; 6.00 owed = 918.00.
create temp table boxes47 as select public.get_shop_boxes(current_setting('t.org')::uuid, 'SYP') as b;
select is((select b->>'cash_minor' from boxes47), '214200', 'the cash is the same money in lira');
select is((select b->>'stock_minor' from boxes47), '193851', 'the goods keep their cost');
select is((select b->>'receivable_minor' from boxes47), '91800', 'the customer owes the same debt in lira');
select is((select (p->'accounts'->0->>'currency') || '/' || (p->'accounts'->0->>'left') || '/' || jsonb_array_length(p->'accounts') from public.debt_page(current_setting('t.link')) p), 'SYP/91800/1', 'and the debt link the customer already holds says the same (0094)');
select is((select sum(t.amount_minor * t.direction)::bigint from contact_transactions t join contacts c on c.id = t.contact_id where c.org_id = current_setting('t.org')::uuid and c.name = 'Abu Ali' and c.is_active and t.currency = 'SYP'), 91800::bigint, 'on his own name');
select is((select coalesce(sum(t.amount_minor * t.direction), 0)::bigint from contact_transactions t where t.org_id = current_setting('t.org')::uuid and t.currency = 'USD'), 0::bigint, 'and nothing in dollars');
select is((select is_active::text || '/' || currency from products where org_id = current_setting('t.org')::uuid and sku = 'A-3'), 'false/SYP', 'an archived item''s goods are converted and it stays archived');
select is((select b->>'profit_minor' from boxes47), '0', 'the switch is no profit and no loss');
select is((select b->>'worth_minor' from boxes47), '499851', 'the shop is worth its cash, goods and debts');
select is((select (b->'other_cash'->0->>'minor')::bigint from boxes47), 0::bigint, 'no dollar is left in any box');

select is((select count(*)::int from products where org_id = current_setting('t.org')::uuid and is_active and currency <> 'SYP'), 0, 'every item is in lira');
select is((select price_minor from products where org_id = current_setting('t.org')::uuid and sku = 'A-1'), 153000::bigint, '10.00 is 1,530.00');
select is((select list_price_minor from products where org_id = current_setting('t.org')::uuid and sku = 'A-1'), 1000::bigint, 'and it keeps following the rate');
select is((select pack_size || '/' || category from products where org_id = current_setting('t.org')::uuid and sku = 'A-1'), '12/phones', 'with its carton size and category');
select is((select price_minor from products where id = 'f4700000-0000-0000-0000-000000000002'), 30600::bigint, 'an item that never moved stays the same item');
select is((select sum(sm.qty_milli)::bigint from stock_movements sm join products p on p.id = sm.product_id where p.org_id = current_setting('t.org')::uuid and p.sku = 'A-1'), 1000::bigint, 'one piece is still on the shelf');
select is((select sum(qty_milli)::bigint from stock_movements where product_id = 'f4700000-0000-0000-0000-000000000001'), 0::bigint, 'and none under the old item');
select is((select count(*)::int from contacts where org_id = current_setting('t.org')::uuid and is_active and currency = 'SYP'), 2, 'every name is kept');

reset role;
select is((select count(*)::int from ((select * from before47) except (select id, number, total_minor, currency, status from invoices)) x), 0, 'no old invoice changed');
select is((select count(*)::int from ((select id, debit, credit, currency from lines47) except (select id, debit, credit, currency from journal_lines)) x), 0, 'no old ledger line changed');
select is((select count(*)::int from (select 1 from journal_lines where org_id = current_setting('t.org')::uuid group by entry_id, currency having sum(debit) <> sum(credit)) x), 0, 'every entry balances in each currency');

-- A sale in lira works right after.
select public.test_as('c4700000-0000-0000-0000-000000000001');
select lives_ok($$select public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'sales', null, 'SYP',
  jsonb_build_array(jsonb_build_object('product_id', (select id from public.products where org_id = current_setting('t.org')::uuid and sku = 'A-1'), 'qty_milli','1000','unit_minor','153000')),
  '153000', (select id from public.cashboxes where org_id = current_setting('t.org')::uuid and currency = 'SYP'), 'sale-47-3', public.shop_today())$$, 'the first sale in lira');
select is(public.get_shop_boxes(current_setting('t.org')::uuid, 'SYP')->>'profit_minor', '50949', 'its profit is exact: 1,530.00 − 1,020.51');
select is((select price_minor from public.products where org_id = current_setting('t.org')::uuid and sku = 'A-1'), 153000::bigint, 'price before the new rate');
select public.set_exchange_rate(current_setting('t.org')::uuid, 'USD', 'SYP', '160', public.shop_today(), 'manual');
select is((select price_minor from public.products where org_id = current_setting('t.org')::uuid and sku = 'A-1'), 160000::bigint, 'the lira price follows a new rate at once');

-- No dollar entry can be booked any more (an older app, or a sale still waiting on another phone).
select throws_ok($$select public.record_shop_trade(current_setting('t.org')::uuid, current_setting('t.br')::uuid, 'sales', null, 'USD',
  jsonb_build_array(jsonb_build_object('product_id', 'f4700000-0000-0000-0000-000000000002', 'qty_milli','1000','unit_minor','200')), '200', current_setting('t.cb')::uuid, 'late-usd', public.shop_today())$$, '22023', null, 'a late dollar sale is refused');
select throws_ok($$select public.post_smart_expense(current_setting('t.org')::uuid, current_setting('t.br')::uuid, public.shop_today(), 'USD', '500', 'rent', 'late-exp')$$, '22023', 'this shop works in lira only since it was switched', 'and a late dollar expense');
select is((public.get_shop_boxes(current_setting('t.org')::uuid, 'SYP')->'other_cash'->0->>'minor')::bigint, 0::bigint, 'the dollar box stays empty');

-- A cheap item is never rounded down to nothing.
create temp table cheap47 as select public.save_product(current_setting('t.org')::uuid, null, 'Cheap', 'C-1', null, 'unit', 'SYP', '2000', '1000', true, null) as id;
select public.set_price_follows_rate(current_setting('t.org')::uuid, (select id from cheap47), true);
select public.set_list_price_step(current_setting('t.org')::uuid, '5000');
select is((select price_minor from public.products where id = (select id from cheap47)), 2000::bigint, '20 pounds with "nearest 50" stays 20');
select is(public.derive_list_price(10, 153, 2, 2, 5000), 1530::bigint, 'also for an older dollar price');
select public.set_list_price_step(current_setting('t.org')::uuid, '1');
select throws_ok($$update public.products set follow_rate = null where id = (select id from cheap47)$$, '23514', null, 'a remembered price always has its rate');

-- Prices that follow the rate keep what the owner typed.
create temp table one47 as select public.save_product(current_setting('t.org')::uuid, null, 'Typed', 'T-1', null, 'unit', 'SYP', '100000', '50000', true, null) as id;
select lives_ok($$select public.set_price_follows_rate(current_setting('t.org')::uuid, (select id from one47), true)$$, 'an item follows the rate');
select is((select price_minor from public.products where id = (select id from one47)), 100000::bigint, 'the typed price does not move by itself');
select public.set_exchange_rate(current_setting('t.org')::uuid, 'USD', 'SYP', '153', public.shop_today(), 'manual');
select is((select price_minor from public.products where id = (select id from one47)), 95625::bigint, '1,000.00 × 153 ÷ 160');
select public.set_exchange_rate(current_setting('t.org')::uuid, 'USD', 'SYP', '160', public.shop_today(), 'manual');
select is((select price_minor from public.products where id = (select id from one47)), 100000::bigint, 'back at the old rate it is exactly the old price: no drift');
select public.save_product(current_setting('t.org')::uuid, (select id from one47), 'Typed', 'T-1', null, 'unit', 'SYP', '120000', '50000', true, null);
select public.set_exchange_rate(current_setting('t.org')::uuid, 'USD', 'SYP', '320', public.shop_today(), 'manual');
select is((select price_minor from public.products where id = (select id from one47)), 240000::bigint, 'a new typed price is the one that follows');
select public.set_product_list_price(current_setting('t.org')::uuid, (select id from one47), 'USD', '500');
select is((select price_minor || '/' || (follow_price_minor is null) from public.products where id = (select id from one47)), '160000/true', 'an older app''s dollar price still works');
select public.set_price_follows_rate(current_setting('t.org')::uuid, (select id from one47), false);
select public.set_exchange_rate(current_setting('t.org')::uuid, 'USD', 'SYP', '100', public.shop_today(), 'manual');
select is((select price_minor from public.products where id = (select id from one47)), 160000::bigint, 'turned off, the price stays');
create temp table all47 as select id, price_minor from public.products where org_id = current_setting('t.org')::uuid and is_active;
select lives_ok($$select public.follow_rate_for_all(current_setting('t.org')::uuid)$$, 'every item at once');
select is((select count(*)::int from all47 a join public.products p using (id) where p.price_minor <> a.price_minor or p.follow_price_minor is null), 0, 'all follow and no price moved');
select public.test_as('c4700000-0000-0000-0000-000000000002');
select throws_ok($$select public.set_price_follows_rate(current_setting('t.org')::uuid, (select id from one47), true)$$, '42501', null, 'a cashier may not');
select throws_ok($$select public.follow_rate_for_all(current_setting('t.org')::uuid)$$, '42501', null, 'nor for all');
reset role;
select is(public.shop_today(), (now() at time zone 'Asia/Damascus')::date, 'the shop''s day is Syria''s day');
select ok(not has_function_privilege('anon', 'public.switch_shop_to_lira(uuid, text)', 'execute'), 'anon cannot switch a shop');
select * from finish();
rollback;
