-- 0103: found while checking the shop with thousands of items and tens of thousands of invoices.
--
-- 1. get_shop_home compared every line sold that day with every item: 11 seconds for a very busy day.
--    It now starts from the few items without a counted stock. Same answer.
-- 2. save_product: an item opened before a new exchange rate and saved after it (its category, say) sent
--    back the old price. The app now sends no price when it was not touched, and the server keeps its own.
-- 3. upsert_quick_product: a name typed in a sale on a phone that did not know the item yet replaced the
--    saved selling price with the price of that one sale. It now only fills in a price nobody set.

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

CREATE OR REPLACE FUNCTION public.save_product(p_org uuid, p_id uuid, p_name text, p_sku text, p_category text, p_unit text, p_currency text, p_price_minor text, p_cost_minor text, p_track_stock boolean, p_min_qty_milli text, p_key text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'extensions', 'auth', 'pg_temp'
AS $function$
declare v_id uuid; v_sku text; v_unit text; v_cat text;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_name is null or length(btrim(p_name)) not between 1 and 200 then
    raise exception 'invalid product name' using errcode = '22023';
  end if;
  -- No price sent for a saved item: its price stays what the server has (a new rate may have moved it).
  if (p_price_minor is null and p_id is null) or p_price_minor !~ '^(0|[1-9][0-9]{0,18})$'
     or p_cost_minor is null or p_cost_minor !~ '^(0|[1-9][0-9]{0,18})$'
     or (p_min_qty_milli is not null and p_min_qty_milli !~ '^(0|[1-9][0-9]{0,18})$') then
    raise exception 'invalid product name or amount' using errcode = '22023';
  end if;
  v_unit := coalesce(nullif(btrim(p_unit), ''), 'unit');
  if length(v_unit) > 20 then raise exception 'invalid unit' using errcode = '22023'; end if;
  v_cat := nullif(btrim(coalesce(p_category, '')), '');
  v_sku := nullif(btrim(coalesce(p_sku, '')), '');
  if v_sku is not null and length(v_sku) > 64 then raise exception 'invalid barcode' using errcode = '22023'; end if;

  if p_key is not null and p_id is null then
    if length(btrim(p_key)) not between 8 and 120 then raise exception 'invalid idempotency key' using errcode = '22023'; end if;
    perform pg_advisory_xact_lock(hashtextextended(p_org::text || ':' || p_key, 52));
    select (result->>'id')::uuid into v_id from public.operation_requests where org_id = p_org and idempotency_key = p_key and operation = 'save_product';
    if found then return v_id; end if;
  end if;

  if v_sku is not null then perform public.free_foreign_code(p_org, v_sku, p_currency); end if;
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
    if p_key is not null then
      insert into public.operation_requests(org_id, idempotency_key, operation, request_hash, result, created_by)
        values (p_org, p_key, 'save_product', extensions.digest(convert_to(btrim(p_name), 'UTF8'), 'sha256'), jsonb_build_object('id', v_id), auth.uid());
    end if;
  else
    update public.products
      set name = btrim(p_name),
          sku = coalesce(v_sku, sku),
          unit = v_unit,
          price_minor = coalesce(p_price_minor::bigint, price_minor),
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
end $function$;

CREATE OR REPLACE FUNCTION public.upsert_quick_product(p_org uuid, p_name text, p_currency text, p_price_minor text, p_cost_minor text, p_track_stock boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'extensions', 'auth', 'pg_temp'
AS $function$
declare v_id uuid; v_sku text; v_price bigint; v_cost bigint;
begin
  if auth.uid() is null or not public.has_role(p_org,array['owner','admin','accountant','cashier']::public.member_role[]) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if p_name is null or length(btrim(p_name)) not between 1 and 200
     or p_currency is null or p_price_minor is null or p_cost_minor is null
     or p_price_minor !~ '^(0|[1-9][0-9]{0,18})$'
     or p_cost_minor !~ '^(0|[1-9][0-9]{0,18})$' then
    raise exception 'invalid product name or amount' using errcode='22023';
  end if;
  v_price:=p_price_minor::bigint; v_cost:=p_cost_minor::bigint;
  if not exists(select 1 from public.organization_currencies where org_id=p_org and currency_code=upper(p_currency) and enabled) then
    raise exception 'product currency is not enabled for this organization' using errcode='22023';
  end if;
  select id into v_id from public.products
  where org_id=p_org and currency=upper(p_currency) and lower(name)=lower(btrim(p_name))
  order by is_active desc,id limit 1 for update;
  if v_id is not null and not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    -- Filling in a price nobody set yet is allowed, as for barcodes (0063).
    update public.products set price_minor = case when price_minor = 0 then v_price else price_minor end, is_active = true
    where id = v_id and org_id = p_org;
  elsif v_id is not null then
    update public.products set price_minor=case when public.products.price_minor=0 then v_price else public.products.price_minor end,cost_minor=case when v_cost>0 then v_cost else public.products.cost_minor end,
      track_stock=(public.products.track_stock or coalesce(p_track_stock,false)),is_active=true
    where id=v_id and org_id=p_org;
  else
    v_sku:='QK-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,12));
    insert into public.products(org_id,sku,name,currency,price_minor,cost_minor,track_stock,stock_undecided)
    values(p_org,v_sku,btrim(p_name),upper(p_currency),v_price,v_cost,coalesce(p_track_stock,false),not coalesce(p_track_stock,false))
    returning id into v_id;
  end if;
  return jsonb_build_object('id',v_id);
end;
$function$;
