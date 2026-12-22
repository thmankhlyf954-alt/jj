-- 0091: fixes from the independent review of 0089 (FIFO) and 0090 (reports).
--
--   1. Goods a customer returns keep the purchase and the age they had. Before, returning that purchase
--      to its supplier afterwards could take other goods. A partial return now gives back the last goods
--      to leave, at what each cost (as if only the rest had been sold), instead of the sale's average.
--   2. switch_shop_to_lira keeps one layer per receipt. Before, all of an item's stock became one layer
--      at the average cost.
--   3. The day the server fills in is the shop's day (Damascus) everywhere. Between midnight and 3 the
--      UTC day is still yesterday.
--   4. A return or a reversal counts in the dollar profit at the rate of what it takes back, so a sale
--      returned in full leaves nothing.
--   5. barcode_stock_in: the stock is worth exactly what the ledger records (fractions of cheap goods).
--
-- Nothing recorded is changed. Two empty columns are added to stock_movements.
begin;
set local lock_timeout = '10s';  -- a busy shop: give up and be run again rather than hold everyone

-- Where the goods of an outgoing movement came from, so that a return can put them back.
alter table public.stock_movements add column source_invoice_id uuid, add column source_age_no bigint;
comment on column public.stock_movements.source_invoice_id is 'The purchase these goods came from (0091); empty when unknown.';
comment on column public.stock_movements.source_age_no is 'age_no of the cost layer these goods came from (0091).';

create or replace function public.issue_stock_fifo(p_org uuid, p_product uuid, p_branch uuid, p_qty bigint, p_invoice uuid, p_purchase_return uuid)
returns bigint language plpgsql security definer set search_path = pg_catalog, public, extensions, pg_temp as $$
declare v_value bigint;
begin
  perform 1 from public.products where id = p_product and org_id = p_org for update;
  with plan as materialized (
    select f.seq, f.qty_milli, f.unit_cost_minor, f.from_invoice, f.from_age from public.fifo_plan(p_org, p_product, p_branch, p_qty, p_invoice) f
  ), moved as (
    insert into public.stock_movements(org_id, product_id, branch_id, qty_milli, unit_cost_minor, invoice_id, purchase_return_id, created_by, source_invoice_id, source_age_no)
      select p_org, p_product, p_branch, -plan.qty_milli, plan.unit_cost_minor,
             case when p_purchase_return is null then p_invoice end, p_purchase_return, auth.uid(), plan.from_invoice, plan.from_age
      from plan order by plan.seq
  )
  select round(sum(plan.qty_milli::numeric * plan.unit_cost_minor) / 1000)::bigint into v_value from plan;
  return v_value;
end $$;

-- The goods a sale took, last to leave first: p_qty units after skipping p_skip already returned.
create function public.sold_goods(p_invoice uuid, p_product uuid, p_skip numeric, p_qty numeric)
returns table(movement_id bigint, qty_milli numeric, unit_cost_minor bigint, source_invoice_id uuid, source_age_no bigint)
language sql stable set search_path = pg_catalog, public, extensions, pg_temp as $$
  select m.id, least(m.upto, p_skip + p_qty) - greatest(m.upto - m.q, p_skip), m.unit_cost_minor, m.source_invoice_id, m.source_age_no
  from (select sm.id, -sm.qty_milli as q, sm.unit_cost_minor, sm.source_invoice_id, sm.source_age_no, sum(-sm.qty_milli) over (order by sm.id desc) as upto
        from public.stock_movements sm where sm.invoice_id = p_invoice and sm.product_id = p_product and sm.qty_milli < 0) m
  where m.upto > p_skip and m.upto - m.q < p_skip + p_qty
$$;
revoke all on function public.sold_goods(uuid, uuid, numeric, numeric) from public, anon, authenticated;

