-- 0102: an item's lira price follows the exchange rate by itself, unless the shop turned that off for it.
--
-- Until now only an item added in «صنف جديد» followed; one added while selling, buying or scanning, or one
-- that had no price yet, stayed behind until its owner found the box. Now every way that gives an item a lira
-- price makes it follow. No price moves at that moment: the price typed that day and that day's rate are
-- remembered (0086), and it moves only when a new rate is saved. Turned off once, it stays off.
-- Dollar shops are untouched, and so is a shop that never saved a rate, until its first one.

alter table public.products add column follow_off boolean not null default false;
comment on column public.products.follow_off is 'The shop turned off "price follows the exchange rate" for this item';

-- The card shows «off» only where it was turned off; every column before it stays as 0060 left it.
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
  p.pack_size,
  p.follow_off
from public.products p;

-- What was turned off before this day stays off.
update public.products p set follow_off = true
where p.list_currency is null and (
  select case a.action when 'price_follows_rate' then a.data->>'on' when 'clear_list_price' then 'cleared' end from public.audit_logs a
  where a.org_id = p.org_id and a.entity_id = p.id and a.action in ('price_follows_rate', 'set_list_price', 'clear_list_price')
  order by a.id desc limit 1) in ('false', 'cleared');

-- 0086's keeper, with two gaps closed now that following is the rule. A new typed price is always the one
-- that follows, also for an item that came from a dollar price (it used to go back to the dollar price at the
-- next rate). And a price cleared to nothing stays nothing instead of coming back with the next rate.
create or replace function public.products_follow_rate() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
begin
  if new.list_currency is null then
    new.follow_price_minor := null; new.follow_rate := null;
  elsif coalesce(current_setting('sama.reprice', true), '') = '1' then
    null; -- the price moved because the rate moved: what was typed stays
  elsif new.price_minor is distinct from old.price_minor and new.price_minor <= 0 then
    new.list_currency := null; new.list_price_minor := null; new.follow_price_minor := null; new.follow_rate := null;
  elsif new.follow_price_minor is distinct from old.follow_price_minor or new.follow_rate is distinct from old.follow_rate then
    null; -- set on purpose
  elsif new.list_price_minor is distinct from old.list_price_minor or new.list_currency is distinct from old.list_currency then
    new.follow_price_minor := null; new.follow_rate := null; -- an older app typed a dollar price
  elsif new.price_minor is distinct from old.price_minor then
    new.follow_rate := public.effective_rate(new.org_id, new.list_currency, new.currency);
    new.follow_price_minor := case when new.follow_rate is null then null else new.price_minor end;
    if new.follow_rate is not null then
      new.list_price_minor := round(new.price_minor::numeric / new.follow_rate * power(10::numeric,
        (select decimals from public.currencies where code = new.list_currency) - (select decimals from public.currencies where code = new.currency)))::bigint;
    end if;
  end if;
  return new;
end $$;

-- After products_follow_rate (triggers run in the order of their names).
create function public.products_follow_rate_auto() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_rate numeric; v_dec integer;
begin
  if new.list_currency is not null then
    new.follow_off := false;
    return new;
  end if;
  -- Cleared on purpose, by this app or an older one.
  if tg_op = 'UPDATE' and old.list_currency is not null and new.currency = old.currency and new.price_minor > 0 then new.follow_off := true; end if;
  if new.follow_off or new.currency = 'USD' or coalesce(new.price_minor, 0) <= 0 then return new; end if;
  v_rate := public.effective_rate(new.org_id, 'USD', new.currency);
  if v_rate is null then return new; end if;
  select decimals into v_dec from public.currencies where code = new.currency;
  if v_dec is null then return new; end if;
  new.list_currency := 'USD';
  new.list_price_minor := round(new.price_minor::numeric / v_rate * power(10::numeric, 2 - v_dec))::bigint;
  new.follow_price_minor := new.price_minor;
  new.follow_rate := v_rate;
  return new;
end $$;
revoke all on function public.products_follow_rate_auto() from public, anon, authenticated;
create trigger products_follow_rate_auto before insert or update of price_minor, currency, list_currency on public.products
  for each row execute function public.products_follow_rate_auto();

