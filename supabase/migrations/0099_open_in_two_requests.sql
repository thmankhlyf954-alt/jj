-- 0099: the app opens with two requests instead of about fifteen (weak lines).
--
-- Both functions only read, as the caller: every table and view is read under its own row security,
-- and the figures come from the same functions the app called one by one. Nothing existing changes.
begin;
set local lock_timeout = '10s';

-- The shops of the signed-in user with what a screen needs to start: role, currency, branches, boxes, plan.
create function public.get_shop_start() returns jsonb
language sql stable security invoker set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'v', 1,
    'is_owner', public.is_platform_owner(),
    'shops', coalesce((
      select jsonb_agg(jsonb_build_object(
        'org_id', m.org_id, 'role', m.role, 'name', o.name, 'base_currency', o.base_currency, 'default_currency', o.default_currency,
        'currencies', (select coalesce(jsonb_object_agg(c.code, c.decimals), '{}'::jsonb) from public.currencies c
                       where c.code in (o.default_currency, o.base_currency)),
        'branches', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name) order by b.name), '[]'::jsonb)
                     from public.branches b where b.org_id = m.org_id),
        'cashboxes', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'branch_id', x.branch_id, 'currency', x.currency)), '[]'::jsonb)
                      from public.cashboxes x where x.org_id = m.org_id),
        'subscription', (select jsonb_build_object('plan_code', s.plan_code, 'period_end', s.period_end)
                         from public.subscriptions s where s.org_id = m.org_id)))
      from (select org_id, role from public.memberships where user_id = (select auth.uid()) limit 100) m
      left join public.organizations o on o.id = m.org_id), '[]'::jsonb))
$$;

-- The figures of the first screen: today, the debts and the boxes, all of one moment.
create function public.get_shop_home(p_org uuid, p_currency text, p_day date) returns jsonb
language plpgsql stable security invoker set search_path = public, pg_temp as $$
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
      'sales_minor', (select coalesce(sum(total), 0)::text from sold),
      'sales_count', (select count(*) from sold),
      'estimated', exists (select 1 from public.invoice_lines l join sold on sold.id = l.invoice_id
                           join items p on p.id = l.product_id where not p.track_stock),
      'low_stock', (select coalesce(jsonb_agg(jsonb_build_object('name', name, 'qty_milli', qty::text) order by id), '[]'::jsonb) from low),
      'store_financials', coalesce(v_exec -> 'store_financials', '[]'::jsonb),
      'accounts', case when v_fin is null then null else coalesce(v_fin -> 'accounts', '[]'::jsonb) end,
      'balances', (select coalesce(jsonb_agg(jsonb_build_object('contact_id', b.contact_id, 'name', b.name, 'phone', b.phone,
                     'account_side', b.account_side, 'currency', b.currency, 'balance_minor', b.balance_minor::text) order by b.contact_id, b.account_side), '[]'::jsonb)
                   from public.v_contact_balances b where b.org_id = p_org and b.currency = p_currency and b.account_side is not null),
      'linked', public.list_linked_debts(p_org),
      'boxes', v_boxes)
  );
end $$;

revoke all on function public.get_shop_start() from public, anon;
revoke all on function public.get_shop_home(uuid, text, date) from public, anon;
grant execute on function public.get_shop_start() to authenticated;
grant execute on function public.get_shop_home(uuid, text, date) to authenticated;

commit;
