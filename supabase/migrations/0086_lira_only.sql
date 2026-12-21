-- The shop works in Syrian pounds only; the dollar is just the value of an amount at the shop's
-- rate (shown under it, never received, typed or booked).
--
-- 1. The shop's day is Syria's day. The app sends the phone's date with a new rate, but the server
--    compared it with the UTC day: a rate saved between midnight and 03:00 was ignored until 03:00.
-- 2. switch_shop_to_lira(org, rate): the owner of a dollar shop moves it to the lira in one step.
--    Old invoices and entries stay exactly as they were. What the shop holds today (cash, goods, debts)
--    leaves the dollar books and enters the lira books at the rate the owner confirms, through the
--    same posting functions as every other operation, so each currency's ledger stays balanced.
-- 3. A price that follows the rate remembers the lira price the owner typed and that day's rate, not
--    a dollar figure in cents: 1,000 stays 1,000 (it used to become 1,000.62), and moves exactly
--    in proportion when the rate changes.
-- Additive only: three nullable columns, nothing deleted.

create function public.shop_today() returns date
language sql stable set search_path = pg_catalog as $$
  select (now() at time zone 'Asia/Damascus')::date
$$;
revoke all on function public.shop_today() from public, anon;
grant execute on function public.shop_today() to authenticated, service_role;

create or replace function public.effective_rate(p_org uuid, p_base text, p_quote text)
returns numeric
language sql stable security definer set search_path = public, extensions, pg_temp as $$
  select rate from public.exchange_rates
  where org_id = p_org and base_currency = p_base and quote_currency = p_quote
    and rate_date <= public.shop_today()
  order by rate_date desc, seq desc limit 1;
$$;

create or replace function public.get_exchange_rates(p_org uuid, p_base text default 'USD', p_date date default null)
returns jsonb
language plpgsql stable security definer set search_path = public, extensions, pg_temp as $$
declare v jsonb;
begin
  if not public.has_role(p_org, array['owner','admin','accountant','cashier','viewer']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'quote', quote_currency, 'rate', trim_scale(rate)::text, 'rate_date', rate_date, 'source', source, 'set_at', created_at)
           order by quote_currency), '[]'::jsonb)
    into v
  from (
    select distinct on (quote_currency) quote_currency, rate, rate_date, source, created_at
    from public.exchange_rates
    where org_id = p_org and base_currency = upper(coalesce(p_base, 'USD'))
      and rate_date <= coalesce(p_date, public.shop_today())
    order by quote_currency, rate_date desc, seq desc
  ) latest;
  return v;
end $$;

alter table public.products
  add column if not exists follow_price_minor bigint check (follow_price_minor is null or follow_price_minor > 0),
  add column if not exists follow_rate numeric(30,10) check (follow_rate is null or follow_rate > 0),
  add constraint products_follow_pair check ((follow_price_minor is null) = (follow_rate is null));
comment on column public.products.follow_price_minor is 'Shop price typed by the owner for an item that follows the exchange rate';
comment on column public.products.follow_rate is 'Exchange rate (1 list_currency = R shop currency) on the day that price was typed';

-- Keeps the remembered price honest whichever path changes the item (an older app, a quick add, a purchase).
create function public.products_follow_rate() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
begin
  if new.list_currency is null then
    new.follow_price_minor := null; new.follow_rate := null;
  elsif coalesce(current_setting('sama.reprice', true), '') = '1' then
    null; -- the price moved because the rate moved: what was typed stays
  elsif new.follow_price_minor is distinct from old.follow_price_minor or new.follow_rate is distinct from old.follow_rate then
    null; -- set on purpose
  elsif new.list_price_minor is distinct from old.list_price_minor or new.list_currency is distinct from old.list_currency then
    new.follow_price_minor := null; new.follow_rate := null; -- an older app typed a dollar price
  elsif new.price_minor is distinct from old.price_minor and old.follow_price_minor is not null and new.price_minor > 0 then
    new.follow_rate := public.effective_rate(new.org_id, new.list_currency, new.currency);
    new.follow_price_minor := case when new.follow_rate is null then null else new.price_minor end;
  end if;
  return new;
