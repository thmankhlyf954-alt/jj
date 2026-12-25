-- pgTAP: dollar-listed items — shop price derived from the latest rate, rounding step, automatic
-- repricing on a new rate (not on a back-dated one), one-tap listing, roles and tenant scope.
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
 ('c6100000-0000-0000-0000-000000000001', 'owner@t61.local'),
 ('c6100000-0000-0000-0000-000000000002', 'cashier@t61.local'),
 ('c6100000-0000-0000-0000-000000000003', 'owner-b@t61.local');
insert into organizations(id, name, base_currency) values
 ('a6100000-0000-0000-0000-000000000001', 'Lira shop', 'SYP'), ('b6100000-0000-0000-0000-000000000001', 'Other', 'SYP');
insert into memberships(org_id, user_id, role) values
 ('a6100000-0000-0000-0000-000000000001', 'c6100000-0000-0000-0000-000000000001', 'owner'),
 ('a6100000-0000-0000-0000-000000000001', 'c6100000-0000-0000-0000-000000000002', 'cashier'),
 ('b6100000-0000-0000-0000-000000000001', 'c6100000-0000-0000-0000-000000000003', 'owner');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp) values
 ('f6100000-0000-0000-0000-000000000001','a6100000-0000-0000-0000-000000000001','L-1','Charger','SYP',2500000,0,0),
 ('f6100000-0000-0000-0000-000000000002','a6100000-0000-0000-0000-000000000001','L-2','Cable','SYP',1300000,0,0),
 ('f6100000-0000-0000-0000-000000000003','a6100000-0000-0000-0000-000000000001','L-3','Case','SYP',650000,0,0);
-- 0102 makes every priced item follow by itself; here the dollar lists of 0057 are set by hand.
update products set follow_off = true where org_id = 'a6100000-0000-0000-0000-000000000001';

select public.test_as('c6100000-0000-0000-0000-000000000001');
select throws_ok($$select public.set_product_list_price('a6100000-0000-0000-0000-000000000001','f6100000-0000-0000-0000-000000000001','USD','250')$$,
  '22023', null, 'a dollar price needs an exchange rate first');
select lives_ok($$select public.set_exchange_rate('a6100000-0000-0000-0000-000000000001','USD','SYP','13000', current_date, 'manual')$$, 'rate 13000');

-- 1. $2.50 at 13000 = 32,500.00 SYP.
select is((public.set_product_list_price('a6100000-0000-0000-0000-000000000001','f6100000-0000-0000-0000-000000000001','usd','250'))->>'price_minor',
  '3250000', 'the lira price is derived from the dollar price');
reset role;
select is((select list_currency || ':' || list_price_minor from products where id='f6100000-0000-0000-0000-000000000001'), 'USD:250', 'the dollar price is kept');
select is((select list_price_minor from v_products_safe where id='f6100000-0000-0000-0000-000000000001'), '250', 'and exposed as exact text');

-- 2. A new rate reprices at once; exact without a step.
select public.test_as('c6100000-0000-0000-0000-000000000001');
select public.set_exchange_rate('a6100000-0000-0000-0000-000000000001','USD','SYP','13250.5', current_date, 'manual');
reset role;
select is((select price_minor from products where id='f6100000-0000-0000-0000-000000000001'), 3312625::bigint, '250 × 13250.5 = 33,126.25');
select is((select price_minor from products where id='f6100000-0000-0000-0000-000000000002'), 1300000::bigint, 'lira-priced items are not touched');
select is((select count(*) from audit_logs where org_id='a6100000-0000-0000-0000-000000000001' and action='reprice'), 1::bigint, 'repricing is audited');

-- 3. Rounding step of 100 SYP (10000 minor), half away from zero.
select public.test_as('c6100000-0000-0000-0000-000000000001');
select is((public.set_list_price_step('a6100000-0000-0000-0000-000000000001','10000'))->>'repriced', '1', 'changing the step reprices');
reset role;
select is((select price_minor from products where id='f6100000-0000-0000-0000-000000000001'), 3310000::bigint, '33,126.25 rounds to 33,100');
select public.test_as('c6100000-0000-0000-0000-000000000001');
select public.set_exchange_rate('a6100000-0000-0000-0000-000000000001','USD','SYP','13260', current_date, 'manual');
reset role;
select is((select price_minor from products where id='f6100000-0000-0000-0000-000000000001'), 3320000::bigint, '250 × 13260 = 33,150 rounds half away from zero to 33,200');

