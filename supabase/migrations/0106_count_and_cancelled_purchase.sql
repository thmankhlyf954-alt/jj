-- 0106: two rare ways a stock count could still leave a false profit or loss (after 0105).
-- 1. A slip corrected the same day is matched by quantity: when older goods had another cost, the difference
--    between the two costs showed as a loss (or a profit).
create or replace function public.record_inventory_adjustment(p_org uuid, p_branch uuid, p_product uuid, p_delta_qty_milli text, p_unit_cost_minor text, p_reason text, p_date date, p_key text)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog', 'public', 'extensions', 'auth', 'pg_temp'
as $$
declare
  v_result jsonb; v_value bigint; v_cur text; v_cogs uuid; v_opening uuid;
  v_open_loss numeric; v_entered numeric; v_back bigint := 0; v_in bigint; v_entry uuid;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- Takes the shop's lock and answers a repeated key with its first result.
  v_result := public.inventory_adjustment_core(p_org, p_branch, p_product, p_delta_qty_milli, p_unit_cost_minor, p_reason, p_date, p_key);
  v_value := coalesce((v_result ->> 'value_minor')::numeric, 0)::bigint;
  -- The switch to the lira moves its own cost line to the balances account.
  select currency into v_cur from public.products where id = p_product and org_id = p_org;
  if coalesce((v_result ->> 'replayed')::boolean, false) or v_value <= 0
     or (btrim(p_reason) = 'Switch to lira' and v_cur = 'USD' and p_delta_qty_milli like '-%') then
    return v_result;
  end if;

  select cogs_account_id, opening_balance_account_id into v_cogs, v_opening from public.org_settings where org_id = p_org;
  v_opening := coalesce(v_opening, public.owner_equity_account(p_org));

  if p_delta_qty_milli like '-%' then
    -- A quantity entered today and lowered today is a slip being corrected (100 typed for 10). It is taken
    -- back by quantity, whatever the goods that leave had cost, and only what is beyond it is a loss. On a
    -- later day a shortage is a loss.
    select greatest(coalesce(sum((a.data ->> 'qty_delta_milli')::numeric * abs((g.data ->> 'opening_minor')::numeric)
                                 / nullif((a.data ->> 'value_minor')::numeric, 0)), 0), 0) into v_entered
    from public.audit_logs g
    join public.audit_logs a on a.org_id = g.org_id and a.entity_id = g.entity_id and a.action = 'inventory_adjustment' and a.data ->> 'key' = g.data ->> 'key'
    where g.org_id = p_org and g.action = 'stock_count_gain' and g.entity_id = p_product
      and g.data ->> 'currency' = v_cur and g.data ->> 'date' = p_date::text;
    v_in := -round(v_value * least(v_entered / abs(p_delta_qty_milli::numeric), 1))::bigint;
    v_back := -(v_value + v_in); -- the part that is a loss, waiting to be found again
  else
    -- Goods found again give back what earlier counts wrote off, and no more. What a cancelled or returned
    -- purchase has already given back is counted too (settle_counted_purchase, below).
    select -coalesce(sum(x.v), 0) into v_open_loss from (
      select (a.data ->> 'recovered_minor')::numeric as v
      from public.audit_logs a
      where a.org_id = p_org and a.action = 'stock_count_gain' and a.entity_id = p_product
        and a.data ->> 'currency' = v_cur
      union all
      -- Losses written before this fix have no row of their own.
      select -(a.data ->> 'value_minor')::numeric
      from public.audit_logs a
      where a.org_id = p_org and a.action = 'inventory_adjustment' and a.entity_id = p_product
        and a.data ->> 'qty_delta_milli' like '-%' and a.data ->> 'reason' <> 'Switch to lira'
        and exists (select 1 from public.journal_lines l where l.entry_id = (a.data -> 'result' ->> 'journal_entry_id')::uuid and l.currency = v_cur)
        and not exists (select 1 from public.audit_logs g where g.org_id = a.org_id and g.entity_id = a.entity_id and g.action = 'stock_count_gain' and g.data ->> 'key' = a.data ->> 'key')
        and a.data ->> 'key' <> btrim(p_key)) x;
    v_back := least(v_value, greatest(v_open_loss, 0))::bigint;
    v_in := v_value - v_back;
  end if;

  if v_in <> 0 then
    v_entry := public.post_journal_entry(p_org, p_branch, p_date, 'Opening stock', btrim(p_key) || ':opening',
      jsonb_build_array(
        jsonb_build_object('account_id', case when v_in > 0 then v_cogs else v_opening end, 'currency', v_cur, 'debit', abs(v_in)::text, 'credit', '0'),
        jsonb_build_object('account_id', case when v_in > 0 then v_opening else v_cogs end, 'currency', v_cur, 'debit', '0', 'credit', abs(v_in)::text)));
  end if;
  perform public.note_stock_entry(p_org, p_product, p_key, v_cur, p_date, v_back, v_in, v_entry);
  return v_result;
end $$;

