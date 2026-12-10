-- 0084: «صناديق المحل» in the shop's own currency (2026-12-10).
--
-- get_shop_boxes(p_org) reads the ledger in the company's base currency. A company kept in USD
-- whose shop sells in SYP (seen in production) then shows its boxes almost empty: the SYP cash
-- appears only as "another currency" and the goods, profit and debts in SYP are missed.
-- get_shop_boxes(p_org, p_currency) is the same calculation in the currency the app passes (the
-- shop's currency); every other currency's cash is listed apart, as before. Read-only; the old
-- one-argument function stays as it is for older app versions.

create function public.get_shop_boxes(p_org uuid, p_currency text) returns jsonb
language plpgsql stable security definer set search_path = public, extensions, pg_temp as $$
declare
  v_cur text;
  v_set public.org_settings%rowtype;
  v_cash bigint; v_stock bigint; v_ar bigint; v_ap bigint;
  v_profit bigint; v_pending bigint; v_expenses bigint; v_worth bigint;
  v_other jsonb;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant','viewer']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- The shop's own currency (what it sells in), not the company's base currency: a company kept
  -- in USD whose shop trades in SYP has its whole ledger in SYP. Unknown text falls back to base.
  v_cur := upper(nullif(btrim(coalesce(p_currency, '')), ''));
  if v_cur is null or v_cur !~ '^[A-Z]{3}$' then
    select upper(base_currency) into v_cur from public.organizations where id = p_org;
  end if;
  select * into v_set from public.org_settings where org_id = p_org;

  select coalesce(sum(jl.debit - jl.credit), 0)::bigint into v_cash
  from public.journal_lines jl join public.cashboxes cb on cb.org_id = jl.org_id and cb.account_id = jl.account_id
  where jl.org_id = p_org and jl.currency = v_cur;
  select coalesce(jsonb_agg(jsonb_build_object('currency', c, 'minor', m::text) order by c), '[]'::jsonb) into v_other
  from (select jl.currency c, sum(jl.debit - jl.credit) m
        from public.journal_lines jl join public.cashboxes cb on cb.org_id = jl.org_id and cb.account_id = jl.account_id
        where jl.org_id = p_org and jl.currency <> v_cur group by jl.currency) x;

  select coalesce(sum(case when jl.account_id = v_set.inventory_account_id then jl.debit - jl.credit else 0 end), 0)::bigint,
         coalesce(sum(case when jl.account_id = v_set.receivable_account_id then jl.debit - jl.credit else 0 end), 0)::bigint,
         coalesce(sum(case when jl.account_id = v_set.payable_account_id then jl.credit - jl.debit else 0 end), 0)::bigint,
         coalesce(sum(case when a.type = 'revenue' or jl.account_id = v_set.cogs_account_id then jl.credit - jl.debit else 0 end), 0)::bigint,
         coalesce(sum(case when a.type = 'expense' and jl.account_id is distinct from v_set.cogs_account_id then jl.debit - jl.credit else 0 end), 0)::bigint,
         coalesce(sum(case when a.type = 'asset' then jl.debit - jl.credit when a.type = 'liability' then jl.debit - jl.credit else 0 end), 0)::bigint
    into v_stock, v_ar, v_ap, v_profit, v_expenses, v_worth
  from public.journal_lines jl join public.accounts a on a.id = jl.account_id
  where jl.org_id = p_org and jl.currency = v_cur;

  -- Profit still in customers' debts: per open sales invoice, its profit (revenue less cost in its
  -- own entry and in its returns' entries) × what is still owed ÷ its total after returns.
  -- Profit still in customers' debts, per customer. Each customer's balance (all their receivable
  -- items: invoices, returns, payments, cancelled payments, dollar revaluations, opening balances)
  -- is spread over what created the debt, newest first (payments settle the oldest first):
  --   a sales invoice (after returns) carries its own profit share (revenue less cost in its entry
  --   and its returns' entries) ÷ its total; a dollar revaluation gain is all profit; an opening
  --   balance is none. collected = profit − in debts, so it can never exceed what came in.
  with bal as (
    select ct.contact_id, sum(ct.amount_minor * ct.direction) as b
    from public.contact_transactions ct
    where ct.org_id = p_org and ct.account_side = 'receivable' and ct.currency = v_cur
    group by ct.contact_id
    having sum(ct.amount_minor * ct.direction) > 0
  ), sales as (
    select i.id, i.contact_id, i.created_at, i.journal_entry_id,
           i.total_minor - coalesce((select sum(r.total_minor) from public.sales_returns r where r.invoice_id = i.id), 0) as net_total
    from public.invoices i join bal on bal.contact_id = i.contact_id
    where i.org_id = p_org and i.kind = 'sales' and i.status = 'posted' and i.currency = v_cur
  ), ents as (
    select s.id as inv_id, s.journal_entry_id as entry_id from sales s
    union all
    select r.invoice_id, r.journal_entry_id from public.sales_returns r join sales s on s.id = r.invoice_id
  ), prof as (
    select e.inv_id, sum(jl.credit - jl.debit) as p
    from ents e join public.journal_lines jl on jl.entry_id = e.entry_id join public.accounts a on a.id = jl.account_id
    where a.type = 'revenue' or jl.account_id = v_set.cogs_account_id
    group by e.inv_id
  ), sources as (
    select s.contact_id, s.created_at, s.id::text as sid, s.net_total as amount, coalesce(prof.p, 0)::numeric as profit
    from sales s left join prof on prof.inv_id = s.id where s.net_total > 0
    union all
    select ct.contact_id, ct.created_at, ct.id::text, ct.amount_minor, ct.amount_minor::numeric
    from public.contact_transactions ct join bal on bal.contact_id = ct.contact_id
    where ct.org_id = p_org and ct.account_side = 'receivable' and ct.currency = v_cur
      and ct.kind = 'adjustment' and ct.source_type = 'fx_revaluation' and ct.direction = 1
    union all
    select ct.contact_id, ct.created_at, ct.id::text, ct.amount_minor, 0::numeric
    from public.contact_transactions ct join bal on bal.contact_id = ct.contact_id
    where ct.org_id = p_org and ct.account_side = 'receivable' and ct.currency = v_cur and ct.kind = 'opening_balance' and ct.direction = 1
  ), spread as (
    select src.amount, src.profit, bal.b,
           sum(src.amount) over (partition by src.contact_id order by src.created_at desc, src.sid desc
                                 rows between unbounded preceding and current row) - src.amount as newer
    from sources src join bal on bal.contact_id = src.contact_id
  )
  select coalesce(sum(round(profit * greatest(least(amount, b - newer), 0)::numeric / amount)), 0)::bigint into v_pending
  from spread;

  return jsonb_build_object(
    'currency', v_cur,
    'cash_minor', v_cash::text, 'other_cash', v_other,
    'stock_minor', v_stock::text,
    'receivable_minor', v_ar::text, 'payable_minor', v_ap::text,
    'profit_minor', v_profit::text, 'pending_profit_minor', v_pending::text, 'collected_profit_minor', (v_profit - v_pending)::text,
    'expenses_minor', v_expenses::text,
    'worth_minor', v_worth::text,
    'other_minor', (v_worth - (v_cash + v_stock + v_ar - v_ap))::text);
end $$;

revoke all on function public.get_shop_boxes(uuid, text) from public, anon;
grant execute on function public.get_shop_boxes(uuid, text) to authenticated;