end $$;
revoke all on function public.products_follow_rate() from public, anon, authenticated;
create trigger products_follow_rate before update of price_minor, list_currency, list_price_minor, follow_price_minor, follow_rate on public.products
  for each row execute function public.products_follow_rate();

-- A price below the rounding step is not rounded: 20 pounds with "nearest 50" would become 0.
create or replace function public.derive_list_price(p_list_minor bigint, p_rate numeric, p_list_dec integer, p_shop_dec integer, p_step bigint)
returns bigint
language sql immutable set search_path = public as $$
  select case when r.raw < greatest(p_step, 1) then round(r.raw) else round(r.raw / greatest(p_step, 1)) * greatest(p_step, 1) end::bigint
  from (select p_list_minor::numeric * p_rate * power(10::numeric, p_shop_dec - p_list_dec) as raw) r;
$$;

create or replace function public.reprice_list_products(p_org uuid, p_list text)
returns integer
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_n integer := 0; v_k integer; v_step bigint; r record; v_rate numeric; v_ld int; v_sd int;
begin
  select coalesce(list_price_step_minor, 1) into v_step from public.org_settings where org_id = p_org;
  v_step := greatest(coalesce(v_step, 1), 1);
  select decimals into v_ld from public.currencies where code = p_list;
  perform set_config('sama.reprice', '1', true);
  for r in
    select distinct p.currency from public.products p where p.org_id = p_org and p.list_currency = p_list
  loop
    v_rate := public.effective_rate(p_org, p_list, r.currency);
    if v_rate is null then continue; end if;
    select decimals into v_sd from public.currencies where code = r.currency;
    update public.products p set price_minor = q.price
    from (
      select x.id, case
        when x.follow_price_minor is null then public.derive_list_price(x.list_price_minor, v_rate, v_ld, v_sd, v_step)
        when x.follow_rate = v_rate and v_step = 1 then x.follow_price_minor
        when x.follow_price_minor::numeric * v_rate / x.follow_rate < v_step then greatest(round(x.follow_price_minor::numeric * v_rate / x.follow_rate), 1)::bigint
        else (round(x.follow_price_minor::numeric * v_rate / x.follow_rate / v_step) * v_step)::bigint end as price
      from public.products x where x.org_id = p_org and x.list_currency = p_list and x.currency = r.currency
    ) q
    where p.id = q.id and p.price_minor is distinct from q.price;
    get diagnostics v_k = row_count;
    v_n := v_n + v_k;
  end loop;
  perform set_config('sama.reprice', '', true);
  return v_n;
end $$;

create function public.set_price_follows_rate(p_org uuid, p_product uuid, p_on boolean)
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
    if v_p.price_minor <= 0 then raise exception 'invalid list price' using errcode = '22023'; end if;
    v_rate := public.effective_rate(p_org, 'USD', v_p.currency);
    if v_rate is null then raise exception 'set the exchange rate first' using errcode = '22023'; end if;
    update public.products set list_currency = 'USD', follow_price_minor = v_p.price_minor, follow_rate = v_rate,
      list_price_minor = round(v_p.price_minor::numeric / v_rate * power(10::numeric, 2 - (select decimals from public.currencies where code = v_p.currency)))::bigint
    where id = p_product;
  else
    update public.products set list_currency = null, list_price_minor = null where id = p_product;
  end if;
  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
    values (p_org, auth.uid(), 'price_follows_rate', 'product', p_product, jsonb_build_object('on', coalesce(p_on, false), 'price', v_p.price_minor, 'rate', v_rate));
  return jsonb_build_object('product_id', p_product, 'follows', coalesce(p_on, false), 'price_minor', v_p.price_minor::text);