-- Puts returned goods back on the shelf: worth p_value minor units together, each with its own cost,
-- purchase and age. p_skip: units of this sale returned before.
create function public.restock_sold_goods(p_org uuid, p_branch uuid, p_invoice uuid, p_product uuid, p_skip numeric, p_qty numeric, p_value numeric, p_return uuid)
returns void language plpgsql security definer set search_path = pg_catalog, public, extensions, pg_temp as $$
declare
  l record;
  q numeric[] := '{}'; v numeric[] := '{}'; inv uuid[] := '{}'; age bigint[] := '{}';
  n int := 0; d numeric := p_value * 1000; take numeric; unit numeric; rem numeric; short numeric := p_qty;
begin
  for l in select * from public.sold_goods(p_invoice, p_product, p_skip, p_qty) g order by g.movement_id loop
    n := n + 1; q[n] := l.qty_milli; v[n] := l.qty_milli * l.unit_cost_minor; inv[n] := l.source_invoice_id; age[n] := l.source_age_no;
    d := d - v[n]; short := short - q[n];
  end loop;
  if short > 0 then  -- sold before the item's stock was tracked
    n := n + 1; q[n] := short; v[n] := 0; inv[n] := null; age[n] := null;
  end if;
  -- The ledger holds whole minor units: the fraction goes to the last goods, never below zero.
  if d > 0 then v[n] := v[n] + d;
  else
    for i in reverse n..1 loop
      exit when d = 0;
      take := least(-d, v[i]); v[i] := v[i] - take; d := d + take;
    end loop;
  end if;
  for i in 1..n loop
    unit := floor(v[i] / q[i]); rem := v[i] - unit * q[i];
    insert into public.stock_movements(org_id, product_id, branch_id, qty_milli, unit_cost_minor, sales_return_id, created_by, source_invoice_id, source_age_no)
      select p_org, p_product, p_branch, x.qty::bigint, x.cost::bigint, p_return, auth.uid(), inv[i], age[i]
      from (values (1, q[i] - rem, unit), (2, rem, unit + 1)) x(k, qty, cost) where x.qty > 0 order by x.k;
  end loop;
end $$;
revoke all on function public.restock_sold_goods(uuid, uuid, uuid, uuid, numeric, numeric, numeric, uuid) from public, anon, authenticated;

-- The functions below are changed in a few words each, so only those words are here. A text that is not
-- found exactly as many times as expected stops the migration.
create function pg_temp.patch(p_fn text, p_old text, p_new text, p_times int default 1) returns void language plpgsql as $$
declare
  f regprocedure; def text; n int;
begin
  select oid::regprocedure into strict f from pg_proc where pronamespace = 'public'::regnamespace and proname = p_fn;
  def := pg_get_functiondef(f);
  n := (length(def) - length(replace(def, p_old, ''))) / length(p_old);
  if n <> p_times then raise exception 'patch %: expected % matches, found %', p_fn, p_times, n; end if;
  execute replace(def, p_old, p_new);
end $$;

-- 1. The layer of returned goods keeps their purchase and age.
select pg_temp.patch('stock_movement_layers',
  'values (new.org_id, new.product_id, new.branch_id, new.id, new.invoice_id, case when new.sales_return_id is null then 1 else 0 end, new.id,',
  'values (new.org_id, new.product_id, new.branch_id, new.id, coalesce(new.source_invoice_id, new.invoice_id), case when new.sales_return_id is null then 1 else 0 end, coalesce(new.source_age_no, new.id),');

select pg_temp.patch('record_sales_return',
$old$          l_cost := least(round(q * sold_cost / sold_qty), greatest(round(sold_cost) - ret_cost_prev, 0))::bigint;$old$,
$new$          -- What all the goods returned so far cost, less what earlier returns were recorded at.
          select round(sum(g.qty_milli * g.unit_cost_minor) / 1000) - ret_cost_prev into v_base_cost
            from public.sold_goods(p_invoice, r.product_id, 0, ret_qty_prev + q) g;
          -- An earlier return recorded at the sale's average (before 0091): what is left is spread evenly.
          if ret_cost_prev <> coalesce((select round(sum(g.qty_milli * g.unit_cost_minor) / 1000) from public.sold_goods(p_invoice, r.product_id, 0, ret_qty_prev) g), 0) then
            v_base_cost := round((round(sold_cost) - ret_cost_prev) * q / (sold_qty - ret_qty_prev));
          end if;
          l_cost := least(greatest(v_base_cost, 0), greatest(round(sold_cost) - ret_cost_prev, 0))::bigint;$new$);