-- 4. A back-dated rate does not override today's.
select public.test_as('c6100000-0000-0000-0000-000000000001');
select public.set_exchange_rate('a6100000-0000-0000-0000-000000000001','USD','SYP','9000', current_date - 30, 'manual');
reset role;
select is((select price_minor from products where id='f6100000-0000-0000-0000-000000000001'), 3320000::bigint, 'an old rate entered later changes nothing');

-- 5. One tap: list every remaining item in dollars at today's rate.
select public.test_as('c6100000-0000-0000-0000-000000000001');
select is((public.list_all_prices_in('a6100000-0000-0000-0000-000000000001','USD'))->>'listed', '3', 'all items are now listed in dollars');
reset role;
select is((select list_price_minor from products where id='f6100000-0000-0000-0000-000000000002'), 98::bigint, '13,000 SYP / 13260 = $0.98');
select is((select price_minor from products where id='f6100000-0000-0000-0000-000000000002'), 1300000::bigint, '$0.98 × 13260 = 12,994.80 → step 100 → 13,000');
select is((select list_price_minor from products where id='f6100000-0000-0000-0000-000000000003'), 49::bigint, '6,500 / 13260 = $0.49');

-- 6. Clearing a list price keeps the last derived price.
select public.test_as('c6100000-0000-0000-0000-000000000001');
select public.set_product_list_price('a6100000-0000-0000-0000-000000000001','f6100000-0000-0000-0000-000000000003',null,null);
select public.set_exchange_rate('a6100000-0000-0000-0000-000000000001','USD','SYP','20000', current_date, 'manual');
reset role;
select is((select price_minor from products where id='f6100000-0000-0000-0000-000000000003'), 650000::bigint, 'an unlisted item keeps its lira price');
select is((select price_minor from products where id='f6100000-0000-0000-0000-000000000002'), 1960000::bigint, '$0.98 × 20000 = 19,600');

-- 7. Guards.
select public.test_as('c6100000-0000-0000-0000-000000000001');
select throws_ok($$select public.set_product_list_price('a6100000-0000-0000-0000-000000000001','f6100000-0000-0000-0000-000000000001','SYP','250')$$,
  '22023', null, 'the list currency must differ from the item currency');
select throws_ok($$select public.set_product_list_price('a6100000-0000-0000-0000-000000000001','f6100000-0000-0000-0000-000000000001','USD','2.5')$$,
  '22023', null, 'list prices are whole minor units');
select throws_ok($$select public.set_list_price_step('a6100000-0000-0000-0000-000000000001','0')$$, '22023', null, 'the step is at least 1');
select public.test_as('c6100000-0000-0000-0000-000000000002');
select throws_ok($$select public.set_product_list_price('a6100000-0000-0000-0000-000000000001','f6100000-0000-0000-0000-000000000001','USD','300')$$,
  '42501', null, 'a cashier cannot change prices');
select is(public.get_list_price_step('a6100000-0000-0000-0000-000000000001'), '10000', 'a cashier can read the step');
select public.test_as('c6100000-0000-0000-0000-000000000003');
select throws_ok($$select public.set_product_list_price('a6100000-0000-0000-0000-000000000001','f6100000-0000-0000-0000-000000000001','USD','300')$$,
  '42501', null, 'another organization cannot change prices');
select throws_ok($$select public.list_all_prices_in('a6100000-0000-0000-0000-000000000001','USD')$$, '42501', null, 'nor list them');
select is(public.get_list_price_step('a6100000-0000-0000-0000-000000000001'), null, 'nor read the step');
reset role;
select throws_ok($$update public.products set list_currency = 'USD', list_price_minor = null where id = 'f6100000-0000-0000-0000-000000000003'$$,
  '23514', null, 'currency and price are set together');

select * from finish();
rollback;
