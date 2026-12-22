-- Hundreds of random operations: after them the books must agree with each other to the last unit.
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
 ('c7400000-0000-0000-0000-000000000001', 'owner@t74.local'), ('c7400000-0000-0000-0000-000000000002', 'other@t74.local'), ('c7400000-0000-0000-0000-000000000003', 'cashier@t74.local');
insert into organizations(id, name, base_currency) values
 ('a7400000-0000-0000-0000-000000000001', 'Reports A', 'SYP'), ('b7400000-0000-0000-0000-000000000001', 'Reports B', 'SYP');
insert into memberships(org_id, user_id, role) values
 ('a7400000-0000-0000-0000-000000000001', 'c7400000-0000-0000-0000-000000000001', 'owner'),
 ('b7400000-0000-0000-0000-000000000001', 'c7400000-0000-0000-0000-000000000002', 'owner'),
 ('a7400000-0000-0000-0000-000000000001', 'c7400000-0000-0000-0000-000000000003', 'cashier');
insert into subscriptions(org_id, plan_code) values ('a7400000-0000-0000-0000-000000000001', 'free'), ('b7400000-0000-0000-0000-000000000001', 'free');
insert into branches(id, org_id, name) values
 ('e7400000-0000-0000-0000-000000000001', 'a7400000-0000-0000-0000-000000000001', 'Main'),
 ('e7400000-0000-0000-0000-000000000002', 'a7400000-0000-0000-0000-000000000001', 'Second');
insert into accounts(id, org_id, code, name, type) values
 ('d7400000-0000-0000-0000-000000000001','a7400000-0000-0000-0000-000000000001','1100','AR','asset'),
 ('d7400000-0000-0000-0000-000000000002','a7400000-0000-0000-0000-000000000001','4000','Sales','revenue'),
 ('d7400000-0000-0000-0000-000000000003','a7400000-0000-0000-0000-000000000001','2200','Output tax','liability'),
 ('d7400000-0000-0000-0000-000000000004','a7400000-0000-0000-0000-000000000001','1300','Inventory','asset'),
 ('d7400000-0000-0000-0000-000000000005','a7400000-0000-0000-0000-000000000001','5000','COGS','expense'),
 ('d7400000-0000-0000-0000-000000000006','a7400000-0000-0000-0000-000000000001','2100','AP','liability'),
 ('d7400000-0000-0000-0000-000000000007','a7400000-0000-0000-0000-000000000001','1000','Cash','asset'),
 ('d7400000-0000-0000-0000-000000000008','a7400000-0000-0000-0000-000000000001','1410','Input tax','asset'),
 ('d7400000-0000-0000-0000-000000000009','a7400000-0000-0000-0000-000000000001','3100','Capital','equity'),
 ('d7400000-0000-0000-0000-00000000000a','a7400000-0000-0000-0000-000000000001','6000','Expenses','expense');
insert into cashboxes(id, org_id, branch_id, name, currency, account_id) values
 ('f7410000-0000-0000-0000-000000000001','a7400000-0000-0000-0000-000000000001','e7400000-0000-0000-0000-000000000001','Main','SYP','d7400000-0000-0000-0000-000000000007');
insert into org_settings(org_id, receivable_account_id, sales_account_id, tax_account_id, inventory_account_id, cogs_account_id, payable_account_id, input_tax_account_id) values
 ('a7400000-0000-0000-0000-000000000001','d7400000-0000-0000-0000-000000000001','d7400000-0000-0000-0000-000000000002','d7400000-0000-0000-0000-000000000003',
  'd7400000-0000-0000-0000-000000000004','d7400000-0000-0000-0000-000000000005','d7400000-0000-0000-0000-000000000006','d7400000-0000-0000-0000-000000000008');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock)
  select ('f7400000-0000-0000-0000-00000000000' || i)::uuid, 'a7400000-0000-0000-0000-000000000001', 'R-' || i, 'Item ' || i, 'SYP', 500, 0, 0, true
  from generate_series(1, 9) i;

