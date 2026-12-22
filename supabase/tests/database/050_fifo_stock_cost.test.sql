-- 0089: first in, first out. Worked examples, then 500 random operations checked against the books.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create function public.test_as(p uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p::text, true);
  execute 'set local role authenticated';
end $$;

insert into auth.users(id, email) values
 ('c7100000-0000-0000-0000-000000000001', 'owner@t71.local'), ('c7100000-0000-0000-0000-000000000002', 'other@t71.local');
insert into organizations(id, name, base_currency) values
 ('a7100000-0000-0000-0000-000000000001', 'FIFO A', 'USD'), ('b7100000-0000-0000-0000-000000000001', 'FIFO B', 'USD');
insert into memberships(org_id, user_id, role) values
 ('a7100000-0000-0000-0000-000000000001', 'c7100000-0000-0000-0000-000000000001', 'owner'),
 ('b7100000-0000-0000-0000-000000000001', 'c7100000-0000-0000-0000-000000000002', 'owner');
insert into subscriptions(org_id, plan_code) values ('a7100000-0000-0000-0000-000000000001', 'free'), ('b7100000-0000-0000-0000-000000000001', 'free');
insert into branches(id, org_id, name) values
 ('e7100000-0000-0000-0000-000000000001', 'a7100000-0000-0000-0000-000000000001', 'Main'),
 ('e7100000-0000-0000-0000-000000000002', 'a7100000-0000-0000-0000-000000000001', 'Second');
insert into accounts(id, org_id, code, name, type) values
 ('d7100000-0000-0000-0000-000000000001','a7100000-0000-0000-0000-000000000001','1100','AR','asset'),
 ('d7100000-0000-0000-0000-000000000002','a7100000-0000-0000-0000-000000000001','4000','Sales','revenue'),
 ('d7100000-0000-0000-0000-000000000003','a7100000-0000-0000-0000-000000000001','2200','Output tax','liability'),
 ('d7100000-0000-0000-0000-000000000004','a7100000-0000-0000-0000-000000000001','1300','Inventory','asset'),
 ('d7100000-0000-0000-0000-000000000005','a7100000-0000-0000-0000-000000000001','5000','COGS','expense'),
 ('d7100000-0000-0000-0000-000000000006','a7100000-0000-0000-0000-000000000001','2100','AP','liability'),
 ('d7100000-0000-0000-0000-000000000007','a7100000-0000-0000-0000-000000000001','1000','Cash','asset'),
 ('d7100000-0000-0000-0000-000000000008','a7100000-0000-0000-0000-000000000001','1410','Input tax','asset');
insert into cashboxes(id, org_id, branch_id, name, currency, account_id) values
 ('f7110000-0000-0000-0000-000000000001','a7100000-0000-0000-0000-000000000001','e7100000-0000-0000-0000-000000000001','Main','USD','d7100000-0000-0000-0000-000000000007');
insert into org_settings(org_id, receivable_account_id, sales_account_id, tax_account_id, inventory_account_id, cogs_account_id, payable_account_id, input_tax_account_id) values
 ('a7100000-0000-0000-0000-000000000001','d7100000-0000-0000-0000-000000000001','d7100000-0000-0000-0000-000000000002','d7100000-0000-0000-0000-000000000003',
  'd7100000-0000-0000-0000-000000000004','d7100000-0000-0000-0000-000000000005','d7100000-0000-0000-0000-000000000006','d7100000-0000-0000-0000-000000000008');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock)
  select ('f7100000-0000-0000-0000-00000000000' || i)::uuid, 'a7100000-0000-0000-0000-000000000001', 'F-' || i, 'Item ' || i, 'USD', 500, 0, 0, true
  from generate_series(1, 9) i;
-- Old shelves emptied at a rounded cost (before 0034): one worth -1 unit, one worth +1, with no goods.
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock) values
 ('f7100000-0000-0000-0000-00000000000a', 'a7100000-0000-0000-0000-000000000001', 'F-A', 'Residue -', 'USD', 500, 0, 0, true),
 ('f7100000-0000-0000-0000-00000000000b', 'a7100000-0000-0000-0000-000000000001', 'F-B', 'Residue +', 'USD', 500, 0, 0, true);