end $$;
revoke all on function public.set_price_follows_rate(uuid, uuid, boolean) from public, anon;
grant execute on function public.set_price_follows_rate(uuid, uuid, boolean) to authenticated;

-- "Every item follows the rate": no price moves by a single piastre at the moment it is turned on.
create function public.follow_rate_for_all(p_org uuid)
returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_cur text; v_rate numeric; v_dec int; v_n int;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select upper(coalesce(default_currency, base_currency)) into v_cur from public.organizations where id = p_org;
  v_rate := public.effective_rate(p_org, 'USD', v_cur);
  if v_rate is null then raise exception 'set the exchange rate first' using errcode = '22023'; end if;
  select decimals into v_dec from public.currencies where code = v_cur;
  update public.products set list_currency = 'USD', follow_price_minor = price_minor, follow_rate = v_rate,
    list_price_minor = round(price_minor::numeric / v_rate * power(10::numeric, 2 - v_dec))::bigint
  where org_id = p_org and is_active and currency = v_cur and price_minor > 0 and follow_price_minor is null;
  get diagnostics v_n = row_count;
  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
    values (p_org, auth.uid(), 'follow_rate_for_all', 'products', null, jsonb_build_object('rate', v_rate, 'items', v_n));
  return jsonb_build_object('items', v_n);
end $$;
revoke all on function public.follow_rate_for_all(uuid) from public, anon;
grant execute on function public.follow_rate_for_all(uuid) to authenticated;

-- From the switch on, no dollar entry can be booked: not by an older app, not by an operation still
-- waiting on another phone. It is refused with a clear message instead of landing in a dead box.
alter table public.organizations add column if not exists lira_since timestamptz;
create function public.refuse_dollar_after_lira() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from public.organizations where id = new.org_id and lira_since is not null) then
    raise exception 'this shop works in lira only since it was switched' using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function public.refuse_dollar_after_lira() from public, anon, authenticated;
create trigger journal_lines_lira_only before insert on public.journal_lines
  for each row when (new.currency = 'USD') execute function public.refuse_dollar_after_lira();