select pg_temp.patch('record_sales_return',
$old$    v_base_cost := floor(r.c * 1000 / r.q);
    v_residual := mod(r.c * 1000, r.q)::bigint;
    if r.q - v_residual > 0 then
      insert into public.stock_movements(org_id, product_id, branch_id, qty_milli, unit_cost_minor, sales_return_id, created_by)
        values (p_org, r.product_id, v_inv.branch_id, (r.q - v_residual)::bigint, v_base_cost::bigint, v_ret, v_uid);
    end if;
    if v_residual > 0 then
      insert into public.stock_movements(org_id, product_id, branch_id, qty_milli, unit_cost_minor, sales_return_id, created_by)
        values (p_org, r.product_id, v_inv.branch_id, v_residual, (v_base_cost + 1)::bigint, v_ret, v_uid);
    end if;$old$,
$new$    select coalesce(sum(rl.qty_milli), 0) into ret_qty_prev
      from public.sales_return_lines rl join public.sales_returns sr on sr.id = rl.return_id
      where sr.invoice_id = p_invoice and rl.product_id = r.product_id and rl.return_id <> v_ret;
    perform public.restock_sold_goods(p_org, v_inv.branch_id, p_invoice, r.product_id, ret_qty_prev, r.q, r.c, v_ret);$new$);
select pg_temp.patch('record_sales_return', '  v_base_cost numeric; v_residual bigint;', '  v_base_cost numeric;');

-- 2. After the switch: one lira layer per dollar layer, in the same order, together worth exactly what the
-- opening movement recorded.
create function public.split_opening_layer(p_org uuid, p_product uuid, p_branch uuid, p_layers jsonb)
returns void language plpgsql security definer set search_path = pg_catalog, public, extensions, pg_temp as $$
declare
  v_total numeric; v_worth numeric; v_move bigint; v_rest numeric; v numeric; n int; i int := 0; l record;
begin
  select count(*), sum((e->>'v')::numeric) into n, v_worth from jsonb_array_elements(p_layers) e;
  select sum(c.remaining_value), min(c.movement_id) into v_total, v_move from public.stock_cost_layers c
    where c.org_id = p_org and c.product_id = p_product and c.branch_id = p_branch;
  if n < 2 or v_worth <= 0 then return; end if;
  delete from public.stock_cost_layers where org_id = p_org and product_id = p_product and branch_id = p_branch;
  v_rest := v_total;
  for l in select * from jsonb_to_recordset(p_layers) as x(o int, q bigint, v numeric, queue smallint, age bigint) order by o loop
    i := i + 1;
    v := case when i = n then v_rest else least(round(l.v * v_total / v_worth), v_rest) end;
    v_rest := v_rest - v;
    insert into public.stock_cost_layers(org_id, product_id, branch_id, movement_id, queue_no, age_no, qty_milli, remaining_milli, remaining_value)
      values (p_org, p_product, p_branch, case when i = 1 then v_move end, l.queue, l.age, l.q, l.q, v);
  end loop;
end $$;
revoke all on function public.split_opening_layer(uuid, uuid, uuid, jsonb) from public, anon, authenticated;

select pg_temp.patch('switch_shop_to_lira', '  v_key text := ''lira:'' || p_org::text;', E'  v_key text := ''lira:'' || p_org::text;\n  v_layers jsonb;');
select pg_temp.patch('switch_shop_to_lira', '      v_n := v_n + 1;
',
$new$      v_n := v_n + 1;
      select jsonb_agg(jsonb_build_object('o', x.o, 'q', x.remaining_milli, 'v', x.remaining_value, 'queue', x.queue_no, 'age', x.age_no)) into v_layers
        from (select row_number() over (order by c.queue_no, c.age_no, c.id) as o, c.* from public.stock_cost_layers c
              where c.org_id = p_org and c.product_id = r.id and c.branch_id = s.branch_id and c.remaining_milli > 0) x;
$new$);
select pg_temp.patch('switch_shop_to_lira', 'v_key || '':in:'' || v_n);
', $new$v_key || ':in:' || v_n);
      perform public.split_opening_layer(p_org, v_new, s.branch_id, v_layers);
$new$);

