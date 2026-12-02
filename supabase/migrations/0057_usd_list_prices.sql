-- 0057: items priced in dollars (السعر الأساسي بالدولار).
--
-- A product keeps its shop currency (stock, cost and invoices stay in it) and may also carry a
-- list price in another currency (normally USD). Its selling price in the shop currency is then
-- derived, never typed:   price_minor = round(list_price_minor * rate * 10^(d_shop - d_list), step)
-- using the organization's latest exchange rate on or before today (exchange_rates, 0054), rounded
-- half away from zero to the shop's chosen step (e.g. 100 SYP). Every selling path keeps reading
-- products.price_minor, so all of them follow the dollar automatically.

alter table public.products
  add column list_currency text references public.currencies(code),
  add column list_price_minor bigint check (list_price_minor is null or list_price_minor >= 0),
  add constraint products_list_price_pair check ((list_currency is null) = (list_price_minor is null)),
  add constraint products_list_currency_differs check (list_currency is null or list_currency <> currency);
create index products_list_currency_idx on public.products(list_currency);
create index products_org_list_idx on public.products(org_id, list_currency) where list_currency is not null;

-- Rounding step of derived prices, in shop-currency minor units (1 = exact).
alter table public.org_settings add column if not exists list_price_step_minor bigint not null default 1
  check (list_price_step_minor between 1 and 1000000000);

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
  p.list_price_minor::text as list_price_minor
from public.products p;

-- Insertion order of rates: the later of two rates for the same day wins, even inside one transaction.
alter table public.exchange_rates add column seq bigint generated always as identity;
create index exchange_rates_pair_seq_idx on public.exchange_rates(org_id, base_currency, quote_currency, rate_date desc, seq desc);

-- Latest effective rate (1 base = rate quote) on or before today; null when none was set.
create function public.effective_rate(p_org uuid, p_base text, p_quote text) returns numeric
language sql stable security definer set search_path = public, extensions as $$
  select rate from public.exchange_rates
  where org_id = p_org and base_currency = p_base and quote_currency = p_quote
    and rate_date <= (now() at time zone 'utc')::date
  order by rate_date desc, seq desc limit 1;
$$;
revoke all on function public.effective_rate(uuid, text, text) from public, anon, authenticated;

-- Shop-currency price for a list price at a rate; half away from zero to the step.
create function public.derive_list_price(p_list_minor bigint, p_rate numeric, p_list_dec int, p_shop_dec int, p_step bigint)
returns bigint language sql immutable set search_path = public as $$
  select (round(p_list_minor::numeric * p_rate * power(10::numeric, p_shop_dec - p_list_dec) / greatest(p_step, 1)) * greatest(p_step, 1))::bigint;
$$;
revoke all on function public.derive_list_price(bigint, numeric, int, int, bigint) from public, anon;

-- Recomputes price_minor of every product of the org listed in p_list (internal).
create function public.reprice_list_products(p_org uuid, p_list text) returns integer
language plpgsql security definer set search_path = public, extensions as $$
declare v_n integer := 0; v_k integer; v_step bigint; r record; v_rate numeric;
begin
  select coalesce(list_price_step_minor, 1) into v_step from public.org_settings where org_id = p_org;
  v_step := coalesce(v_step, 1);
  for r in
    select distinct p.currency from public.products p where p.org_id = p_org and p.list_currency = p_list
  loop
    v_rate := public.effective_rate(p_org, p_list, r.currency);
    if v_rate is null then continue; end if;
    update public.products p
      set price_minor = public.derive_list_price(p.list_price_minor, v_rate,
                          (select decimals from public.currencies where code = p_list),
                          (select decimals from public.currencies where code = r.currency), v_step)
    where p.org_id = p_org and p.list_currency = p_list and p.currency = r.currency
      and p.price_minor is distinct from public.derive_list_price(p.list_price_minor, v_rate,
                          (select decimals from public.currencies where code = p_list),
                          (select decimals from public.currencies where code = r.currency), v_step);
    get diagnostics v_k = row_count;
    v_n := v_n + v_k;
  end loop;
  return v_n;
end $$;
revoke all on function public.reprice_list_products(uuid, text) from public, anon, authenticated;

-- A new rate reprices the org's dollar-listed items at once.
create function public.exchange_rates_reprice() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare v_n integer;
begin
  v_n := public.reprice_list_products(new.org_id, new.base_currency);
  if v_n > 0 then
    insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
      values (new.org_id, auth.uid(), 'reprice', 'products', null,
              jsonb_build_object('list_currency', new.base_currency, 'quote', new.quote_currency, 'rate', new.rate, 'products', v_n));
  end if;
  return null;
end $$;
revoke all on function public.exchange_rates_reprice() from public, anon, authenticated;
create trigger exchange_rates_reprice_products after insert on public.exchange_rates
  for each row execute function public.exchange_rates_reprice();

