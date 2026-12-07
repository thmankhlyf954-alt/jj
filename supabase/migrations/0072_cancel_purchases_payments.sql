-- 0072: cancelling a purchase or a payment from «سجل العمليات».
--
-- Nothing posted is edited or deleted. A cancel posts the exact opposite of what the operation
-- posted, dated today, and records itself once in operation_cancellations (a second cancel of the
-- same operation is refused).
--
-- cancel_purchase(org, invoice, key)
--   * the goods leave stock again at exactly the cost they came in with (a negative copy of every
--     stock movement of the invoice). Refused when the branch no longer holds that quantity or
--     value (the goods were sold): cancel the sale first.
--   * the purchase entry is reversed (Dr Payables, Cr Inventory/expense/tax) and, if cash was paid
--     at purchase time, its payment entry too (Dr Cash box, Cr Payables): the cash comes back to
--     the box it left.
--   * the supplier's balance drops by what was still owed on the purchase: one 'reversal' credit
--     allocated to the bill's open amount. Later payments to the supplier are separate operations
--     and are not undone (the supplier then owes the shop the difference).
--   * the invoice status becomes 'cancelled'.
--
-- cancel_contact_payment(org, transaction, key)
--   * for a payment received from a customer or paid to a supplier (not the cash part of an
--     invoice): its entry is reversed, the cash leaves (or returns to) the box, and the debt comes
--     back as one 'adjustment' open item. A dollar-linked customer's debt comes back with the same
--     dollar amount the payment had settled.

-- ---------------------------------------------------------------- record of cancels
create table public.operation_cancellations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  source_kind text not null check (source_kind in ('purchase','payment')),
  source_id uuid not null,
  journal_entry_id uuid not null,
  settlement_journal_entry_id uuid,
  contact_transaction_id uuid,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (org_id, source_kind, source_id),
  unique (id, org_id),
  foreign key (journal_entry_id, org_id) references public.journal_entries(id, org_id),
  foreign key (settlement_journal_entry_id, org_id) references public.journal_entries(id, org_id),
  foreign key (contact_transaction_id, org_id) references public.contact_transactions(id, org_id)
);
create index operation_cancellations_journal_idx on public.operation_cancellations(journal_entry_id, org_id);
create index operation_cancellations_settlement_idx on public.operation_cancellations(settlement_journal_entry_id, org_id);
create index operation_cancellations_contact_tx_idx on public.operation_cancellations(contact_transaction_id, org_id);
alter table public.operation_cancellations enable row level security;
revoke all on public.operation_cancellations from public, anon, authenticated;
grant select on public.operation_cancellations to authenticated;
create policy operation_cancellations_read on public.operation_cancellations for select to authenticated
  using (public.has_role(org_id, array['owner','admin','accountant','cashier','viewer']::public.member_role[]));
create function public.forbid_operation_cancellation_change() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception '% on operation_cancellations is not allowed: cancellations are permanent', tg_op using errcode = '55000';
end $$;
create trigger operation_cancellations_immutable before update or delete on public.operation_cancellations
  for each row execute function public.forbid_operation_cancellation_change();

-- The exact opposite of a posted entry, as post_journal_entry lines (internal).
create function public.opposite_journal_lines(p_entry uuid) returns jsonb
language sql stable security definer set search_path = public, extensions, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('account_id', l.account_id, 'currency', l.currency,
                                               'debit', l.credit::text, 'credit', l.debit::text) order by l.id), '[]'::jsonb)
  from public.journal_lines l where l.entry_id = p_entry;
