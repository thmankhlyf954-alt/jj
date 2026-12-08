-- 0083: the shop owner's way of seeing the money (2026-12-08).
--
-- 1) record_owner_funded_purchase: goods bought with the owner's own money. One operation: the
--    owner's money enters the cash box (Dr cash, Cr owner's equity 3000), then the purchase is paid
--    from it in full (record_shop_trade). The box never goes below zero, the goods and their value
--    enter stock, and a retry with the same key is answered from the first result (nothing twice).
--
-- 2) get_shop_boxes: the four boxes, from the general ledger, exact, in the shop's currency:
--    - cash: the cash boxes (other-currency boxes listed apart, in their own currency);
--    - stock: the value of the goods on the shelf (inventory account = stock valuation);
--    - profit: sales revenue less the cost of what was sold (all time), split into what was
--      collected and what still sits in customers' debts. An invoice's profit moves from
--      "in debts" to "collected" in proportion to what was paid on it; a fully paid invoice is
--      fully collected. collected + in debts = profit exactly (collected is the remainder);
--    - general: what the shop is worth = assets − liabilities; it equals cash + stock + what
--      customers owe − what the shop owes suppliers (+ "other", shown only when not zero).
begin;

create function public.record_owner_funded_purchase(
  p_org uuid, p_branch uuid, p_contact uuid, p_currency text, p_lines jsonb,
  p_cashbox uuid, p_key text, p_issue_date date default null
) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_date date := coalesce(p_issue_date, (now() at time zone 'utc')::date);
  v_currency text := upper(btrim(coalesce(p_currency, '')));
  v_total bigint;
  v_count int;
  v_box public.cashboxes%rowtype;
  v_equity uuid;
  v_old public.operation_requests%rowtype;
  v_res jsonb;
begin
  if v_uid is null then raise exception 'forbidden' using errcode = '42501'; end if;
  if not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_key is null or length(btrim(p_key)) not between 8 and 140 then
    raise exception 'invalid idempotency key' using errcode = '22023';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) not between 1 and 500 then
    raise exception 'between 1 and 500 lines are required' using errcode = '22023';
  end if;
  select count(*) into v_count from jsonb_array_elements(p_lines) e
  where jsonb_typeof(e) <> 'object'
     or coalesce(e->>'product_id', '') !~ '^[0-9a-fA-F-]{36}$'
     or coalesce(e->>'qty_milli', '') !~ '^[1-9][0-9]{0,15}$'
     or coalesce(e->>'unit_minor', '') !~ '^(0|[1-9][0-9]{0,17})$';
  if v_count > 0 then raise exception 'invalid line' using errcode = '22023'; end if;
  -- The invoice total, by the purchase's own line rule (no discount or tax in shop trades).
  select sum(round((e->>'qty_milli')::numeric * (e->>'unit_minor')::numeric / 1000))::bigint into v_total
  from jsonb_array_elements(p_lines) e;
  if v_total is null or v_total <= 0 then raise exception 'purchase total must be positive' using errcode = '22023'; end if;

  -- Same lock and key as record_shop_trade: a retry is answered by its replay, before any money moves.
  perform pg_advisory_xact_lock(hashtextextended(p_org::text || ':' || p_key, 52));
  select * into v_old from public.operation_requests where org_id = p_org and idempotency_key = p_key;
  if found then
    return public.record_shop_trade(p_org, p_branch, 'purchase', p_contact, v_currency, p_lines,
                                    v_total::text, p_cashbox, p_key, v_date);
  end if;

  select * into v_box from public.cashboxes
    where id = p_cashbox and org_id = p_org and currency = v_currency and (branch_id is null or branch_id = p_branch)
    for update;
  if not found then raise exception 'cashbox must belong to this organization, branch and currency' using errcode = '22023'; end if;
  -- Owner's money goes to the owner's account (3000, created with every shop; added if missing).
  select id into v_equity from public.accounts where org_id = p_org and code = '3000';
  if v_equity is null then
    insert into public.accounts(org_id, code, name, type) values (p_org, '3000', 'رأس مال المالك', 'equity')
      on conflict do nothing;
    select id into v_equity from public.accounts where org_id = p_org and code = '3000';
  end if;
  if v_equity is null or not exists (select 1 from public.accounts where id = v_equity and type = 'equity') then
    raise exception 'owner equity account is not configured' using errcode = '22023';
  end if;
  if not exists (select 1 from public.branches where id = p_branch and org_id = p_org) then
    raise exception 'branch does not belong to this organization' using errcode = '22023';
  end if;

  -- The owner's money comes in first, so the box never dips below zero.
  perform public.post_journal_entry(p_org, p_branch, v_date, 'Owner funds a purchase', p_key || ':owner-funds',
    jsonb_build_array(
      jsonb_build_object('account_id', v_box.account_id, 'currency', v_currency, 'debit', v_total, 'credit', 0),
      jsonb_build_object('account_id', v_equity, 'currency', v_currency, 'debit', 0, 'credit', v_total)));

  v_res := public.record_shop_trade(p_org, p_branch, 'purchase', p_contact, v_currency, p_lines,
                                    v_total::text, p_cashbox, p_key, v_date);
  if (v_res->>'total_minor')::bigint <> v_total then
    raise exception 'purchase total does not match the owner funds' using errcode = '22023';
  end if;
  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
    values (p_org, v_uid, 'post', 'owner_funds', (v_res->>'invoice_id')::uuid,
            jsonb_build_object('invoice', v_res->>'invoice_id', 'amount', v_total, 'cashbox', p_cashbox));
  return v_res || jsonb_build_object('owner_funded_minor', v_total::text);