-- 2. Goods of a purchase that a count took off the shelf and later settled (a slip, or goods found again) leave
--    no loss. When that purchase was then cancelled or returned, the gap between its cost and the cost of the
--    goods that went back in their place was still given to the profit. Only the part that answers a loss still
--    standing belongs there; the rest goes to the opening balances. Goods that were sold are not touched.
create function public.settle_counted_purchase() returns trigger
language plpgsql security definer set search_path to 'public', 'extensions', 'pg_temp'
as $$
declare
  v_inv public.invoices%rowtype; v_ret uuid; v_day date; v_set public.org_settings%rowtype; v_opening uuid;
  v_gap numeric; v_loss numeric; v_move bigint; v_total bigint := 0; v_entry uuid; v_notes jsonb := '[]'::jsonb;
  r record; n jsonb;
begin
  if new.operation = 'cancel_purchase' then
    select * into v_inv from public.invoices where id = (new.result ->> 'invoice_id')::uuid and org_id = new.org_id;
  elsif new.operation = 'purchase_return' then
    v_ret := (new.result ->> 'return_id')::uuid;
    select i.* into v_inv from public.invoices i join public.purchase_returns pr on pr.invoice_id = i.id where pr.id = v_ret and i.org_id = new.org_id;
  end if;
  if v_inv.id is null then return new; end if;
  select entry_date into v_day from public.journal_entries where id = (new.result ->> 'journal_entry_id')::uuid;

  for r in
    select m.product_id,
      -- taken off by counts, sold, and what replaced them now
      sum(-m.qty_milli) filter (where m.qty_milli < 0 and m.source_invoice_id = v_inv.id and m.invoice_id is null and m.purchase_return_id is null and m.transfer_id is null) as counted,
      sum(-m.qty_milli::numeric * m.unit_cost_minor / 1000) filter (where m.qty_milli < 0 and m.source_invoice_id = v_inv.id and m.invoice_id is null and m.purchase_return_id is null and m.transfer_id is null) as counted_value,
      sum(-m.qty_milli) filter (where m.qty_milli < 0 and m.source_invoice_id = v_inv.id and m.invoice_id is distinct from v_inv.id and m.invoice_id is not null) as sold,
      sum(-m.qty_milli) filter (where m.qty_milli < 0 and m.source_invoice_id is distinct from v_inv.id
        and ((v_ret is null and m.invoice_id = v_inv.id) or m.purchase_return_id = v_ret)) as instead,
      sum(-m.qty_milli::numeric * m.unit_cost_minor / 1000) filter (where m.qty_milli < 0 and m.source_invoice_id is distinct from v_inv.id
        and ((v_ret is null and m.invoice_id = v_inv.id) or m.purchase_return_id = v_ret)) as instead_value
    from public.stock_movements m
    where m.org_id = new.org_id and m.product_id in (select product_id from public.stock_movements where org_id = new.org_id and invoice_id = v_inv.id)
    group by m.product_id order by m.product_id
  loop
    if coalesce(r.counted, 0) = 0 or coalesce(r.instead, 0) = 0 then continue; end if;
    v_gap := (r.counted_value / r.counted - r.instead_value / r.instead) * r.instead * r.counted / (r.counted + coalesce(r.sold, 0));
    select greatest(-coalesce(sum((a.data ->> 'recovered_minor')::numeric), 0), 0) into v_loss
    from public.audit_logs a where a.org_id = new.org_id and a.action = 'stock_count_gain' and a.entity_id = r.product_id and a.data ->> 'currency' = v_inv.currency;
    v_move := case when v_gap > 0 then round(greatest(v_gap - v_loss, 0)) when v_loss = 0 then round(v_gap) else 0 end;
    -- The rest of the gap answers the loss: that much of it is settled (or, when dearer goods replaced them, added).
    if v_move = 0 and round(v_gap) = 0 then continue; end if;
    v_total := v_total + v_move;
    v_notes := v_notes || jsonb_build_object('p', r.product_id, 'v', v_move, 'l', round(v_gap)::bigint - v_move);
  end loop;
  if jsonb_array_length(v_notes) = 0 then return new; end if;

  select * into v_set from public.org_settings where org_id = new.org_id;
  v_opening := coalesce(v_set.opening_balance_account_id, public.owner_equity_account(new.org_id));
  if v_total <> 0 then
    v_entry := public.post_journal_entry(new.org_id, v_inv.branch_id, v_day, 'Opening stock', new.idempotency_key || ':counted',
      jsonb_build_array(
        jsonb_build_object('account_id', case when v_total > 0 then v_set.cogs_account_id else v_opening end, 'currency', v_inv.currency, 'debit', abs(v_total)::text, 'credit', '0'),
        jsonb_build_object('account_id', case when v_total > 0 then v_opening else v_set.cogs_account_id end, 'currency', v_inv.currency, 'debit', '0', 'credit', abs(v_total)::text)));
  end if;
  for n in select * from jsonb_array_elements(v_notes) loop
    perform public.note_stock_entry(new.org_id, (n ->> 'p')::uuid, new.idempotency_key || ':counted', v_inv.currency, null, (n ->> 'l')::bigint, (n ->> 'v')::bigint, v_entry);
  end loop;
  return new;
end $$;
revoke all on function public.settle_counted_purchase() from public, anon, authenticated;
create trigger operation_requests_settle_counted after insert on public.operation_requests
  for each row when (new.operation in ('cancel_purchase', 'purchase_return')) execute function public.settle_counted_purchase();
