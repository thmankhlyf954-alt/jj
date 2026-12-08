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
--
-- 3) Cancelling an owner-funded purchase also gives the owner's money back (the box is unchanged),
--    and the owner-funds entry cannot be reversed on its own.
-- 4) record_cash_count gains p_owner: a difference that is the owner's own money (put in, or taken
--    out) goes to the owner's account, not to cash over/short (which would count it as profit/loss).
begin;

-- The owner's account (3000, created with every shop); added if an old shop lacks it.
create function public.owner_equity_account(p_org uuid) returns uuid
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_id uuid;
begin
  select id into v_id from public.accounts where org_id = p_org and code = '3000';
  if v_id is null then
    insert into public.accounts(org_id, code, name, type) values (p_org, '3000', 'رأس مال المالك', 'equity') on conflict do nothing;
    select id into v_id from public.accounts where org_id = p_org and code = '3000';
  end if;
  if v_id is null or not exists (select 1 from public.accounts where id = v_id and type = 'equity') then
    raise exception 'owner equity account is not configured' using errcode = '22023';
  end if;
  return v_id;
end $$;
revoke all on function public.owner_equity_account(uuid) from public, anon, authenticated;

-- Which purchases were paid with the owner's money, and the entry that brought it in.
create table public.owner_funded_purchases (
  invoice_id uuid primary key references public.invoices(id),
  org_id uuid not null references public.organizations(id),
  journal_entry_id uuid not null references public.journal_entries(id),
  amount_minor bigint not null check (amount_minor > 0),
  created_at timestamptz not null default now()
);
create index owner_funded_purchases_org_idx on public.owner_funded_purchases(org_id);
create index owner_funded_purchases_entry_idx on public.owner_funded_purchases(journal_entry_id);
alter table public.owner_funded_purchases enable row level security;
create policy owner_funded_purchases_read on public.owner_funded_purchases for select to authenticated
  using (org_id in (select public.member_org_ids(array['owner','admin','accountant','viewer']::public.member_role[])));
revoke all on public.owner_funded_purchases from anon;
revoke all on public.owner_funded_purchases from authenticated;
grant select on public.owner_funded_purchases to authenticated;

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
  v_funds uuid;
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
  v_equity := public.owner_equity_account(p_org);
  if not exists (select 1 from public.branches where id = p_branch and org_id = p_org) then
    raise exception 'branch does not belong to this organization' using errcode = '22023';
  end if;

  -- The owner's money comes in first, so the box never dips below zero.
  v_funds := public.post_journal_entry(p_org, p_branch, v_date, 'Owner funds a purchase', p_key || ':owner-funds',
    jsonb_build_array(
      jsonb_build_object('account_id', v_box.account_id, 'currency', v_currency, 'debit', v_total, 'credit', 0),
      jsonb_build_object('account_id', v_equity, 'currency', v_currency, 'debit', 0, 'credit', v_total)));

  v_res := public.record_shop_trade(p_org, p_branch, 'purchase', p_contact, v_currency, p_lines,
                                    v_total::text, p_cashbox, p_key, v_date);
  if (v_res->>'total_minor')::bigint <> v_total then
    raise exception 'purchase total does not match the owner funds' using errcode = '22023';
  end if;
  insert into public.owner_funded_purchases(invoice_id, org_id, journal_entry_id, amount_minor)
    values ((v_res->>'invoice_id')::uuid, p_org, v_funds, v_total);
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

revoke all on function public.get_shop_boxes(uuid) from public, anon;
grant execute on function public.get_shop_boxes(uuid) to authenticated;

-- 3) Cancelling: the purchase is cancelled as before; an owner-funded one also gives the owner's
-- money back, so the cash box is exactly as it was before the purchase.
alter function public.cancel_purchase(uuid, uuid, text, date) rename to cancel_purchase_core;
revoke all on function public.cancel_purchase_core(uuid, uuid, text, date) from public, anon, authenticated;

