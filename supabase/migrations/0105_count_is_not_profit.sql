-- 0105: goods found by a stock count are not profit.
-- A count that raised the quantity was credited to the cost of goods sold, so a shop that entered its goods
-- through «جرد» saw a profit before selling anything. The increase now goes to the opening balances, like
-- goods entered with a new item. Only what an earlier count of the same item had written off as a loss is
-- given back to the cost of goods: the goods were found again, and the loss disappears. In the same way a quantity
-- entered by mistake and lowered the same day is taken back, and is not a loss.

-- The tested adjustment (stock layers, exact value, inventory/cost entry) stays as it is, for inner use only.
alter function public.record_inventory_adjustment(uuid, uuid, uuid, text, text, text, date, text) rename to inventory_adjustment_core;
revoke all on function public.inventory_adjustment_core(uuid, uuid, uuid, text, text, text, date, text) from public, anon, authenticated;

-- What each count did to the profit and to the opening balances: recovered_minor is negative for a loss and
-- positive for goods found again; opening_minor is positive for goods entered and negative for a slip taken back.
create function public.note_stock_entry(p_org uuid, p_product uuid, p_key text, p_currency text, p_date date, p_recovered bigint, p_opening bigint, p_entry uuid)
returns void language sql security definer set search_path to 'public', 'pg_temp'
as $$
  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
  values (p_org, auth.uid(), 'stock_count_gain', 'product', p_product,
          jsonb_build_object('key', btrim(p_key), 'currency', p_currency, 'date', p_date::text, 'recovered_minor', p_recovered::text, 'opening_minor', p_opening::text, 'opening_entry_id', p_entry));
$$;
revoke all on function public.note_stock_entry(uuid, uuid, text, text, date, bigint, bigint, uuid) from public, anon, authenticated;

