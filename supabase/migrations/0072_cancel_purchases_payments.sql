-- 0072: cancelling a purchase or a payment from «سجل العمليات».
--
-- Nothing posted is edited or deleted. A cancel posts the exact opposite of what the operation
-- posted, dated today, and records itself once in operation_cancellations (a second cancel of the
-- same operation is refused).
--
-- Every cancel is dated with the device's date (accepted within one day of UTC, as get_cash_book),
-- never before the operation it cancels, so a past day of the cash book never changes.
--
-- cancel_purchase(org, invoice, key, date)
--   * the goods leave stock at the branch's current moving-average cost (the same basis sales use),
--     so the quantity and value that remain stay consistent. The difference from the purchase
--     cost goes to cost of goods sold in the same entry. Refused when the branch no longer holds
--     the quantity (the goods were sold): cancel the sale first.
--   * the purchase entry is reversed (Dr Payables, Cr Inventory/expense/tax) and, if cash was paid
--     at purchase time, its payment entry too (Dr Cash box, Cr Payables): the cash comes back to
--     the box it left.
--   * the supplier's balance drops by what was still owed on the purchase: one 'reversal' credit
--     allocated to the bill's open amount. Later payments to the supplier are separate operations
--     and are not undone (the supplier then owes the shop the difference).
--   * the invoice status becomes 'cancelled'.
--
-- After each cancel, leftover credits of the contact are matched to its open items (oldest first),
-- so the aging report never shows a debt that the balance says is gone.
--
-- Entries posted by a cancel cannot be reversed again with reverse_journal_entry.
--
-- cancel_contact_payment(org, transaction, key, date)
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

-- The date a cancel is posted on: the device's date if it is within one day of UTC, else UTC's,
-- and never before the operation's own date (internal).
create function public.cancel_date(p_date date, p_not_before date) returns date
language sql stable set search_path = public, pg_temp as $$
  select greatest(
    case when p_date between (now() at time zone 'utc')::date - 1 and (now() at time zone 'utc')::date + 1
         then p_date else (now() at time zone 'utc')::date end,
    coalesce(p_not_before, '-infinity'::date));
$$;
revoke all on function public.cancel_date(date, date) from public, anon, authenticated;

-- Matches leftover credits (direction -1) of one contact, side and currency to its open items
-- (direction 1), oldest first. Only adds allocations; balances do not change (internal).
create function public.match_contact_items(p_org uuid, p_contact uuid, p_side text, p_currency text) returns void
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  c record;
  o record;
  v_left bigint;
  v_take bigint;
begin
  for c in
    select t.id, t.amount_minor - coalesce((select sum(a.amount_minor) from public.contact_allocations a
                                            where a.org_id = t.org_id and a.payment_transaction_id = t.id), 0) as left_minor
    from public.contact_transactions t
    where t.org_id = p_org and t.contact_id = p_contact and t.account_side = p_side and t.currency = p_currency
      and t.direction = -1
    order by t.created_at, t.id
  loop
    v_left := c.left_minor;
    continue when v_left <= 0;
    for o in
      select t.id, t.amount_minor - coalesce((select sum(a.amount_minor) from public.contact_allocations a
                                              where a.org_id = t.org_id and a.open_transaction_id = t.id), 0) as open_minor
      from public.contact_transactions t
      where t.org_id = p_org and t.contact_id = p_contact and t.account_side = p_side and t.currency = p_currency
        and t.direction = 1
        and not exists (select 1 from public.contact_allocations a
                        where a.org_id = t.org_id and a.payment_transaction_id = c.id and a.open_transaction_id = t.id)
      order by coalesce(t.due_date, t.created_at::date), t.created_at, t.id
    loop
      exit when v_left <= 0;
      -- Lock the open item and re-read what is left, so a concurrent return or payment that
      -- allocates to it (and locks only the item, not the contact) cannot over-allocate it.
      perform 1 from public.contact_transactions where id = o.id for update;
      select t.amount_minor - coalesce((select sum(a.amount_minor) from public.contact_allocations a
                                        where a.org_id = t.org_id and a.open_transaction_id = t.id), 0)
        into v_take from public.contact_transactions t where t.id = o.id;
      continue when v_take <= 0;
      v_take := least(v_left, v_take);
      insert into public.contact_allocations(org_id, payment_transaction_id, open_transaction_id, amount_minor)
        values (p_org, c.id, o.id, v_take);
      v_left := v_left - v_take;
    end loop;
  end loop;
