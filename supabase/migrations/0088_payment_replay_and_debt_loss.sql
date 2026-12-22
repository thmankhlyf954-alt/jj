-- 0088: two follow-ups to the dollar-linked debts.
--
-- 1. One customer payment is recorded once, whichever call a retry goes through. A payment whose reply
--    was lost could be retried through the other function after the customer was linked to (or unlinked
--    from) the dollar: post_contact_payment keeps its key on the payment, receive_linked_payment keeps
--    key and key:pay, and neither looked for the other's. Now each finds the other's payment and
--    answers with it; the same key with different data is still refused (23505).
-- 2. get_shop_boxes: a dollar revaluation loss is profit lost in the debt. It was spread like a payment,
--    so "collected profit" dropped (even below zero) although nobody had paid. Read-only; total profit,
--    cash, goods, debts and the shop's worth are the same as before. Customers who never had a loss are
--    counted exactly as in 0084.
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

-- Profit still in the debts of customers who had a dollar loss (internal; get_shop_boxes checks roles).
--
-- What a debt holds after a loss depends on the order of events, so each such customer's receivable
-- items are replayed once, oldest first. The debt is a queue of sources; each has an amount and what
-- it cost, and its profit is the difference:
--   sale: its total and total less profit · revaluation gain: costs nothing · anything else: no profit;
--   payment: takes from the oldest source first, profit in proportion;
--   cancelled payment: puts back the last amounts taken, with the profit they had;
--   return: takes the credited goods, amount and cost, off their own sale. Goods that had lost part of
--   their worth are credited at the full price, so what is missing comes off the other debts as a loss;
--   cash given back for goods never paid for: that part of the sale is still owed, without a profit;
--   loss: every open source is worth less by the same share and costs what it did. One multiplier
--   (v_mul: worth = stored × v_mul) does that for all of them, so thousands of losses stay quick.
create function public.pending_profit_after_losses(p_org uuid, p_currency text) returns bigint
language plpgsql stable security definer set search_path = public, extensions, pg_temp as $$
declare
  c_tiny constant numeric := 0.000001;
  v_cogs uuid;
  v_contact uuid;
  v_total numeric := 0;
  v_inv uuid[]; v_worth numeric[]; v_cost numeric[]; n int; v_head int;  -- the queue of sources
  v_unpaid numeric[]; v_kept numeric[];  -- of a sale, at its own prices: not paid yet; not returned yet
  v_back numeric[]; v_back_cost numeric[]; -- of a sale: goods returned for cash, and what they cost
  v_from int[]; v_took numeric[]; v_took_cost numeric[]; v_took_unpaid numeric[]; v_top int;       -- what payments took, last on top
  v_mul numeric; v_open numeric; v_ahead numeric;                         -- owed now; paid beyond the debt
  v_pay numeric; v_lost numeric; v_move numeric; x numeric; d numeric; v_now numeric; i int;
  e record;