insert into contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash) values
 ('97400000-0000-0000-0000-000000000001','a7400000-0000-0000-0000-000000000001','Rana','customer','SYP','c7400000-0000-0000-0000-000000000001','fixture-r74','\x00');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp, track_stock) values
 ('f7400000-0000-0000-0000-0000000000a1', 'a7400000-0000-0000-0000-000000000001', 'P-1', 'Priced', 'SYP', 900, 500, 0, true),
 ('f7400000-0000-0000-0000-0000000000a2', 'a7400000-0000-0000-0000-000000000001', 'P-2', 'Unpriced', 'SYP', 0, 0, 0, true),
 ('f7400000-0000-0000-0000-0000000000a3', 'a7400000-0000-0000-0000-000000000001', 'S-1', 'Service', 'SYP', 100, 0, 0, false);
update org_settings set opening_balance_account_id = 'd7400000-0000-0000-0000-000000000009' where org_id = 'a7400000-0000-0000-0000-000000000001';
insert into auth.users(id, email) values ('c7400000-0000-0000-0000-000000000005', 'accountant@t74.local'), ('c7400000-0000-0000-0000-000000000006', 'ali@staff.sama.invalid'), ('c7400000-0000-0000-0000-000000000007', 'free@t74.local');
insert into memberships(org_id, user_id, role) values ('a7400000-0000-0000-0000-000000000001', 'c7400000-0000-0000-0000-000000000005', 'accountant'),
 ('a7400000-0000-0000-0000-000000000001', 'c7400000-0000-0000-0000-000000000006', 'cashier');
insert into staff_accounts(user_id, org_id, login, display_name, created_by) values
 ('c7400000-0000-0000-0000-000000000006', 'a7400000-0000-0000-0000-000000000001', 'ali', 'Ali', 'c7400000-0000-0000-0000-000000000001');

create function pg_temp.o() returns uuid language sql as $$ select 'a7400000-0000-0000-0000-000000000001'::uuid $$;
create function pg_temp.b() returns uuid language sql as $$ select 'e7400000-0000-0000-0000-000000000001'::uuid $$;
create function pg_temp.box() returns uuid language sql as $$ select 'f7410000-0000-0000-0000-000000000001'::uuid $$;
create function pg_temp.n(lo int, hi int) returns int language sql volatile as $$ select lo + floor(random() * (hi - lo + 1))::int $$;

create temp table spent(entry uuid, amount bigint, undone boolean default false);
grant all on spent to authenticated;

