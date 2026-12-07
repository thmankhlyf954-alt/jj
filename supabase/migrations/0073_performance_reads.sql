-- 0073: speed with thousands of operations (reads only; no data or money rule changes).
--
-- Measured locally on a shop with 30,000 operations (and a second shop with 20,000):
--   activity feed      955 ms -> ~40 ms   (each source read newest-first by index, then merged)
--   cash shift         897 ms -> ~170 ms  (entries classified with joins, not 10 lookups per line)
--   cash book          562 ms -> ~120 ms  (dollar values worked out only for the days shown)
--   latest 8 invoices  123 ms -> ~2 ms    (index on created_at)
-- Every function returns exactly what it returned before (compared row for row on that data).

create index if not exists invoices_org_created_idx on public.invoices (org_id, created_at desc);
create index if not exists journal_entries_org_created_idx on public.journal_entries (org_id, created_at desc);
create index if not exists journal_entries_org_date_idx on public.journal_entries (org_id, entry_date);
create index if not exists contact_tx_org_payment_created_idx on public.contact_transactions (org_id, created_at desc)
  where source_type = 'payment';
create index if not exists sales_returns_org_created_idx on public.sales_returns (org_id, created_at desc);
create index if not exists journal_lines_org_account_currency_idx on public.journal_lines (org_id, account_id, currency, id);

create or replace function public.get_activity_feed(p_org uuid, p_before timestamp with time zone DEFAULT NULL::timestamp with time zone, p_limit integer DEFAULT 40)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_all boolean;
  v_me uuid := auth.uid();
  v_before timestamptz := coalesce(p_before, 'infinity'::timestamptz);
  v_limit int := least(greatest(coalesce(p_limit, 40), 1), 100);
begin
  if not public.has_role(p_org, array['owner','admin','accountant','cashier','viewer']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  v_all := public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]);
  return coalesce((
    select jsonb_agg(to_jsonb(f) order by f.at desc)
    from (
      select u.*, (select trim_scale(j.fx_rate)::text from public.journal_entries j where j.id = u.entry_id) as fx_rate
      from (
        -- Sales and purchases
        (
        select i.id::text as id, case when i.kind = 'purchase' then 'purchase' else 'sale' end as kind, i.number as ref,
               i.party_name as party, i.total_minor::text as amount_minor, i.paid_minor::text as paid_minor,
               i.currency, i.created_at as at, i.created_by as by,
               (i.status = 'cancelled'
                or (i.kind = 'sales' and coalesce((select sum(r.total_minor) from public.sales_returns r
                                                   where r.org_id = i.org_id and r.invoice_id = i.id), 0) >= i.total_minor)) as voided,
               i.journal_entry_id as entry_id
        from public.invoices i
        where i.org_id = p_org and i.status in ('posted','cancelled') and i.journal_entry_id is not null
          and i.created_at < v_before and (v_all or i.created_by = v_me)
        order by i.created_at desc
        limit v_limit)
        union all
        -- Sales returns
        (
        select r.id::text, 'return', r.number, null, r.total_minor::text, r.refund_minor::text, r.currency, r.created_at, r.created_by, false,
               r.journal_entry_id
        from public.sales_returns r
        where r.org_id = p_org and r.created_at < v_before and (v_all or r.created_by = v_me)
        order by r.created_at desc
        limit v_limit)
        union all
        -- Payments received from customers or paid to suppliers (not the cash part of an invoice)
        (
        select t.id::text, case when t.account_side = 'payable' then 'paid' else 'received' end, null, c.name,
               t.amount_minor::text, null, t.currency, t.created_at, t.created_by,
               exists (select 1 from public.operation_cancellations x
                       where x.org_id = t.org_id and x.source_kind = 'payment' and x.source_id = t.id),
               t.journal_entry_id
        from public.contact_transactions t join public.contacts c on c.id = t.contact_id
        where t.org_id = p_org and t.source_type = 'payment' and t.created_at < v_before and (v_all or t.created_by = v_me)
        order by t.created_at desc
        limit v_limit)
        union all
        -- Expenses and stock changes recorded as journal entries of their own
        (
        select e.id::text,
               case when e.memo like 'Inventory adjustment%' or e.memo like 'Opening stock%' or e.memo like 'إدخال مخزون%' then 'stock' else 'expense' end,
               null, nullif(btrim(regexp_replace(e.memo, '^(Inventory adjustment:|Opening stock)\s*', '')), ''),
               (select sum(l.debit)::text from public.journal_lines l where l.entry_id = e.id), null,
               (select max(l.currency) from public.journal_lines l where l.entry_id = e.id), e.created_at, e.created_by,
               exists (select 1 from public.journal_entries x where x.org_id = e.org_id and x.reverses_entry_id = e.id),
               e.id
        from public.journal_entries e
        where e.org_id = p_org and e.created_at < v_before and e.reverses_entry_id is null
          and (v_all or e.created_by = v_me)
          and e.memo not like 'Sales invoice%' and e.memo not like 'Cash sale%' and e.memo not like 'Purchase invoice%'
          and e.memo not like 'Cash purchase%' and e.memo not like 'Sales return%' and e.memo not like 'Customer receipt%'
          and e.memo not like 'Supplier payment%' and e.memo not like 'Opening balance%'
          and e.memo not like 'Purchase cancelled%' and e.memo not like 'Purchase payment cancelled%'
          and e.memo not like 'Payment cancelled%'
          and (e.memo like 'Inventory adjustment%' or e.memo like 'Opening stock%' or e.memo like 'إدخال مخزون%'
               or exists (select 1 from public.journal_lines l join public.accounts a on a.id = l.account_id
                          where l.entry_id = e.id and l.debit > 0 and a.type = 'expense'))
        order by e.created_at desc
        limit v_limit)
      ) u
      order by u.at desc
      limit v_limit
    ) f), '[]'::jsonb);
