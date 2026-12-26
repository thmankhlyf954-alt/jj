-- 0104: figures that did not agree, and figures a cashier could read.
--
-- 1. «مبيعات اليوم» counted a sale that was cancelled or returned; it now takes returns off, like the profit.
-- 2. The home data sent the profit, the revenue and the value of the stock to a cashier's phone (the screen
--    hid them). They are no longer sent, and the ledger lines and cost layers are not his to read.
-- 3. A customer's or supplier's statement knew only what was paid with the invoice itself: one paid later still
--    said «باقي». contact_invoice_rooms gives what is really left on each invoice, by the same rule as returns.

CREATE OR REPLACE FUNCTION public.get_shop_home(p_org uuid, p_currency text, p_day date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_exec jsonb; v_fin jsonb; v_boxes jsonb;
begin
  if p_org is null or p_currency is null or p_day is null then
    raise exception 'missing argument' using errcode = '22023';
  end if;
  v_exec := public.get_executive_dashboard(p_org, 30); -- refuses who may not see the shop
  -- A cashier sees the day without the profit and the boxes, as before.
  begin v_fin := public.get_financial_summary(p_org, p_day, p_day); exception when insufficient_privilege then v_fin := null; end;
  begin v_boxes := public.get_shop_boxes(p_org, p_currency); exception when insufficient_privilege then v_boxes := null; end;
  return (
    with sold as (
      select i.id, i.total_minor::numeric as total from public.v_invoices_safe i
      where i.org_id = p_org and i.kind = 'sales' and i.status = 'posted' and i.currency = p_currency and i.issue_date = p_day
    ), given_back as (
      -- Goods returned (or a sale cancelled) that day, whichever day they were sold: as in the profit of the day.
      select coalesce(sum(r.total_minor), 0)::numeric as total from public.sales_returns r
      where r.org_id = p_org and r.currency = p_currency and r.return_date = p_day
    ), items as (
      select p.id, p.name, p.track_stock from public.v_products_safe p where p.org_id = p_org and p.is_active
    ), stock as (
      select s.product_id, sum(s.qty_milli::numeric) as qty from public.v_stock_on_hand s where s.org_id = p_org group by s.product_id
    ), low as (
      select p.id, p.name, coalesce(s.qty, 0) as qty from items p left join stock s on s.product_id = p.id
      where p.track_stock and coalesce(s.qty, 0) <= 2000 order by p.id limit 8
    )
    select jsonb_build_object(
      'v', 1, 'org', p_org, 'currency', p_currency, 'day', p_day,
      'sales_minor', ((select coalesce(sum(total), 0) from sold) - (select total from given_back))::text,
      'sales_count', (select count(*) from sold s where s.total = 0
                      or s.total > coalesce((select sum(r.total_minor) from public.sales_returns r where r.org_id = p_org and r.invoice_id = s.id), 0)),
      'estimated', exists (select 1 from public.products p join public.invoice_lines l on l.product_id = p.id join public.invoices i on i.id = l.invoice_id
                           where p.org_id = p_org and p.is_active and not p.track_stock and i.org_id = p_org and i.kind = 'sales'
                             and i.status = 'posted' and i.currency = p_currency and i.issue_date = p_day),
      'low_stock', (select coalesce(jsonb_agg(jsonb_build_object('name', name, 'qty_milli', qty::text) order by id), '[]'::jsonb) from low),
      'store_financials', coalesce(v_exec -> 'store_financials', '[]'::jsonb),
      'accounts', case when v_fin is null then null else coalesce(v_fin -> 'accounts', '[]'::jsonb) end,
      'balances', (select coalesce(jsonb_agg(jsonb_build_object('contact_id', b.contact_id, 'name', b.name, 'phone', b.phone,
                     'account_side', b.account_side, 'currency', b.currency, 'balance_minor', b.balance_minor::text) order by b.contact_id, b.account_side), '[]'::jsonb)
                   from public.v_contact_balances b where b.org_id = p_org and b.currency = p_currency and b.account_side is not null),
      'linked', public.list_linked_debts(p_org),
      'boxes', v_boxes)
  );
end $function$;

CREATE OR REPLACE FUNCTION public.get_executive_dashboard(p_org uuid, p_stagnant_days integer DEFAULT 30)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'extensions', 'auth', 'pg_temp'
AS $function$
declare
  v_result jsonb;
begin
  if auth.uid() is null
     or not public.has_role(p_org, array['owner','admin','accountant','cashier','viewer']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_stagnant_days is null or p_stagnant_days < 1 or p_stagnant_days > 3650 then
    raise exception 'invalid stagnant day window' using errcode = '22023';
  end if;

  with ledger as (
    select jl.currency,
      coalesce(sum(case when a.type = 'revenue' then jl.credit - jl.debit else 0 end),0)::numeric as revenue,
      coalesce(sum(case when a.type = 'expense' then jl.debit - jl.credit else 0 end),0)::numeric as expense,
      coalesce(sum(jl.debit - jl.credit),0)::numeric as imbalance
    from public.journal_lines jl
    join public.accounts a on a.id = jl.account_id and a.org_id = jl.org_id
    where jl.org_id = p_org
    group by jl.currency
  ),
  cash as (
    select jl.currency, coalesce(sum(jl.debit - jl.credit),0)::numeric as amount
    from public.journal_lines jl
    join public.cashboxes cb on cb.account_id = jl.account_id and cb.org_id = jl.org_id
    where jl.org_id = p_org
    group by jl.currency
  ),
  receivables as (
    select ct.currency, coalesce(sum(ct.direction::numeric * ct.amount_minor),0)::numeric as amount
    from public.contact_transactions ct
    where ct.org_id = p_org and ct.account_side = 'receivable'
    group by ct.currency
  ),
  stock as (
    select p.currency,
      coalesce(round(sum(sm.qty_milli::numeric * sm.unit_cost_minor) / 1000),0)::numeric as amount
    from public.products p
    left join public.stock_movements sm
      on sm.org_id = p.org_id and sm.product_id = p.id
    where p.org_id = p_org and p.track_stock
    group by p.currency
  )
  select jsonb_build_object(
    'store_financials',
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'currency', oc.currency_code,
          'revenue', coalesce(l.revenue,0)::text,
          'expense', coalesce(l.expense,0)::text,
          'net_profit', (coalesce(l.revenue,0)-coalesce(l.expense,0))::text,
          'cash', coalesce(c.amount,0)::text,
          'inventory_value', coalesce(s.amount,0)::text,
          'receivables', coalesce(r.amount,0)::text,
          'imbalance', coalesce(l.imbalance,0)::text
        ) order by oc.is_default desc, oc.currency_code
      ),
      '[]'::jsonb
    ),
    'stagnant_draft_invoices',
    (select count(*) from public.invoices i
     where i.org_id = p_org and i.status = 'draft'
       and i.issue_date < public.shop_today() - p_stagnant_days)
  )
  into v_result
  from public.organization_currencies oc
  left join ledger l on l.currency = oc.currency_code
  left join cash c on c.currency = oc.currency_code
  left join receivables r on r.currency = oc.currency_code
  left join stock s on s.currency = oc.currency_code
  where oc.org_id = p_org and oc.enabled;

  -- What the shop earns and what its goods cost are not the cashier's to read, here or on the wire.
  if not public.has_role(p_org, array['owner','admin','accountant','viewer']::public.member_role[]) then
    v_result := jsonb_set(v_result, '{store_financials}', coalesce((
      select jsonb_agg(x.v - 'revenue' - 'expense' - 'net_profit' - 'inventory_value' order by x.n)
      from jsonb_array_elements(v_result -> 'store_financials') with ordinality x(v, n)), '[]'::jsonb));
  end if;

  return coalesce(v_result, jsonb_build_object('store_financials','[]'::jsonb,'stagnant_draft_invoices',0));
