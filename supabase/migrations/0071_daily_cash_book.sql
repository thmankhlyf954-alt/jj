-- 0071: the day's exchange rate saved with every operation, and the daily cash book.
--
-- The Syrian pound (the shop currency) stays the only booking currency. Nothing is converted in
-- the books. Every journal entry now keeps the dollar rate in force when it was posted
-- (fx_quote = the shop currency, fx_rate = units of it per 1 USD), so its dollar equivalent is
-- fixed forever even if the rate is changed later the same day.
--
-- get_cash_book returns, per day, the cash box movement of that day («صندوق اليوم»: in, out,
-- each with its dollar equivalent at the rate saved on each operation) and the cash balance at
-- the end of the day («الصندوق العام») with its dollar value at that day's rate. Everything is
-- derived from the immutable ledger and the append-only rate history, so a past day always shows
-- the same figures; nothing is stored twice.

-- ---------------------------------------------------------------- rate saved per operation
alter table public.journal_entries
  add column fx_quote text references public.currencies(code),
  add column fx_rate numeric(30,10) check (fx_rate is null or fx_rate > 0),
  add constraint journal_entries_fx_pair check ((fx_quote is null) = (fx_rate is null));
create index journal_entries_fx_quote_idx on public.journal_entries(fx_quote);

-- Dollar rate (1 USD = rate p_quote) in force on a date: the newest rate set on or before it.
-- Internal helper; callers are role-checked.
create function public.usd_rate_on(p_org uuid, p_quote text, p_date date) returns numeric
language sql stable security definer set search_path = public, extensions, pg_temp as $$
  select rate from public.exchange_rates
  where org_id = p_org and base_currency = 'USD' and quote_currency = p_quote and rate_date <= p_date
  order by rate_date desc, seq desc limit 1;
$$;
revoke all on function public.usd_rate_on(uuid, text, date) from public, anon, authenticated;

-- Fills the rate on insert. The shop currency is the organization's default (or base) currency;
-- a dollar shop has no equivalent to keep. Entries posted before any rate was set stay null.
create function public.journal_entry_fx_snapshot() returns trigger
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_cur text; v_rate numeric;
begin
  if new.fx_rate is not null then return new; end if;
  select coalesce(o.default_currency, o.base_currency) into v_cur from public.organizations o where o.id = new.org_id;
  if v_cur is null or v_cur = 'USD' then return new; end if;
  v_rate := public.usd_rate_on(new.org_id, v_cur, new.entry_date);
  if v_rate is not null then
    new.fx_quote := v_cur;
    new.fx_rate := v_rate;
  end if;
  return new;
end $$;
revoke all on function public.journal_entry_fx_snapshot() from public, anon, authenticated;
create trigger journal_entries_fx_snapshot before insert on public.journal_entries
  for each row execute function public.journal_entry_fx_snapshot();

-- Dollar equivalent of an amount in minor units of p_cur at a rate (half away from zero, cents).
create function public.usd_minor(p_amount numeric, p_rate numeric, p_cur_decimals int) returns numeric
language sql immutable set search_path = public, pg_temp as $$
  select case when p_rate is null or p_rate <= 0 then null
              else round(p_amount * power(10::numeric, 2 - p_cur_decimals) / p_rate) end;
$$;
revoke all on function public.usd_minor(numeric, numeric, int) from public, anon;

-- ---------------------------------------------------------------- daily cash book
-- p_before: only days strictly before this date (paging); null = up to today.
-- p_today: the device's local date (operations are dated with it); accepted within one day of UTC.
create function public.get_cash_book(p_org uuid, p_currency text, p_before date default null, p_days int default 30,
                                     p_today date default null)
returns jsonb
language plpgsql stable security definer set search_path = public, extensions, pg_temp as $$
declare
  v_cur text := upper(btrim(coalesce(p_currency, '')));
  v_dec int;
  v_utc date := (now() at time zone 'utc')::date;
  v_today date;
  v_end date;
  v_limit int := least(greatest(coalesce(p_days, 30), 1), 120);
  v_days jsonb;
  v_rate numeric;
  v_rate_date date;
