-- 0060: cartons (الكرتونة).
--
-- An item may record how many pieces come in one carton (pack_size). Stock, cost, invoices and
-- the ledger stay in pieces: buying N cartons is sent by the app to record_shop_trade as
-- N × pack_size pieces, with the carton price spread over the pieces exactly (an integer piece
-- price, and a "+1" line for the remainder) so the purchase total equals cartons × carton price
-- to the last minor unit. Nothing here changes an accounting formula; it only stores the size.

alter table public.products
  add column pack_size integer,
  add constraint products_pack_size_range check (pack_size is null or pack_size between 2 and 100000);

create or replace view public.v_products_safe
with (security_invoker = true) as
select
  p.id, p.org_id, p.sku, p.name, p.unit, p.currency,
  p.price_minor::text as price_minor,
  p.cost_minor::text as cost_minor,
  p.tax_bp, p.track_stock, p.is_active,
  p.category,
  p.min_qty_milli::text as min_qty_milli,
  p.list_currency,
  p.list_price_minor::text as list_price_minor,
  p.pack_size
from public.products p;

-- Sets (or clears, with p_pack null) the number of pieces in one carton of a product.
create function public.set_product_pack(p_org uuid, p_product uuid, p_pack text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_old integer;
  v_new integer;
  v_unit text;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_pack is not null and p_pack !~ '^[1-9][0-9]{0,5}$' then
    raise exception 'invalid pack size' using errcode = '22023';
  end if;
  v_new := p_pack::integer;
  if v_new is not null and v_new not between 2 and 100000 then
    raise exception 'a carton holds between 2 and 100000 pieces' using errcode = '22023';
  end if;
  select pack_size, unit into v_old, v_unit from public.products where id = p_product and org_id = p_org for update;
  if not found then raise exception 'product not found' using errcode = 'P0002'; end if;
  -- An item counted in cartons has no pieces-per-carton: its stock would be multiplied.
  if v_new is not null and v_unit = 'carton' then
    raise exception 'an item counted in cartons cannot have a carton size' using errcode = '22023';
  end if;

  if v_old is distinct from v_new then
    update public.products set pack_size = v_new where id = p_product and org_id = p_org;
    insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
      values (p_org, auth.uid(), 'set_pack_size', 'product', p_product,
              jsonb_build_object('from', v_old, 'to', v_new));
  end if;
  return jsonb_build_object('product_id', p_product, 'pack_size', v_new, 'changed', v_old is distinct from v_new);
end $$;
revoke all on function public.set_product_pack(uuid, uuid, text) from public, anon;
grant execute on function public.set_product_pack(uuid, uuid, text) to authenticated;
