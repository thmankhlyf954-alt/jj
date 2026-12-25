-- pgTAP: every item's lira price follows the rate by itself unless the shop turned it off (0102).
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
insert into auth.users(id, email) values ('c6500000-0000-0000-0000-000000000001', 'owner@t65.local'), ('c6500000-0000-0000-0000-000000000002', 'cashier@t65.local'),
 ('c6500000-0000-0000-0000-000000000003', 'usd@t65.local'),
 ('c6500000-0000-0000-0000-000000000004', 'review@t65.local'), ('c6500000-0000-0000-0000-000000000005', 'slip@t65.local'), ('c6500000-0000-0000-0000-000000000006', 'slip2@t65.local');
select public.test_as('c6500000-0000-0000-0000-000000000001');
select set_config('t.org', public.create_organization('Follow 065', 'SYP')::text, true);
reset role;
insert into memberships(org_id, user_id, role) values (current_setting('t.org')::uuid, 'c6500000-0000-0000-0000-000000000002', 'cashier');
select public.test_as('c6500000-0000-0000-0000-000000000001');
create function pg_temp.o() returns uuid language sql as $$select current_setting('t.org')::uuid$$;
create function pg_temp.rate(r text) returns void language sql as $$select public.set_exchange_rate(pg_temp.o(), 'USD', 'SYP', r, public.shop_today(), 'manual')$$;
create function pg_temp.item(n text, p text, i uuid default null) returns uuid language sql as $$
  select public.save_product(pg_temp.o(), i, n, n, null, 'unit', 'SYP', p, '100', true, null)$$;
create function pg_temp.s(i uuid) returns text language sql as $$
  select price_minor || '/' || coalesce(list_currency, '-') || '/' || follow_off from public.v_products_safe where id = i$$;

-- Before any rate.
create temp table t as select pg_temp.item('early', '100000') as early, pg_temp.item('noprice', '0') as noprice, pg_temp.item('fixed0', '0') as fixed0, pg_temp.item('fixed1', '5000') as fixed1;
select is(pg_temp.s(early), '100000/-/false', 'no rate yet: nothing to follow, and no error') from t;
select public.set_price_follows_rate(pg_temp.o(), fixed0, false), public.set_price_follows_rate(pg_temp.o(), fixed1, false) from t;
select pg_temp.rate('160');
select is(pg_temp.s(early), '100000/USD/false', 'the first rate: it follows, and its price has not moved') from t;
select is(pg_temp.s(fixed1), '5000/-/true', 'what was turned off is not turned on') from t;
select pg_temp.rate('320');
select is(pg_temp.s(early), '200000/USD/false', 'twice the rate, twice the price') from t;
select is(pg_temp.s(fixed1), '5000/-/true', 'the fixed price stays') from t;

-- An item without a price starts with its first price.
select pg_temp.item('noprice', '3000', noprice), pg_temp.item('fixed0', '3000', fixed0) from t;
select is(pg_temp.s(noprice), '3000/USD/false', 'its first price follows') from t;
select is(pg_temp.s(fixed0), '3000/-/true', 'turned off before it had a price: still off') from t;
select pg_temp.item('noprice', '4000', noprice) from t;
select pg_temp.rate('160');
select is(pg_temp.s(noprice), '2000/USD/false', 'the last typed price is the one that follows') from t;

-- Off, saved again, then on again.
select public.set_price_follows_rate(pg_temp.o(), early, false) from t;
select pg_temp.item('early', '90000', early) from t;
select pg_temp.rate('200');
select is(pg_temp.s(early), '90000/-/true', 'off stays off through a new price and a new rate') from t;
select public.set_price_follows_rate(pg_temp.o(), early, true) from t;
select is(pg_temp.s(early), '90000/USD/false', 'on again from today''s price') from t;
select public.set_product_list_price(pg_temp.o(), early, null, null) from t;
select is(pg_temp.s(early), '90000/-/true', 'an older app clearing it counts as off') from t;
select public.set_price_follows_rate(pg_temp.o(), fixed0, false) from t;

-- Rounding step: turning on by itself never rounds the typed price.
select public.set_list_price_step(pg_temp.o(), '5000');
create temp table t2 as select pg_temp.item('odd', '12345') as odd;
select is(pg_temp.s(odd), '12345/USD/false', 'the typed price is kept to the piastre') from t2;
select public.set_list_price_step(pg_temp.o(), '1');

-- The cashier's quick add and the smallest price.
select public.test_as('c6500000-0000-0000-0000-000000000002');
create temp table q as select (public.upsert_quick_product(pg_temp.o(), 'Quick', 'SYP', '1', '0', false)->>'id')::uuid as id;
select is(pg_temp.s(id), '1/USD/false', 'an item added while selling follows, even at one piastre') from q;
select throws_ok($$select public.set_price_follows_rate(pg_temp.o(), (select id from q), false)$$, '42501', null, 'a cashier may not turn it off');