alter table stock_movements disable trigger stock_movements_layers;
insert into stock_movements(org_id, product_id, branch_id, qty_milli, unit_cost_minor, created_by)
  select 'a7100000-0000-0000-0000-000000000001', ('f7100000-0000-0000-0000-00000000000' || p)::uuid, 'e7100000-0000-0000-0000-000000000001', q, c, 'c7100000-0000-0000-0000-000000000001'
  from (values ('a', 1000, 100), ('a', 2000, 101), ('a', -3000, 101), ('b', 2000, 100), ('b', 1000, 101), ('b', -3000, 100)) x(p, q, c);
alter table stock_movements enable trigger stock_movements_layers;

-- Helpers (run as the signed-in owner).
create function pg_temp.trade(p_kind text, p_item text, p_qty bigint, p_unit bigint, p_key text) returns uuid language sql as $$
  select (public.record_shop_trade('a7100000-0000-0000-0000-000000000001', 'e7100000-0000-0000-0000-000000000001', p_kind, null, 'USD',
    jsonb_build_array(jsonb_build_object('product_id', 'f7100000-0000-0000-0000-00000000000' || p_item, 'qty_milli', p_qty::text, 'unit_minor', p_unit::text)),
    round(p_qty::numeric * p_unit / 1000)::text, 'f7110000-0000-0000-0000-000000000001', p_key, '2026-05-01')->>'invoice_id')::uuid $$;
create function pg_temp.back(p_kind text, p_invoice uuid, p_qty bigint, p_refund bigint, p_key text) returns void language plpgsql as $$
declare l jsonb := (select jsonb_build_array(jsonb_build_object('invoice_line_id', id::text, 'qty_milli', p_qty::text)) from public.invoice_lines where invoice_id = p_invoice);
begin
  if p_kind = 'sales' then
    perform public.record_sales_return('a7100000-0000-0000-0000-000000000001', p_invoice, l, p_refund::text, 'f7110000-0000-0000-0000-000000000001', p_key, '2026-05-02');
  else
    perform public.record_purchase_return('a7100000-0000-0000-0000-000000000001', p_invoice, l, p_refund::text, 'f7110000-0000-0000-0000-000000000001', p_key, '2026-05-02');
  end if;
end $$;
create function pg_temp.cogs(p_invoice uuid) returns bigint language sql as $$
  select coalesce(sum(l.debit - l.credit), 0)::bigint from public.journal_lines l join public.invoices i on i.journal_entry_id = l.entry_id
  where i.id = p_invoice and l.account_id = 'd7100000-0000-0000-0000-000000000005' $$;
create function pg_temp.acct(p_n int) returns bigint language sql as $$
  select coalesce(sum(debit - credit), 0)::bigint from public.journal_lines where account_id = ('d7100000-0000-0000-0000-00000000000' || p_n)::uuid $$;
create function pg_temp.trade(p_kind text, p_item int, p_qty bigint, p_unit bigint, p_key text) returns uuid language sql as $$ select pg_temp.trade(p_kind, p_item::text, p_qty, p_unit, p_key) $$;
create function pg_temp.layers(p_item int, p_branch int default 1) returns text language sql as $$
  select coalesce(string_agg(remaining_milli || '@' || trim_scale(remaining_value / remaining_milli), ' ' order by queue_no, age_no, id), '-') from public.stock_cost_layers
  where product_id = ('f7100000-0000-0000-0000-00000000000' || p_item)::uuid and branch_id = ('e7100000-0000-0000-0000-00000000000' || p_branch)::uuid and remaining_milli > 0 $$;
-- Items/branches whose layers differ from their movements, in quantity or in value.
create function pg_temp.drift() returns bigint language sql as $$
  select count(*) from (select org_id, product_id, branch_id, sum(qty_milli) q, sum(qty_milli::numeric * unit_cost_minor) v from public.stock_movements group by 1, 2, 3) m
  full join (select org_id, product_id, branch_id, sum(remaining_milli) q, sum(remaining_value) v from public.stock_cost_layers group by 1, 2, 3) l
    on l.org_id = m.org_id and l.product_id = m.product_id and l.branch_id is not distinct from m.branch_id
  where coalesce(m.q, 0) <> coalesce(l.q, 0) or coalesce(m.v, 0) <> coalesce(l.v, 0) $$;

select public.test_as('c7100000-0000-0000-0000-000000000001');