create function public.cancel_purchase(p_org uuid, p_invoice uuid, p_key text, p_date date default null) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_res jsonb;
  v_own public.owner_funded_purchases%rowtype;
  v_inv public.invoices%rowtype;
  v_back uuid;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  v_res := public.cancel_purchase_core(p_org, p_invoice, p_key, p_date);  -- its own checks, lock and replay
  if coalesce((v_res->>'replayed')::boolean, false) then return v_res; end if;
  select * into v_own from public.owner_funded_purchases where invoice_id = p_invoice and org_id = p_org;
  if not found then return v_res; end if;
  select * into v_inv from public.invoices where id = p_invoice;
  v_back := public.post_journal_entry(p_org, v_inv.branch_id, public.cancel_date(p_date, v_inv.issue_date),
                                      'Owner funds returned ' || v_inv.number, p_key || ':owner-back',
                                      public.opposite_journal_lines(v_own.journal_entry_id));
  v_res := v_res || jsonb_build_object('owner_back_minor', v_own.amount_minor::text,
    'cash_back_minor', (coalesce((v_res->>'cash_back_minor')::bigint, 0) - v_own.amount_minor)::text);
  -- A retry answers with the same, complete result.
  update public.operation_requests set result = v_res - 'replayed' where org_id = p_org and idempotency_key = p_key;
  return v_res;
end $$;
revoke all on function public.cancel_purchase(uuid, uuid, text, date) from public, anon;
grant execute on function public.cancel_purchase(uuid, uuid, text, date) to authenticated;

-- The owner-funds entry of a purchase is undone only by cancelling the purchase.
alter function public.reverse_journal_entry(uuid, text, text, date) rename to reverse_journal_entry_core;
revoke all on function public.reverse_journal_entry_core(uuid, text, text, date) from public, anon, authenticated;

create function public.reverse_journal_entry(p_entry uuid, p_key text, p_memo text default null, p_date date default null) returns uuid
language plpgsql security definer set search_path = pg_catalog, public, extensions, auth, pg_temp as $$
declare
  v_org uuid;
begin
  select org_id into v_org from public.journal_entries where id = p_entry;
  if auth.uid() is null or v_org is null or not public.has_role(v_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if exists (select 1 from public.owner_funded_purchases where journal_entry_id = p_entry) then
    raise exception 'owner funds of a purchase are returned by cancelling the purchase' using errcode = '55000';
  end if;
  return public.reverse_journal_entry_core(p_entry, p_key, p_memo, p_date);
end $$;
revoke all on function public.reverse_journal_entry(uuid, text, text, date) from public, anon;
grant execute on function public.reverse_journal_entry(uuid, text, text, date) to authenticated;

-- 4) Counting the cash box: a difference that is the owner's own money goes to the owner's account.
drop function public.record_cash_count(uuid, uuid, text, text, text);
create function public.record_cash_count(
  p_org uuid, p_cashbox uuid, p_counted_minor text, p_key text, p_note text default null, p_owner boolean default false
) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_box public.cashboxes%rowtype;
  v_old public.operation_requests%rowtype;
  v_last public.cash_counts%rowtype;
  v_hash bytea;
  v_counted bigint;
  v_expected bigint;
  v_opening bigint := 0;
  v_diff bigint;
  v_acc uuid;
  v_entry uuid;
  v_id uuid := gen_random_uuid();
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_owner boolean := coalesce(p_owner, false);
  v_result jsonb;