-- Prices move only when the rate in force really changed: not for a rate of an earlier day, of another
-- currency, or the same rate saved again (each of these used to round typed prices to the shop's step).
-- And a rate that corrects a slip (16 for 160) moves nothing that was priced under the slip: those items
-- are tied to the corrected rate at the price they have. The rate before was a slip when it stands four
-- times or more away from what the shop used before it and the new one is near that again, or when it was
-- all the shop ever had and the new one is four times away. Items priced under a good rate need none of this: they come back by the proportion itself.
create or replace function public.exchange_rates_reprice() returns trigger
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_n integer; v_now uuid; v_prev public.exchange_rates%rowtype; v_before numeric; v_slip boolean;
begin
  select id into v_now from public.exchange_rates
  where org_id = new.org_id and base_currency = new.base_currency and quote_currency = new.quote_currency and rate_date <= public.shop_today()
  order by rate_date desc, seq desc limit 1;
  if v_now is distinct from new.id then return null; end if;
  if not exists (select 1 from public.products where org_id = new.org_id and list_currency = new.base_currency and currency = new.quote_currency) then return null; end if;
  select * into v_prev from public.exchange_rates
  where org_id = new.org_id and base_currency = new.base_currency and quote_currency = new.quote_currency and rate_date <= public.shop_today() and id <> new.id
  order by rate_date desc, seq desc limit 1;
  if v_prev.id is not null then
    -- A rate written ahead for a later day was never applied: only one entered on or after its own day was.
    if v_prev.rate = new.rate and v_prev.rate_date <= (v_prev.created_at at time zone 'Asia/Damascus')::date then return null; end if;
    select rate into v_before from public.exchange_rates
    where org_id = new.org_id and base_currency = new.base_currency and quote_currency = new.quote_currency and rate_date <= public.shop_today()
      and id <> new.id and (rate >= v_prev.rate * 2 or v_prev.rate >= rate * 2)
    order by rate_date desc, seq desc limit 1;
    if v_before is null then v_slip := new.rate >= v_prev.rate * 4 or v_prev.rate >= new.rate * 4;
    else v_slip := (v_prev.rate >= v_before * 4 or v_before >= v_prev.rate * 4) and new.rate < v_before * 2 and v_before < new.rate * 2; end if;
    if v_slip then
      update public.products set follow_rate = new.rate, follow_price_minor = price_minor,
        list_price_minor = round(price_minor::numeric / new.rate * power(10::numeric,
          (select decimals from public.currencies where code = new.base_currency) - (select decimals from public.currencies where code = new.quote_currency)))::bigint
      where org_id = new.org_id and list_currency = new.base_currency and currency = new.quote_currency and follow_rate < v_prev.rate * 2 and v_prev.rate < follow_rate * 2 and price_minor > 0;
    end if;
  end if;
  v_n := public.reprice_list_products(new.org_id, new.base_currency);
  if v_n > 0 then
    insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
      values (new.org_id, auth.uid(), 'reprice', 'products', null,
              jsonb_build_object('list_currency', new.base_currency, 'quote', new.quote_currency, 'rate', new.rate, 'products', v_n));
  end if;
  return null;
end $$;

-- A shop's first rate: the items priced before it start to follow from that rate on. Runs after the
-- repricing trigger, so not one of these prices moves now.
create function public.exchange_rates_start_following() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if new.base_currency = 'USD' then
    update public.products set list_currency = null
    where org_id = new.org_id and currency = new.quote_currency and list_currency is null and not follow_off and price_minor > 0;
  end if;
  return null;
end $$;
revoke all on function public.exchange_rates_start_following() from public, anon, authenticated;
create trigger exchange_rates_start_following after insert on public.exchange_rates
  for each row execute function public.exchange_rates_start_following();

-- The box on the item's card. Off is remembered also for an item that has no price or no rate yet.
create or replace function public.set_price_follows_rate(p_org uuid, p_product uuid, p_on boolean)
returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_p public.products%rowtype; v_rate numeric;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into v_p from public.products where id = p_product and org_id = p_org for update;
  if not found then raise exception 'product not found' using errcode = 'P0002'; end if;
  if coalesce(p_on, false) then
    if v_p.price_minor <= 0 then
      -- Nothing to follow yet: it starts with its first price.
      update public.products set follow_off = false where id = p_product;
    elsif v_p.list_currency = 'USD' and v_p.follow_price_minor is not null then
      null; -- it follows already: an older app says so again at every save, and nothing is to change
    else
      v_rate := public.effective_rate(p_org, 'USD', v_p.currency);
      if v_rate is null then raise exception 'set the exchange rate first' using errcode = '22023'; end if;
      update public.products set list_currency = 'USD', follow_price_minor = v_p.price_minor, follow_rate = v_rate,
        list_price_minor = round(v_p.price_minor::numeric / v_rate * power(10::numeric, 2 - (select decimals from public.currencies where code = v_p.currency)))::bigint
      where id = p_product;
    end if;
  else
    update public.products set list_currency = null, list_price_minor = null, follow_off = true where id = p_product;
  end if;
  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
    values (p_org, auth.uid(), 'price_follows_rate', 'product', p_product, jsonb_build_object('on', coalesce(p_on, false), 'price', v_p.price_minor, 'rate', v_rate));
  return jsonb_build_object('product_id', p_product, 'follows', coalesce(p_on, false), 'price_minor', v_p.price_minor::text);
end $$;
revoke all on function public.set_price_follows_rate(uuid, uuid, boolean) from public, anon;
grant execute on function public.set_price_follows_rate(uuid, uuid, boolean) to authenticated;

-- The items that are here already: they follow from today's price and today's rate; the trigger fills it in.
update public.products set list_currency = null
where list_currency is null and not follow_off and price_minor > 0 and currency <> 'USD';