create function public.record_inventory_adjustment(p_org uuid, p_branch uuid, p_product uuid, p_delta_qty_milli text, p_unit_cost_minor text, p_reason text, p_date date, p_key text)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog', 'public', 'extensions', 'auth', 'pg_temp'
as $$
declare
  v_result jsonb; v_value bigint; v_cur text; v_cogs uuid; v_opening uuid;
  v_since timestamptz; v_open_loss numeric; v_back bigint := 0; v_in bigint; v_entry uuid;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- Takes the shop's lock and answers a repeated key with its first result.
  v_result := public.inventory_adjustment_core(p_org, p_branch, p_product, p_delta_qty_milli, p_unit_cost_minor, p_reason, p_date, p_key);
  v_value := coalesce((v_result ->> 'value_minor')::numeric, 0)::bigint;
  -- The switch to the lira moves its own cost line to the balances account.
  if coalesce((v_result ->> 'replayed')::boolean, false) or v_value <= 0 or btrim(p_reason) = 'Switch to lira' then
    return v_result;
  end if;

  select currency into v_cur from public.products where id = p_product and org_id = p_org;
  select cogs_account_id, opening_balance_account_id into v_cogs, v_opening from public.org_settings where org_id = p_org;
  v_opening := coalesce(v_opening, public.owner_equity_account(p_org));

  if p_delta_qty_milli like '-%' then
    -- A quantity entered today and lowered today is a slip being corrected (100 typed for 10): what was
    -- entered is taken back, and only what is beyond it is a loss. On a later day a shortage is a loss.
    select greatest(coalesce(sum((a.data ->> 'opening_minor')::numeric), 0), 0) into v_open_loss
    from public.audit_logs a
    where a.org_id = p_org and a.action = 'stock_count_gain' and a.entity_id = p_product
      and a.data ->> 'currency' = v_cur and a.data ->> 'date' = p_date::text;
    v_in := -least(v_value, v_open_loss)::bigint;
    v_back := -(v_value + v_in); -- the part that is a loss, waiting to be found again
  else
    -- Goods found again give back what earlier counts wrote off, and no more. A purchase cancelled or
    -- returned after the write-off has settled its cost already, so losses before it are not given back.
    select max(m.created_at) into v_since
    from public.stock_movements m left join public.invoices i on i.id = m.invoice_id
    where m.org_id = p_org and m.product_id = p_product and m.qty_milli < 0 and (m.purchase_return_id is not null or i.kind = 'purchase');
    select -coalesce(sum(x.v), 0) into v_open_loss from (
      select (a.data ->> 'recovered_minor')::numeric as v
      from public.audit_logs a
      where a.org_id = p_org and a.action = 'stock_count_gain' and a.entity_id = p_product
        and a.data ->> 'currency' = v_cur and a.at > coalesce(v_since, '-infinity'::timestamptz)
      union all
      -- Losses written before this fix have no row of their own.
      select -(a.data ->> 'value_minor')::numeric
      from public.audit_logs a
      where a.org_id = p_org and a.action = 'inventory_adjustment' and a.entity_id = p_product and a.at > coalesce(v_since, '-infinity'::timestamptz)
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
revoke all on function public.record_inventory_adjustment(uuid, uuid, uuid, text, text, text, date, text) from public, anon;
grant execute on function public.record_inventory_adjustment(uuid, uuid, uuid, text, text, text, date, text) to authenticated, service_role;

create index if not exists audit_logs_stock_by_product_idx on public.audit_logs(org_id, entity_id) where action in ('inventory_adjustment', 'stock_count_gain');

-- Goods entered with a new item: the same as before, over the inner function.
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
    perform public.note_stock_entry(p_org, p_product, p_key, v_currency, p_date, 0, v_value, v_entry);
  end if;
  return v_result || jsonb_build_object('opening_entry_id', v_entry);
end $function$;

-- The counts already recorded: each increase that stands as profit is moved to the opening balances, on its
-- own day (or the first open day when the books are closed) and at its own exchange rate. Stock, cash and
-- debts do not change; nothing is edited or deleted. An increase after a write-off of the same item is kept
-- as goods found again (there is none today). Safe to run again: each count is moved once.
create function public.move_counted_gains() returns int language plpgsql set search_path to 'public', 'extensions', 'pg_temp'
as $$
declare r record; v_id uuid; v_day date; v_opening uuid; v_n int := 0;
begin
  for r in
    select a.data ->> 'key' as key, e.id, e.org_id, e.branch_id, e.entry_date, e.created_by, e.fx_quote, e.fx_rate, a.entity_id as product,
           l.currency, l.credit as value, s.cogs_account_id as cogs, s.opening_balance_account_id as opening, o.books_closed_through as closed,
           exists (select 1 from public.audit_logs w where w.org_id = a.org_id and w.action = 'inventory_adjustment' and w.entity_id = a.entity_id
                   and w.id < a.id and w.data ->> 'qty_delta_milli' like '-%') as after_loss
    from public.audit_logs a
    join public.journal_entries e on e.org_id = a.org_id and e.id = (a.data -> 'result' ->> 'journal_entry_id')::uuid
    join public.org_settings s on s.org_id = e.org_id
    join public.organizations o on o.id = e.org_id
    join public.journal_lines l on l.entry_id = e.id and l.account_id = s.cogs_account_id and l.credit > 0
    where a.action = 'inventory_adjustment' and (l.currency <> 'USD' or o.lira_since is null)
      and not exists (select 1 from public.journal_entries x where x.org_id = e.org_id and x.reverses_entry_id = e.id)
      and not exists (select 1 from public.journal_entries x where x.org_id = e.org_id and x.idempotency_key = (a.data ->> 'key') || ':opening')
      and not exists (select 1 from public.audit_logs g where g.org_id = a.org_id and g.action = 'stock_count_gain' and g.data ->> 'key' = a.data ->> 'key')
    order by a.id
  loop
    if r.after_loss then
      perform public.note_stock_entry(r.org_id, r.product, r.key, r.currency, r.entry_date, r.value, 0, null);
      continue;
    end if;
    v_day := greatest(r.entry_date, coalesce(r.closed + 1, r.entry_date));
    v_opening := coalesce(r.opening, public.owner_equity_account(r.org_id));
    insert into public.journal_entries(org_id, branch_id, entry_date, memo, idempotency_key, created_by, request_hash, fx_quote, fx_rate)
      values (r.org_id, r.branch_id, v_day, 'Opening stock', r.key || ':opening', r.created_by, extensions.digest('0105:' || r.id::text, 'sha256'), r.fx_quote, r.fx_rate)
      returning id into v_id;
    insert into public.journal_lines(entry_id, org_id, account_id, currency, debit, credit)
      values (v_id, r.org_id, r.cogs, r.currency, r.value, 0), (v_id, r.org_id, v_opening, r.currency, 0, r.value);
    perform public.note_stock_entry(r.org_id, r.product, r.key, r.currency, r.entry_date, 0, r.value, v_id);
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;
revoke all on function public.move_counted_gains() from public, anon, authenticated;
select public.move_counted_gains();
