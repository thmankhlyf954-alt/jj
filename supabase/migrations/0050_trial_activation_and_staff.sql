-- 0050: free trial, activation enforcement, staff by email, barcode products for cashiers.
--
-- 1. New shops get a trial (public.trial_period()). When a subscription has ended,
--    new journal entries are refused for app users until an activation code is redeemed.
--    period_end NULL keeps the old meaning (no expiry), so existing organizations are
--    not affected. Requests without an end-user JWT (SQL editor, restore jobs) are not
--    blocked, and nothing is ever deleted: an expired shop can still read its data.
-- 2. Owners/admins add an employee by the e-mail of an existing account and list staff.
-- 3. upsert_barcode_product lets every selling role save a scanned item under its barcode.
begin;

create or replace function public.trial_period() returns interval
language sql immutable set search_path = pg_catalog as $$ select interval '14 days' $$;

create or replace function public.enforce_active_subscription() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_end timestamptz; v_found boolean;
begin
  if auth.uid() is null then
    return new;
  end if;
  select s.period_end, true into v_end, v_found from public.subscriptions s where s.org_id = new.org_id;
  if v_found and v_end is not null and v_end < now() then
    raise exception 'subscription expired' using errcode = 'P0001',
      hint = 'Redeem an activation code to continue recording operations.';
  end if;
  return new;
end $$;

drop trigger if exists journal_entries_subscription_guard on public.journal_entries;
create trigger journal_entries_subscription_guard
  before insert on public.journal_entries
  for each row execute function public.enforce_active_subscription();

revoke all on function public.enforce_active_subscription() from public, anon, authenticated;

create or replace function public.create_organization(p_name text, p_base_currency text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid;
  v_branch uuid;
  v_cash_account uuid;
  v_receivable_account uuid;
  v_inventory_account uuid;
  v_input_tax_account uuid;
  v_payable_account uuid;
  v_output_tax_account uuid;
  v_opening_account uuid;
  v_sales_account uuid;
  v_cogs_account uuid;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  if p_name is null or length(btrim(p_name)) not between 2 and 200 then
    raise exception 'organization name must contain 2 to 200 characters' using errcode = '22023';
  end if;

  p_base_currency := upper(btrim(coalesce(p_base_currency, '')));
  if not exists (
    select 1
    from public.currencies c
    where c.code = p_base_currency
      and c.is_active
  ) then
    raise exception 'base currency is unknown or inactive' using errcode = '22023';
  end if;

  insert into public.organizations(name, base_currency)
  values (btrim(p_name), p_base_currency)
  returning id into v_org;

  insert into public.memberships(org_id, user_id, role)
  values (v_org, auth.uid(), 'owner');

  -- Every new shop starts with a free trial; afterwards an activation code extends it.
  insert into public.subscriptions(org_id, plan_code, period_end)
  values (v_org, 'free', now() + public.trial_period());

  insert into public.audit_logs(org_id, actor, action, entity, entity_id)
  values (v_org, auth.uid(), 'create', 'organization', v_org);

  -- One usable branch is created for the first transactions.
  insert into public.branches(org_id, name)
  values (v_org, 'الفرع الرئيسي')
  returning id into v_branch;

  -- Posting accounts only: no opening balances, invoices, stock or fake transactions.
  insert into public.accounts(org_id, code, name, type) values
    (v_org, '1000', 'الصندوق الرئيسي', 'asset'),
    (v_org, '1100', 'الحسابات البنكية', 'asset'),
    (v_org, '1200', 'ذمم العملاء', 'asset'),
    (v_org, '1300', 'المخزون', 'asset'),
    (v_org, '1400', 'ضريبة مدخلات قابلة للاسترداد', 'asset'),
    (v_org, '2000', 'ذمم الموردين', 'liability'),
    (v_org, '2100', 'ضرائب مستحقة', 'liability'),
    (v_org, '3000', 'حساب الأرصدة الافتتاحية', 'equity'),
    (v_org, '3100', 'رأس المال', 'equity'),
    (v_org, '4000', 'إيرادات المبيعات', 'revenue'),
    (v_org, '4100', 'إيرادات أخرى', 'revenue'),
    (v_org, '5000', 'تكلفة البضاعة المباعة', 'expense'),
    (v_org, '6000', 'المصروفات التشغيلية', 'expense');

  select id into v_cash_account from public.accounts where org_id = v_org and code = '1000';
  select id into v_receivable_account from public.accounts where org_id = v_org and code = '1200';
  select id into v_inventory_account from public.accounts where org_id = v_org and code = '1300';
  select id into v_input_tax_account from public.accounts where org_id = v_org and code = '1400';
  select id into v_payable_account from public.accounts where org_id = v_org and code = '2000';
  select id into v_output_tax_account from public.accounts where org_id = v_org and code = '2100';
  select id into v_opening_account from public.accounts where org_id = v_org and code = '3000';
  select id into v_sales_account from public.accounts where org_id = v_org and code = '4000';
  select id into v_cogs_account from public.accounts where org_id = v_org and code = '5000';

  -- A default cashbox is a view over the cash ledger account; its balance remains derived.
  insert into public.cashboxes(org_id, branch_id, name, currency, account_id)
  values (v_org, v_branch, 'الصندوق الرئيسي', p_base_currency, v_cash_account);

  -- Configure invoice posting so sales and purchases do not fail with missing accounts.
  insert into public.org_settings(
    org_id,
    receivable_account_id,
    payable_account_id,
    opening_balance_account_id,
    sales_account_id,
    tax_account_id,
    inventory_account_id,
    cogs_account_id,
    input_tax_account_id
  ) values (
    v_org,
    v_receivable_account,
    v_payable_account,
    v_opening_account,
    v_sales_account,
    v_output_tax_account,
    v_inventory_account,
    v_cogs_account,
    v_input_tax_account
  );

  -- Enable the base currency plus a useful starter set. All currencies remain
  -- individually selectable later from the full ISO currency catalogue.
  insert into public.organization_currencies(org_id, currency_code, enabled, is_default)
  select v_org, c.code, true, c.code = p_base_currency
  from public.currencies c
  where c.is_active
    and c.code = any(array[p_base_currency, 'USD', 'SYP', 'EUR', 'TRY', 'AED', 'SAR']::text[])
  on conflict (org_id, currency_code) do update
    set enabled = excluded.enabled,
        is_default = excluded.is_default;

  return v_org;
end;
$$;

revoke all on function public.create_organization(text, text) from public, anon;
grant execute on function public.create_organization(text, text) to authenticated;

create or replace function public.add_member_by_email(p_org uuid, p_email text, p_role public.member_role)
returns uuid
language plpgsql security definer set search_path = public, auth, pg_temp as $$
declare v_user uuid;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_email is null or length(btrim(p_email)) not between 3 and 320 then
    raise exception 'invalid email' using errcode = '22023';
  end if;
  select u.id into v_user from auth.users u where lower(u.email) = lower(btrim(p_email)) limit 1;
  if v_user is null then
    raise exception 'no account uses this email yet' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.memberships m where m.org_id = p_org and m.user_id = v_user) then
    raise exception 'already a member of this organization' using errcode = '23505';
  end if;
  perform public.add_member(p_org, v_user, p_role);
  return v_user;