begin
  select cogs_account_id into v_cogs from public.org_settings where org_id = p_org;
  for e in
    with who as (
      select ct.contact_id from public.contact_transactions ct
      where ct.org_id = p_org and ct.account_side = 'receivable' and ct.currency = p_currency
      group by ct.contact_id
      having sum(ct.amount_minor * ct.direction) > 0 and bool_or(ct.source_type = 'fx_revaluation' and ct.direction = -1)
    ), tx as (
      select ct.* from public.contact_transactions ct join who on who.contact_id = ct.contact_id
      where ct.org_id = p_org and ct.account_side = 'receivable' and ct.currency = p_currency
    ), back as (
      select sr.id, sr.invoice_id, sr.refund_minor, sr.total_minor, sr.journal_entry_id, sr.created_at, i.contact_id
      from public.sales_returns sr join public.invoices i on i.id = sr.invoice_id and i.org_id = sr.org_id
      join who on who.contact_id = i.contact_id
      where sr.org_id = p_org and sr.currency = p_currency
    ), prof as (
      select en.entry_id, sum(jl.credit - jl.debit) as p
      from (select journal_entry_id as entry_id from tx where kind = 'sales_invoice' and journal_entry_id is not null
            union select journal_entry_id from back) en
      join public.journal_lines jl on jl.entry_id = en.entry_id join public.accounts a on a.id = jl.account_id
      where a.type = 'revenue' or jl.account_id = v_cogs
      group by en.entry_id
    ), items as (
      select tx.id, tx.contact_id, tx.created_at, tx.amount_minor::numeric as amount, tx.direction::int as direction, coalesce(tx.source_type, '') as src,
             case when tx.kind = 'sales_invoice' then tx.source_id else back.invoice_id end as invoice_id,
             case when tx.kind = 'sales_invoice' then tx.amount_minor - coalesce(sp.p, 0) end as sale_cost,
             back.total_minor::numeric as back_total, back.total_minor + coalesce(bp.p, 0) as back_cost
      from tx left join prof sp on tx.kind = 'sales_invoice' and sp.entry_id = tx.journal_entry_id
      left join back on tx.source_type = 'sales_return' and back.id = tx.source_id
      left join prof bp on bp.entry_id = back.journal_entry_id
      union all
      -- Cash given back writes no receivable row.
      select back.id, back.contact_id, back.created_at, back.refund_minor, -2, 'refund', back.invoice_id, null, back.total_minor, back.total_minor + coalesce(bp.p, 0)
      from back left join prof bp on bp.entry_id = back.journal_entry_id where back.refund_minor > 0 and back.total_minor > 0
    )
    select * from items
    -- One operation writes all its rows at the same moment: a revaluation, then a debt, then its payment.
    order by contact_id, created_at, (src = 'fx_revaluation') desc, direction desc, id
  loop
    if v_contact is distinct from e.contact_id then
      for k in 1 .. coalesce(n, 0) loop v_total := v_total + v_worth[k] * v_mul - v_cost[k]; end loop;
      v_contact := e.contact_id;
      v_inv := '{}'; v_worth := '{}'; v_cost := '{}'; v_unpaid := '{}'; v_kept := '{}'; v_back := '{}'; v_back_cost := '{}'; n := 0; v_head := 1;
      v_from := '{}'; v_took := '{}'; v_took_cost := '{}'; v_took_unpaid := '{}'; v_top := 0;
      v_mul := 1; v_open := 0; v_ahead := 0;
    end if;
    v_pay := 0; v_lost := 0; v_move := 0;

    if e.direction = 1 then
      x := e.amount;
      if e.src = 'payment_cancel' then
        d := least(v_ahead, x); v_ahead := v_ahead - d; x := x - d;
        while x > c_tiny and v_top > 0 loop
          i := v_from[v_top];
          d := least(v_took[v_top], x);
          v_now := round(v_took_cost[v_top] * d / v_took[v_top], 30);
          v_worth[i] := v_worth[i] + round(d / v_mul, 45); v_cost[i] := v_cost[i] + v_now;
          v_open := v_open + d; x := x - d; v_head := least(v_head, i);
          v_now := round(v_took_unpaid[v_top] * d / v_took[v_top], 30);
          if v_back[i] > 0 then
            -- Goods that already came back for cash are owed again, without a profit.
            v_cost[i] := v_cost[i] + round((greatest(v_unpaid[i] + v_now - v_kept[i], 0) - greatest(v_unpaid[i] - v_kept[i], 0))
                                           * (v_back[i] - v_back_cost[i]) / v_back[i], 30);
          end if;
          v_unpaid[i] := v_unpaid[i] + v_now;
          if v_took[v_top] - d <= c_tiny then v_top := v_top - 1;
          else
            v_took_cost[v_top] := v_took_cost[v_top] * (1 - round(d / v_took[v_top], 30));
            v_took_unpaid[v_top] := v_took_unpaid[v_top] - v_now;
            v_took[v_top] := v_took[v_top] - d;
          end if;
        end loop;
      end if;
      if x > c_tiny then
        n := n + 1;
        v_inv[n] := e.invoice_id;
        v_worth[n] := round(x / v_mul, 45);
        v_cost[n] := case when e.src = 'fx_revaluation' then 0 else coalesce(e.sale_cost, x) end;
        v_unpaid[n] := x; v_kept[n] := x; v_back[n] := 0; v_back_cost[n] := 0;
        v_open := v_open + x;
        v_pay := v_ahead; v_ahead := 0;
      end if;

    elsif e.src = 'fx_revaluation' then
      v_lost := e.amount;

    elsif e.src = 'refund' then
      i := array_position(v_inv, e.invoice_id);
      if i is not null then
        d := greatest(v_unpaid[i] - (v_kept[i] - e.amount), 0) - greatest(v_unpaid[i] - v_kept[i], 0);
        v_kept[i] := v_kept[i] - e.amount;
        v_back[i] := v_back[i] + e.amount;
        v_back_cost[i] := v_back_cost[i] + round(e.back_cost * e.amount / e.back_total, 30);
        x := round(d * (e.back_total - e.back_cost) / e.back_total, 30);
        if v_worth[i] * v_mul > c_tiny then v_cost[i] := v_cost[i] + x; else v_move := x; end if;
      end if;

    else
      v_pay := e.amount;
      i := case when e.back_total > 0 then array_position(v_inv, e.invoice_id) end;
      if i is not null then
        v_kept[i] := v_kept[i] - e.amount;
        x := least(v_pay, v_unpaid[i]);
        v_now := round(v_worth[i] * v_mul, 30);
        if x > c_tiny then
          d := least(x, v_now);
          v_cost[i] := v_cost[i] - round(e.back_cost * x / e.back_total, 30);
          v_unpaid[i] := v_unpaid[i] - x;
          v_open := v_open - d; v_pay := v_pay - x; v_lost := x - d;
          if v_now - d > c_tiny then v_worth[i] := v_worth[i] - round(d / v_mul, 45);
          else
            -- Nothing is left of the sale. If part of it was still unpaid (its price had fallen), what that
            -- part cost stays with the open debts; otherwise the difference belongs to what was paid.
            if v_unpaid[i] > c_tiny or v_now <= c_tiny then v_move := v_cost[i]; end if;
            v_worth[i] := 0; v_cost[i] := 0;
          end if;
        end if;
      end if;
    end if;

    if v_move <> 0 then
      for k in v_head .. n loop
        if v_worth[k] * v_mul > c_tiny then v_cost[k] := v_cost[k] + v_move; exit; end if;
      end loop;
    end if;

    if v_lost > c_tiny then
      if v_lost >= v_open - c_tiny then
        -- Nothing is left of the debt: what it cost is lost for good.
        v_ahead := v_ahead + greatest(v_lost - v_open, 0);
        for k in v_head .. n loop v_worth[k] := 0; v_cost[k] := 0; end loop;
        v_head := n + 1; v_mul := 1; v_open := 0;
      else
        v_mul := round(v_mul * (v_open - v_lost) / v_open, 60);
        v_open := v_open - v_lost;
        if v_mul < 0.000000000000001 then
          for k in 1 .. n loop v_worth[k] := round(v_worth[k] * v_mul, 45); end loop;
          v_mul := 1;
        end if;
      end if;
    end if;

    while v_pay > c_tiny loop
      if v_head > n then v_ahead := v_ahead + v_pay; exit; end if;
      v_now := round(v_worth[v_head] * v_mul, 30);
      if v_now <= c_tiny then
        v_open := v_open - v_now; v_worth[v_head] := 0; v_head := v_head + 1;
        continue;
      end if;
      d := least(v_now, v_pay);
      if v_now - d <= c_tiny then d := v_now; x := v_cost[v_head]; else x := round(v_cost[v_head] * d / v_now, 30); end if;
      v_top := v_top + 1;
      v_from[v_top] := v_head; v_took[v_top] := d; v_took_cost[v_top] := x;
      v_took_unpaid[v_top] := round(v_unpaid[v_head] * d / v_now, 30);
      v_unpaid[v_head] := v_unpaid[v_head] - v_took_unpaid[v_top];
      v_cost[v_head] := v_cost[v_head] - x;
      if d = v_now then v_worth[v_head] := 0; v_head := v_head + 1; else v_worth[v_head] := v_worth[v_head] - round(d / v_mul, 45); end if;
      v_open := v_open - d; v_pay := v_pay - d;
    end loop;
  end loop;
  for k in 1 .. coalesce(n, 0) loop v_total := v_total + v_worth[k] * v_mul - v_cost[k]; end loop;
  return round(v_total)::bigint;
end $$;
revoke all on function public.pending_profit_after_losses(uuid, text) from public, anon, authenticated;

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
  -- Customers who had a dollar revaluation loss are left to pending_profit_after_losses: a loss is not
  -- a payment, and what it took depends on when it came.
  with bal as (
    select ct.contact_id, sum(ct.amount_minor * ct.direction) as b
    from public.contact_transactions ct
    where ct.org_id = p_org and ct.account_side = 'receivable' and ct.currency = v_cur
    group by ct.contact_id
    having sum(ct.amount_minor * ct.direction) > 0
       and not bool_or(coalesce(ct.source_type = 'fx_revaluation' and ct.direction = -1, false))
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
  v_pending := v_pending + public.pending_profit_after_losses(p_org, v_cur);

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