end $$;
revoke all on function public.match_contact_items(uuid, uuid, text, text) from public, anon, authenticated;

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
create function public.cancel_purchase(p_org uuid, p_invoice uuid, p_key text, p_date date default null) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_today date;
  v_hash bytea;
  v_old public.operation_requests%rowtype;
  v_inv public.invoices%rowtype;
  v_settings public.org_settings%rowtype;
  v_lines jsonb;
  v_out_value numeric := 0;
  v_in_value numeric := 0;
  v_diff bigint;
  v_cur_qty numeric;
  v_cur_value numeric;
  v_take numeric;
  v_unit bigint;
  v_rem bigint;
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

  v_today := public.cancel_date(p_date, v_inv.issue_date);
  -- The supplier's balance changes below: lock it like a payment would.
  if v_inv.contact_id is not null then
    perform 1 from public.contacts where id = v_inv.contact_id and org_id = p_org for update;
  end if;

  -- The goods leave at the branch's current moving-average cost. The last units of a product
  -- take the remaining value exactly; two integer cost layers make the value exact (as 0032).
  perform 1 from public.products p
    where p.org_id = p_org and p.id in (select product_id from public.stock_movements where invoice_id = p_invoice and org_id = p_org)
    order by p.id for update;
  for r in
    select sm.product_id, sm.branch_id, sum(sm.qty_milli)::bigint as qty, sum(sm.qty_milli::numeric * sm.unit_cost_minor) / 1000 as value
    from public.stock_movements sm
    where sm.org_id = p_org and sm.invoice_id = p_invoice and sm.qty_milli > 0
    group by sm.product_id, sm.branch_id
  loop
    select coalesce(sum(qty_milli), 0), coalesce(sum(qty_milli::numeric * unit_cost_minor), 0) / 1000
      into v_cur_qty, v_cur_value
    from public.stock_movements
    where org_id = p_org and product_id = r.product_id and branch_id is not distinct from r.branch_id;
    if v_cur_qty < r.qty or v_cur_value < 0 then
      raise exception 'purchased goods were already sold' using errcode = '22023';
    end if;
    v_take := case when v_cur_qty = r.qty then v_cur_value else round(v_cur_value * r.qty / v_cur_qty) end;
    -- value×1000 = rem×(unit+1) + (qty−rem)×unit
    v_unit := floor(v_take * 1000 / r.qty)::bigint;
    v_rem := (v_take * 1000 - v_unit::numeric * r.qty)::bigint;
    if v_rem > 0 then
      insert into public.stock_movements(org_id, product_id, branch_id, qty_milli, unit_cost_minor, invoice_id, created_by)
        values (p_org, r.product_id, r.branch_id, -v_rem, v_unit + 1, p_invoice, v_uid);
    end if;
    if r.qty - v_rem > 0 then
      insert into public.stock_movements(org_id, product_id, branch_id, qty_milli, unit_cost_minor, invoice_id, created_by)
        values (p_org, r.product_id, r.branch_id, -(r.qty - v_rem), v_unit, p_invoice, v_uid);
    end if;
    v_out_value := v_out_value + v_take;
    v_in_value := v_in_value + r.value;
  end loop;

  -- The purchase entry reversed; inventory is credited with the value that actually left and the
  -- difference from the purchase cost goes to cost of goods sold. Then the cash paid at purchase
  -- time (if any) comes back exactly.
  v_lines := public.opposite_journal_lines(v_inv.journal_entry_id);
  v_diff := round(v_in_value - v_out_value)::bigint;
  if v_diff <> 0 then
    select * into v_settings from public.org_settings where org_id = p_org;
    if v_settings.inventory_account_id is null or v_settings.cogs_account_id is null then
      raise exception 'inventory account is not configured' using errcode = '22023';
    end if;
    v_lines := v_lines
      || jsonb_build_object('account_id', v_settings.inventory_account_id, 'currency', v_inv.currency,
                            'debit', greatest(v_diff, 0)::text, 'credit', greatest(-v_diff, 0)::text)
      || jsonb_build_object('account_id', v_settings.cogs_account_id, 'currency', v_inv.currency,
                            'debit', greatest(-v_diff, 0)::text, 'credit', greatest(v_diff, 0)::text);
  end if;
  v_entry := public.post_journal_entry(p_org, v_inv.branch_id, v_today, 'Purchase cancelled ' || v_inv.number,
                                       p_key || ':ledger', v_lines);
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
    perform public.match_contact_items(p_org, v_bill.contact_id, 'payable', v_inv.currency);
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
revoke all on function public.cancel_purchase(uuid, uuid, text, date) from public, anon;
grant execute on function public.cancel_purchase(uuid, uuid, text, date) to authenticated;