begin
  if auth.uid() is null
     or not public.has_role(p_org, array['owner','admin','accountant','cashier']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select decimals into v_dec from public.currencies where code = v_cur;
  -- A dollar shop has no equivalent to show: its dollar figures are null.
  if v_dec is null then raise exception 'unknown currency' using errcode = '22023'; end if;
  v_today := case when p_today between v_utc - 1 and v_utc + 1 then p_today else v_utc end;
  v_end := least(coalesce(p_before - 1, v_today), v_today);
  select rate, rate_date into v_rate, v_rate_date from public.exchange_rates
  where org_id = p_org and base_currency = 'USD' and quote_currency = v_cur and rate_date <= v_today
  order by rate_date desc, seq desc limit 1;

  with cash_accounts as (
    select distinct account_id from public.cashboxes where org_id = p_org and currency = v_cur
  ),
  -- Net cash movement of every entry; an entry between two cash boxes nets to zero and is skipped.
  moves as (
    select e.id, e.entry_date as day,
           sum(l.debit - l.credit)::numeric as net,
           max(case when e.fx_quote = v_cur then e.fx_rate end) as rate
    from public.journal_entries e
    join public.journal_lines l on l.entry_id = e.id and l.org_id = e.org_id
    where e.org_id = p_org and l.currency = v_cur
      and l.account_id in (select account_id from cash_accounts)
      and e.entry_date <= v_end
    group by e.id, e.entry_date
    having sum(l.debit - l.credit) <> 0
  ),
  priced as (
    select m.*, public.usd_minor(abs(m.net), coalesce(m.rate, public.usd_rate_on(p_org, v_cur, m.day)), v_dec) as usd
    from moves m
  ),
  per_day as (
    select day,
           sum(case when net > 0 then net else 0 end) as cash_in,
           sum(case when net < 0 then -net else 0 end) as cash_out,
           sum(case when net > 0 then usd else 0 end) as usd_in,
           sum(case when net < 0 then usd else 0 end) as usd_out,
           bool_and(usd is not null) as usd_known,
           count(*) as ops
    from priced group by day
  ),
  -- Today always appears, even before its first operation.
  all_days as (
    select day, cash_in, cash_out, usd_in, usd_out, usd_known, ops from per_day
    union all
    select v_end, 0, 0, 0, 0, true, 0 where v_end = v_today and not exists (select 1 from per_day where day = v_today)
  ),
  running as (
    select d.*, sum(d.cash_in - d.cash_out) over (order by d.day) as closing from all_days d
  ),
  page as (
    select * from running order by day desc limit v_limit
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'day', p.day,
           'rate', trim_scale(r.rate)::text,
           'in_minor', p.cash_in::bigint::text,
           'out_minor', p.cash_out::bigint::text,
           'in_usd_minor', case when p.usd_known then p.usd_in::bigint::text end,
           'out_usd_minor', case when p.usd_known then p.usd_out::bigint::text end,
           'operations', p.ops,
           'closing_minor', p.closing::bigint::text,
           'closing_usd_minor', public.usd_minor(p.closing, r.rate, v_dec)::bigint::text
         ) order by p.day desc), '[]'::jsonb)
    into v_days
  from page p
  left join lateral (select public.usd_rate_on(p_org, v_cur, p.day) as rate) r on true;

  return jsonb_build_object('currency', v_cur, 'decimals', v_dec, 'today', v_today,
                            'rate', trim_scale(v_rate)::text, 'rate_date', v_rate_date, 'days', v_days);
end $$;
revoke all on function public.get_cash_book(uuid, text, date, int, date) from public, anon;
grant execute on function public.get_cash_book(uuid, text, date, int, date) to authenticated;

comment on function public.get_cash_book(uuid, text, date, int, date) is
  'Daily cash book in the shop currency: per day the cash in and out with their dollar equivalents at the rate saved on each operation, and the closing cash balance with its dollar value at that day''s rate.';