$$;
revoke all on function public.opposite_journal_lines(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- dollar-linked debts
-- Same as 0058, plus: the debt restored by a cancelled payment carries the dollar amount the
-- payment had settled (copied from the payment's link of the current epoch).
create or replace function public.link_contact_transaction() returns trigger
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  c public.contacts%rowtype;
  v_rate numeric;
  v_amount numeric;
  o public.contact_fx_links%rowtype;
begin
  if new.account_side <> 'receivable' then return null; end if;
  select * into c from public.contacts where id = new.contact_id and org_id = new.org_id;
  if c.debt_link_currency is null or c.debt_link_currency = new.currency then return null; end if;

  if new.source_type = 'fx_revaluation' then
    insert into public.contact_fx_links(contact_transaction_id, org_id, contact_id, link_currency, link_amount, direction, rate, epoch)
      values (new.id, new.org_id, new.contact_id, c.debt_link_currency, 0, new.direction,
              coalesce(public.effective_rate(new.org_id, c.debt_link_currency, new.currency), 1), c.debt_link_epoch);
    return null;
  end if;

  if new.source_type = 'payment_cancel' then
    select * into o from public.contact_fx_links
    where contact_transaction_id = new.source_id and org_id = new.org_id and epoch = c.debt_link_epoch;
    if found then
      insert into public.contact_fx_links(contact_transaction_id, org_id, contact_id, link_currency, link_amount, direction, rate, epoch)
        values (new.id, new.org_id, new.contact_id, o.link_currency, o.link_amount, new.direction, o.rate, c.debt_link_epoch);
      return null;
    end if;
  end if;

  -- A return's credit is linked when its sales_returns row exists (trigger below).
  if new.kind = 'credit_note' and new.source_type = 'sales_return' then return null; end if;
  v_rate := public.effective_rate(new.org_id, c.debt_link_currency, new.currency);
  if v_rate is null then
    raise exception 'set the exchange rate first' using errcode = '22023';
  end if;
  v_amount := round(new.amount_minor::numeric / v_rate
                    * power(10::numeric, (select decimals from public.currencies where code = c.debt_link_currency)
                                        - (select decimals from public.currencies where code = new.currency)), 12);
  insert into public.contact_fx_links(contact_transaction_id, org_id, contact_id, link_currency, link_amount, direction, rate, epoch)
    values (new.id, new.org_id, new.contact_id, c.debt_link_currency, v_amount, new.direction, v_rate, c.debt_link_epoch);
  return null;
end $$;
revoke all on function public.link_contact_transaction() from public, anon, authenticated;

-- ---------------------------------------------------------------- cancel a purchase
create function public.cancel_purchase(p_org uuid, p_invoice uuid, p_key text) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_today date := (now() at time zone 'utc')::date;
  v_hash bytea;
  v_old public.operation_requests%rowtype;
  v_inv public.invoices%rowtype;
  v_bill public.contact_transactions%rowtype;
  v_paid_at_purchase bigint := 0;
  v_net bigint;
  v_open bigint;
  v_entry uuid;
  v_settle uuid;
  v_tx uuid;
  v_result jsonb;
  r record;
begin
  if v_uid is null or not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_key is null or length(btrim(p_key)) not between 8 and 120 then
    raise exception 'invalid idempotency key' using errcode = '22023';
  end if;
  v_hash := extensions.digest(convert_to(jsonb_build_object('op', 'cancel_purchase', 'invoice', p_invoice)::text, 'UTF8'), 'sha256');
  perform pg_advisory_xact_lock(hashtextextended(p_org::text || ':' || p_key, 52));
  select * into v_old from public.operation_requests where org_id = p_org and idempotency_key = p_key;
  if found then
    if v_old.operation <> 'cancel_purchase' or v_old.request_hash <> v_hash then
      raise exception 'idempotency key already used with different data' using errcode = '23505';
    end if;
    return v_old.result || jsonb_build_object('replayed', true);
  end if;

  select * into v_inv from public.invoices where id = p_invoice and org_id = p_org for update;
  if not found or v_inv.kind <> 'purchase' then
    raise exception 'purchase invoice not found' using errcode = '22023';
  end if;
  if v_inv.status = 'cancelled' or exists (
    select 1 from public.operation_cancellations where org_id = p_org and source_kind = 'purchase' and source_id = p_invoice
  ) then
    raise exception 'operation already cancelled' using errcode = '23505';
  end if;
  if v_inv.status <> 'posted' or v_inv.journal_entry_id is null then
    raise exception 'purchase invoice is not posted' using errcode = '55000';
  end if;

  -- The goods must still be in the branch, in quantity and in value.
  perform 1 from public.products p
    where p.org_id = p_org and p.id in (select product_id from public.stock_movements where invoice_id = p_invoice and org_id = p_org)
    order by p.id for update;
  for r in
    select sm.product_id, sm.branch_id, sum(sm.qty_milli) as qty, sum(sm.qty_milli::numeric * sm.unit_cost_minor) as value
    from public.stock_movements sm
    where sm.org_id = p_org and sm.invoice_id = p_invoice and sm.qty_milli > 0
    group by sm.product_id, sm.branch_id
  loop
    if (select coalesce(sum(qty_milli), 0) from public.stock_movements
        where org_id = p_org and product_id = r.product_id and branch_id = r.branch_id) < r.qty
       or (select coalesce(sum(qty_milli::numeric * unit_cost_minor), 0) from public.stock_movements
           where org_id = p_org and product_id = r.product_id and branch_id = r.branch_id) < r.value then
      raise exception 'purchased goods were already sold' using errcode = '22023';
    end if;
  end loop;
  insert into public.stock_movements(org_id, product_id, branch_id, qty_milli, unit_cost_minor, invoice_id, created_by)
    select org_id, product_id, branch_id, -qty_milli, unit_cost_minor, invoice_id, v_uid
    from public.stock_movements
    where org_id = p_org and invoice_id = p_invoice and qty_milli > 0
    order by id;

  -- The purchase entry, then the cash paid at purchase time (if any), each reversed exactly.
  v_entry := public.post_journal_entry(p_org, v_inv.branch_id, v_today, 'Purchase cancelled ' || v_inv.number,
                                       p_key || ':ledger', public.opposite_journal_lines(v_inv.journal_entry_id));
  if v_inv.settlement_journal_entry_id is not null then
    v_settle := public.post_journal_entry(p_org, v_inv.branch_id, v_today, 'Purchase payment cancelled ' || v_inv.number,
                                          p_key || ':cash', public.opposite_journal_lines(v_inv.settlement_journal_entry_id));
  end if;

  -- The supplier no longer owes for this purchase: credit what was still owed on it.
  select * into v_bill from public.contact_transactions
  where org_id = p_org and source_type = 'invoice' and source_id = p_invoice and kind = 'purchase_bill';
  if found then
    select coalesce(sum(amount_minor), 0) into v_paid_at_purchase from public.contact_transactions
    where org_id = p_org and journal_entry_id = v_inv.settlement_journal_entry_id and kind = 'supplier_payment';
    v_net := v_bill.amount_minor - v_paid_at_purchase;
    if v_net > 0 then
      insert into public.contact_transactions(org_id, contact_id, branch_id, account_side, kind, currency, amount_minor, direction,
                                              source_type, source_id, journal_entry_id, idempotency_key, request_hash, created_by)
        values (p_org, v_bill.contact_id, v_inv.branch_id, 'payable', 'reversal', v_inv.currency, v_net, -1,
                'purchase_cancel', p_invoice, v_entry, p_key || ':ap', v_hash, v_uid)
        returning id into v_tx;
      v_open := v_bill.amount_minor - coalesce((select sum(amount_minor) from public.contact_allocations
                                                where org_id = p_org and open_transaction_id = v_bill.id), 0);
      if least(v_open, v_net) > 0 then
        insert into public.contact_allocations(org_id, payment_transaction_id, open_transaction_id, amount_minor)
          values (p_org, v_tx, v_bill.id, least(v_open, v_net));
      end if;
    end if;
  end if;

  update public.invoices set status = 'cancelled' where id = p_invoice;
  insert into public.operation_cancellations(org_id, source_kind, source_id, journal_entry_id, settlement_journal_entry_id,
                                             contact_transaction_id, created_by)
    values (p_org, 'purchase', p_invoice, v_entry, v_settle, v_tx, v_uid);
  v_result := jsonb_build_object('invoice_id', p_invoice, 'number', v_inv.number, 'journal_entry_id', v_entry,
                                 'cash_back_minor', (case when v_settle is null then 0 else v_inv.paid_minor end)::text);
  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
    values (p_org, v_uid, 'cancel', 'purchase_invoice', p_invoice, v_result);
  insert into public.operation_requests(org_id, idempotency_key, operation, request_hash, result, created_by)
    values (p_org, p_key, 'cancel_purchase', v_hash, v_result, v_uid);
  return v_result || jsonb_build_object('replayed', false);
end $$;
revoke all on function public.cancel_purchase(uuid, uuid, text) from public, anon;
grant execute on function public.cancel_purchase(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------- cancel a payment
create function public.cancel_contact_payment(p_org uuid, p_transaction uuid, p_key text) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_today date := (now() at time zone 'utc')::date;
  v_hash bytea;
  v_old public.operation_requests%rowtype;
  t public.contact_transactions%rowtype;
  v_entry uuid;
  v_tx uuid;
  v_result jsonb;
begin
  if v_uid is null or not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_key is null or length(btrim(p_key)) not between 8 and 120 then
    raise exception 'invalid idempotency key' using errcode = '22023';
  end if;
  v_hash := extensions.digest(convert_to(jsonb_build_object('op', 'cancel_payment', 'transaction', p_transaction)::text, 'UTF8'), 'sha256');
  perform pg_advisory_xact_lock(hashtextextended(p_org::text || ':' || p_key, 52));
  select * into v_old from public.operation_requests where org_id = p_org and idempotency_key = p_key;
  if found then
    if v_old.operation <> 'cancel_payment' or v_old.request_hash <> v_hash then
      raise exception 'idempotency key already used with different data' using errcode = '23505';
    end if;
    return v_old.result || jsonb_build_object('replayed', true);
  end if;

  select * into t from public.contact_transactions where id = p_transaction and org_id = p_org;
  if not found or t.source_type is distinct from 'payment' or t.direction <> -1
     or t.kind not in ('receipt','supplier_payment') or t.journal_entry_id is null then
    raise exception 'payment not found' using errcode = '22023';
  end if;
  -- Serialize cancels of the same payment under any key.
  perform pg_advisory_xact_lock(hashtextextended(p_org::text || ':cancel-payment:' || p_transaction::text, 52));
  if exists (select 1 from public.operation_cancellations
             where org_id = p_org and source_kind = 'payment' and source_id = p_transaction) then
    raise exception 'operation already cancelled' using errcode = '23505';
  end if;
  perform 1 from public.contacts where id = t.contact_id and org_id = p_org for update;

  v_entry := public.post_journal_entry(p_org, t.branch_id, v_today, 'Payment cancelled',
                                       p_key || ':ledger', public.opposite_journal_lines(t.journal_entry_id));
  insert into public.contact_transactions(org_id, contact_id, branch_id, account_side, kind, currency, amount_minor, direction,
                                          source_type, source_id, journal_entry_id, idempotency_key, request_hash, created_by)
    values (p_org, t.contact_id, t.branch_id, t.account_side, 'adjustment', t.currency, t.amount_minor, 1,
            'payment_cancel', t.id, v_entry, p_key || ':party', v_hash, v_uid)
    returning id into v_tx;
  insert into public.operation_cancellations(org_id, source_kind, source_id, journal_entry_id, contact_transaction_id, created_by)
    values (p_org, 'payment', p_transaction, v_entry, v_tx, v_uid);
  v_result := jsonb_build_object('transaction_id', p_transaction, 'journal_entry_id', v_entry,
                                 'amount_minor', t.amount_minor::text, 'side', t.account_side);
  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
    values (p_org, v_uid, 'cancel', 'contact_payment', p_transaction, v_result);
  insert into public.operation_requests(org_id, idempotency_key, operation, request_hash, result, created_by)
    values (p_org, p_key, 'cancel_payment', v_hash, v_result, v_uid);
  return v_result || jsonb_build_object('replayed', false);
end $$;
revoke all on function public.cancel_contact_payment(uuid, uuid, text) from public, anon;
grant execute on function public.cancel_contact_payment(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------- «سجل العمليات»
-- Same as 0070, plus: cancelled purchases stay listed (voided), payments show whether they were
-- cancelled, the cancel entries themselves are not new rows, and every row carries the dollar
-- rate saved with its operation (fx_rate; null before 0071 or before any rate was set).
create or replace function public.get_activity_feed(p_org uuid, p_before timestamptz default null, p_limit int default 40)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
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
        union all
        -- Sales returns
        select r.id::text, 'return', r.number, null, r.total_minor::text, r.refund_minor::text, r.currency, r.created_at, r.created_by, false,
               r.journal_entry_id
        from public.sales_returns r
        where r.org_id = p_org and r.created_at < v_before and (v_all or r.created_by = v_me)
        union all
        -- Payments received from customers or paid to suppliers (not the cash part of an invoice)
        select t.id::text, case when t.account_side = 'payable' then 'paid' else 'received' end, null, c.name,
               t.amount_minor::text, null, t.currency, t.created_at, t.created_by,
               exists (select 1 from public.operation_cancellations x
                       where x.org_id = t.org_id and x.source_kind = 'payment' and x.source_id = t.id),
               t.journal_entry_id
        from public.contact_transactions t join public.contacts c on c.id = t.contact_id
        where t.org_id = p_org and t.source_type = 'payment' and t.created_at < v_before and (v_all or t.created_by = v_me)
        union all
        -- Expenses and stock changes recorded as journal entries of their own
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
      ) u
      order by u.at desc
      limit v_limit
    ) f), '[]'::jsonb);
end $$;
revoke all on function public.get_activity_feed(uuid, timestamptz, int) from public, anon;
grant execute on function public.get_activity_feed(uuid, timestamptz, int) to authenticated;
