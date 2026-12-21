-- 0088: two follow-ups to the dollar-linked debts.
--
-- 1. One customer payment is recorded once, whichever call a retry goes through. A payment whose reply
--    was lost could be retried through the other function after the customer was linked to (or unlinked
--    from) the dollar: post_contact_payment keeps its key on the payment, receive_linked_payment keeps
--    key and key:pay, and neither looked for the other's. Now each finds the other's payment and
--    answers with it; the same key with different data is still refused (23505).
-- 2. get_shop_boxes: a dollar revaluation loss is profit lost in the debt. It was spread like a payment,
--    so "collected profit" dropped (even below zero) although nobody had paid. Read-only; total profit,
--    cash, goods, debts and the shop's worth are the same as before.
--
-- No table changes, no data changes. Function bodies are those of 0044, 0058 and 0084 otherwise.

create or replace function public.post_contact_payment(
  p_contact uuid,
  p_side text,
  p_branch uuid,
  p_cashbox uuid,
  p_currency text,
  p_amount_minor text,
  p_date date,
  p_key text
) returns uuid
language plpgsql security definer
set search_path = pg_catalog, public, extensions, auth, pg_temp as $function$
declare
  v_contact public.contacts%rowtype;
  v_cashbox public.cashboxes%rowtype;
  v_settings public.org_settings%rowtype;
  v_control_account uuid;
  v_amount bigint;
  v_balance numeric;
  v_open_minor numeric;
  v_remaining bigint;
  v_alloc bigint;
  v_payment uuid;
  v_entry uuid;
  v_existing public.contact_transactions%rowtype;
  v_hash bytea;
  v_lines jsonb;
  r record;