begin
  if v_uid is null or not public.has_role(p_org, array['owner','admin','accountant','cashier']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- Only the owner's side may say "this is my own money".
  if v_owner and not public.has_role(p_org, array['owner','admin']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_key is null or length(btrim(p_key)) not between 8 and 120 then
    raise exception 'invalid idempotency key' using errcode = '22023';
  end if;
  if p_counted_minor is null or p_counted_minor !~ '^(0|[1-9][0-9]{0,17})$' then
    raise exception 'invalid counted amount' using errcode = '22023';
  end if;
  if v_note is not null and length(v_note) > 300 then raise exception 'note is too long' using errcode = '22023'; end if;
  v_counted := p_counted_minor::bigint;
  -- Same fingerprint as before for an ordinary count, so earlier keys still replay.
  v_hash := extensions.digest(convert_to((jsonb_build_object('op', 'cash_count', 'cashbox', p_cashbox, 'counted', v_counted, 'note', v_note)
              || case when v_owner then jsonb_build_object('owner', true) else '{}'::jsonb end)::text, 'UTF8'), 'sha256');

  perform pg_advisory_xact_lock(hashtextextended(p_org::text || ':' || p_key, 52));
  select * into v_old from public.operation_requests where org_id = p_org and idempotency_key = p_key;
  if found then
    if v_old.operation <> 'cash_count' or v_old.request_hash <> v_hash then
      raise exception 'idempotency key already used with different data' using errcode = '23505';
    end if;
    return v_old.result || jsonb_build_object('replayed', true);
  end if;

  select * into v_box from public.cashboxes where id = p_cashbox and org_id = p_org for update;
  if not found then raise exception 'cashbox must belong to this organization' using errcode = '22023'; end if;
  select * into v_last from public.cash_counts where cashbox_id = p_cashbox order by created_at desc, id desc limit 1;
  if found then v_opening := v_last.counted_minor; end if;
  select coalesce(sum(debit - credit), 0)::bigint into v_expected
  from public.journal_lines where org_id = p_org and account_id = v_box.account_id and currency = v_box.currency;
  v_diff := v_counted - v_expected;

  if v_diff <> 0 then
    if v_owner then
      v_acc := public.owner_equity_account(p_org);
    else
      select cash_over_short_account_id into v_acc from public.org_settings where org_id = p_org;
      if v_acc is null then
        v_acc := public.ensure_system_account(p_org, '6100', 'فروقات الصندوق (عجز وزيادة)', 'expense');
        insert into public.org_settings(org_id, cash_over_short_account_id) values (p_org, v_acc)
        on conflict (org_id) do update set cash_over_short_account_id = coalesce(public.org_settings.cash_over_short_account_id, excluded.cash_over_short_account_id);
        select cash_over_short_account_id into v_acc from public.org_settings where org_id = p_org;
      end if;
    end if;
    v_entry := public.post_journal_entry(
      p_org, v_box.branch_id, (now() at time zone 'utc')::date,
      case when v_owner and v_diff > 0 then 'من مال المالك ' when v_owner then 'سحب المالك ' when v_diff < 0 then 'عجز صندوق ' else 'زيادة صندوق ' end || v_box.name,
      p_key || ':cash-count',
      case when v_diff < 0 then jsonb_build_array(
        jsonb_build_object('account_id', v_acc, 'currency', v_box.currency, 'debit', -v_diff, 'credit', 0),
        jsonb_build_object('account_id', v_box.account_id, 'currency', v_box.currency, 'debit', 0, 'credit', -v_diff))
      else jsonb_build_array(
        jsonb_build_object('account_id', v_box.account_id, 'currency', v_box.currency, 'debit', v_diff, 'credit', 0),
        jsonb_build_object('account_id', v_acc, 'currency', v_box.currency, 'debit', 0, 'credit', v_diff)) end);
  end if;

  insert into public.cash_counts(id, org_id, branch_id, cashbox_id, currency, opening_minor, expected_minor, counted_minor,
                                 difference_minor, period_start, ledger_mark, journal_entry_id, note, created_by)
    values (v_id, p_org, v_box.branch_id, p_cashbox, v_box.currency, v_opening, v_expected, v_counted,
            v_diff, v_last.created_at, coalesce((select max(id) from public.journal_lines), 0), v_entry, v_note, v_uid);
  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
    values (p_org, v_uid, 'count', 'cash_count', v_id,
            jsonb_build_object('cashbox', p_cashbox, 'expected', v_expected, 'counted', v_counted, 'difference', v_diff, 'owner', v_owner));

  v_result := jsonb_build_object('count_id', v_id, 'expected_minor', v_expected::text, 'counted_minor', v_counted::text,
                                 'difference_minor', v_diff::text, 'journal_entry_id', v_entry, 'owner', v_owner);
  insert into public.operation_requests(org_id, idempotency_key, operation, request_hash, result, created_by)
    values (p_org, p_key, 'cash_count', v_hash, v_result, v_uid);
  return v_result || jsonb_build_object('replayed', false);
end $$;
revoke all on function public.record_cash_count(uuid, uuid, text, text, text, boolean) from public, anon;
grant execute on function public.record_cash_count(uuid, uuid, text, text, text, boolean) to authenticated;

commit;