end $function$

;

create or replace function public.get_cash_shift(p_org uuid, p_cashbox uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
declare
  v_box public.cashboxes%rowtype;
  v_set public.org_settings%rowtype;
  v_last public.cash_counts%rowtype;
  v_since timestamptz;
  v_mark bigint := 0;
  v_opening bigint := 0;
  v_balance bigint;
  v_groups jsonb;
  v_in bigint; v_out bigint;
  v_sales_count bigint;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant','cashier','viewer']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into v_box from public.cashboxes where id = p_cashbox and org_id = p_org;
  if not found then raise exception 'cashbox must belong to this organization' using errcode = '22023'; end if;
  select * into v_set from public.org_settings where org_id = p_org;
  select * into v_last from public.cash_counts where cashbox_id = p_cashbox order by created_at desc, id desc limit 1;
  if found then v_since := v_last.created_at; v_mark := v_last.ledger_mark; v_opening := v_last.counted_minor; end if;

  select coalesce(sum(debit - credit), 0)::bigint into v_balance
  from public.journal_lines where org_id = p_org and account_id = v_box.account_id and currency = v_box.currency;

  with mine as (
    select jl.entry_id, jl.debit, jl.credit
    from public.journal_lines jl
    where jl.org_id = p_org and jl.account_id = v_box.account_id and jl.currency = v_box.currency
      and jl.id > v_mark
      and not exists (select 1 from public.cash_counts cc where cc.journal_entry_id = jl.entry_id)
  ), ents as (
    select distinct entry_id from mine
  ), inv as (
    -- Paid-at-invoice cash is posted as the invoice's own settlement entry.
    select i.settlement_journal_entry_id as entry_id,
           bool_or(i.kind = 'sales') as is_sale, bool_or(i.kind = 'purchase') as is_purchase
    from public.invoices i
    where i.org_id = p_org and i.settlement_journal_entry_id in (select entry_id from ents)
    group by i.settlement_journal_entry_id
  ), ret as (
    select distinct sr.journal_entry_id as entry_id from public.sales_returns sr
    where sr.org_id = p_org and sr.journal_entry_id in (select entry_id from ents)
  ), box_accounts as (
    select distinct account_id from public.cashboxes
  ), lf as (
    -- What the other lines of each entry touch, read once per entry instead of once per test.
    select o.entry_id,
      coalesce(bool_or(o.account_id = v_set.sales_account_id and o.credit > 0), false) as sales_cr,
      coalesce(bool_or(o.account_id = v_set.sales_account_id and o.debit > 0), false) as sales_dr,
      coalesce(bool_or(o.account_id = v_set.receivable_account_id and o.credit > 0), false) as recv_cr,
      coalesce(bool_or(o.account_id = v_set.payable_account_id and o.debit > 0), false) as pay_dr,
      coalesce(bool_or(o.account_id = v_set.inventory_account_id and o.debit > 0), false) as inv_dr,
      coalesce(bool_or(a.type = 'expense' and o.debit > 0 and o.account_id <> v_box.account_id), false) as exp_dr,
      coalesce(bool_or(ba.account_id is not null and o.account_id <> v_box.account_id), false) as xfer
    from public.journal_lines o
    join public.accounts a on a.id = o.account_id
    left join box_accounts ba on ba.account_id = o.account_id
    where o.entry_id in (select entry_id from ents
                         except select entry_id from inv where is_sale or is_purchase
                         except select entry_id from ret)
    group by o.entry_id
  ), classified as (
    select m.debit, m.credit,
      case
        when coalesce(inv.is_sale, false) then 'sales'
        when coalesce(inv.is_purchase, false) then 'purchases'
        when ret.entry_id is not null then 'returns'
        when coalesce(lf.sales_cr, false) then 'sales'
        when coalesce(lf.sales_dr, false) then 'returns'
        when coalesce(lf.recv_cr, false) then 'collections'
        when coalesce(lf.pay_dr, false) then 'supplier_payments'
        when coalesce(lf.inv_dr, false) then 'purchases'
        when coalesce(lf.exp_dr, false) then 'expenses'
        when coalesce(lf.xfer, false) then 'transfers'
        else 'other'
      end as grp
    from mine m
    left join inv on inv.entry_id = m.entry_id
    left join ret on ret.entry_id = m.entry_id
    left join lf on lf.entry_id = m.entry_id
  ), agg as (
    select grp, sum(debit)::bigint as cash_in, sum(credit)::bigint as cash_out, count(*) as n from classified group by grp
  )
  select coalesce(jsonb_object_agg(grp, jsonb_build_object('in', cash_in::text, 'out', cash_out::text, 'count', n)), '{}'::jsonb),
         coalesce(sum(cash_in), 0), coalesce(sum(cash_out), 0)
    into v_groups, v_in, v_out from agg;

  -- Reconcile: whatever the time window missed goes to "other".
  if v_balance - v_opening <> v_in - v_out then
    v_groups := jsonb_set(v_groups, '{other}', jsonb_build_object(
      'in',  (coalesce((v_groups->'other'->>'in')::bigint, 0)  + greatest(v_balance - v_opening - (v_in - v_out), 0))::text,
      'out', (coalesce((v_groups->'other'->>'out')::bigint, 0) + greatest((v_in - v_out) - (v_balance - v_opening), 0))::text,
      'count', coalesce((v_groups->'other'->>'count')::int, 0)));
  end if;

  select count(*) into v_sales_count from public.invoices
  where org_id = p_org and kind = 'sales' and status = 'posted' and currency = v_box.currency
    and (v_box.branch_id is null or branch_id = v_box.branch_id)
    and (v_since is null or created_at >= v_since)
    and (v_last.id is null or settlement_journal_entry_id is null or exists (
          select 1 from public.journal_lines jl where jl.entry_id = invoices.settlement_journal_entry_id and jl.id > v_mark));

  return jsonb_build_object(
    'cashbox_id', v_box.id, 'cashbox_name', v_box.name, 'currency', v_box.currency,
    'since', v_since, 'opening_minor', v_opening::text, 'expected_minor', v_balance::text,
    'groups', v_groups, 'sales_count', v_sales_count,
    'last_count', case when v_last.id is null then null else jsonb_build_object(
      'at', v_last.created_at, 'counted_minor', v_last.counted_minor::text, 'difference_minor', v_last.difference_minor::text) end);
end $function$

;

create or replace function public.get_cash_book(p_org uuid, p_currency text, p_before date DEFAULT NULL::date, p_days integer DEFAULT 30, p_today date DEFAULT NULL::date)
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
    select d.*, sum(d.cash_in - d.cash_out) over (order by d.day) as closing from all_days d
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
end $function$

;

revoke all on function public.get_activity_feed(uuid, timestamptz, int) from public, anon;
grant execute on function public.get_activity_feed(uuid, timestamptz, int) to authenticated;
revoke all on function public.get_cash_shift(uuid, uuid) from public, anon;
grant execute on function public.get_cash_shift(uuid, uuid) to authenticated;
revoke all on function public.get_cash_book(uuid, text, date, int, date) from public, anon;
grant execute on function public.get_cash_book(uuid, text, date, int, date) to authenticated;
