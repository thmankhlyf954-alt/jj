-- 0106: an item that was neither sold nor lost brings no profit and no loss.
-- After 0105 a few rare sequences could still leave one: a count or a transfer that took goods of a purchase
-- which was then cancelled or returned, a customer's return after such a cancellation, a slip corrected among
-- goods of another cost. Each of them moved cost between goods that had different costs, and the difference
-- landed in the profit. One rule now covers them all. For each item, what its cost of goods sold may hold is
-- the cost of the pieces sold and of the pieces missing: nothing when there are none, and otherwise between
-- the cheapest and the dearest price those pieces were bought at. What is outside goes to the opening balances.

-- What a count did, now with quantities: lost_milli (pieces written off, less those found again) and
-- entered_milli (pieces entered, less a slip taken back).
drop function public.note_stock_entry(uuid, uuid, text, text, date, bigint, bigint, uuid);
create function public.note_stock_entry(p_org uuid, p_product uuid, p_key text, p_currency text, p_date date, p_recovered bigint, p_opening bigint, p_entry uuid, p_lost numeric default 0, p_entered numeric default null)
returns void language sql security definer set search_path to 'public', 'pg_temp'
as $$
  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
  values (p_org, auth.uid(), 'stock_count_gain', 'product', p_product,
          jsonb_build_object('key', btrim(p_key), 'currency', p_currency, 'date', p_date::text, 'recovered_minor', p_recovered::text, 'opening_minor', p_opening::text,
                             'opening_entry_id', p_entry, 'lost_milli', p_lost::text, 'entered_milli', p_entered::text));
$$;
revoke all on function public.note_stock_entry(uuid, uuid, text, text, date, bigint, bigint, uuid, numeric, numeric) from public, anon, authenticated;

-- How an item stands: pieces sold and missing, the cost of goods sold they left, and the prices it was bought at.
create function public.item_cost_position(p_org uuid, p_product uuid, p_currency text)
returns table(sold numeric, lost numeric, lost_minor numeric, cogs numeric, lo numeric, hi numeric, moves bigint)
language sql stable security definer set search_path to 'public', 'pg_temp'
as $$
  with m as (
    select sm.*, i.kind, i.status, sm.qty_milli::numeric * sm.unit_cost_minor / 1000 as v
    from public.stock_movements sm left join public.invoices i on i.id = sm.invoice_id
    where sm.org_id = p_org and sm.product_id = p_product
  ), g as (
    -- a count recorded under 0105 has no quantity of its own: it follows from the share of its value that was a loss
    select coalesce(sum(coalesce((n.data ->> 'lost_milli')::numeric, case when n.data ->> 'recovered_minor' <> '0' then
             (select abs((a.data ->> 'qty_delta_milli')::numeric) * -(n.data ->> 'recovered_minor')::numeric / nullif((a.data ->> 'value_minor')::numeric, 0)
              from public.audit_logs a where a.org_id = n.org_id and a.entity_id = n.entity_id and a.action = 'inventory_adjustment' and a.data ->> 'key' = n.data ->> 'key' limit 1) end)), 0) as q,
           -coalesce(sum((n.data ->> 'recovered_minor')::numeric), 0) as v
    from public.audit_logs n where n.org_id = p_org and n.entity_id = p_product and n.action = 'stock_count_gain' and n.data ->> 'currency' = p_currency
  ), t as (
    select coalesce(sum((data ->> 'moved_minor')::numeric), 0) as moved, coalesce(sum((data ->> 'loss_minor')::numeric), 0) as loss
    from public.audit_logs where org_id = p_org and entity_id = p_product and action = 'stock_cost_settled' and action in ('inventory_adjustment', 'stock_count_gain', 'stock_cost_settled') and data ->> 'currency' = p_currency
  ), bought as (
    select invoice_id, sum(qty_milli) as q from m where kind = 'purchase' and qty_milli > 0 group by invoice_id
  ), gone as (
    select distinct invoice_id from m where kind = 'sales' and qty_milli < 0
  ), back as (
    -- bought goods returned to their supplier, of purchases that put stock on the shelf
    select pr.invoice_id, sum(l.qty_milli) as q, sum(l.taxable_minor) as v
    from public.purchase_return_lines l join public.purchase_returns pr on pr.id = l.return_id
    where l.org_id = p_org and l.product_id = p_product and pr.invoice_id in (select invoice_id from bought)
    group by pr.invoice_id
  ), src as (
    -- what came in and was not cancelled or returned whole
    select m.unit_cost_minor as c from m
    where m.qty_milli > 0 and m.sales_return_id is null and m.transfer_id is null and m.purchase_return_id is null
      and (m.invoice_id is null or (m.kind = 'purchase' and m.status = 'posted'
           and m.invoice_id not in (select back.invoice_id from back join bought using (invoice_id) where back.q >= bought.q)))
  )
  select
    -- goods sold before the item was tracked never left the shelf in these books: their return is not a sale undone
    coalesce((select -sum(m.qty_milli) from m left join public.sales_returns r on r.id = m.sales_return_id left join gone on gone.invoice_id = r.invoice_id
              where m.kind = 'sales' or gone.invoice_id is not null), 0),
    g.q, g.v + t.loss,
    coalesce((select -sum(v) from m where kind = 'sales' or sales_return_id is not null), 0) -- sold, less what customers brought back
      + g.v                                                                                 -- written off, less found again
      - coalesce((select sum(v) from m where kind = 'purchase' and status = 'cancelled'), 0) -- a cancelled purchase: its cost less what left
      - coalesce((select sum(v) from back), 0) - coalesce((select sum(v) from m where purchase_return_id is not null), 0)
      + t.moved,
    (select min(c) from src), (select max(c) from src), (select count(*) from m)
  from g, t;
