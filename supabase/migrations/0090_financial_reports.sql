-- 0090: financial reports. Read only: three functions, no table, no data changed.
--   get_cash_flow          where the cash came from and where it went, between two dates
--   get_profit_loss_usd    each income/expense account in dollars, at the rate saved with each entry
--   get_account_statement  one ledger account, line by line, with the running balance
-- All amounts are minor units as text. Same readers as get_financial_summary.
begin;

create function public.get_cash_flow(p_org uuid, p_currency text, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, public, extensions, auth, pg_temp as $$
declare
  v_cur text := upper(btrim(coalesce(p_currency, '')));
  v_dec int;
  v_accounts uuid[];
  v_opening numeric; v_closing numeric; v_groups jsonb; v_unrated bigint;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant','viewer']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_from > p_to then raise exception 'invalid date range' using errcode = '22023'; end if;
  select decimals into v_dec from public.currencies where code = v_cur;
  if v_dec is null then raise exception 'unknown currency' using errcode = '22023'; end if;
  select coalesce(array_agg(distinct account_id), '{}') into v_accounts from public.cashboxes where org_id = p_org and currency = v_cur;

  -- One pass over the cash lines; an entry between two of the shop's own boxes nets to zero and is
  -- neither money in nor money out.
  -- The entry's own rate when it is for this currency, otherwise the rate of its day (as get_cash_book).
  with cash as (
    select e.id, e.entry_date, case when e.fx_quote = v_cur then e.fx_rate end as fx_rate, coalesce(e.reverses_entry_id, e.id) as src, sum(l.debit::numeric - l.credit) as net
    from public.journal_lines l join public.journal_entries e on e.id = l.entry_id and e.org_id = l.org_id
    where l.org_id = p_org and l.currency = v_cur and l.account_id = any(v_accounts) and e.entry_date <= p_to
    group by e.id
  ), moved as (
    select c.id, c.src, c.net, coalesce(c.fx_rate, public.usd_rate_on(p_org, v_cur, c.entry_date)) as fx_rate
    from cash c where c.entry_date >= p_from and c.net <> 0
  ), named as (
    select m.id, m.net, m.fx_rate, coalesce(
      (select case i.kind when 'sales' then 'sales' else 'purchases' end from public.invoices i
        where i.settlement_journal_entry_id = m.src and i.org_id = p_org limit 1),
      (select 'sales_returns' from public.sales_returns r where r.journal_entry_id = m.src and r.org_id = p_org limit 1),
      (select 'purchase_returns' from public.purchase_returns r where r.journal_entry_id = m.src and r.org_id = p_org limit 1),
      (select 'purchases' from public.operation_cancellations c where c.settlement_journal_entry_id = m.src and c.org_id = p_org limit 1),
      (select 'count' from public.cash_counts c where c.journal_entry_id = m.src and c.org_id = p_org
        -- A gap the owner explained as his own money (0083) is the owner's, not a shortage.
        and not exists (select 1 from public.journal_lines l join public.accounts a on a.id = l.account_id
                        where l.entry_id = m.src and l.org_id = p_org and a.type = 'equity') limit 1),
      (select case t.account_side when 'receivable' then 'collections' else 'supplier_payments' end from public.contact_transactions t
        where t.journal_entry_id = m.src and t.org_id = p_org limit 1),
      -- Anything else is named by the other side of the entry: its largest line that is not cash.
      (select case a.type::text when 'expense' then 'expenses' when 'revenue' then 'other_income' when 'equity' then 'owner' else 'other' end
        from public.journal_lines l join public.accounts a on a.id = l.account_id and a.org_id = l.org_id
        where l.entry_id = m.id and l.org_id = p_org and l.currency = v_cur and l.account_id <> all(v_accounts)
        order by l.debit + l.credit desc, l.id limit 1),
      'other') as kind
    from moved m
  ), grouped as (
    select kind, count(*) as n,
      coalesce(sum(net) filter (where net > 0), 0) as cash_in, coalesce(-sum(net) filter (where net < 0), 0) as cash_out,
      -- Rounded once per group.
      round(sum(net * power(10::numeric, 2 - v_dec) / nullif(fx_rate, 0)) filter (where net > 0)) as usd_in,
      -round(sum(net * power(10::numeric, 2 - v_dec) / nullif(fx_rate, 0)) filter (where net < 0)) as usd_out,
      count(*) filter (where fx_rate is null) as unrated
    from named group by kind
  )
  select coalesce((select sum(net) from cash where entry_date < p_from), 0), coalesce((select sum(net) from cash), 0),
         (select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'operations', n, 'in_minor', cash_in::text, 'out_minor', cash_out::text,
            'in_usd_minor', case when v_cur = 'USD' or unrated > 0 then null else coalesce(usd_in, 0)::text end,
            'out_usd_minor', case when v_cur = 'USD' or unrated > 0 then null else coalesce(usd_out, 0)::text end) order by kind), '[]'::jsonb) from grouped),
         (select coalesce(sum(unrated), 0) from grouped)
    into v_opening, v_closing, v_groups, v_unrated;
  return jsonb_build_object('currency', v_cur, 'opening_minor', v_opening::text, 'closing_minor', v_closing::text, 'groups', v_groups, 'unrated', v_unrated);