-- 1. Buy 10 at 100 then 10 at 200; each sale costs what the oldest units cost.
select pg_temp.trade('purchase', 1, 10000, 100, 'fifo-buy-001');
select pg_temp.trade('purchase', 1, 10000, 200, 'fifo-buy-002');
select set_config('t.s1', pg_temp.trade('sales', 1, 4000, 500, 'fifo-sell-001')::text, true);
select is(pg_temp.cogs(current_setting('t.s1')::uuid), 400::bigint, '4 sold: 4 x 100');
select set_config('t.s2', pg_temp.trade('sales', 1, 8000, 500, 'fifo-sell-002')::text, true);
select is(pg_temp.cogs(current_setting('t.s2')::uuid), 1000::bigint, '8 sold across two receipts: 6 x 100 + 2 x 200');
select is((select string_agg(qty_milli || '@' || unit_cost_minor, ' ' order by id) from public.stock_movements where invoice_id = current_setting('t.s2')::uuid),
          '-6000@100 -2000@200', 'the movements show which goods left');
select is(pg_temp.layers(1), '8000@200', '8 of the second receipt are left');
select pg_temp.trade('sales', 1, 4000, 500, 'fifo-sell-001');
select is(pg_temp.layers(1), '8000@200', 'a retried sale takes nothing more');

-- 2. A customer return comes back at the cost it left with and is sold again first.
select pg_temp.back('sales', current_setting('t.s1')::uuid, 4000, 2000, 'fifo-ret-001');
select is(pg_temp.layers(1), '4000@100 8000@200', 'returned goods stand at the head of the queue');
select is(pg_temp.cogs(pg_temp.trade('sales', 1, 5000, 500, 'fifo-sell-003')), 600::bigint, 'sold again: 4 x 100 + 1 x 200');

-- 3. Returning a purchase takes back its own goods, not the oldest ones.
select pg_temp.trade('purchase', 2, 5000, 100, 'fifo-buy-003');
select set_config('t.p2', pg_temp.trade('purchase', 2, 5000, 300, 'fifo-buy-004')::text, true);
select set_config('t.c0', pg_temp.acct(5)::text, true);
select pg_temp.back('purchase', current_setting('t.p2')::uuid, 2000, 600, 'fifo-pret-001');
select is(pg_temp.layers(2), '5000@100 3000@300', 'two units of the second purchase went back');
select is(pg_temp.acct(5), current_setting('t.c0')::bigint, 'at their own cost: no profit or loss');

-- 4. Cancelling a purchase does the same.
select set_config('t.p3', pg_temp.trade('purchase', 3, 5000, 300, 'fifo-buy-005')::text, true);
select pg_temp.trade('purchase', 3, 5000, 100, 'fifo-buy-006');
select public.cancel_purchase('a7100000-0000-0000-0000-000000000001', current_setting('t.p3')::uuid, 'fifo-cancel-001', '2026-05-02');
select is(pg_temp.layers(3), '5000@100', 'the cancelled purchase left, the other stayed');
select is(pg_temp.acct(5), current_setting('t.c0')::bigint, 'with no profit or loss');

-- 5. A branch transfer carries its layers, in order.
select pg_temp.trade('purchase', 4, 3000, 100, 'fifo-buy-007');
select pg_temp.trade('purchase', 4, 3000, 200, 'fifo-buy-008');
select is(public.transfer_inventory_between_branches('a7100000-0000-0000-0000-000000000001', 'e7100000-0000-0000-0000-000000000001', 'e7100000-0000-0000-0000-000000000002',
  'f7100000-0000-0000-0000-000000000004', '4000', '2026-05-02', 'move', 'fifo-move-001')->>'value_minor', '500', '3 x 100 + 1 x 200 moved');
select is(pg_temp.layers(4, 2), '3000@100 1000@200', 'the other branch has the same layers');
select is(pg_temp.layers(4, 1), '2000@200', 'and the first keeps the rest');

-- 6. A write-off takes the oldest; more than the shelf holds is refused.
select is(public.record_inventory_adjustment('a7100000-0000-0000-0000-000000000001', 'e7100000-0000-0000-0000-000000000001', 'f7100000-0000-0000-0000-000000000002',
  '-6000', null, 'damaged', '2026-05-02', 'fifo-adj-001')->>'value_minor', '800', 'write-off: 5 x 100 + 1 x 300');
select throws_ok($$select pg_temp.trade('sales', 2, 2001, 500, 'fifo-over-001')$$, '23514', null, 'more than what is left is refused');