-- Everything that must hold after any operation; null when it does.
create function pg_temp.wrong() returns text language sql as $$
  with gl as (select l.account_id a, sum(l.debit - l.credit) v from public.journal_lines l where l.org_id = pg_temp.o() group by 1),
       bal as (select (select v from gl where a = 'd7400000-0000-0000-0000-000000000001') ar, (select -v from gl where a = 'd7400000-0000-0000-0000-000000000006') ap,
                      (select v from gl where a = 'd7400000-0000-0000-0000-000000000004') inv)
  select case
    when exists (select 1 from public.journal_lines where org_id = pg_temp.o() group by entry_id having sum(debit) <> sum(credit)) then 'an entry is not balanced'
    when coalesce((select ar from bal), 0) <> coalesce((select sum(amount_minor * direction) from public.contact_transactions where org_id = pg_temp.o() and account_side = 'receivable'), 0) then 'customers differ from the ledger'
    when coalesce((select ap from bal), 0) <> coalesce((select sum(amount_minor * direction) from public.contact_transactions where org_id = pg_temp.o() and account_side = 'payable'), 0) then 'suppliers differ from the ledger'
    when coalesce((select inv from bal), 0) * 1000 <> coalesce((select sum(remaining_value) from public.stock_cost_layers where org_id = pg_temp.o()), 0) then 'the stock value differs from the ledger'
    when exists (select 1 from public.products p where p.org_id = pg_temp.o() and
        coalesce((select sum(qty_milli) from public.stock_movements m where m.product_id = p.id), 0) <> coalesce((select sum(remaining_milli) from public.stock_cost_layers y where y.product_id = p.id), 0)) then 'the layers differ from the movements'
    when exists (select 1 from public.stock_cost_layers where org_id = pg_temp.o() and (remaining_milli < 0 or remaining_value < 0 or (remaining_milli = 0 and remaining_value <> 0))) then 'a layer is wrong'
    when exists (select 1 from public.contact_allocations a join public.contact_transactions t on t.id = a.open_transaction_id group by t.id, t.amount_minor having sum(a.amount_minor) > t.amount_minor) then 'a debt is paid more than once'
    when exists (select 1 from public.contact_allocations a join public.contact_transactions t on t.id = a.payment_transaction_id group by t.id, t.amount_minor having sum(a.amount_minor) > t.amount_minor) then 'a payment is used more than once'
    -- The till and the sales, added up again from the documents instead of the ledger.
    when (select v from gl where a = 'd7400000-0000-0000-0000-000000000007') <> 50000000
      + (select coalesce(sum(case kind::text when 'sales' then paid_minor else -paid_minor end), 0) from public.invoices where org_id = pg_temp.o() and status = 'posted')
      + (select coalesce(sum(case account_side when 'receivable' then amount_minor else -amount_minor end), 0) from public.contact_transactions t where org_id = pg_temp.o() and source_type = 'payment'
           and not exists (select 1 from public.operation_cancellations x where x.source_kind = 'payment' and x.source_id = t.id))
      - (select coalesce(sum(refund_minor), 0) from public.sales_returns where org_id = pg_temp.o())
      + (select coalesce(sum(refund_minor), 0) from public.purchase_returns where org_id = pg_temp.o())
      - (select coalesce(sum(amount), 0) from pg_temp.spent where not undone)
      + (select coalesce(sum(difference_minor), 0) from public.cash_counts where org_id = pg_temp.o()) then 'the till differs from the documents'
    when coalesce((select -v from gl where a = 'd7400000-0000-0000-0000-000000000002'), 0) <>
      (select coalesce(sum(total_minor), 0) from public.invoices where org_id = pg_temp.o() and status = 'posted' and kind = 'sales')
      - (select coalesce(sum(total_minor), 0) from public.sales_returns where org_id = pg_temp.o()) then 'the sales differ from the documents'
  end $$;

create temp table broken(step int, what text);
grant all on broken to authenticated;
create temp table done(op text, ok boolean, code text, msg text);
grant all on done to authenticated;