$$;
revoke all on function public.item_cost_position(uuid, uuid, text) from public, anon, authenticated;

drop index public.audit_logs_stock_by_product_idx;
create index audit_logs_stock_by_product_idx on public.audit_logs(org_id, entity_id) where action in ('inventory_adjustment', 'stock_count_gain', 'stock_cost_settled');

create function public.settle_item_cost(p_org uuid, p_branch uuid, p_product uuid, p_date date, p_key text)
returns void language plpgsql security definer set search_path to 'public', 'extensions', 'pg_temp'
as $$
declare
  v_cur text; x record; v_n numeric; v_target numeric; v_loss numeric; v_move bigint; v_shift bigint;
  v_cogs uuid; v_opening uuid; v_entry uuid;
begin
  select p.currency into v_cur from public.products p join public.organizations o on o.id = p.org_id
    where p.id = p_product and p.org_id = p_org and p.track_stock and not (p.currency = 'USD' and o.lira_since is not null);
  if v_cur is null then return; end if;
  select * into x from public.item_cost_position(p_org, p_product, v_cur);
  v_n := (x.sold + x.lost) / 1000;
  if v_n = 0 then
    v_target := 0;
  elsif v_n < 0 or x.lo is null then
    return;
  else
    v_target := least(greatest(x.cogs, v_n * x.lo), v_n * x.hi);
    -- each movement may carry half a unit of rounding
    if abs(v_target - x.cogs) <= x.moves then v_target := x.cogs; end if;
  end if;
  v_loss := case when x.lost = 0 then 0 when x.sold = 0 then v_target when x.lo is null then x.lost_minor
                 else least(greatest(x.lost_minor, x.lost / 1000 * x.lo), x.lost / 1000 * x.hi) end;
  v_move := round(v_target - x.cogs); v_shift := round(v_loss - x.lost_minor);
  if v_move = 0 and v_shift = 0 then return; end if;

  if v_move <> 0 then
    select cogs_account_id, opening_balance_account_id into v_cogs, v_opening from public.org_settings where org_id = p_org;
    v_opening := coalesce(v_opening, public.owner_equity_account(p_org));
    v_entry := public.post_journal_entry(p_org, p_branch, p_date, 'Opening stock', p_key || ':settle:' || left(md5(p_product::text), 8),
      jsonb_build_array(
        jsonb_build_object('account_id', case when v_move > 0 then v_cogs else v_opening end, 'currency', v_cur, 'debit', abs(v_move)::text, 'credit', '0'),
        jsonb_build_object('account_id', case when v_move > 0 then v_opening else v_cogs end, 'currency', v_cur, 'debit', '0', 'credit', abs(v_move)::text)));
  end if;
  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
    values (p_org, auth.uid(), 'stock_cost_settled', 'product', p_product,
            jsonb_build_object('key', p_key, 'currency', v_cur, 'moved_minor', v_move::text, 'loss_minor', v_shift::text, 'entry_id', v_entry));
