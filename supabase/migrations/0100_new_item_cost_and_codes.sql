-- 0100: selling an item that is not in the stock yet.
--
-- 1. A barcode held by an item of another currency (left from before the shop moved to the lira) refused
--    every sale of it: the item is not on the screen, yet the scan was taken for it. The old item now
--    gives the code up (it keeps everything else), and an item typed earlier under the same name takes it.
-- 2. record_shop_sale_with_costs: the seller types what an unregistered item cost him. The goods enter the
--    stock at that cost (as the owner's, like opening stock) and leave it with the sale, in one operation,
--    so the profit is exact. The sale itself is recorded by record_shop_trade, with its key and replay.
-- Additive only: no row is changed by this file.
begin;
set local lock_timeout = '10s';

create function pg_temp.patch_0100(p_fn text, p_old text, p_new text) returns void language plpgsql as $$
declare f text; n int;
begin
  select pg_get_functiondef(oid) into strict f from pg_proc where pronamespace = 'public'::regnamespace and proname = p_fn;
  n := (length(f) - length(replace(f, p_old, ''))) / length(p_old);
  if n <> 1 then raise exception 'patch %: expected one match, found %', p_fn, n; end if;
  execute replace(f, p_old, p_new);
end $$;

-- 1.
create function public.free_foreign_code(p_org uuid, p_sku text, p_currency text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.products%rowtype; v_shop text;
begin
  select coalesce(default_currency, base_currency) into v_shop from public.organizations where id = p_org;
  -- Only for the currency the shop works in now.
  if v_shop is distinct from upper(p_currency) then return; end if;
  select * into v from public.products where org_id = p_org and sku = btrim(p_sku) for update;
  if not found or v.currency = upper(p_currency) then return; end if;
  update public.products set sku = 'OLD-' || v.currency || '-' || upper(substr(replace(v.id::text, '-', ''), 1, 12)) where id = v.id;
  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
    values (p_org, auth.uid(), 'barcode_freed', 'products', v.id, jsonb_build_object('sku', v.sku, 'currency', v.currency));
end $$;
revoke all on function public.free_foreign_code(uuid, text, text) from public, anon, authenticated;

select pg_temp.patch_0100('upsert_barcode_product', $o$  select id into v_id from public.products where org_id = p_org and sku = btrim(p_sku) for update;
$o$, $n$  perform public.free_foreign_code(p_org, p_sku, p_currency);
  select id into v_id from public.products where org_id = p_org and sku = btrim(p_sku) for update;
  if v_id is null then
    -- Typed by name before and never given a code: it is this item.
    select id into v_id from public.products
      where org_id = p_org and currency = upper(p_currency) and lower(name) = lower(btrim(p_name)) and sku like 'QK-%' and is_active
      order by id limit 1 for update;
    if v_id is not null then update public.products set sku = btrim(p_sku) where id = v_id; end if;
  end if;
$n$);
select pg_temp.patch_0100('save_product', $o$  if v_sku is not null and exists ($o$, $n$  if v_sku is not null then perform public.free_foreign_code(p_org, v_sku, p_currency); end if;
  if v_sku is not null and exists ($n$);

-- 2.
create function public.record_shop_sale_with_costs(
  p_org uuid, p_branch uuid, p_contact uuid, p_currency text, p_lines jsonb, p_paid_minor text, p_cashbox uuid, p_key text, p_issue_date date
) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  r record; v_p public.products%rowtype; v_have numeric; v_need numeric; v_left jsonb := '{}'; v_plain jsonb;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_key is null or length(btrim(p_key)) not between 8 and 100 then raise exception 'invalid idempotency key' using errcode = '22023'; end if;
  if p_issue_date is null then raise exception 'a date is needed' using errcode = '22023'; end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) not between 1 and 500 then
    raise exception 'between 1 and 500 lines are required' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_lines) e where jsonb_typeof(e) <> 'object'
             or coalesce(e->>'product_id', '') !~ '^[0-9a-fA-F-]{36}$' or coalesce(e->>'qty_milli', '') !~ '^[1-9][0-9]{0,15}$'
             or (e ? 'cost_minor' and coalesce(e->>'cost_minor', '') !~ '^[1-9][0-9]{0,17}$')) then
    raise exception 'invalid line' using errcode = '22023';
  end if;
  select jsonb_agg(e - 'cost_minor' order by o) into v_plain from jsonb_array_elements(p_lines) with ordinality t(e, o);

  -- The shop's lock first, as every money operation (0096); then a retry is only answered.
  perform pg_advisory_xact_lock(hashtextextended(p_org::text || ':shop', 53));
  if not exists (select 1 from public.operation_requests where org_id = p_org and idempotency_key = p_key) then
    if not exists (select 1 from public.branches where id = p_branch and org_id = p_org) then
      raise exception 'branch does not belong to this organization' using errcode = '22023';
    end if;
    for r in select o, (e->>'product_id')::uuid as product, (e->>'qty_milli')::numeric as qty, e->>'cost_minor' as cost
             from jsonb_array_elements(p_lines) with ordinality t(e, o) order by (e->>'product_id')::uuid, o loop
      select * into v_p from public.products where id = r.product and org_id = p_org for update;
      if not found then raise exception 'product does not belong to this organization' using errcode = '22023'; end if;
      if v_p.currency <> upper(p_currency) then raise exception 'invoice currency must match every product currency' using errcode = '22023'; end if;
      if not v_p.track_stock then
        -- An item the owner chose not to count (a service) stays so; one only typed in a sale starts counting.
        if r.cost is null or not v_p.stock_undecided then continue; end if;
        update public.products set track_stock = true, stock_undecided = false where id = v_p.id;
      end if;
      -- What is on the shelf goes first; only what is missing enters, at the cost typed.
      if v_left ? r.product::text then v_have := (v_left->>r.product::text)::numeric;
      else select coalesce(sum(m.qty_milli), 0) into v_have from public.stock_movements m
             where m.org_id = p_org and m.product_id = r.product and m.branch_id is not distinct from p_branch;
      end if;
      v_need := r.qty - greatest(v_have, 0);
      if v_need > 0 and r.cost is not null then
        perform public.record_opening_stock(p_org, p_branch, r.product, v_need::bigint::text, r.cost, p_issue_date, p_key || ':open:' || r.o);
        update public.products set cost_minor = r.cost::bigint where id = r.product and cost_minor = 0;
        v_have := v_have + v_need;
      end if;
      v_left := v_left || jsonb_build_object(r.product::text, v_have - r.qty);
    end loop;
  end if;
  -- Anything it refuses takes the goods entered above back with it: one transaction.
  return public.record_shop_trade(p_org, p_branch, 'sales', p_contact, p_currency, v_plain, p_paid_minor, p_cashbox, p_key, p_issue_date);
end $$;
revoke all on function public.record_shop_sale_with_costs(uuid, uuid, uuid, text, jsonb, text, uuid, text, date) from public, anon;
grant execute on function public.record_shop_sale_with_costs(uuid, uuid, uuid, text, jsonb, text, uuid, text, date) to authenticated;

commit;