create function pg_temp.one(i int) returns void language plpgsql as $$
declare op text; k text := 'rnd-op-' || lpad(i::text, 5, '0'); d date := public.shop_today(); r record; c jsonb; v_total bigint; v_part bigint; v_room bigint; v_lines jsonb; v_who uuid; v_kind text;
begin
  op := (array['buy','buy','buy','unpay','sell','sell','sell','sell','sell','pay','pay','paysup','unpay','back','back','cancelsale','backsup','cancelbuy','expense','unexpense','count','till'])[pg_temp.n(1, 22)];
  if op in ('buy', 'sell') then
    v_kind := case op when 'buy' then 'purchase' else 'sales' end;
    select jsonb_agg(jsonb_build_object('product_id', x.id, 'qty_milli', x.q::text, 'unit_minor', x.u::text)), sum(round(x.q::numeric * x.u / 1000)) into v_lines, v_total
    from (select p.id, (pg_temp.n(1, case op when 'buy' then 9000 else 4000 end))::bigint q, pg_temp.n(1, 99999)::bigint u from public.products p
          where p.org_id = pg_temp.o() and p.sku in ('R-1', 'R-2', 'R-3') order by random() limit pg_temp.n(1, 3)) x;
    select id into v_who from public.contacts where org_id = pg_temp.o() and kind = case op when 'buy' then 'supplier' else 'customer' end and name like 'rnd%' and random() < 0.8 order by random() limit 1;
    v_part := case when v_who is null then v_total else (array[0, v_total, floor(v_total * random())])[pg_temp.n(1, 3)] end;
    perform public.record_shop_trade(pg_temp.o(), pg_temp.b(), v_kind, v_who, 'SYP', v_lines, v_part::text, pg_temp.box(), k, d);
  elsif op in ('pay', 'paysup') then
    select contact_id, account_side, sum(amount_minor * direction)::bigint as due into r from public.contact_transactions
      where org_id = pg_temp.o() and account_side = case op when 'pay' then 'receivable' else 'payable' end group by 1, 2 having sum(amount_minor * direction) > 0 order by random() limit 1;
    if not found then return; end if;
    perform public.post_contact_payment(r.contact_id, r.account_side, pg_temp.b(), pg_temp.box(), 'SYP', greatest(1, (case when random() < 0.4 then r.due else floor(r.due * random()) end)::bigint)::text, d, k);
  elsif op = 'unpay' then
    select id into r from public.contact_transactions t where org_id = pg_temp.o() and source_type = 'payment' and not exists (select 1 from public.operation_cancellations x where x.source_id = t.id) order by random() limit 1;
    if not found then return; end if;
    perform public.cancel_contact_payment(pg_temp.o(), r.id, k, d);
  elsif op in ('back', 'cancelsale', 'backsup') then
    select id into r from public.invoices where org_id = pg_temp.o() and status = 'posted' and kind::text = case op when 'backsup' then 'purchase' else 'sales' end order by random() limit 1;
    if not found then return; end if;
    c := case op when 'backsup' then public.purchase_return_context(r.id) else public.sales_return_context(r.id) end;
    v_room := (c->>'credit_room_minor')::bigint;
    if op = 'back' and random() < 0.7 then
      -- a part of one line, against the debt only
      select jsonb_build_array(jsonb_build_object('invoice_line_id', l->>'invoice_line_id', 'qty_milli', greatest(1, floor((l->>'qty_left')::bigint * random()))::text)) into v_lines
        from jsonb_array_elements(c->'lines') l where (l->>'qty_left')::bigint > 0 order by random() limit 1;
      if v_lines is null then return; end if;
      perform public.record_sales_return(pg_temp.o(), r.id, v_lines, '0', null, k, d);
    else
      -- all that is left: the debt first, the rest in cash, as the app does it
      select jsonb_agg(jsonb_build_object('invoice_line_id', l->>'invoice_line_id', 'qty_milli', l->>'qty_left')), sum((l->>'taxable_left')::bigint + (l->>'tax_left')::bigint) into v_lines, v_total
        from jsonb_array_elements(c->'lines') l where (l->>'qty_left')::bigint > 0;
      if v_lines is null then return; end if;
      v_total := v_total - least(v_total, v_room);
      -- Whoever never got money back yet: the cash is part of what he (or the shop) really paid.
      select i.contact_id into v_who from public.invoices i where i.id = r.id;
      if v_who is not null and v_total > 0
         and not exists (select 1 from public.sales_returns s join public.invoices i on i.id = s.invoice_id where i.contact_id = v_who and s.refund_minor > 0)
         and not exists (select 1 from public.purchase_returns s join public.invoices i on i.id = s.invoice_id where i.contact_id = v_who and s.refund_minor > 0)
         and not exists (select 1 from public.invoices i where i.contact_id = v_who and i.status = 'cancelled')
         and v_total > (select coalesce(sum(t.amount_minor), 0) from public.contact_transactions t where t.contact_id = v_who and t.source_type in ('payment', 'invoice_payment')
           and not exists (select 1 from public.operation_cancellations x where x.source_kind = 'payment' and x.source_id = t.id)) then
        insert into broken values (i, op || ': cash for money never paid');
      end if;
      if op = 'backsup' then perform public.record_purchase_return(pg_temp.o(), r.id, v_lines, v_total::text, pg_temp.box(), k, d);
      else perform public.record_sales_return(pg_temp.o(), r.id, v_lines, v_total::text, pg_temp.box(), k, d); end if;
    end if;
  elsif op = 'cancelbuy' then
    select id into r from public.invoices where org_id = pg_temp.o() and status = 'posted' and kind = 'purchase' order by random() limit 1;
    if not found then return; end if;
    perform public.cancel_purchase(pg_temp.o(), r.id, k, d);
  elsif op = 'expense' then
    v_part := pg_temp.n(1, 5000);
    insert into spent(entry, amount) values (public.post_smart_expense(pg_temp.o(), pg_temp.b(), d, 'SYP', v_part::text, 'rnd expense', k), v_part);
  elsif op = 'unexpense' then
    select id into r from public.journal_entries where org_id = pg_temp.o() and memo like '%rnd expense%' and reverses_entry_id is null order by random() limit 1;
    if not found then return; end if;
    perform public.reverse_journal_entry(r.id, k);
    update spent set undone = true where entry = r.id;
  elsif op = 'count' then
    v_part := pg_temp.n(-900, 900); if v_part = 0 then return; end if;
    perform public.record_inventory_adjustment(pg_temp.o(), pg_temp.b(), (select id from public.products where org_id = pg_temp.o() and sku in ('R-1', 'R-2', 'R-3') order by random() limit 1), v_part::text,
      case when v_part > 0 then pg_temp.n(1, 50000)::text end, 'count', d, k);
  else
    perform public.record_cash_count(pg_temp.o(), pg_temp.box(), pg_temp.n(1000000, 90000000)::text, k);
  end if;
  insert into done values (op, true, null, null);