-- 7. Goods that cost almost nothing never make a layer negative.
select pg_temp.trade('purchase', 5, 7000, 1, 'fifo-buy-009');
select lives_ok($$select pg_temp.trade('sales', 5, 1500, 5, 'fifo-tiny-' || i || '-x') from generate_series(1, 4) i$$, 'tiny values sell');

-- 7b. A branch round trip keeps the goods' age and the purchase they belong to.
select set_config('t.r1', pg_temp.trade('purchase', 9, 10000, 100, 'fifo-buy-010')::text, true);
select pg_temp.trade('purchase', 9, 10000, 300, 'fifo-buy-011');
select public.transfer_inventory_between_branches('a7100000-0000-0000-0000-000000000001', 'e7100000-0000-0000-0000-000000000001', 'e7100000-0000-0000-0000-000000000002',
  'f7100000-0000-0000-0000-000000000009', '10000', '2026-05-02', 'there', 'fifo-move-002');
select public.transfer_inventory_between_branches('a7100000-0000-0000-0000-000000000001', 'e7100000-0000-0000-0000-000000000002', 'e7100000-0000-0000-0000-000000000001',
  'f7100000-0000-0000-0000-000000000009', '10000', '2026-05-02', 'and back', 'fifo-move-003');
select is(pg_temp.layers(9), '10000@100 10000@300', 'the oldest goods are still first');
select set_config('t.c1', pg_temp.acct(5)::text, true);
select public.cancel_purchase('a7100000-0000-0000-0000-000000000001', current_setting('t.r1')::uuid, 'fifo-cancel-002', '2026-05-02');
select is(pg_temp.layers(9), '10000@300', 'cancelling the first purchase takes back its own goods');
select is(pg_temp.acct(5), current_setting('t.c1')::bigint, 'with no profit or loss');

-- 7c. A fraction left on an empty shelf by old sales goes into the next receipt.
select pg_temp.trade('purchase', 'a', 2000, 100, 'fifo-buy-012');
select pg_temp.trade('purchase', 'b', 2000, 100, 'fifo-buy-013');
select is(pg_temp.drift(), 0::bigint, 'layers = movements on those items too');
select is(pg_temp.cogs(pg_temp.trade('sales', 'a', 2000, 500, 'fifo-sell-012')) || '/' || pg_temp.cogs(pg_temp.trade('sales', 'b', 2000, 500, 'fifo-sell-013')),
  '199/201', 'selling out clears it');

-- 8. Random operations with fractions: after each, layers = movements, and the inventory account
--    equals the stock value to the last unit.
select setseed(0.42);
do $$
declare
  i int; k int; p int; q bigint; onhand bigint; inv uuid; bad int := 0; done int := 0; lost int := 0; left_q bigint; amt bigint;