end $$;
revoke all on function public.settle_item_cost(uuid, uuid, uuid, date, text) from public, anon, authenticated;

create or replace function public.record_inventory_adjustment(p_org uuid, p_branch uuid, p_product uuid, p_delta_qty_milli text, p_unit_cost_minor text, p_reason text, p_date date, p_key text)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog', 'public', 'extensions', 'auth', 'pg_temp'
as $$
declare
  v_result jsonb; v_value bigint; v_cur text; v_cogs uuid; v_opening uuid; v_entry uuid;
  v_qty numeric; v_entered numeric; v_sold numeric; x record; v_same numeric; v_back bigint; v_in bigint;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- Takes the shop's lock and answers a repeated key with its first result.
  v_result := public.inventory_adjustment_core(p_org, p_branch, p_product, p_delta_qty_milli, p_unit_cost_minor, p_reason, p_date, p_key);
  v_value := coalesce((v_result ->> 'value_minor')::numeric, 0)::bigint;
  select currency into v_cur from public.products where id = p_product and org_id = p_org;
  -- The switch to the lira moves its own cost line to the balances account.
  if coalesce((v_result ->> 'replayed')::boolean, false)
     or (btrim(p_reason) = 'Switch to lira' and v_cur = 'USD' and p_delta_qty_milli like '-%') then
    return v_result;
  end if;
  select cogs_account_id, opening_balance_account_id into v_cogs, v_opening from public.org_settings where org_id = p_org;
  v_opening := coalesce(v_opening, public.owner_equity_account(p_org));
  v_qty := abs(p_delta_qty_milli::numeric);

  if p_delta_qty_milli like '-%' then
    -- A quantity entered today and lowered today is a slip being corrected (100 typed for 10): it is taken back
    -- by quantity, as far as those pieces were not sold today. What is beyond it, or on a later day, is a loss.
    select coalesce(sum(coalesce((g.data ->> 'entered_milli')::numeric,
             (a.data ->> 'qty_delta_milli')::numeric * abs((g.data ->> 'opening_minor')::numeric) / nullif((a.data ->> 'value_minor')::numeric, 0))), 0) into v_entered
    from public.audit_logs g
    join public.audit_logs a on a.org_id = g.org_id and a.entity_id = g.entity_id and a.action = 'inventory_adjustment' and a.data ->> 'key' = g.data ->> 'key'
    where g.org_id = p_org and g.action = 'stock_count_gain' and g.entity_id = p_product and g.data ->> 'currency' = v_cur and g.data ->> 'date' = p_date::text;
    if v_entered > 0 then
      select coalesce(-sum(m.qty_milli), 0) into v_sold
      from public.stock_movements m left join public.invoices i on i.id = m.invoice_id left join public.sales_returns r on r.id = m.sales_return_id
      where m.org_id = p_org and m.product_id = p_product and coalesce(r.return_date, case when i.kind = 'sales' then i.issue_date end) = p_date;
      v_entered := v_entered - greatest(v_sold, 0);
    end if;
    v_same := least(greatest(v_entered, 0), v_qty);
    v_in := -round(v_value * v_same / v_qty)::bigint;
    v_back := -(v_value + v_in); -- the part that is a loss, waiting to be found again
    perform public.note_stock_entry(p_org, p_product, p_key, v_cur, p_date, v_back, v_in, null, v_qty - v_same, -v_same);
  else
    -- Pieces found again take back what was written off for them, and no more; the others are goods entered.
    select * into x from public.item_cost_position(p_org, p_product, v_cur);
    v_same := least(greatest(x.lost, 0), v_qty);
    v_back := case when v_same = 0 then 0 else round(x.lost_minor * v_same / x.lost) end;
    v_in := v_value - v_back;
    perform public.note_stock_entry(p_org, p_product, p_key, v_cur, p_date, v_back, v_in, null, -v_same, v_qty - v_same);
  end if;
  if v_in <> 0 then
    v_entry := public.post_journal_entry(p_org, p_branch, p_date, 'Opening stock', btrim(p_key) || ':opening',
      jsonb_build_array(
        jsonb_build_object('account_id', case when v_in > 0 then v_cogs else v_opening end, 'currency', v_cur, 'debit', abs(v_in)::text, 'credit', '0'),
        jsonb_build_object('account_id', case when v_in > 0 then v_opening else v_cogs end, 'currency', v_cur, 'debit', '0', 'credit', abs(v_in)::text)));
  end if;
  perform public.settle_item_cost(p_org, p_branch, p_product, p_date, btrim(p_key));
  return v_result;
