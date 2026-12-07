-- 0074: a shop never stays without a cash box for its branch and currency.
--
-- Seen in production: a branch added later had no cash box, and a shop whose working currency
-- differed from its first currency had a box in the other currency only. Every cash operation
-- (sale, expense, payment) then failed with "matching cashbox is not configured".
-- ensure_shop_cashbox returns the box the app and the cash operations use (this branch's, else
-- the shop-wide one; 0075 makes expenses and debt collection choose the same way) and, only when
-- there is none, creates one on a new cash account of its own (a cash account holds one currency,
-- see guard_cashbox_historical_identity). It writes no ledger lines: a new box starts empty, and
-- the cash already in the drawer is recorded as opening cash from the till screen.

create or replace function public.ensure_shop_cashbox(p_org uuid, p_branch uuid, p_currency text)
returns uuid
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_cur text := upper(btrim(coalesce(p_currency, '')));
  v_box uuid;
  v_branch_name text;
  v_code text;
  v_account uuid;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant','cashier']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select name into v_branch_name from public.branches where id = p_branch and org_id = p_org;
  if not found then raise exception 'branch does not belong to this organization' using errcode = '22023'; end if;
  if not exists (select 1 from public.organization_currencies where org_id = p_org and currency_code = v_cur and enabled) then
    raise exception 'currency is not enabled' using errcode = '22023';
  end if;

  -- One creator at a time per shop, so two phones never make two boxes.
  perform pg_advisory_xact_lock(hashtextextended(p_org::text || ':cashbox', 74));
  select id into v_box from public.cashboxes
  where org_id = p_org and currency = v_cur and (branch_id = p_branch or branch_id is null)
  order by (branch_id = p_branch) desc nulls last limit 1;
  if v_box is not null then return v_box; end if;

  -- Creating a box is a setup change: only the owner and managers may do it.
  if not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'no cash box for this branch and currency; ask the owner to open the app once' using errcode = '22023';
  end if;

  select c.code into v_code
  from generate_series(1001, 1099) g, lateral (select g::text as code) c
  where not exists (select 1 from public.accounts a where a.org_id = p_org and a.code = c.code)
  order by g limit 1;
  if v_code is null then raise exception 'no free cash account code' using errcode = '22023'; end if;

  insert into public.accounts(org_id, code, name, type)
    values (p_org, v_code, left('صندوق ' || v_branch_name || ' ' || v_cur, 200), 'asset')
    returning id into v_account;
  insert into public.cashboxes(org_id, branch_id, name, currency, account_id)
    values (p_org, p_branch, left('صندوق ' || v_branch_name || ' ' || v_cur, 200), v_cur, v_account)
    returning id into v_box;
  return v_box;
end $$;

revoke all on function public.ensure_shop_cashbox(uuid, uuid, text) from public, anon;
grant execute on function public.ensure_shop_cashbox(uuid, uuid, text) to authenticated;
