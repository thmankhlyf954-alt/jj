-- 0080: the cash box reads only the days it shows. Before, every page grouped the whole cash
-- history (about 70-100 ms at 30,000 operations); now the page's days are found through the
-- date index and everything earlier is a single opening sum. Same figures, same JSON.
begin;
set local lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.get_cash_book(p_org uuid, p_currency text, p_before date DEFAULT NULL::date, p_days integer DEFAULT 30, p_today date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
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
  v_from date;
  v_opening numeric;
  v_accounts uuid[];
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

  select coalesce(array_agg(distinct account_id), '{}') into v_accounts
  from public.cashboxes where org_id = p_org and currency = v_cur;

  -- 0080: only the days on this page are grouped per entry; everything before the first of the
  -- last v_limit days with cash movement is one opening sum.
  select min(day) into v_from from (
    select distinct e.entry_date as day
    from public.journal_lines l
    join public.journal_entries e on e.id = l.entry_id and e.org_id = l.org_id
    where l.org_id = p_org and l.currency = v_cur and l.account_id = any (v_accounts) and e.entry_date <= v_end
    order by 1 desc
    limit v_limit
  ) last_days;
  v_from := coalesce(v_from, v_end);

  select coalesce(sum(l.debit - l.credit), 0) into v_opening
  from public.journal_lines l
  join public.journal_entries e on e.id = l.entry_id and e.org_id = l.org_id
  where l.org_id = p_org and l.currency = v_cur and l.account_id = any (v_accounts) and e.entry_date < v_from;

  with cash_accounts as (
    select unnest(v_accounts) as account_id
  ),
  -- Net cash movement of every entry on the page; an entry between two cash boxes nets to zero and is skipped.
  moves as (
    select e.id, e.entry_date as day,
           sum(l.debit - l.credit)::numeric as net,
           max(case when e.fx_quote = v_cur then e.fx_rate end) as rate
    from public.journal_entries e
    join public.journal_lines l on l.entry_id = e.id and l.org_id = e.org_id
    where e.org_id = p_org and l.currency = v_cur
      and l.account_id in (select account_id from cash_accounts)
      and e.entry_date <= v_end and e.entry_date >= v_from
    group by e.id, e.entry_date
    having sum(l.debit - l.credit) <> 0
  ),
  per_day as (
    select day,
           sum(case when net > 0 then net else 0 end) as cash_in,
           sum(case when net < 0 then -net else 0 end) as cash_out,
           count(*) as ops
    from moves group by day
  ),
  -- Today always appears, even before its first operation.
  all_days as (
    select day, cash_in, cash_out, ops from per_day
    union all
    select v_end, 0, 0, 0 where v_end = v_today and not exists (select 1 from per_day where day = v_today)
  ),
  running as (
    select d.*, v_opening + sum(d.cash_in - d.cash_out) over (order by d.day) as closing from all_days d
  ),
  page_days as (
    select * from running order by day desc limit v_limit
  ),
  -- Dollar values are worked out only for the days shown, not for the whole history.
  priced as (
    select m.day, m.net, public.usd_minor(abs(m.net), coalesce(m.rate, public.usd_rate_on(p_org, v_cur, m.day)), v_dec) as usd
    from moves m where m.day in (select day from page_days)
  ),
  usd_day as (
    select day,
           sum(case when net > 0 then usd else 0 end) as usd_in,
           sum(case when net < 0 then usd else 0 end) as usd_out,
           bool_and(usd is not null) as usd_known
    from priced group by day
  ),
  page as (
    select pd.*, coalesce(u.usd_in, 0) as usd_in, coalesce(u.usd_out, 0) as usd_out, coalesce(u.usd_known, true) as usd_known
    from page_days pd left join usd_day u on u.day = pd.day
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
end $function$;

commit;