end;
$function$;

-- The balance of an entry is checked when the operation is committed, in the name of whoever made it. It must
-- see the lines whoever that is, or a cashier's own sale would be refused.
alter function public.check_entry_balanced() security definer;
revoke all on function public.check_entry_balanced() from public, anon, authenticated;

alter policy member_read on public.journal_lines
  using (org_id in (select public.member_org_ids(array['owner','admin','accountant','viewer']::public.member_role[])));
alter policy stock_cost_layers_read on public.stock_cost_layers
  using (org_id in (select public.member_org_ids(array['owner','admin','accountant','viewer']::public.member_role[])));

-- The newest 500 invoices with a debt; an invoice paid in full when it was made has nothing to ask about.
create function public.contact_invoice_rooms(p_org uuid, p_contact uuid, p_side text, p_currency text) returns jsonb
language plpgsql stable security definer set search_path = public, extensions, pg_temp as $$
begin
  if not public.has_role(p_org, array['owner','admin','accountant','cashier','viewer']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_object_agg(q.invoice, q.room::text) from (
      select t.source_id as invoice, (select coalesce(sum(d.room), 0) from public.invoice_debt_items(p_org, t.source_id) d) as room
      from public.contact_transactions t
      where t.org_id = p_org and t.contact_id = p_contact and t.account_side = p_side and t.currency = p_currency
        and t.source_type = 'invoice' and t.kind in ('sales_invoice', 'purchase_bill')
      order by t.created_at desc, t.id desc limit 500) q), '{}'::jsonb);
end $$;
revoke all on function public.contact_invoice_rooms(uuid, uuid, text, text) from public, anon;
grant execute on function public.contact_invoice_rooms(uuid, uuid, text, text) to authenticated;
