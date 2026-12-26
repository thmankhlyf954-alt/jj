-- 0105: goods found by a stock count are not profit.
-- A count that raised the quantity was credited to the cost of goods sold, so a shop that entered its goods
-- through «جرد» saw a profit before selling anything. The increase now goes to the opening balances, like
-- goods entered with a new item. Only what an earlier count of the same item had written off as a loss is
-- given back to the cost of goods: the goods were found again, and the loss disappears.

-- The tested adjustment (stock layers, exact value, inventory/cost entry) stays as it is, for inner use only.
alter function public.record_inventory_adjustment(uuid, uuid, uuid, text, text, text, date, text) rename to inventory_adjustment_core;
revoke all on function public.inventory_adjustment_core(uuid, uuid, uuid, text, text, text, date, text) from public, anon, authenticated;

create function public.record_inventory_adjustment(p_org uuid, p_branch uuid, p_product uuid, p_delta_qty_milli text, p_unit_cost_minor text, p_reason text, p_date date, p_key text)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog', 'public', 'extensions', 'auth', 'pg_temp'
as $$
declare
  v_result jsonb; v_value bigint; v_cur text; v_cogs uuid; v_opening uuid;
  v_lost numeric; v_found numeric; v_back bigint; v_in bigint; v_entry uuid;
begin
  -- Checks the role, takes the shop's lock and answers a repeated key with its first result.
  v_result := public.inventory_adjustment_core(p_org, p_branch, p_product, p_delta_qty_milli, p_unit_cost_minor, p_reason, p_date, p_key);
  v_value := coalesce((v_result ->> 'value_minor')::numeric, 0)::bigint;
  if coalesce((v_result ->> 'replayed')::boolean, false) or p_delta_qty_milli like '-%' or v_value <= 0 then
    return v_result;
  end if;

  select currency into v_cur from public.products where id = p_product and org_id = p_org;
  select cogs_account_id, opening_balance_account_id into v_cogs, v_opening from public.org_settings where org_id = p_org;
  v_opening := coalesce(v_opening, public.owner_equity_account(p_org));

  -- What earlier counts of this item wrote off in this currency, less what was found again since.
  select coalesce(sum((a.data ->> 'value_minor')::numeric), 0) into v_lost
  from public.audit_logs a
  where a.org_id = p_org and a.action = 'inventory_adjustment' and a.entity_id = p_product
    and a.data ->> 'qty_delta_milli' like '-%' and a.data ->> 'reason' <> 'Switch to lira'
    and exists (select 1 from public.journal_lines l where l.entry_id = (a.data -> 'result' ->> 'journal_entry_id')::uuid and l.currency = v_cur);
  select coalesce(sum((a.data ->> 'recovered_minor')::numeric), 0) into v_found
  from public.audit_logs a
  where a.org_id = p_org and a.action = 'stock_count_gain' and a.entity_id = p_product and a.data ->> 'currency' = v_cur;
  v_back := least(v_value, greatest(v_lost - v_found, 0))::bigint;
  v_in := v_value - v_back;

  if v_in > 0 then
    v_entry := public.post_journal_entry(p_org, p_branch, p_date, 'Opening stock', btrim(p_key) || ':opening',
      jsonb_build_array(
        jsonb_build_object('account_id', v_cogs, 'currency', v_cur, 'debit', v_in::text, 'credit', '0'),
        jsonb_build_object('account_id', v_opening, 'currency', v_cur, 'debit', '0', 'credit', v_in::text)));
  end if;
  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
    values (p_org, auth.uid(), 'stock_count_gain', 'product', p_product,
            jsonb_build_object('key', btrim(p_key), 'currency', v_cur, 'recovered_minor', v_back::text, 'opening_minor', v_in::text, 'opening_entry_id', v_entry));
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

  if v_value > 0 then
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
  end if;
  return v_result || jsonb_build_object('opening_entry_id', v_entry);
end $function$;

-- The counts already recorded: each increase that stands as profit is moved to the opening balances, on its
-- own day (or the first open day when the books are closed). Stock, cash and debts do not change; nothing is
-- edited or deleted. An item with an earlier write-off is left alone (there is none today).
create function public.move_counted_gains() returns int language plpgsql set search_path to 'public', 'extensions', 'pg_temp'
as $$
declare r record; v_id uuid; v_n int := 0;
begin
  for r in
    select e.id, e.org_id, e.branch_id, e.entry_date, e.idempotency_key, e.created_by, a.entity_id as product, l.currency, l.credit as value,
           s.cogs_account_id as cogs, s.opening_balance_account_id as opening, o.books_closed_through as closed
    from public.audit_logs a
    join public.journal_entries e on e.org_id = a.org_id and e.id = (a.data -> 'result' ->> 'journal_entry_id')::uuid
    join public.org_settings s on s.org_id = e.org_id
    join public.organizations o on o.id = e.org_id
    join public.journal_lines l on l.entry_id = e.id and l.account_id = s.cogs_account_id and l.credit > 0
    where a.action = 'inventory_adjustment' and e.idempotency_key like '%:ledger' and s.opening_balance_account_id is not null
      and (l.currency <> 'USD' or o.lira_since is null)
      and not exists (select 1 from public.journal_entries x where x.org_id = e.org_id and x.reverses_entry_id = e.id)
      and not exists (select 1 from public.journal_entries x where x.org_id = e.org_id
                      and x.idempotency_key = left(e.idempotency_key, length(e.idempotency_key) - 7) || ':opening')
      and not exists (select 1 from public.audit_logs w where w.org_id = a.org_id and w.action = 'inventory_adjustment' and w.entity_id = a.entity_id
                      and w.id < a.id and w.data ->> 'qty_delta_milli' like '-%')
      and not exists (select 1 from public.audit_logs g where g.org_id = a.org_id and g.action = 'stock_count_gain' and g.data ->> 'key' = a.data ->> 'key')
    order by a.id
  loop
    insert into public.journal_entries(org_id, branch_id, entry_date, memo, idempotency_key, created_by, request_hash)
      values (r.org_id, r.branch_id, greatest(r.entry_date, coalesce(r.closed + 1, r.entry_date)), 'Opening stock',
              left(r.idempotency_key, length(r.idempotency_key) - 7) || ':opening', r.created_by, extensions.digest('0105:' || r.id::text, 'sha256'))
      returning id into v_id;
    insert into public.journal_lines(entry_id, org_id, account_id, currency, debit, credit)
      values (v_id, r.org_id, r.cogs, r.currency, r.value, 0), (v_id, r.org_id, r.opening, r.currency, 0, r.value);
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;
revoke all on function public.move_counted_gains() from public, anon, authenticated;
select public.move_counted_gains();