begin
  for i in 1..500 loop
    k := floor(random() * 8); p := 6 + floor(random() * 3)::int; q := 1 + floor(random() * 6000)::bigint;
    select coalesce(sum(qty_milli), 0) into onhand from public.stock_movements
      where product_id = ('f7100000-0000-0000-0000-00000000000' || p)::uuid and branch_id = 'e7100000-0000-0000-0000-000000000001';
    begin
      if k <= 1 or onhand = 0 then
        perform pg_temp.trade('purchase', p, q + 1000, 1 + floor(random() * case when random() < 0.5 then 4 else 900 end)::bigint, 'fuzz-buy-' || lpad(i::text, 5, '0'));
      elsif k <= 3 then
        perform pg_temp.trade('sales', p, case when random() < 0.2 then onhand else least(q, onhand) end, 1500, 'fuzz-sell-' || lpad(i::text, 5, '0'));
      elsif k = 4 then
        select v.id into inv from public.invoices v where v.org_id = 'a7100000-0000-0000-0000-000000000001' and v.kind = 'sales' and v.status = 'posted' order by random() limit 1;
        select il.qty_milli, round(il.qty_milli::numeric * il.unit_minor / 1000) into left_q, amt from public.invoice_lines il where il.invoice_id = inv;
        perform pg_temp.back('sales', inv, left_q, amt, 'fuzz-sret-' || lpad(i::text, 5, '0'));
      elsif k = 5 then
        select v.id into inv from public.invoices v where v.org_id = 'a7100000-0000-0000-0000-000000000001' and v.kind = 'purchase' and v.status = 'posted' order by random() limit 1;
        if random() < 0.5 then
          perform public.cancel_purchase('a7100000-0000-0000-0000-000000000001', inv, 'fuzz-can-' || lpad(i::text, 5, '0'), '2026-05-02');
        else
          select greatest(il.qty_milli / 3, 1), round(greatest(il.qty_milli / 3, 1)::numeric * il.unit_minor / 1000) into left_q, amt from public.invoice_lines il where il.invoice_id = inv;
          perform pg_temp.back('purchase', inv, left_q, amt, 'fuzz-pret-' || lpad(i::text, 5, '0'));
        end if;
      elsif k = 6 then  -- write-off in the second branch, or a transfer back
        select coalesce(sum(qty_milli), 0) into left_q from public.stock_movements
          where product_id = ('f7100000-0000-0000-0000-00000000000' || p)::uuid and branch_id = 'e7100000-0000-0000-0000-000000000002';
        if random() < 0.6 then
          perform public.record_inventory_adjustment('a7100000-0000-0000-0000-000000000001', 'e7100000-0000-0000-0000-000000000002', ('f7100000-0000-0000-0000-00000000000' || p)::uuid,
            (-least(q, left_q))::text, null, 'damaged', '2026-05-02', 'fuzz-adj-' || lpad(i::text, 5, '0'));
        else
          perform public.transfer_inventory_between_branches('a7100000-0000-0000-0000-000000000001', 'e7100000-0000-0000-0000-000000000002', 'e7100000-0000-0000-0000-000000000001',
            ('f7100000-0000-0000-0000-00000000000' || p)::uuid, least(q, left_q)::text, '2026-05-02', 'back', 'fuzz-back-' || lpad(i::text, 5, '0'));
        end if;
      else
        perform public.transfer_inventory_between_branches('a7100000-0000-0000-0000-000000000001', 'e7100000-0000-0000-0000-000000000001', 'e7100000-0000-0000-0000-000000000002',
          ('f7100000-0000-0000-0000-00000000000' || p)::uuid, least(q, onhand)::text, '2026-05-02', 'move', 'fuzz-move-' || lpad(i::text, 5, '0'));
      end if;
      done := done + 1;
    exception when sqlstate '22023' or sqlstate '23514' or sqlstate '55000' then lost := lost + 1;  -- refused on business grounds
    end;
    if pg_temp.drift() <> 0 or pg_temp.acct(4) <> (select round(sum(qty_milli::numeric * unit_cost_minor) / 1000) from public.stock_movements
         where org_id = 'a7100000-0000-0000-0000-000000000001') then bad := bad + 1; end if;
  end loop;
  perform set_config('t.bad', bad::text, true); perform set_config('t.done', done::text, true); raise notice 'done % refused %', done, lost;
end $$;
select is(current_setting('t.bad')::int, 0, 'after every random operation layers = movements = inventory account');
select cmp_ok(current_setting('t.done')::int, '>', 330, 'most random operations went through');
select is((select count(*) from public.stock_cost_layers where remaining_value < 0), 0::bigint, 'no negative layer');

-- 9. Closed to the API, and to other shops.
select throws_ok($$insert into public.stock_cost_layers(org_id, product_id, qty_milli, remaining_milli, remaining_value)
  values ('a7100000-0000-0000-0000-000000000001', 'f7100000-0000-0000-0000-000000000001', 1, 1, 1)$$, '42501', null, 'the API cannot write layers');
select throws_ok($$update public.stock_cost_layers set remaining_value = 0$$, '42501', null, 'nor change them');
select throws_ok($$select public.issue_stock_fifo('a7100000-0000-0000-0000-000000000001', 'e7100000-0000-0000-0000-000000000001', 'f7100000-0000-0000-0000-000000000001', 1, null, null)$$,
  '42501', null, 'nor call the internal issue function');
reset role;
select public.test_as('c7100000-0000-0000-0000-000000000002');
select is((select count(*) from public.stock_cost_layers), 0::bigint, 'another shop sees none');
reset role;
select is((select count(*) from (select 1 from public.journal_lines where org_id = 'a7100000-0000-0000-0000-000000000001' group by entry_id, currency having sum(debit) <> sum(credit)) x),
  0::bigint, 'every entry balances');

select * from finish();
rollback;