exception when others then
  insert into done values (op, false, sqlstate, sqlerrm);
end $$;

select setseed(coalesce(nullif(current_setting('sama.seed', true), ''), '0.42')::float8);
select public.test_as('c7400000-0000-0000-0000-000000000001');
select public.post_journal_entry_safe(pg_temp.o(), pg_temp.b(), public.shop_today(), 'capital', 'capital-56',
  '[{"account_id":"d7400000-0000-0000-0000-000000000007","currency":"SYP","debit":"50000000","credit":"0"},{"account_id":"d7400000-0000-0000-0000-000000000009","currency":"SYP","debit":"0","credit":"50000000"}]');
select public.create_contact(pg_temp.o(), 'rnd ' || k || g, k, 'SYP', null, null, '0', null, '0', case k when 'supplier' then 'payable' else 'receivable' end, null, pg_temp.b(), 'rnd-person-' || k || g)
  from generate_series(1, 12) g, unnest(array['customer', 'supplier']) k;
do $$ declare w text; begin
  for i in 1..coalesce(nullif(current_setting('sama.steps', true), ''), '600')::int loop
    perform pg_temp.one(i);
    if i % 10 = 0 then w := pg_temp.wrong(); if w is not null then insert into broken values (i, w); exit; end if; end if;
  end loop;
end $$;
reset role;
select is((select string_agg(step || ': ' || what, '; ') from broken), null, 'the books agree after every ten operations');
select is(pg_temp.wrong(), null, 'and at the end');
select is((select string_agg(distinct op || ' ' || code || ' ' || msg, '; ') from done where not ok
  and msg !~ '^(credit exceeds what the customer still owes|insufficient stock|entry already reversed|a purchase with returns is cancelled|purchased goods were already sold|inventory adjustment exceeds|a cash sale is returned with a full cash refund|return total must be positive|invoice total must be positive|invalid purchase total)'),
  null, 'an operation is refused only for a known reason');
select ok((select count(distinct op) from done where ok) = 13, 'every kind of operation was really done');
select * from finish();
rollback;
