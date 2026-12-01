-- 0052: the Syrian edition — dollar pricing with one shop exchange rate, applied strictly.
-- 1. exchange_rates: dated rates set by the owner (e.g. 1 USD = 12000 SYP); the latest applies.
-- 2. fx_convert_minor: exact conversion, rounded half away from zero, same as the app.
-- 3. Products may carry a reference price/cost in another currency (usually USD).
-- 4. Invoices store the rate they were made with; a line that carries a reference price
--    must have a unit price that equals the exact conversion, or the database refuses it.
-- 5. ensure_cashbox: a till in the shop currency is created on demand (own cash account,
--    so cash totals per account are never counted twice).
-- 6. rename_organization for the owner.
-- 7. get_daily_cash: the daily till from the ledger (opening + movements = closing).
-- 8. record_cash_count: counting the drawer posts only the difference, computed by the server.
begin;

-- 1. Exchange rates ------------------------------------------------------------------
create table if not exists public.exchange_rates (
  id uuid primary key default gen_random_uuid(),
  -- Insertion order: two rates saved in the same instant still have a clear latest one.
  seq bigint generated always as identity,
  org_id uuid not null references public.organizations(id),
  base_currency text not null references public.currencies(code),
  quote_currency text not null references public.currencies(code),
  rate numeric(24,8) not null check (rate > 0),
  effective_at timestamptz not null default clock_timestamp(),
  created_by uuid not null,
  check (base_currency <> quote_currency)
);
create index if not exists exchange_rates_lookup_idx
  on public.exchange_rates (org_id, base_currency, quote_currency, effective_at desc, seq desc);
-- Every foreign key keeps a supporting index (pgTAP 010).
create index if not exists exchange_rates_base_currency_idx on public.exchange_rates (base_currency);
create index if not exists exchange_rates_quote_currency_idx on public.exchange_rates (quote_currency);
alter table public.exchange_rates enable row level security;
drop policy if exists exchange_rates_member_read on public.exchange_rates;
create policy exchange_rates_member_read on public.exchange_rates for select to authenticated
  using (public.has_role(org_id, array['owner','admin','accountant','cashier','viewer']::public.member_role[]));
revoke insert, update, delete on public.exchange_rates from authenticated, anon;
grant select on public.exchange_rates to authenticated;