-- ---------------------------------------------------------------- API
-- Sets (or clears, with p_currency null) the list price of one product and derives its price now.
create function public.set_product_list_price(p_org uuid, p_product uuid, p_currency text, p_price_minor text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_p public.products%rowtype;
  v_cur text := nullif(upper(btrim(coalesce(p_currency, ''))), '');
  v_rate numeric;
  v_step bigint;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into v_p from public.products where id = p_product and org_id = p_org for update;
  if not found then raise exception 'product not found' using errcode = 'P0002'; end if;

  if v_cur is null then
    update public.products set list_currency = null, list_price_minor = null where id = p_product;
    insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
      values (p_org, auth.uid(), 'clear_list_price', 'product', p_product, '{}'::jsonb);
    return jsonb_build_object('product_id', p_product, 'list_currency', null, 'price_minor', v_p.price_minor::text);
  end if;

  if p_price_minor is null or p_price_minor !~ '^(0|[1-9][0-9]{0,17})$' then
    raise exception 'invalid list price' using errcode = '22023';
  end if;
  if v_cur = v_p.currency then raise exception 'list currency must differ from the product currency' using errcode = '22023'; end if;
  if not exists (select 1 from public.currencies where code = v_cur) then raise exception 'unknown currency' using errcode = '22023'; end if;
  v_rate := public.effective_rate(p_org, v_cur, v_p.currency);
  if v_rate is null then raise exception 'set the exchange rate first' using errcode = '22023'; end if;
  select coalesce(list_price_step_minor, 1) into v_step from public.org_settings where org_id = p_org;

  update public.products
    set list_currency = v_cur, list_price_minor = p_price_minor::bigint,
        price_minor = public.derive_list_price(p_price_minor::bigint, v_rate,
                        (select decimals from public.currencies where code = v_cur),
                        (select decimals from public.currencies where code = v_p.currency), coalesce(v_step, 1))
  where id = p_product
  returning * into v_p;
  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
    values (p_org, auth.uid(), 'set_list_price', 'product', p_product,
            jsonb_build_object('currency', v_cur, 'list_price', p_price_minor, 'rate', v_rate, 'price', v_p.price_minor));
  return jsonb_build_object('product_id', p_product, 'list_currency', v_cur, 'list_price_minor', v_p.list_price_minor::text,
                            'price_minor', v_p.price_minor::text, 'rate', trim_scale(v_rate)::text);
end $$;
revoke all on function public.set_product_list_price(uuid, uuid, text, text) from public, anon;
grant execute on function public.set_product_list_price(uuid, uuid, text, text) to authenticated;

-- One tap for an existing shop: every active product without a list price gets one, converted
-- from its current shop price at today's rate (cents, half away from zero). Prices are then derived
-- back, so they may move by the rounding step only.
create function public.list_all_prices_in(p_org uuid, p_currency text default 'USD') returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_cur text := upper(btrim(coalesce(p_currency, 'USD'))); v_skipped integer := 0; r record; v_rate numeric;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not exists (select 1 from public.currencies where code = v_cur) then raise exception 'unknown currency' using errcode = '22023'; end if;
  for r in select distinct currency from public.products where org_id = p_org and is_active and list_currency is null and currency <> v_cur loop
    v_rate := public.effective_rate(p_org, v_cur, r.currency);
    if v_rate is null then
      select v_skipped + count(*) into v_skipped from public.products where org_id = p_org and is_active and list_currency is null and currency = r.currency;
      continue;
    end if;
    update public.products p
      set list_currency = v_cur,
          list_price_minor = round(p.price_minor::numeric / v_rate
                                   * power(10::numeric, (select decimals from public.currencies where code = v_cur)
                                                       - (select decimals from public.currencies where code = r.currency)))::bigint
    where p.org_id = p_org and p.is_active and p.list_currency is null and p.currency = r.currency;
  end loop;
  perform public.reprice_list_products(p_org, v_cur);
  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
    values (p_org, auth.uid(), 'list_all_prices', 'products', null, jsonb_build_object('currency', v_cur, 'skipped_without_rate', v_skipped));
  return jsonb_build_object('currency', v_cur, 'listed', (select count(*) from public.products where org_id = p_org and list_currency = v_cur), 'skipped', v_skipped);
end $$;
revoke all on function public.list_all_prices_in(uuid, text) from public, anon;
grant execute on function public.list_all_prices_in(uuid, text) to authenticated;

-- Rounding step for derived prices (e.g. 100 SYP = 10000 minor at 2 decimals); reprices at once.
create function public.set_list_price_step(p_org uuid, p_step_minor text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_step bigint; v_n integer := 0; r record;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_step_minor is null or p_step_minor !~ '^[1-9][0-9]{0,9}$' or p_step_minor::bigint > 1000000000 then
    raise exception 'invalid rounding step' using errcode = '22023';
  end if;
  v_step := p_step_minor::bigint;
  insert into public.org_settings(org_id, list_price_step_minor) values (p_org, v_step)
  on conflict (org_id) do update set list_price_step_minor = excluded.list_price_step_minor;
  for r in select distinct list_currency from public.products where org_id = p_org and list_currency is not null loop
    v_n := v_n + public.reprice_list_products(p_org, r.list_currency);
  end loop;
  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
    values (p_org, auth.uid(), 'set_list_price_step', 'org_settings', null, jsonb_build_object('step', v_step));
  return jsonb_build_object('step_minor', v_step::text, 'repriced', v_n);
end $$;
revoke all on function public.set_list_price_step(uuid, text) from public, anon;
grant execute on function public.set_list_price_step(uuid, text) to authenticated;

create function public.get_list_price_step(p_org uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when public.has_role(p_org, array['owner','admin','accountant','cashier','viewer']::public.member_role[])
              then coalesce((select list_price_step_minor from public.org_settings where org_id = p_org), 1)::text end;
$$;
revoke all on function public.get_list_price_step(uuid) from public, anon;
grant execute on function public.get_list_price_step(uuid) to authenticated;