-- ---------------------------------------------------------------- cancel a payment
create function public.cancel_contact_payment(p_org uuid, p_transaction uuid, p_key text, p_date date default null) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_today date;
  v_hash bytea;
  v_old public.operation_requests%rowtype;
  t public.contact_transactions%rowtype;
  v_paid_on date;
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
  select entry_date into v_paid_on from public.journal_entries where id = t.journal_entry_id;
  v_today := public.cancel_date(p_date, v_paid_on);

  v_entry := public.post_journal_entry(p_org, t.branch_id, v_today, 'Payment cancelled',
                                       p_key || ':ledger', public.opposite_journal_lines(t.journal_entry_id));
  insert into public.contact_transactions(org_id, contact_id, branch_id, account_side, kind, currency, amount_minor, direction,
                                          source_type, source_id, journal_entry_id, idempotency_key, request_hash, created_by)
    values (p_org, t.contact_id, t.branch_id, t.account_side, 'adjustment', t.currency, t.amount_minor, 1,
            'payment_cancel', t.id, v_entry, p_key || ':party', v_hash, v_uid)
    returning id into v_tx;
  perform public.match_contact_items(p_org, t.contact_id, t.account_side, t.currency);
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
revoke all on function public.cancel_contact_payment(uuid, uuid, text, date) from public, anon;
grant execute on function public.cancel_contact_payment(uuid, uuid, text, date) to authenticated;

-- ---------------------------------------------------------------- no reversal of a cancel
-- Same as 0047, plus: entries posted by a cancel are refused.
create or replace function public.reverse_journal_entry(
  p_entry uuid,
  p_key text,
  p_memo text default null,
  p_date date default null
) returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, extensions, auth, pg_temp
as $function$
declare
  e public.journal_entries%rowtype;
  v_id uuid;
  v_old_id uuid;
  v_old_hash bytea;
  v_hash bytea;
  v_source_entry uuid;
