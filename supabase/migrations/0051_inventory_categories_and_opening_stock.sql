-- 0051: inventory for the shop interface.
-- 1. Products get a category (shop section) and an optional low-stock level.
-- 2. save_product creates or edits an item with validation in one place.
-- 3. record_opening_stock records stock that was already on the shelf when the shop
--    started: inventory against opening balances, so it never shows as profit.
-- 4. A product sold before tracking was switched on (invoice lines, no stock movements)
--    may now switch tracking on; switching it off after stock history stays forbidden.
begin;

alter table public.products
  add column if not exists category text,
  add column if not exists min_qty_milli bigint;
alter table public.products drop constraint if exists products_category_len;
alter table public.products add constraint products_category_len
  check (category is null or length(btrim(category)) between 1 and 60);
alter table public.products drop constraint if exists products_min_qty_nonnegative;
alter table public.products add constraint products_min_qty_nonnegative
  check (min_qty_milli is null or min_qty_milli >= 0);
create index if not exists products_org_category_idx on public.products (org_id, category);

create or replace view public.v_products_safe
with (security_invoker = true) as
select
  p.id, p.org_id, p.sku, p.name, p.unit, p.currency,
  p.price_minor::text as price_minor,
  p.cost_minor::text as cost_minor,
  p.tax_bp, p.track_stock, p.is_active,
  p.category,
  p.min_qty_milli::text as min_qty_milli
from public.products p;

create or replace function public.guard_product_inventory_identity()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_has_movements boolean;
  v_has_lines boolean;
begin
  if new.currency is not distinct from old.currency
     and new.track_stock is not distinct from old.track_stock then
    return new;
  end if;

  select exists (select 1 from public.stock_movements sm where sm.org_id = old.org_id and sm.product_id = old.id)
    into v_has_movements;
  select exists (select 1 from public.invoice_lines il where il.org_id = old.org_id and il.product_id = old.id)
    into v_has_lines;

  if (v_has_movements or v_has_lines) and new.currency is distinct from old.currency then
    raise exception
      'product currency cannot change after stock movements or invoice lines exist; create a new product in the intended currency'
      using errcode = '55000';
  end if;

  -- Switching tracking ON for an item that never moved stock hides nothing; past sales
  -- simply had no cost of goods. Switching it OFF, or any change after stock movements,
  -- would hide or reinterpret on-hand value.
  if new.track_stock is distinct from old.track_stock
     and (v_has_movements or (v_has_lines and not new.track_stock)) then
    raise exception
      'stock tracking cannot be toggled after stock movements or invoice lines exist; preserve the product history'
      using errcode = '55000';
  end if;

  return new;
end;
$function$;

create or replace function public.save_product(
  p_org uuid, p_id uuid, p_name text, p_sku text, p_category text, p_unit text,
  p_currency text, p_price_minor text, p_cost_minor text, p_track_stock boolean, p_min_qty_milli text
) returns uuid
language plpgsql security definer set search_path = pg_catalog, public, extensions, auth, pg_temp as $$
declare v_id uuid; v_sku text; v_unit text; v_cat text;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_name is null or length(btrim(p_name)) not between 1 and 200 then
    raise exception 'invalid product name' using errcode = '22023';
  end if;
  if p_price_minor is null or p_price_minor !~ '^(0|[1-9][0-9]{0,18})$'
     or p_cost_minor is null or p_cost_minor !~ '^(0|[1-9][0-9]{0,18})$'
     or (p_min_qty_milli is not null and p_min_qty_milli !~ '^(0|[1-9][0-9]{0,18})$') then
    raise exception 'invalid product name or amount' using errcode = '22023';
  end if;
  v_unit := coalesce(nullif(btrim(p_unit), ''), 'unit');
  if length(v_unit) > 20 then raise exception 'invalid unit' using errcode = '22023'; end if;
  v_cat := nullif(btrim(coalesce(p_category, '')), '');
  v_sku := nullif(btrim(coalesce(p_sku, '')), '');
  if v_sku is not null and length(v_sku) > 64 then raise exception 'invalid barcode' using errcode = '22023'; end if;

  if v_sku is not null and exists (
    select 1 from public.products where org_id = p_org and sku = v_sku and (p_id is null or id <> p_id)
  ) then
    raise exception 'barcode already used by another item' using errcode = '23505';
  end if;

  if p_id is null then
    if not exists (select 1 from public.organization_currencies
                   where org_id = p_org and currency_code = upper(p_currency) and enabled) then
      raise exception 'product currency is not enabled for this organization' using errcode = '22023';
    end if;
    insert into public.products(org_id, sku, name, unit, currency, price_minor, cost_minor, track_stock, category, min_qty_milli)
    values (p_org, coalesce(v_sku, 'QK-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))),
            btrim(p_name), v_unit, upper(p_currency), p_price_minor::bigint, p_cost_minor::bigint,
            coalesce(p_track_stock, true), v_cat, p_min_qty_milli::bigint)
    returning id into v_id;
  else
    update public.products
      set name = btrim(p_name),
          sku = coalesce(v_sku, sku),
          unit = v_unit,
          price_minor = p_price_minor::bigint,
          cost_minor = p_cost_minor::bigint,
          track_stock = coalesce(p_track_stock, track_stock),
          category = v_cat,
          min_qty_milli = p_min_qty_milli::bigint,
          is_active = true
    where id = p_id and org_id = p_org
    returning id into v_id;
    if v_id is null then raise exception 'product not found' using errcode = 'P0002'; end if;
  end if;
  return v_id;
end $$;

create or replace function public.record_opening_stock(
  p_org uuid, p_branch uuid, p_product uuid, p_qty_milli text, p_unit_cost_minor text, p_date date, p_key text
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, extensions, auth, pg_temp as $$
declare v_result jsonb; v_value bigint; v_settings public.org_settings%rowtype; v_currency text; v_entry uuid;
begin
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
  v_result := public.record_inventory_adjustment(p_org, p_branch, p_product, p_qty_milli, p_unit_cost_minor,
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
end $$;

revoke all on function public.save_product(uuid, uuid, text, text, text, text, text, text, text, boolean, text),
  public.record_opening_stock(uuid, uuid, uuid, text, text, date, text) from public, anon;
grant execute on function public.save_product(uuid, uuid, text, text, text, text, text, text, text, boolean, text),
  public.record_opening_stock(uuid, uuid, uuid, text, text, date, text) to authenticated;

commit;