end $$;

create or replace function public.list_members(p_org uuid)
returns table (user_id uuid, email text, role public.member_role, is_me boolean)
language plpgsql stable security definer set search_path = public, auth, pg_temp as $$
#variable_conflict use_column
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
    select m.user_id, u.email::text, m.role, m.user_id = auth.uid()
    from public.memberships m
    join auth.users u on u.id = m.user_id
    where m.org_id = p_org
    order by m.role, u.email;
end $$;

create or replace function public.upsert_barcode_product(
  p_org uuid, p_sku text, p_name text, p_currency text, p_price_minor text, p_cost_minor text, p_track_stock boolean
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, extensions, auth, pg_temp as $$
declare v_id uuid; v_price bigint; v_cost bigint;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant','cashier']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_sku is null or length(btrim(p_sku)) not between 1 and 64
     or p_name is null or length(btrim(p_name)) not between 1 and 200
     or p_currency is null or p_price_minor is null or p_cost_minor is null
     or p_price_minor !~ '^(0|[1-9][0-9]{0,18})$'
     or p_cost_minor !~ '^(0|[1-9][0-9]{0,18})$' then
    raise exception 'invalid barcode, product name, or amount' using errcode = '22023';
  end if;
  v_price := p_price_minor::bigint;
  v_cost := p_cost_minor::bigint;
  if not exists (select 1 from public.organization_currencies
                 where org_id = p_org and currency_code = upper(p_currency) and enabled) then
    raise exception 'product currency is not enabled for this organization' using errcode = '22023';
  end if;
  select id into v_id from public.products where org_id = p_org and sku = btrim(p_sku) for update;
  if v_id is null then
    insert into public.products(org_id, sku, name, currency, price_minor, cost_minor, track_stock)
    values (p_org, btrim(p_sku), btrim(p_name), upper(p_currency), v_price, v_cost, coalesce(p_track_stock, false))
    returning id into v_id;
  else
    -- An existing barcode keeps its identity; only empty prices are filled in.
    update public.products
      set price_minor = case when price_minor = 0 then v_price else price_minor end,
          cost_minor = case when cost_minor = 0 then v_cost else cost_minor end,
          is_active = true
    where id = v_id and org_id = p_org;
  end if;
  return jsonb_build_object('id', v_id);
end $$;

revoke all on function public.add_member_by_email(uuid, text, public.member_role),
  public.list_members(uuid),
  public.upsert_barcode_product(uuid, text, text, text, text, text, boolean) from public, anon;
grant execute on function public.add_member_by_email(uuid, text, public.member_role),
  public.list_members(uuid),
  public.upsert_barcode_product(uuid, text, text, text, text, text, boolean) to authenticated;

commit;