begin
  -- Authorize before acquiring a row lock.
  select * into e
  from public.journal_entries
  where id = p_entry;
  if not found or not public.has_role(
    e.org_id, array['owner','admin','accountant']::public.member_role[]
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select * into e
  from public.journal_entries
  where id = p_entry
  for update;
  if not found then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_key is null or length(btrim(p_key)) = 0 or length(p_key) > 200 then
    raise exception 'idempotency key must be 1-200 characters' using errcode = '22023';
  end if;

  v_hash := extensions.digest(convert_to(
    'reverse|' || p_entry::text || '|' || coalesce(p_date::text, '') || '|' || coalesce(p_memo, ''),
    'UTF8'
  ), 'sha256');

  perform pg_advisory_xact_lock(hashtextextended(e.org_id::text || ':journal:' || p_key, 0));

  select id, request_hash
  into v_old_id, v_old_hash
  from public.journal_entries
  where org_id = e.org_id and idempotency_key = p_key;
  if found then
    if v_old_hash is distinct from v_hash then
      raise exception 'idempotency key already used by a different request' using errcode = '23505';
    end if;
    return v_old_id;
  end if;

  if e.reverses_entry_id is not null then
    raise exception 'reversal entries cannot be reversed; create a new correcting journal entry'
      using errcode = '55000';
  end if;

  -- Follow one reversal link so reversing a historical reversal cannot bypass
  -- the source-document guard and silently re-open its financial effect.
  v_source_entry := coalesce(e.reverses_entry_id,e.id);

  -- A journal-only reversal is unsafe for source-linked operations: their
  -- stock movements, invoice status, party balances, and payment allocations
  -- are immutable and would remain posted. Those documents need dedicated
  -- credit-note/refund/reversal workflows before they can be reversed.
  if exists (
    select 1 from public.invoices i
    where i.org_id=e.org_id
      and (i.journal_entry_id=v_source_entry or i.settlement_journal_entry_id=v_source_entry)
  ) then
    raise exception 'invoice journal entries must be reversed through a document-level credit/refund workflow'
      using errcode = '55000';
  end if;

  if exists (
    select 1 from public.contact_transactions ct
    where ct.org_id=e.org_id and ct.journal_entry_id=v_source_entry
  ) then
    raise exception 'party ledger entries must be reversed through a contact-ledger reversal workflow'
      using errcode = '55000';
  end if;

  if exists (
    select 1 from public.audit_logs al
    where al.org_id=e.org_id
      and al.action='cashbox_transfer'
      and al.entity_id=v_source_entry
  ) then
    raise exception 'cashbox transfers require a dedicated transfer reversal workflow'
      using errcode = '55000';
  end if;

  if exists (
    select 1 from public.audit_logs al
    where al.org_id=e.org_id
      and al.action='inventory_adjustment'
      and al.data #>> '{result,journal_entry_id}'=v_source_entry::text
  ) then
    raise exception 'inventory adjustments require a compensating stock adjustment'
      using errcode = '55000';
  end if;

  -- A cancel (0072) is itself the reversal of a purchase or payment: undoing it again would put
  -- the books out of step with the stock and the party ledger.
  if exists (
    select 1 from public.operation_cancellations oc
    where oc.org_id = e.org_id
      and (oc.journal_entry_id = v_source_entry or oc.settlement_journal_entry_id = v_source_entry)
  ) then
    raise exception 'cancel entries cannot be reversed' using errcode = '55000';
  end if;

  if exists (
    select 1 from public.journal_entries where reverses_entry_id = p_entry
  ) then
    raise exception 'entry already reversed' using errcode = '23505';
  end if;

  -- A reversal touches the same accounts as its original entry.
  perform a.id
  from public.accounts a
  where a.org_id = e.org_id
    and a.id in (
      select distinct jl.account_id
      from public.journal_lines jl
      where jl.entry_id = e.id
    )
  order by a.id
  for update;

  insert into public.journal_entries(
    org_id, branch_id, entry_date, memo, idempotency_key,
    request_hash, reverses_entry_id, created_by
  )
  values (
    e.org_id, e.branch_id,
    coalesce(p_date, (now() at time zone 'UTC')::date),
    coalesce(p_memo, 'Reversal of ' || e.id),
    p_key, v_hash, e.id, auth.uid()
  )
  returning id into v_id;

  insert into public.journal_lines(entry_id, org_id, account_id, currency, debit, credit)
  select v_id, org_id, account_id, currency, credit, debit
  from public.journal_lines
  where entry_id = e.id;

  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
  values (e.org_id, auth.uid(), 'reverse', 'journal_entry', e.id, jsonb_build_object('reversal', v_id));

  return v_id;
end;
$function$;

revoke all on function public.reverse_journal_entry(uuid,text,text,date) from public,anon;
grant execute on function public.reverse_journal_entry(uuid,text,text,date) to authenticated;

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