create or replace function public.set_exchange_rate(p_org uuid, p_base text, p_quote text, p_rate text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_rate numeric; v_row public.exchange_rates%rowtype;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_rate is null or btrim(p_rate) !~ '^[0-9]{1,15}(\.[0-9]{1,8})?$' then
    raise exception 'invalid exchange rate' using errcode = '22023';
  end if;
  v_rate := btrim(p_rate)::numeric;
  if v_rate <= 0 then raise exception 'invalid exchange rate' using errcode = '22023'; end if;
  if upper(p_base) = upper(p_quote)
     or not exists (select 1 from public.currencies where code = upper(p_base) and is_active)
     or not exists (select 1 from public.currencies where code = upper(p_quote) and is_active) then
    raise exception 'invalid exchange rate currencies' using errcode = '22023';
  end if;
  insert into public.exchange_rates(org_id, base_currency, quote_currency, rate, created_by)
  values (p_org, upper(p_base), upper(p_quote), v_rate, auth.uid())
  returning * into v_row;
  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
  values (p_org, auth.uid(), 'set_exchange_rate', 'exchange_rate', v_row.id,
          jsonb_build_object('base', v_row.base_currency, 'quote', v_row.quote_currency, 'rate', v_row.rate::text));
  return jsonb_build_object('rate', v_row.rate::text, 'effective_at', v_row.effective_at);
end $$;

create or replace function public.get_exchange_rate(p_org uuid, p_base text, p_quote text)
returns jsonb
language sql stable security invoker set search_path = public, pg_temp as $$
  select jsonb_build_object('rate', r.rate::text, 'effective_at', r.effective_at)
  from public.exchange_rates r
  where r.org_id = p_org and r.base_currency = upper(p_base) and r.quote_currency = upper(p_quote)
    and r.effective_at <= clock_timestamp()
  order by r.effective_at desc, r.seq desc
  limit 1
$$;

-- 2. Exact conversion ------------------------------------------------------------------
create or replace function public.fx_convert_minor(p_amount_minor bigint, p_from text, p_to text, p_rate numeric)
returns bigint
language plpgsql stable set search_path = public, pg_temp as $$
declare v_from smallint; v_to smallint; v_out numeric;
begin
  if p_amount_minor is null or p_rate is null or p_rate <= 0 then
    raise exception 'invalid conversion input' using errcode = '22023';
  end if;
  select decimals into v_from from public.currencies where code = upper(p_from);
  select decimals into v_to from public.currencies where code = upper(p_to);
  if v_from is null or v_to is null then
    raise exception 'unknown conversion currency' using errcode = '22023';
  end if;
  -- numeric arithmetic is exact; round() on numeric rounds half away from zero.
  v_out := round(p_amount_minor::numeric * p_rate * power(10::numeric, v_to - v_from));
  if v_out > 9223372036854775807::numeric or v_out < -9223372036854775807::numeric then
    raise exception 'converted amount is out of range' using errcode = '22003';
  end if;
  return v_out::bigint;
end $$;

-- 3. Reference prices on products -----------------------------------------------------
alter table public.products
  add column if not exists ref_currency text references public.currencies(code),
  add column if not exists ref_price_minor bigint,
  add column if not exists ref_cost_minor bigint;
create index if not exists products_ref_currency_idx on public.products (ref_currency);
alter table public.products drop constraint if exists products_ref_price_valid;
alter table public.products add constraint products_ref_price_valid check (
  (ref_currency is null and ref_price_minor is null and ref_cost_minor is null)
  or (ref_currency is not null and ref_currency <> currency
      and coalesce(ref_price_minor, 0) >= 0 and coalesce(ref_cost_minor, 0) >= 0)
);

create or replace view public.v_products_safe
with (security_invoker = true) as
select
  p.id, p.org_id, p.sku, p.name, p.unit, p.currency,
  p.price_minor::text as price_minor,
  p.cost_minor::text as cost_minor,
  p.tax_bp, p.track_stock, p.is_active,
  p.category,
  p.min_qty_milli::text as min_qty_milli,
  p.ref_currency,
  p.ref_price_minor::text as ref_price_minor,
  p.ref_cost_minor::text as ref_cost_minor
from public.products p;

-- 4. Exchange rate on invoices, strict converted prices on lines ----------------------
alter table public.invoices
  add column if not exists fx_base text references public.currencies(code),
  add column if not exists fx_rate numeric(24,8);
create index if not exists invoices_fx_base_idx on public.invoices (fx_base);
alter table public.invoices drop constraint if exists invoices_fx_valid;
alter table public.invoices add constraint invoices_fx_valid check (
  (fx_base is null and fx_rate is null) or (fx_base is not null and fx_rate > 0 and fx_base <> currency)
);
alter table public.invoice_lines add column if not exists ref_unit_minor bigint;
alter table public.invoice_lines drop constraint if exists invoice_lines_ref_unit_nonnegative;
alter table public.invoice_lines add constraint invoice_lines_ref_unit_nonnegative check (ref_unit_minor is null or ref_unit_minor >= 0);

create or replace view public.v_invoices_safe
with (security_invoker = true) as
select
  i.id, i.org_id, i.branch_id, i.kind, i.number, i.party_name,
  i.contact_id, i.currency, i.issue_date, i.due_date, i.status,
  i.total_minor::text as total_minor,
  i.paid_minor::text as paid_minor,
  i.verification_code, i.journal_entry_id, i.created_by, i.created_at,
  i.fx_base,
  i.fx_rate::text as fx_rate
from public.invoices i;

create or replace function public.guard_converted_line_price() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_cur text; v_base text; v_rate numeric;
begin
  if new.ref_unit_minor is null then
    return new;
  end if;
  select currency, fx_base, fx_rate into v_cur, v_base, v_rate
  from public.invoices where id = new.invoice_id and org_id = new.org_id;
  if v_rate is null or v_base is null then
    raise exception 'a converted price needs the invoice exchange rate' using errcode = '22023';
  end if;
  if new.unit_minor <> public.fx_convert_minor(new.ref_unit_minor, v_base, v_cur, v_rate) then
    raise exception 'converted price does not match the invoice exchange rate' using errcode = '22023';
  end if;
  return new;
end $$;

drop trigger if exists invoice_lines_converted_price_guard on public.invoice_lines;
create trigger invoice_lines_converted_price_guard
  before insert or update of unit_minor, ref_unit_minor on public.invoice_lines
  for each row execute function public.guard_converted_line_price();
revoke all on function public.guard_converted_line_price() from public, anon, authenticated;

-- The rate of an invoice cannot change once it has converted lines.
create or replace function public.guard_invoice_fx_change() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if (new.fx_rate is distinct from old.fx_rate or new.fx_base is distinct from old.fx_base)
     and exists (select 1 from public.invoice_lines where invoice_id = old.id and org_id = old.org_id and ref_unit_minor is not null) then
    raise exception 'the exchange rate of an invoice with converted lines cannot change' using errcode = '55000';
  end if;
  return new;
end $$;
drop trigger if exists invoices_fx_change_guard on public.invoices;
create trigger invoices_fx_change_guard
  before update of fx_rate, fx_base on public.invoices
  for each row execute function public.guard_invoice_fx_change();
revoke all on function public.guard_invoice_fx_change() from public, anon, authenticated;

-- Product master: reference price/cost may be saved with the rest of the item.
drop function if exists public.save_product(uuid, uuid, text, text, text, text, text, text, text, boolean, text);
create or replace function public.save_product(
  p_org uuid, p_id uuid, p_name text, p_sku text, p_category text, p_unit text,
  p_currency text, p_price_minor text, p_cost_minor text, p_track_stock boolean, p_min_qty_milli text,
  p_ref_currency text default null, p_ref_price_minor text default null, p_ref_cost_minor text default null
) returns uuid
language plpgsql security definer set search_path = pg_catalog, public, extensions, auth, pg_temp as $$
declare v_id uuid; v_sku text; v_unit text; v_cat text; v_ref text;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_name is null or length(btrim(p_name)) not between 1 and 200 then
    raise exception 'invalid product name' using errcode = '22023';
  end if;
  if p_price_minor is null or p_price_minor !~ '^(0|[1-9][0-9]{0,18})$'
     or p_cost_minor is null or p_cost_minor !~ '^(0|[1-9][0-9]{0,18})$'
     or (p_min_qty_milli is not null and p_min_qty_milli !~ '^(0|[1-9][0-9]{0,18})$')
     or (p_ref_price_minor is not null and p_ref_price_minor !~ '^(0|[1-9][0-9]{0,18})$')
     or (p_ref_cost_minor is not null and p_ref_cost_minor !~ '^(0|[1-9][0-9]{0,18})$') then
    raise exception 'invalid product name or amount' using errcode = '22023';
  end if;
  v_unit := coalesce(nullif(btrim(p_unit), ''), 'unit');
  if length(v_unit) > 20 then raise exception 'invalid unit' using errcode = '22023'; end if;
  v_cat := nullif(btrim(coalesce(p_category, '')), '');
  v_sku := nullif(btrim(coalesce(p_sku, '')), '');
  v_ref := nullif(upper(btrim(coalesce(p_ref_currency, ''))), '');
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
    insert into public.products(org_id, sku, name, unit, currency, price_minor, cost_minor, track_stock, category, min_qty_milli,
                                ref_currency, ref_price_minor, ref_cost_minor)
    values (p_org, coalesce(v_sku, 'QK-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))),
            btrim(p_name), v_unit, upper(p_currency), p_price_minor::bigint, p_cost_minor::bigint,
            coalesce(p_track_stock, true), v_cat, p_min_qty_milli::bigint,
            v_ref, case when v_ref is null then null else coalesce(p_ref_price_minor, '0')::bigint end,
            case when v_ref is null then null else coalesce(p_ref_cost_minor, '0')::bigint end)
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
          ref_currency = v_ref,
          ref_price_minor = case when v_ref is null then null else coalesce(p_ref_price_minor, '0')::bigint end,
          ref_cost_minor = case when v_ref is null then null else coalesce(p_ref_cost_minor, '0')::bigint end,
          is_active = true
    where id = p_id and org_id = p_org
    returning id into v_id;
    if v_id is null then raise exception 'product not found' using errcode = 'P0002'; end if;
  end if;
  return v_id;
end $$;

-- After a purchase priced in dollars, the item remembers its latest dollar cost.
create or replace function public.update_product_ref_cost(p_org uuid, p_product uuid, p_ref_currency text, p_ref_cost_minor text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_ref_cost_minor is null or p_ref_cost_minor !~ '^(0|[1-9][0-9]{0,18})$' then
    raise exception 'invalid product name or amount' using errcode = '22023';
  end if;
  update public.products
    set ref_currency = upper(p_ref_currency),
        ref_cost_minor = p_ref_cost_minor::bigint,
        ref_price_minor = case when ref_currency = upper(p_ref_currency) then ref_price_minor else 0 end
  where id = p_product and org_id = p_org and currency <> upper(p_ref_currency);
end $$;

-- 5. A till in the shop currency on demand ---------------------------------------------
create or replace function public.ensure_cashbox(p_org uuid, p_branch uuid, p_currency text)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_cur text := upper(btrim(coalesce(p_currency, ''))); v_box uuid; v_account uuid;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant','cashier']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not exists (select 1 from public.branches where id = p_branch and org_id = p_org) then
    raise exception 'invalid branch' using errcode = '22023';
  end if;
  if not exists (select 1 from public.organization_currencies where org_id = p_org and currency_code = v_cur and enabled) then
    raise exception 'currency is not enabled for this organization' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_org::text || ':cashbox:' || v_cur, 0));
  select id into v_box from public.cashboxes
  where org_id = p_org and currency = v_cur and (branch_id = p_branch or branch_id is null)
  order by (branch_id = p_branch) desc nulls last limit 1;
  if v_box is not null then return v_box; end if;

  select id into v_account from public.accounts where org_id = p_org and code = '1000-' || v_cur;
  if v_account is null then
    insert into public.accounts(org_id, code, name, type)
    values (p_org, '1000-' || v_cur, 'الصندوق (' || v_cur || ')', 'asset')
    returning id into v_account;
  end if;
  insert into public.cashboxes(org_id, branch_id, name, currency, account_id)
  values (p_org, p_branch, 'الصندوق (' || v_cur || ')', v_cur, v_account)
  returning id into v_box;
  return v_box;
end $$;

-- 6. Shop name --------------------------------------------------------------------------
create or replace function public.rename_organization(p_org uuid, p_name text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_name is null or length(btrim(p_name)) not between 2 and 200 then
    raise exception 'organization name must contain 2 to 200 characters' using errcode = '22023';
  end if;
  update public.organizations set name = btrim(p_name) where id = p_org;
  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
  values (p_org, auth.uid(), 'rename', 'organization', p_org, jsonb_build_object('name', btrim(p_name)));
end $$;

-- 7. Daily till (دفتر الصندوق) -----------------------------------------------------------
-- Every figure is read from the ledger lines on the till accounts of one currency:
--   opening (all days before) + today's movements = closing (all days up to today).
-- Credit sales and credit purchases never touch the till; they are reported beside it.
-- Each movement is classified by what produced it, never by guessing from amounts.
create or replace function public.get_daily_cash(p_org uuid, p_currency text, p_date date)
returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog, public, pg_temp as $$
declare
  v_cur text := upper(btrim(coalesce(p_currency, '')));
  v_result jsonb;
begin
  if auth.uid() is null
     or not public.has_role(p_org, array['owner','admin','accountant','cashier','viewer']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_date is null then
    raise exception 'date is required' using errcode = '22023';
  end if;

  with till as (
    select distinct cb.account_id from public.cashboxes cb where cb.org_id = p_org and cb.currency = v_cur
  ), moves as (
    select jl.entry_id, je.entry_date, je.created_at, je.memo, je.reverses_entry_id,
      sum(jl.debit::numeric - jl.credit::numeric) as amount
    from public.journal_lines jl
    join public.journal_entries je on je.id = jl.entry_id and je.org_id = jl.org_id
    where jl.org_id = p_org and jl.currency = v_cur
      and jl.account_id in (select account_id from till)
      and je.entry_date <= p_date
    group by jl.entry_id, je.entry_date, je.created_at, je.memo, je.reverses_entry_id
  ), today as (
    select m.* from moves m where m.entry_date = p_date and m.amount <> 0
  ), classified as (
    select t.entry_id, t.created_at, t.amount,
      case
        when t.reverses_entry_id is not null then 'reversal'
        when inv.kind = 'sales' then 'sales'
        when inv.kind = 'purchase' then 'purchases'
        when ct.kind = 'receipt' then 'collections'
        when ct.kind = 'supplier_payment' then 'supplier_payments'
        when exists (select 1 from public.journal_lines x join public.accounts a on a.id = x.account_id and a.org_id = x.org_id
                     where x.org_id = p_org and x.entry_id = t.entry_id and a.code = '6900') then 'count'
        when exists (select 1 from public.journal_lines x join public.accounts a on a.id = x.account_id and a.org_id = x.org_id
                     where x.org_id = p_org and x.entry_id = t.entry_id and a.type = 'expense' and x.debit > 0) then 'expenses'
        when exists (select 1 from public.journal_lines x join public.accounts a on a.id = x.account_id and a.org_id = x.org_id
                     where x.org_id = p_org and x.entry_id = t.entry_id and a.type = 'equity') then 'opening'
        else 'other'
      end as kind,
      coalesce(inv.number, ct.party, t.memo) as ref
    from today t
    left join lateral (
      select i.kind, i.number from public.invoices i
      where i.org_id = p_org and i.settlement_journal_entry_id = t.entry_id
      order by i.created_at limit 1
    ) inv on true
    left join lateral (
      select c2.kind, c.name as party from public.contact_transactions c2
      left join public.contacts c on c.id = c2.contact_id and c.org_id = c2.org_id
      where c2.org_id = p_org and c2.journal_entry_id = t.entry_id
      order by c2.created_at limit 1
    ) ct on true
  ), day_invoices as (
    select i.kind, count(*) as n, sum(i.total_minor::numeric) as total, sum(i.total_minor::numeric - i.paid_minor::numeric) as unpaid
    from public.invoices i
    where i.org_id = p_org and i.status = 'posted' and i.currency = v_cur and i.issue_date = p_date
    group by i.kind
  )
  select jsonb_build_object(
    'currency', v_cur,
    'date', p_date,
    'tills', (select count(*) from till),
    'opening', coalesce((select sum(amount) from moves where entry_date < p_date), 0)::text,
    'closing', coalesce((select sum(amount) from moves), 0)::text,
    'groups', coalesce((
      select jsonb_agg(jsonb_build_object('kind', g.kind, 'in', g.sum_in::text, 'out', g.sum_out::text, 'count', g.n) order by g.kind)
      from (select kind, sum(greatest(amount, 0)) as sum_in, sum(greatest(-amount, 0)) as sum_out, count(*) as n
            from classified group by kind) g), '[]'::jsonb),
    'movement_count', (select count(*) from classified),
    'movements', coalesce((
      select jsonb_agg(jsonb_build_object('kind', r.kind, 'amount', r.amount::text, 'at', r.created_at, 'ref', r.ref)
                       order by r.created_at desc, r.entry_id desc)
      from (select * from classified order by created_at desc, entry_id desc limit 1000) r), '[]'::jsonb),
    'sales', jsonb_build_object(
      'count', coalesce((select n from day_invoices where kind = 'sales'), 0),
      'total', coalesce((select total from day_invoices where kind = 'sales'), 0)::text,
      'unpaid', coalesce((select unpaid from day_invoices where kind = 'sales'), 0)::text),
    'purchases', jsonb_build_object(
      'count', coalesce((select n from day_invoices where kind = 'purchase'), 0),
      'total', coalesce((select total from day_invoices where kind = 'purchase'), 0)::text,
      'unpaid', coalesce((select unpaid from day_invoices where kind = 'purchase'), 0)::text)
  ) into v_result;

  return v_result;
end $$;

comment on function public.get_daily_cash(uuid, text, date) is
  'Daily till from the ledger: opening + classified movements = closing; credit trade is reported beside the till, never in it.';

-- 8. Counting the drawer (جرد الصندوق) ----------------------------------------------------
-- The owner counts the cash; the server reads the book balance under a lock and posts only
-- the difference: money that was already in the drawer before the app (opening balance), or
-- a shortage/overage to its own account, so the till always equals the drawer after a count.
create or replace function public.record_cash_count(
  p_org uuid, p_cashbox uuid, p_counted_minor text, p_opening boolean, p_date date, p_key text
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public, extensions, auth, pg_temp as $$
declare
  v_box public.cashboxes%rowtype;
  v_book numeric;
  v_counted numeric;
  v_diff numeric;
  v_other uuid;
  v_kind text;
  v_entry uuid;
  v_lines jsonb;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_counted_minor is null or p_counted_minor !~ '^(0|[1-9][0-9]{0,18})$' then
    raise exception 'counted cash must be a nonnegative amount' using errcode = '22023';
  end if;
  if p_date is null or p_key is null or length(btrim(p_key)) not between 1 and 120 then
    raise exception 'date and idempotency key are required' using errcode = '22023';
  end if;
  select * into v_box from public.cashboxes where id = p_cashbox and org_id = p_org;
  if not found then raise exception 'cashbox not found' using errcode = 'P0002'; end if;

  -- One count at a time per till; postings made before the lock are included in the book balance.
  perform pg_advisory_xact_lock(hashtextextended(p_cashbox::text || ':cash-count', 0));
  select coalesce(sum(jl.debit::numeric - jl.credit::numeric), 0) into v_book
  from public.journal_lines jl
  where jl.org_id = p_org and jl.account_id = v_box.account_id and jl.currency = v_box.currency;
  v_counted := p_counted_minor::numeric;
  v_diff := v_counted - v_book;
  if v_diff = 0 then
    return jsonb_build_object('book', v_book::text, 'counted', v_counted::text, 'diff', '0', 'kind', 'match', 'entry_id', null);
  end if;

  if coalesce(p_opening, false) then
    if v_diff < 0 then
      raise exception 'an opening balance can only add cash; record the shortage instead' using errcode = '22023';
    end if;
    select opening_balance_account_id into v_other from public.org_settings where org_id = p_org;
    if v_other is null then raise exception 'opening balance account is not configured' using errcode = '22023'; end if;
    v_kind := 'opening';
  else
    select id into v_other from public.accounts where org_id = p_org and code = '6900';
    if v_other is null then
      insert into public.accounts(org_id, code, name, type) values (p_org, '6900', 'عجز وزيادة الصندوق', 'expense')
      returning id into v_other;
    end if;
    v_kind := case when v_diff > 0 then 'overage' else 'shortage' end;
  end if;

  v_lines := case when v_diff > 0 then jsonb_build_array(
      jsonb_build_object('account_id', v_box.account_id, 'currency', v_box.currency, 'debit', v_diff::text, 'credit', '0'),
      jsonb_build_object('account_id', v_other, 'currency', v_box.currency, 'debit', '0', 'credit', v_diff::text))
    else jsonb_build_array(
      jsonb_build_object('account_id', v_other, 'currency', v_box.currency, 'debit', (-v_diff)::text, 'credit', '0'),
      jsonb_build_object('account_id', v_box.account_id, 'currency', v_box.currency, 'debit', '0', 'credit', (-v_diff)::text))
    end;
  v_entry := public.post_journal_entry(p_org, coalesce(v_box.branch_id, (select id from public.branches where org_id = p_org order by name limit 1)),
    p_date,
    case v_kind when 'opening' then 'رصيد الصندوق عند البدء' when 'overage' then 'عدّ الصندوق: زيادة' else 'عدّ الصندوق: عجز' end,
    btrim(p_key), v_lines);
  return jsonb_build_object('book', v_book::text, 'counted', v_counted::text, 'diff', v_diff::text, 'kind', v_kind, 'entry_id', v_entry);
end $$;

comment on function public.record_cash_count(uuid, uuid, text, boolean, date, text) is
  'Posts only the difference between the counted drawer and the till book balance (opening balance, or shortage/overage on account 6900).';

revoke all on function public.set_exchange_rate(uuid, text, text, text), public.get_exchange_rate(uuid, text, text),
  public.fx_convert_minor(bigint, text, text, numeric),
  public.save_product(uuid, uuid, text, text, text, text, text, text, text, boolean, text, text, text, text),
  public.update_product_ref_cost(uuid, uuid, text, text),
  public.ensure_cashbox(uuid, uuid, text), public.rename_organization(uuid, text),
  public.get_daily_cash(uuid, text, date), public.record_cash_count(uuid, uuid, text, boolean, date, text) from public, anon;
grant execute on function public.set_exchange_rate(uuid, text, text, text), public.get_exchange_rate(uuid, text, text),
  public.fx_convert_minor(bigint, text, text, numeric),
  public.save_product(uuid, uuid, text, text, text, text, text, text, text, boolean, text, text, text, text),
  public.update_product_ref_cost(uuid, uuid, text, text),
  public.ensure_cashbox(uuid, uuid, text), public.rename_organization(uuid, text),
  public.get_daily_cash(uuid, text, date), public.record_cash_count(uuid, uuid, text, boolean, date, text) to authenticated;

commit;