end $$;

-- The lira figures of a past month at today's rate would say little about what was earned. Here each
-- entry counts at the rate saved with it (0071). Empty for a dollar shop.
create function public.get_profit_loss_usd(p_org uuid, p_currency text, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, public, extensions, auth, pg_temp as $$
declare v_cur text := upper(btrim(coalesce(p_currency, ''))); v_dec int; v jsonb;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant','viewer']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_from > p_to then raise exception 'invalid date range' using errcode = '22023'; end if;
  select decimals into v_dec from public.currencies where code = v_cur;
  if v_dec is null then raise exception 'unknown currency' using errcode = '22023'; end if;
  if v_cur = 'USD' then return jsonb_build_object('unrated', 0, 'accounts', '[]'::jsonb); end if;
  with x as (
    select a.code, a.type::text as type, coalesce(case when e.fx_quote = v_cur then e.fx_rate end, public.usd_rate_on(p_org, v_cur, e.entry_date)) as fx_rate,
           sum(case when a.type = 'revenue' then l.credit::numeric - l.debit else l.debit::numeric - l.credit end) as amount, count(distinct e.id) as n
    from public.journal_entries e
    join public.journal_lines l on l.entry_id = e.id and l.org_id = e.org_id
    join public.accounts a on a.id = l.account_id and a.org_id = l.org_id
    where e.org_id = p_org and e.entry_date between p_from and p_to and l.currency = v_cur and a.type in ('revenue', 'expense')
    group by 1, 2, 3
  ), byacc as (
    -- Rounded once per account.
    select code, round(sum(amount * power(10::numeric, 2 - v_dec) / nullif(fx_rate, 0))) as usd, sum(n) filter (where fx_rate is null) as unrated from x group by code
  )
  select jsonb_build_object('unrated', coalesce(sum(unrated), 0),
    'accounts', coalesce(jsonb_agg(jsonb_build_object('code', code, 'usd_minor', coalesce(usd, 0)::text) order by code), '[]'::jsonb)) into v from byacc;
  return v;
end $$;

-- Newest first. balance_minor is the account's balance (debit - credit) after that line.
create function public.get_account_statement(p_org uuid, p_account uuid, p_currency text, p_from date, p_to date, p_limit int default 50, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, public, extensions, auth, pg_temp as $$
declare
  v_cur text := upper(btrim(coalesce(p_currency, '')));
  v_acc public.accounts%rowtype;
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_offset int := greatest(coalesce(p_offset, 0), 0);
  v jsonb;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant','viewer']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_from is not null and p_to is not null and p_from > p_to then raise exception 'invalid date range' using errcode = '22023'; end if;
  select * into v_acc from public.accounts where id = p_account and org_id = p_org;
  if not found then raise exception 'account not found' using errcode = 'P0002'; end if;
  with l as (
    select jl.id, e.id as entry_id, e.entry_date, e.created_at, e.memo, jl.debit::numeric as debit, jl.credit::numeric as credit
    from public.journal_lines jl join public.journal_entries e on e.id = jl.entry_id and e.org_id = jl.org_id
    where jl.org_id = p_org and jl.account_id = p_account and jl.currency = v_cur and (p_to is null or e.entry_date <= p_to)
  ), inside as (
    select * from l where p_from is null or entry_date >= p_from
  ), start as (
    select coalesce((select sum(debit - credit) from l where p_from is not null and entry_date < p_from), 0) as opening
  ), run as (
    select i.*, (select opening from start) + sum(debit - credit) over (order by entry_date, created_at, id rows unbounded preceding) as balance from inside i
  ), page as (
    select * from run order by entry_date desc, created_at desc, id desc limit v_limit offset v_offset
  )
  select jsonb_build_object('code', v_acc.code, 'name', v_acc.name, 'type', v_acc.type, 'currency', v_cur,
    'opening_minor', (select opening from start)::text,
    'debit_minor', (select coalesce(sum(debit), 0) from inside)::text, 'credit_minor', (select coalesce(sum(credit), 0) from inside)::text,
    'closing_minor', ((select opening from start) + (select coalesce(sum(debit - credit), 0) from inside))::text,
    'total', (select count(*) from inside),
    'lines', coalesce((select jsonb_agg(jsonb_build_object('id', id::text, 'entry_id', entry_id, 'date', entry_date, 'at', created_at, 'memo', coalesce(memo, ''),
       'debit_minor', debit::text, 'credit_minor', credit::text, 'balance_minor', balance::text) order by entry_date desc, created_at desc, id desc) from page), '[]'::jsonb)) into v;
  return v;
end $$;

revoke all on function public.get_cash_flow(uuid, text, date, date) from public, anon;
revoke all on function public.get_profit_loss_usd(uuid, text, date, date) from public, anon;
revoke all on function public.get_account_statement(uuid, uuid, text, date, date, int, int) from public, anon;
grant execute on function public.get_cash_flow(uuid, text, date, date) to authenticated;
grant execute on function public.get_profit_loss_usd(uuid, text, date, date) to authenticated;
grant execute on function public.get_account_statement(uuid, uuid, text, date, date, int, int) to authenticated;

commit;