-- 3. The shop's day.
do $$
declare r record;
begin
  for r in select * from (values
    ('cancel_date', '(now() at time zone ''utc'')::date', 3), ('get_cash_book', '(now() at time zone ''utc'')::date', 1),
    ('receive_linked_payment', '(now() at time zone ''utc'')::date', 1), ('record_cash_count', '(now() at time zone ''utc'')::date', 1),
    ('record_owner_funded_purchase', '(now() at time zone ''utc'')::date', 1), ('record_purchase_return', '(now() at time zone ''utc'')::date', 2),
    ('record_sales_return', '(now() at time zone ''utc'')::date', 2), ('record_shop_trade', '(now() at time zone ''utc'')::date', 1),
    ('reserve_invoice_number', '(now() at time zone ''utc'')::date', 1), ('revalue_linked_debt_internal', '(now() at time zone ''utc'')::date', 1),
    ('set_exchange_rate', '(now() at time zone ''utc'')::date', 2), ('reverse_journal_entry_core', '(now() at time zone ''UTC'')::date', 1),
    ('barcode_stock_in', 'current_date', 1), ('close_books', 'current_date', 1), ('create_contact', 'current_date', 1),
    ('get_debts_aging_report', 'current_date', 14), ('get_executive_dashboard', 'current_date', 1)) x(fn, old, times)
  loop
    perform pg_temp.patch(r.fn, r.old, 'public.shop_today()', r.times);
  end loop;
end $$;

-- 4. Dollar profit: what is taken back counts at the rate it was counted at.
select pg_temp.patch('get_profit_loss_usd',
  'coalesce(case when e.fx_quote = v_cur then e.fx_rate end, public.usd_rate_on(p_org, v_cur, e.entry_date)) as fx_rate',
  'coalesce(case when o.fx_quote = v_cur then o.fx_rate end, public.usd_rate_on(p_org, v_cur, o.entry_date),
    case when e.fx_quote = v_cur then e.fx_rate end, public.usd_rate_on(p_org, v_cur, e.entry_date)) as fx_rate');
select pg_temp.patch('get_profit_loss_usd', '    from public.journal_entries e
', $new$    from public.journal_entries e
    left join public.sales_returns sr on sr.journal_entry_id = e.id and sr.org_id = e.org_id
    left join public.purchase_returns pr on pr.journal_entry_id = e.id and pr.org_id = e.org_id
    left join public.operation_cancellations oc on oc.journal_entry_id = e.id and oc.org_id = e.org_id
    left join public.invoices i on i.id = coalesce(sr.invoice_id, pr.invoice_id, case when oc.source_kind = 'purchase' then oc.source_id end) and i.org_id = e.org_id
    join public.journal_entries o on o.id = coalesce(e.reverses_entry_id, i.journal_entry_id, e.id) and o.org_id = e.org_id
$new$);

-- 5. As purchases do: whole unit costs that together are worth the ledger's amount.
select pg_temp.patch('barcode_stock_in', '  values(p_org,v_product.id,p_branch,v_qty,v_cost,auth.uid());',
$new$  select p_org,v_product.id,p_branch,x.qty::bigint,x.cost::bigint,auth.uid()
  from (select round(v_qty::numeric*v_cost/1000)*1000 as worth) w,
       lateral (values (1, v_qty-mod(w.worth,v_qty), floor(w.worth/v_qty)), (2, mod(w.worth,v_qty), floor(w.worth/v_qty)+1)) x(k,qty,cost)
  where x.qty>0 order by x.k;$new$);

commit;