end $$;

revoke all on function public.record_owner_funded_purchase(uuid, uuid, uuid, text, jsonb, uuid, text, date) from public, anon;
grant execute on function public.record_owner_funded_purchase(uuid, uuid, uuid, text, jsonb, uuid, text, date) to authenticated;

create function public.get_shop_boxes(p_org uuid) returns jsonb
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
  select upper(base_currency) into v_cur from public.organizations where id = p_org;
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
  with bills as (
    select ct.id, ct.source_id as inv_id, ct.amount_minor
    from public.contact_transactions ct
    where ct.org_id = p_org and ct.kind = 'sales_invoice' and ct.currency = v_cur
  ), paid as (
    select al.open_transaction_id as id, sum(al.amount_minor) as s
    from public.contact_allocations al join bills b on b.id = al.open_transaction_id
    group by al.open_transaction_id
  ), inv as (
    select i.id, i.total_minor, i.journal_entry_id, b.amount_minor - coalesce(pd.s, 0) as open_left
    from bills b left join paid pd on pd.id = b.id
    join public.invoices i on i.id = b.inv_id
    where i.org_id = p_org and i.kind = 'sales' and i.status = 'posted'
      and b.amount_minor - coalesce(pd.s, 0) > 0
  ), rets as (
    select r.invoice_id, sum(r.total_minor) as tot from public.sales_returns r join inv on inv.id = r.invoice_id group by r.invoice_id
  ), ents as (
    select inv.id as inv_id, inv.journal_entry_id as entry_id from inv
    union all
    select r.invoice_id, r.journal_entry_id from public.sales_returns r join inv on inv.id = r.invoice_id
  ), prof as (
    select e.inv_id, sum(jl.credit - jl.debit) as p
    from ents e join public.journal_lines jl on jl.entry_id = e.entry_id join public.accounts a on a.id = jl.account_id
    where a.type = 'revenue' or jl.account_id = v_set.cogs_account_id
    group by e.inv_id
  ), net as (
    select inv.id, inv.open_left, inv.total_minor - coalesce(rets.tot, 0) as net_total, coalesce(prof.p, 0) as profit
    from inv left join rets on rets.invoice_id = inv.id left join prof on prof.inv_id = inv.id
  )
  select coalesce(sum(round(profit * least(open_left, net_total)::numeric / net_total)), 0)::bigint into v_pending
  from net where net_total > 0;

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

revoke all on function public.get_shop_boxes(uuid) from public, anon;
grant execute on function public.get_shop_boxes(uuid) to authenticated;

commit;