create function public.switch_shop_to_lira(p_org uuid, p_rate text)
returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_from text;
  v_rate numeric;
  v_day date := public.shop_today();
  v_contra uuid;
  v_codes text[];
  v_step bigint;
  v_n int := 0; v_items int := 0; v_boxes int := 0; v_names int := 0;
  v_lira bigint;
  v_box uuid; v_box_account uuid;
  v_new uuid;
  v_res jsonb;
  v_set public.org_settings%rowtype;
  v_branch uuid; v_account uuid; v_entry uuid; v_sign int;
  v_debts int := 0;
  v_key text := 'lira:' || p_org::text;
  r record; s record;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_rate is null or p_rate !~ '^[0-9]{1,9}(\.[0-9]{1,6})?$' or p_rate::numeric <= 0 then
    raise exception 'invalid exchange rate' using errcode = '22023';
  end if;
  v_rate := p_rate::numeric;

  -- One switch at a time; a second press finds the shop already in lira and changes nothing.
  select upper(coalesce(default_currency, base_currency)) into v_from from public.organizations where id = p_org for update;
  if v_from = 'SYP' then return jsonb_build_object('switched', false, 'currency', 'SYP'); end if;
  if v_from <> 'USD' then raise exception 'only a dollar shop can be switched to the lira' using errcode = '22023'; end if;

  -- Goods kept outside any branch (very old data) cannot be posted to a branch: say so, never drop them.
  if exists (
    select 1 from public.stock_movements sm join public.products p on p.id = sm.product_id
    where sm.org_id = p_org and p.currency = v_from and sm.branch_id is null
    group by sm.product_id having sum(sm.qty_milli) <> 0
  ) then
    raise exception 'stock without a branch must be assigned before switching to the lira' using errcode = '22023';
  end if;

  perform public.set_exchange_rate(p_org, 'USD', 'SYP', p_rate, v_day, 'manual');
  select array_agg(distinct c) into v_codes from (
    select currency_code c from public.organization_currencies where org_id = p_org and enabled
    union select 'SYP' union select base_currency from public.organizations where id = p_org) x;
  perform public.set_organization_currencies(p_org, v_codes, 'SYP');

  select opening_balance_account_id, coalesce(list_price_step_minor, 1) into v_contra, v_step from public.org_settings where org_id = p_org;
  v_contra := coalesce(v_contra, public.owner_equity_account(p_org));
  v_step := coalesce(v_step, 1);
  select * into v_set from public.org_settings where org_id = p_org;
  select id into v_branch from public.branches where org_id = p_org order by name, id limit 1;

  -- Cash: each dollar box is emptied into the lira box of its branch, at the confirmed rate.
  for r in
    select cb.account_id, cb.branch_id, b.id as branch, sum(jl.debit - jl.credit)::bigint as bal
    from public.cashboxes cb
    join lateral (select br.id from public.branches br where br.org_id = p_org and (cb.branch_id is null or br.id = cb.branch_id) order by br.name, br.id limit 1) b on true
    join public.journal_lines jl on jl.org_id = cb.org_id and jl.account_id = cb.account_id and jl.currency = v_from
    where cb.org_id = p_org and cb.currency = v_from
    group by cb.id, cb.account_id, cb.branch_id, b.id having sum(jl.debit - jl.credit) <> 0
    order by cb.id
  loop
    v_box := public.ensure_shop_cashbox(p_org, r.branch, 'SYP');
    select account_id into v_box_account from public.cashboxes where id = v_box;
    v_boxes := v_boxes + 1;
    perform public.post_journal_entry(p_org, r.branch, v_day, 'تحويل المحل إلى الليرة: الصندوق', v_key || ':cash-out:' || v_boxes,
      jsonb_build_array(
        jsonb_build_object('account_id', r.account_id, 'currency', v_from, 'debit', greatest(-r.bal, 0)::text, 'credit', greatest(r.bal, 0)::text),
        jsonb_build_object('account_id', v_contra, 'currency', v_from, 'debit', greatest(r.bal, 0)::text, 'credit', greatest(-r.bal, 0)::text)));
    v_lira := round(r.bal::numeric * v_rate)::bigint; -- both currencies have two decimals
    if v_lira <> 0 then
      perform public.post_journal_entry(p_org, r.branch, v_day, 'تحويل المحل إلى الليرة: الصندوق', v_key || ':cash-in:' || v_boxes,
        jsonb_build_array(
          jsonb_build_object('account_id', v_box_account, 'currency', 'SYP', 'debit', greatest(v_lira, 0)::text, 'credit', greatest(-v_lira, 0)::text),
          jsonb_build_object('account_id', v_contra, 'currency', 'SYP', 'debit', greatest(-v_lira, 0)::text, 'credit', greatest(v_lira, 0)::text)));
    end if;
  end loop;

  -- Items. One that never moved changes its currency in place. One with history keeps that history
  -- and hands its code, photos and stock to a lira item of the same name.
  for r in select * from public.products where org_id = p_org and currency = v_from
             and (is_active or exists (select 1 from public.stock_movements m where m.org_id = p_org and m.product_id = products.id group by m.branch_id having sum(m.qty_milli) <> 0))
           order by id for update loop
    -- An archived item that still holds goods is converted too, and stays archived.
    if not r.is_active then update public.products set is_active = true where id = r.id; end if;
    v_items := v_items + 1;
    v_lira := public.derive_list_price(r.price_minor, v_rate, 2, 2, v_step);
    if not exists (select 1 from public.stock_movements where org_id = p_org and product_id = r.id)
       and not exists (select 1 from public.invoice_lines where org_id = p_org and product_id = r.id) then
      update public.products set currency = 'SYP', price_minor = v_lira, cost_minor = round(r.cost_minor * v_rate)::bigint,
        list_currency = case when r.price_minor > 0 then 'USD' end, list_price_minor = case when r.price_minor > 0 then r.price_minor end
      where id = r.id;
      continue;
    end if;

    update public.products set sku = left(r.sku, 80) || '-USD-' || left(r.id::text, 8) where id = r.id;
    insert into public.products(org_id, sku, name, unit, currency, price_minor, cost_minor, tax_bp, track_stock, category, min_qty_milli,
                                pack_size, list_currency, list_price_minor)
      values (p_org, r.sku, r.name, r.unit, 'SYP', v_lira, round(r.cost_minor * v_rate)::bigint, r.tax_bp, r.track_stock, r.category, r.min_qty_milli,
              r.pack_size, case when r.price_minor > 0 then 'USD' end, case when r.price_minor > 0 then r.price_minor end)
      returning id into v_new;

    for s in
      select sm.branch_id, sum(sm.qty_milli)::bigint as qty, sum(sm.qty_milli::numeric * sm.unit_cost_minor) as worth
      from public.stock_movements sm where sm.org_id = p_org and sm.product_id = r.id and sm.branch_id is not null
      group by sm.branch_id having sum(sm.qty_milli) > 0 order by sm.branch_id
    loop
      v_n := v_n + 1;
      -- Goods out of the dollar books at their exact carrying value; the cost line is moved to the
      -- balances account, so the switch is neither a loss nor a profit.
      v_res := public.record_inventory_adjustment(p_org, s.branch_id, r.id, (-s.qty)::text, null, 'Switch to lira', v_day, v_key || ':out:' || v_n);
      if (v_res->>'value_minor')::bigint > 0 then
        perform public.post_journal_entry(p_org, s.branch_id, v_day, 'تحويل المحل إلى الليرة: البضاعة', v_key || ':out-eq:' || v_n,
          jsonb_build_array(
            jsonb_build_object('account_id', v_contra, 'currency', v_from, 'debit', v_res->>'value_minor', 'credit', '0'),
            jsonb_build_object('account_id', (select cogs_account_id from public.org_settings where org_id = p_org), 'currency', v_from, 'debit', '0', 'credit', v_res->>'value_minor')));
      end if;
      perform public.record_opening_stock(p_org, s.branch_id, v_new, s.qty::text, round(s.worth / s.qty * v_rate)::bigint::text, v_day, v_key || ':in:' || v_n);
    end loop;
    update public.product_image_prints set product_id = v_new where org_id = p_org and product_id = r.id;
    update public.products set is_active = false where id = r.id or (id = v_new and not r.is_active);
  end loop;

  -- Names. One without any movement simply changes currency; the others keep their history and appear
  -- again in lira, with what they owe (or are owed) today at the confirmed rate.
  for r in select * from public.contacts c where c.org_id = p_org and c.currency = v_from
             and (c.is_active or exists (select 1 from public.contact_transactions t where t.org_id = p_org and t.contact_id = c.id group by t.account_side having sum(t.amount_minor * t.direction) <> 0))
           order by c.id for update loop
    v_names := v_names + 1;
    if not exists (select 1 from public.contact_transactions where org_id = p_org and contact_id = r.id)
       and not exists (select 1 from public.invoices where org_id = p_org and contact_id = r.id) then
      update public.contacts set currency = 'SYP', credit_limit_minor = round(r.credit_limit_minor * v_rate)::bigint where id = r.id;
      continue;
    end if;
    insert into public.contacts(org_id, name, kind, phone, email, tax_number, currency, credit_limit_minor, notes, created_by, creation_key, request_hash)
      values (p_org, r.name, r.kind, r.phone, r.email, r.tax_number, 'SYP', round(r.credit_limit_minor * v_rate)::bigint, r.notes, auth.uid(),
              v_key || ':name:' || r.id::text, extensions.digest(v_key || r.id::text, 'sha256'))
      returning id into v_new;
    for s in
      select t.account_side as side, sum(t.amount_minor * t.direction)::bigint as bal
      from public.contact_transactions t where t.org_id = p_org and t.contact_id = r.id and t.currency = v_from
      group by t.account_side having sum(t.amount_minor * t.direction) <> 0 order by 1
    loop
      v_debts := v_debts + 1;
      v_account := case s.side when 'receivable' then v_set.receivable_account_id else v_set.payable_account_id end;
      if v_account is null then raise exception 'configure receivable/payable and opening equity accounts first' using errcode = '22023'; end if;
      v_sign := sign(s.bal)::int * case s.side when 'receivable' then 1 else -1 end; -- 1: the control account holds a debit
      v_entry := public.post_journal_entry(p_org, v_branch, v_day, 'تحويل المحل إلى الليرة: الديون', v_key || ':debt-out:' || v_debts,
        jsonb_build_array(
          jsonb_build_object('account_id', v_account, 'currency', v_from, 'debit', case when v_sign < 0 then abs(s.bal) else 0 end::text, 'credit', case when v_sign > 0 then abs(s.bal) else 0 end::text),
          jsonb_build_object('account_id', v_contra, 'currency', v_from, 'debit', case when v_sign > 0 then abs(s.bal) else 0 end::text, 'credit', case when v_sign < 0 then abs(s.bal) else 0 end::text)));
      insert into public.contact_transactions(org_id, contact_id, branch_id, account_side, kind, currency, amount_minor, direction, source_type, source_id, journal_entry_id, idempotency_key, request_hash, created_by)
        values (p_org, r.id, v_branch, s.side, 'adjustment', v_from, abs(s.bal), -sign(s.bal)::int, 'lira_switch', v_new, v_entry, v_key || ':debt-out:' || v_debts, extensions.digest(v_key || v_debts, 'sha256'), auth.uid());
      v_lira := round(abs(s.bal)::numeric * v_rate)::bigint;
      if v_lira = 0 then continue; end if;
      v_entry := public.post_journal_entry(p_org, v_branch, v_day, 'تحويل المحل إلى الليرة: الديون', v_key || ':debt-in:' || v_debts,
        jsonb_build_array(
          jsonb_build_object('account_id', v_account, 'currency', 'SYP', 'debit', case when v_sign > 0 then v_lira else 0 end::text, 'credit', case when v_sign < 0 then v_lira else 0 end::text),
          jsonb_build_object('account_id', v_contra, 'currency', 'SYP', 'debit', case when v_sign < 0 then v_lira else 0 end::text, 'credit', case when v_sign > 0 then v_lira else 0 end::text)));
      insert into public.contact_transactions(org_id, contact_id, branch_id, account_side, kind, currency, amount_minor, direction, source_type, source_id, journal_entry_id, idempotency_key, request_hash, created_by)
        values (p_org, v_new, v_branch, s.side, case when s.bal > 0 then 'opening_balance' else 'adjustment' end, 'SYP', v_lira, sign(s.bal)::int, 'lira_switch', r.id, v_entry, v_key || ':debt-in:' || v_debts, extensions.digest(v_key || ':in' || v_debts, 'sha256'), auth.uid());
    end loop;
    update public.contacts set is_active = false where id = r.id;
  end loop;

  update public.organizations set lira_since = now() where id = p_org;
  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
    values (p_org, auth.uid(), 'switch_to_lira', 'organization', p_org,
            jsonb_build_object('from', v_from, 'rate', v_rate::text, 'items', v_items, 'boxes', v_boxes, 'names', v_names, 'debts', v_debts));
  return jsonb_build_object('switched', true, 'currency', 'SYP', 'rate', trim_scale(v_rate)::text, 'items', v_items, 'boxes', v_boxes, 'names', v_names, 'debts', v_debts);
end $$;
revoke all on function public.switch_shop_to_lira(uuid, text) from public, anon;
grant execute on function public.switch_shop_to_lira(uuid, text) to authenticated;