-- What a review found.
select public.test_as('c6500000-0000-0000-0000-000000000004');
select set_config('t.org', public.create_organization('Review 065', 'SYP')::text, true);
select pg_temp.rate('160');
create temp table v as select pg_temp.item('usd', '100') as usd, pg_temp.item('gone', '5000') as gone, pg_temp.item('same', '100000') as same;
select public.set_product_list_price(pg_temp.o(), usd, 'USD', '500') from v;
select pg_temp.item('usd', '90000', usd), pg_temp.item('gone', '0', gone), pg_temp.item('same', '100100', same) from v;
select public.set_price_follows_rate(pg_temp.o(), same, true) from v;
select pg_temp.rate('160');
select is(pg_temp.s(same), '100100/USD/false', 'an older app saying «on» again changes nothing') from v;
select pg_temp.rate('320');
select is(pg_temp.s(usd), '180000/USD/false', 'a lira price typed over a dollar price is the one that follows') from v;
select is(pg_temp.s(gone), '0/-/false', 'a cleared price does not come back') from v;
select pg_temp.item('gone', '7000', gone) from v;
select is(pg_temp.s(gone), '7000/USD/false', 'and it follows again from its next price') from v;
select pg_temp.rate('160');
select is(pg_temp.s(same), '100100/USD/false', 'back at the old rate: the old price, no drift') from v;

-- Nothing is rounded by a rate that changes nothing.
select public.set_list_price_step(pg_temp.o(), '5000');
create temp table w as select pg_temp.item('odd2', '12345') as odd;
select public.set_exchange_rate(pg_temp.o(), 'USD', 'SYP', '150', public.shop_today() - 3, 'manual');
select public.set_exchange_rate(pg_temp.o(), 'USD', 'TRY', '40', public.shop_today(), 'manual');
select pg_temp.rate('160');
select is(pg_temp.s(odd), '12345/USD/false', 'an older day, another currency or the same rate again: the price stays') from w;
select pg_temp.rate('320');
select is(pg_temp.s(odd), '25000/USD/false', 'a real change rounds to the step') from w;
select public.set_list_price_step(pg_temp.o(), '1');

-- A slip in the rate, corrected the same day.
select public.test_as('c6500000-0000-0000-0000-000000000005');
select set_config('t.org', public.create_organization('Slip 065', 'SYP')::text, true);
create temp table x as select pg_temp.item('before', '100000') as before;
select pg_temp.rate('16');
create temp table y as select pg_temp.item('during', '2000') as during;
select pg_temp.rate('160');
select is(pg_temp.s(before), '100000/USD/false', '16 corrected to 160: the price has not become ten times as much') from x;
select is(pg_temp.s(during), '2000/USD/false', 'nor that of an item added meanwhile') from y;
select pg_temp.rate('176');
select is(pg_temp.s(before), '110000/USD/false', 'and it follows from the corrected rate') from x;
select pg_temp.rate('1760');
select pg_temp.rate('176');
select is(pg_temp.s(before), '110000/USD/false', 'a slip later in the day leaves no trace either') from x;

select pg_temp.rate('1760');
create temp table z as select pg_temp.item('later', '3000') as later;
reset role;
alter table public.exchange_rates disable trigger user;
update public.exchange_rates set rate_date = rate_date - 1 where org_id = pg_temp.o();
alter table public.exchange_rates enable trigger user;
select public.test_as('c6500000-0000-0000-0000-000000000005');
select is(pg_temp.s(before), '110000/USD/false', 'the same slip once more does not even move the price') from x;
select pg_temp.rate('176');
select is(pg_temp.s(before), '110000/USD/false', 'corrected only the next day: the price is back') from x;
select is(pg_temp.s(later), '3000/USD/false', 'and an item priced under the slip keeps its price') from z;
select pg_temp.rate('750'); select pg_temp.rate('182');
select is(pg_temp.s(before), '113750/USD/false', 'a slip and a correction to a new rate: exactly the proportion') from x;

-- The reviewer's sequences on a fresh shop: 160 is right, then slips.
select public.test_as('c6500000-0000-0000-0000-000000000006');
select set_config('t.org', public.create_organization('Slip2 065', 'SYP')::text, true);
select pg_temp.rate('160');
create temp table a1 as select pg_temp.item('good', '100000') as good;
select pg_temp.rate('650'); select pg_temp.rate('165');
select is(pg_temp.s(good), '100000/USD/false', '160, 650, 165: the price is not cut to a quarter') from a1;
select pg_temp.rate('1600');
create temp table a2 as select pg_temp.item('new1', '5000') as new1;
select pg_temp.rate('1610'); select pg_temp.rate('165');
select is(pg_temp.s(good), '100000/USD/false', 'two slips in a row and back') from a1;
select ok((select price_minor between 5000 and 5100 from public.products where id = new1), 'an item priced between two slips keeps its price') from a2;
select pg_temp.rate('330');
select is(pg_temp.s(good), '200000/USD/false', 'a real rise still doubles it') from a1;
select pg_temp.rate('700'); select pg_temp.rate('1500');
select ok((select price_minor between 909000 and 909200 from public.products where id = good), 'and a real climb is followed to its end') from a1;

-- A dollar shop is untouched.
select public.test_as('c6500000-0000-0000-0000-000000000003');
select set_config('t.org', public.create_organization('Dollars 065', 'USD')::text, true);
select pg_temp.rate('160');
create temp table u as select public.save_product(pg_temp.o(), null, 'D', 'D', null, 'unit', 'USD', '500', '100', true, null) as id;
select is(pg_temp.s(id), '500/-/false', 'a dollar item has nothing to follow') from u;
reset role;
select ok(not has_function_privilege('authenticated', 'public.products_follow_rate_auto()', 'execute') and not has_function_privilege('authenticated', 'public.exchange_rates_start_following()', 'execute')
  and not has_function_privilege('anon', 'public.set_price_follows_rate(uuid,uuid,boolean)', 'execute'), 'the triggers are not callable');
select * from finish();
rollback;