end $$;

CREATE OR REPLACE FUNCTION public.record_opening_stock(p_org uuid, p_branch uuid, p_product uuid, p_qty_milli text, p_unit_cost_minor text, p_date date, p_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'extensions', 'auth', 'pg_temp'
AS $function$
declare v_result jsonb; v_value bigint; v_settings public.org_settings%rowtype; v_currency text; v_entry uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_org::text || ':shop', 53));
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_qty_milli is null or p_qty_milli !~ '^[1-9][0-9]{0,18}$' then
    raise exception 'opening quantity must be positive' using errcode = '22023';
  end if;
  if p_key is null or length(btrim(p_key)) not between 1 and 120 then
    raise exception 'idempotency key is required' using errcode = '22023';
  end if;

  -- Stock layers, exact value and the inventory/COGS entry come from the tested adjustment path.
  v_result := public.inventory_adjustment_core(p_org, p_branch, p_product, p_qty_milli, p_unit_cost_minor,
    'Opening stock', p_date, btrim(p_key));
  v_value := coalesce((v_result->>'value_minor')::numeric, 0)::bigint;

  if v_value > 0 and not coalesce((v_result->>'replayed')::boolean, false) then
    select * into v_settings from public.org_settings where org_id = p_org;
    if not found or v_settings.cogs_account_id is null or v_settings.opening_balance_account_id is null then
      raise exception 'opening balance account is not configured' using errcode = '22023';
    end if;
    select currency into v_currency from public.products where id = p_product and org_id = p_org;
    -- Move the credit from cost of goods to opening balances: stock already owned is not income.
    v_entry := public.post_journal_entry(p_org, p_branch, p_date, 'Opening stock', btrim(p_key) || ':opening',
      jsonb_build_array(
        jsonb_build_object('account_id', v_settings.cogs_account_id, 'currency', v_currency, 'debit', v_value::text, 'credit', '0'),
        jsonb_build_object('account_id', v_settings.opening_balance_account_id, 'currency', v_currency, 'debit', '0', 'credit', v_value::text)));
    perform public.note_stock_entry(p_org, p_product, p_key, v_currency, p_date, 0, v_value, v_entry, 0, p_qty_milli::numeric);
  end if;
  return v_result || jsonb_build_object('opening_entry_id', v_entry);
end $function$;

-- After a purchase is cancelled or goods go back to a supplier or come back from a customer.
create function public.settle_returned_goods() returns trigger
language plpgsql security definer set search_path to 'public', 'extensions', 'pg_temp'
as $$
declare v_entry uuid; v_branch uuid; v_day date; r record; v_doc uuid;
begin
  if new.operation = 'cancel_purchase' then
    v_doc := (new.result ->> 'invoice_id')::uuid;
    select c.journal_entry_id into v_entry from public.operation_cancellations c where c.org_id = new.org_id and c.source_kind = 'purchase' and c.source_id = v_doc;
  elsif new.operation = 'purchase_return' then
    v_doc := (new.result ->> 'return_id')::uuid;
    select journal_entry_id into v_entry from public.purchase_returns where id = v_doc and org_id = new.org_id;
  else
    v_doc := (new.result ->> 'return_id')::uuid;
    select journal_entry_id into v_entry from public.sales_returns where id = v_doc and org_id = new.org_id;
  end if;
  select branch_id, entry_date into v_branch, v_day from public.journal_entries where id = v_entry;
  if v_day is null then return new; end if;
  for r in
    select distinct m.product_id from public.stock_movements m
    where m.org_id = new.org_id and v_doc = case new.operation when 'cancel_purchase' then m.invoice_id when 'purchase_return' then m.purchase_return_id else m.sales_return_id end
    order by 1
  loop
    perform public.settle_item_cost(new.org_id, v_branch, r.product_id, v_day, new.idempotency_key);
  end loop;
  return new;
end $$;
revoke all on function public.settle_returned_goods() from public, anon, authenticated;
create trigger operation_requests_settle_goods after insert on public.operation_requests
  for each row when (new.operation in ('cancel_purchase', 'purchase_return', 'sales_return')) execute function public.settle_returned_goods();