begin
  select * into v_contact from public.contacts where id=p_contact for update;
  if not found or not public.has_role(v_contact.org_id, array['owner','admin','accountant','cashier']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_side not in ('receivable','payable')
     or (p_side='receivable' and v_contact.kind not in ('customer','both'))
     or (p_side='payable' and v_contact.kind not in ('supplier','both'))
     or p_currency is null then
    raise exception 'invalid contact ledger side or currency' using errcode = '22023';
  end if;
  if p_amount_minor is null or p_amount_minor !~ '^[1-9][0-9]{0,18}$'
     or p_date is null or p_key is null or length(btrim(p_key)) not between 1 and 150 then
    raise exception 'invalid payment values' using errcode = '22023';
  end if;
  v_amount := p_amount_minor::bigint;
  if not exists (select 1 from public.organization_currencies
      where org_id=v_contact.org_id and currency_code=p_currency and enabled) then
    raise exception 'currency is not enabled for this organization' using errcode = '22023';
  end if;
  select * into v_cashbox from public.cashboxes
  where id=p_cashbox and org_id=v_contact.org_id
    and currency=p_currency
    and (branch_id is null or branch_id=p_branch)
  for update;
  if not found then raise exception 'cashbox must match the contact currency and branch' using errcode = '22023'; end if;

  v_hash := extensions.digest(convert_to(jsonb_build_object(
    'contact',p_contact,'side',p_side,'branch',p_branch,'cashbox',p_cashbox,
    'currency',p_currency,'amount',v_amount,'date',p_date
  )::text,'UTF8'),'sha256');
  -- key:pay is this same payment taken through receive_linked_payment (0058): a retry after the
  -- customer was unlinked must find it.
  select * into v_existing from public.contact_transactions
  where org_id=v_contact.org_id and idempotency_key in (p_key, p_key || ':pay')
  order by (idempotency_key=p_key) desc limit 1;
  if found then
    if v_existing.request_hash <> v_hash then
      raise exception 'idempotency key reused with different payment data' using errcode = '23505';
    end if;
    return v_existing.id;
  end if;

  select coalesce(sum(direction::numeric * amount_minor::numeric),0)
  into v_balance from public.contact_transactions
  where org_id=v_contact.org_id and contact_id=p_contact
    and account_side=p_side and currency=p_currency;
  if v_amount > v_balance then
    raise exception 'payment exceeds outstanding balance' using errcode = '22023';
  end if;
  if v_amount <= 0 then raise exception 'payment must be positive' using errcode = '22023'; end if;
  if p_branch is not null and not exists (select 1 from public.branches where id=p_branch and org_id=v_contact.org_id) then
    raise exception 'invalid branch' using errcode = '22023';
  end if;

  select * into v_settings from public.org_settings where org_id=v_contact.org_id;
  v_control_account := case when p_side='receivable'
    then v_settings.receivable_account_id else v_settings.payable_account_id end;
  if v_control_account is null then raise exception 'control account is not configured' using errcode = '22023'; end if;

  if p_side='receivable' then
    v_lines := jsonb_build_array(
      jsonb_build_object('account_id',v_cashbox.account_id,'currency',p_currency,'debit',v_amount::text,'credit','0'),
      jsonb_build_object('account_id',v_control_account,'currency',p_currency,'debit','0','credit',v_amount::text)
    );
  else
    v_lines := jsonb_build_array(
      jsonb_build_object('account_id',v_control_account,'currency',p_currency,'debit',v_amount::text,'credit','0'),
      jsonb_build_object('account_id',v_cashbox.account_id,'currency',p_currency,'debit','0','credit',v_amount::text)
    );
  end if;

  v_entry := public.post_journal_entry(
    v_contact.org_id,p_branch,p_date,
    case when p_side='receivable' then 'Customer receipt - ' else 'Supplier payment - ' end || v_contact.name,
    p_key || ':payment-gl',v_lines
  );

  insert into public.contact_transactions(
    org_id,contact_id,branch_id,account_side,kind,currency,amount_minor,direction,
    source_type,source_id,journal_entry_id,idempotency_key,request_hash,created_by
  ) values (
    v_contact.org_id,p_contact,p_branch,p_side,
    case when p_side='receivable' then 'receipt' else 'supplier_payment' end,
    p_currency,v_amount,-1,'payment',null,v_entry,p_key,v_hash,auth.uid()
  ) returning id into v_payment;

  v_remaining := v_amount;
  for r in
    select t.id,
      (t.amount_minor::numeric - coalesce((select sum(a.amount_minor::numeric) from public.contact_allocations a
        where a.open_transaction_id=t.id and a.org_id=t.org_id),0)) as open_minor
    from public.contact_transactions t
    where t.org_id=v_contact.org_id and t.contact_id=p_contact
      and t.account_side=p_side and t.currency=p_currency and t.direction=1
      and t.kind in ('opening_balance','sales_invoice','purchase_bill','debit_note','adjustment')
    order by t.due_date nulls last, t.created_at, t.id
    for update
  loop
    exit when v_remaining=0;
    if r.open_minor < 0 or r.open_minor > 9223372036854775807::numeric then
      raise exception 'open-item allocation balance is outside the supported range' using errcode = '22003';
    end if;
    v_open_minor := r.open_minor;
    v_alloc := least(v_remaining::numeric,v_open_minor)::bigint;
    if v_alloc > 0 then
      insert into public.contact_allocations(org_id,payment_transaction_id,open_transaction_id,amount_minor)
      values (v_contact.org_id,v_payment,r.id,v_alloc);
      v_remaining := v_remaining-v_alloc;
    end if;
  end loop;
  if v_remaining <> 0 then
    raise exception 'could not allocate the full payment to open items' using errcode = '22023';
  end if;

  insert into public.audit_logs(org_id,actor,action,entity,entity_id,data)
  values (v_contact.org_id,auth.uid(),'post','contact_payment',v_payment,
    jsonb_build_object('side',p_side,'amount_minor',v_amount,'currency',p_currency,'journal_entry_id',v_entry));
  return v_payment;
end;
$function$;
revoke all on function public.post_contact_payment(uuid,text,uuid,uuid,text,text,date,text) from public, anon;
grant execute on function public.post_contact_payment(uuid,text,uuid,uuid,text,text,date,text) to authenticated;

create or replace function public.receive_linked_payment(
  p_org uuid, p_contact uuid, p_branch uuid, p_cashbox uuid, p_amount_minor text, p_date date, p_key text
) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  c public.contacts%rowtype;
  v_old public.operation_requests%rowtype;
  v_hash bytea;
  v_reval jsonb;
  v_payment uuid;
  v_plain public.contact_transactions%rowtype;
  v_result jsonb;
  s record;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant','cashier']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_key is null or length(btrim(p_key)) not between 8 and 120 then raise exception 'invalid idempotency key' using errcode = '22023'; end if;
  if p_amount_minor is null or p_amount_minor !~ '^[1-9][0-9]{0,17}$' then raise exception 'invalid payment values' using errcode = '22023'; end if;
  select * into c from public.contacts where id = p_contact and org_id = p_org;
  if not found then raise exception 'contact does not belong to this organization' using errcode = '22023'; end if;
  v_hash := extensions.digest(convert_to(jsonb_build_object('op', 'linked_payment', 'contact', p_contact, 'branch', p_branch,
    'cashbox', p_cashbox, 'amount', p_amount_minor, 'date', p_date)::text, 'UTF8'), 'sha256');
  perform pg_advisory_xact_lock(hashtextextended(p_org::text || ':' || p_key, 52));
  select * into v_old from public.operation_requests where org_id = p_org and idempotency_key = p_key;
  if found then
    if v_old.operation <> 'linked_payment' or v_old.request_hash <> v_hash then
      raise exception 'idempotency key already used with different data' using errcode = '23505';
    end if;
    return v_old.result || jsonb_build_object('replayed', true);
  end if;

  -- The same payment may already be in through post_contact_payment: its reply was lost and the
  -- customer was linked before the retry. The row lock waits for one still running.
  select * into c from public.contacts where id = p_contact and org_id = p_org for update;
  select * into v_plain from public.contact_transactions where org_id = p_org and idempotency_key = p_key;
  if found then
    if v_plain.request_hash <> extensions.digest(convert_to(jsonb_build_object(
         'contact', p_contact, 'side', 'receivable', 'branch', p_branch, 'cashbox', p_cashbox,
         'currency', c.currency, 'amount', p_amount_minor::bigint, 'date', p_date)::text, 'UTF8'), 'sha256') then
      raise exception 'idempotency key already used with different data' using errcode = '23505';
    end if;
    select * into s from public.linked_debt_state(p_org, p_contact);
    return jsonb_build_object('payment_id', v_plain.id, 'revaluation_minor', '0', 'paid_minor', p_amount_minor,
      'linked_left_minor', round(s.linked)::bigint::text, 'due_left_minor', coalesce(s.due, s.book)::text, 'replayed', true);
  end if;
  if c.debt_link_currency is null then raise exception 'customer debt is not linked to a currency' using errcode = '22023'; end if;

  v_reval := public.revalue_linked_debt_internal(p_org, p_contact, p_branch, p_key);
  v_payment := public.post_contact_payment(p_contact, 'receivable', p_branch, p_cashbox, c.currency, p_amount_minor,
                                           coalesce(p_date, (now() at time zone 'utc')::date), p_key || ':pay');
  select * into s from public.linked_debt_state(p_org, p_contact);
  v_result := jsonb_build_object('payment_id', v_payment, 'revaluation_minor', v_reval->>'difference_minor',
    'paid_minor', p_amount_minor, 'linked_left_minor', round(s.linked)::bigint::text, 'due_left_minor', s.due::text);
  insert into public.operation_requests(org_id, idempotency_key, operation, request_hash, result, created_by)
    values (p_org, p_key, 'linked_payment', v_hash, v_result, auth.uid());
  return v_result || jsonb_build_object('replayed', false);
end $$;
revoke all on function public.receive_linked_payment(uuid, uuid, uuid, uuid, text, date, text) from public, anon;
grant execute on function public.receive_linked_payment(uuid, uuid, uuid, uuid, text, date, text) to authenticated;

create or replace function public.get_shop_boxes(p_org uuid, p_currency text) returns jsonb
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

  -- Profit still in customers' debts, per customer. Each customer's balance (all their receivable
  -- items: invoices, returns, payments, cancelled payments, dollar revaluations, opening balances)
  -- is spread over what created the debt, newest first (payments settle the oldest first):
  --   a sales invoice (after returns) carries its own profit share (revenue less cost in its entry
  --   and its returns' entries) ÷ its total; a dollar revaluation gain is all profit; an opening
  --   balance is none. collected = profit − in debts, so it can never exceed what came in.
  -- A dollar revaluation loss is not a payment: it shrinks the debt that was open at that moment and
  -- the profit in it by the same amount. With kept = share of the debt left by all later losses, a
  -- source of amount a and profit p counts as amount a×kept and profit p − a×(1 − kept).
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
  ), losses as (
    select l.contact_id, l.created_at,
           greatest(least(1 - l.amount_minor::numeric / nullif((
             select sum(t.amount_minor::numeric * t.direction) from public.contact_transactions t
             where t.org_id = p_org and t.contact_id = l.contact_id and t.account_side = 'receivable' and t.currency = v_cur
               and t.created_at < l.created_at), 0), 1), 0) as f
    from public.contact_transactions l join bal on bal.contact_id = l.contact_id
    where l.org_id = p_org and l.account_side = 'receivable' and l.currency = v_cur
      and l.kind = 'adjustment' and l.source_type = 'fx_revaluation' and l.direction = -1
  ), kept as (
    select src.contact_id, src.created_at, src.sid, src.amount, src.profit,
           coalesce((select case when bool_or(l.f = 0) then 0
                                 else round(exp(sum(ln(round(nullif(l.f, 0), 40)))), 30) end
                     from losses l where l.contact_id = src.contact_id and l.created_at > src.created_at), 1) as k
    from sources src
  ), spread as (
    select src.amount, src.profit, bal.b,
           sum(src.amount) over (partition by src.contact_id order by src.created_at desc, src.sid desc
                                 rows between unbounded preceding and current row) - src.amount as newer
    from (select contact_id, created_at, sid, amount * k as amount, profit - amount * (1 - k) as profit
          from kept where k > 0) src
    join bal on bal.contact_id = src.contact_id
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

-- Older app versions: the same calculation in the company's base currency, now in one place (roles
-- are checked there).
create or replace function public.get_shop_boxes(p_org uuid) returns jsonb
language sql stable set search_path = public, extensions, pg_temp as $$
  select public.get_shop_boxes(p_org, null::text);
$$;
revoke all on function public.get_shop_boxes(uuid) from public, anon;
grant execute on function public.get_shop_boxes(uuid) to authenticated;
