-- 0081: purchase returns (full and partial): goods go back to the supplier as a separate,
-- append-only document; the purchase invoice is never edited.
--
-- Ledger (balanced, in the invoice currency):
--   Dr Payables (debit note: what the shop still owes on this invoice)   Dr Cash box (refund)
--   Cr Inventory (returned stocked lines, at their purchase value)
--   Cr Purchase expense (returned unstocked lines)                       Cr Input tax (tax part)
-- Stock leaves at the purchase value of the returned lines (integer layers, exact total).
-- Amounts follow the invoice line rules (round half away from zero; discount then tax) and the
-- return that completes a line takes exactly what is left, so all returns sum to the line.
begin;
set local lock_timeout = '5s';

alter table public.invoice_number_counters drop constraint if exists invoice_number_counters_kind_check;
alter table public.invoice_number_counters add constraint invoice_number_counters_kind_check
  check (kind in ('sales','purchase','sales_return','purchase_return'));

create table public.purchase_returns (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  branch_id uuid not null,
  invoice_id uuid not null,
  number text not null,
  return_date date not null,
  currency text not null references public.currencies(code),
  taxable_minor bigint not null check (taxable_minor >= 0),
  tax_minor bigint not null check (tax_minor >= 0),
  total_minor bigint not null check (total_minor > 0),
  refund_minor bigint not null check (refund_minor >= 0),
  debit_minor bigint not null check (debit_minor >= 0),
  cashbox_id uuid,
  journal_entry_id uuid not null,
  contact_transaction_id uuid,
  reason text check (reason is null or length(reason) <= 300),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (org_id, number),
  unique (id, org_id),
  check (taxable_minor + tax_minor = total_minor),
  check (refund_minor + debit_minor = total_minor),
  foreign key (invoice_id, org_id) references public.invoices(id, org_id),
  foreign key (branch_id, org_id) references public.branches(id, org_id),
  foreign key (journal_entry_id, org_id) references public.journal_entries(id, org_id),
  foreign key (cashbox_id) references public.cashboxes(id),
  foreign key (contact_transaction_id, org_id) references public.contact_transactions(id, org_id)
);
create index purchase_returns_invoice_idx on public.purchase_returns(invoice_id, org_id);
create index purchase_returns_branch_idx on public.purchase_returns(branch_id, org_id);
create index purchase_returns_journal_idx on public.purchase_returns(journal_entry_id, org_id);
create index purchase_returns_cashbox_idx on public.purchase_returns(cashbox_id);
create index purchase_returns_contact_tx_idx on public.purchase_returns(contact_transaction_id, org_id);
create index purchase_returns_currency_idx on public.purchase_returns(currency);

create table public.purchase_return_lines (
  id bigint generated always as identity primary key,
  return_id uuid not null,
  org_id uuid not null,
  invoice_line_id bigint not null references public.invoice_lines(id),
  product_id uuid not null,
  qty_milli bigint not null check (qty_milli > 0),
  taxable_minor bigint not null check (taxable_minor >= 0),
  tax_minor bigint not null check (tax_minor >= 0),
  foreign key (return_id, org_id) references public.purchase_returns(id, org_id),
  foreign key (product_id, org_id) references public.products(id, org_id)
);
create index purchase_return_lines_return_idx on public.purchase_return_lines(return_id, org_id);
create index purchase_return_lines_invoice_line_idx on public.purchase_return_lines(invoice_line_id);
create index purchase_return_lines_product_idx on public.purchase_return_lines(product_id, org_id);

alter table public.stock_movements add column if not exists purchase_return_id uuid;
alter table public.stock_movements add constraint stock_movements_purchase_return_org_fkey
  foreign key (purchase_return_id, org_id) references public.purchase_returns(id, org_id);
create index stock_movements_purchase_return_idx on public.stock_movements(purchase_return_id, org_id);

alter table public.purchase_returns enable row level security;
alter table public.purchase_return_lines enable row level security;
revoke all on public.purchase_returns, public.purchase_return_lines from public, anon, authenticated;
grant select on public.purchase_returns, public.purchase_return_lines to authenticated;
create policy purchase_returns_read on public.purchase_returns for select to authenticated
  using (org_id in (select public.member_org_ids(array['owner','admin','accountant','cashier','viewer']::public.member_role[])));
create policy purchase_return_lines_read on public.purchase_return_lines for select to authenticated
  using (org_id in (select public.member_org_ids(array['owner','admin','accountant','cashier','viewer']::public.member_role[])));

create function public.purchase_returns_append_only() returns trigger language plpgsql
set search_path = pg_catalog, public as $$
begin
  raise exception 'purchase returns are append-only; correct them with a new document' using errcode = '55000';
end $$;
create trigger purchase_returns_no_change before update or delete on public.purchase_returns
  for each row execute function public.purchase_returns_append_only();
create trigger purchase_return_lines_no_change before update or delete on public.purchase_return_lines
  for each row execute function public.purchase_returns_append_only();

-- Per purchase line: bought, already returned, and what is left (quantity and amounts).
create function public.purchase_return_remaining(p_invoice uuid)
returns table (invoice_line_id bigint, product_id uuid, qty_bought bigint, qty_returned bigint, qty_left bigint,
               taxable_left bigint, tax_left bigint, unit_minor bigint)
language sql stable security definer set search_path = public, extensions, pg_temp as $$
  with inv as (
    select i.id, i.org_id from public.invoices i
    where i.id = p_invoice and i.kind = 'purchase' and i.status = 'posted'
      and public.has_role(i.org_id, array['owner','admin','accountant','cashier','viewer']::public.member_role[])
  ), lines as (
    select il.id, il.product_id, il.qty_milli, il.unit_minor,
           round(il.qty_milli::numeric * il.unit_minor / 1000) as net, il.discount_bp, il.tax_bp
    from public.invoice_lines il join inv on inv.id = il.invoice_id and inv.org_id = il.org_id
  ), amounts as (
    select *, net - round(net * discount_bp / 10000.0) as taxable from lines
  ), ret as (
    select rl.invoice_line_id, sum(rl.qty_milli) q, sum(rl.taxable_minor) t, sum(rl.tax_minor) x
    from public.purchase_return_lines rl join amounts a on a.id = rl.invoice_line_id group by rl.invoice_line_id
  )
  select a.id, a.product_id, a.qty_milli, coalesce(ret.q, 0)::bigint, (a.qty_milli - coalesce(ret.q, 0))::bigint,
         (a.taxable - coalesce(ret.t, 0))::bigint,
         (round(a.taxable * a.tax_bp / 10000.0) - coalesce(ret.x, 0))::bigint,
         a.unit_minor
  from amounts a left join ret on ret.invoice_line_id = a.id
  order by a.id;
$$;
revoke all on function public.purchase_return_remaining(uuid) from public, anon;
grant execute on function public.purchase_return_remaining(uuid) to authenticated;

-- p_lines: [{"invoice_line_id": 123, "qty_milli": "1000"}, ...]
create function public.record_purchase_return(
  p_org uuid, p_invoice uuid, p_lines jsonb, p_refund_minor text, p_cashbox uuid,
  p_key text, p_date date default null, p_reason text default null
) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_date date := coalesce(p_date, (now() at time zone 'utc')::date);
  v_inv public.invoices%rowtype;
  v_set public.org_settings%rowtype;
  v_box public.cashboxes%rowtype;
  v_old public.operation_requests%rowtype;
  v_hash bytea;
  v_refund bigint;
  v_ret uuid := gen_random_uuid();
  v_number text;
  v_n bigint;
  v_year int := extract(year from coalesce(p_date, (now() at time zone 'utc')::date))::int;
  v_taxable bigint := 0; v_tax bigint := 0; v_stock bigint := 0; v_expense bigint := 0; v_total bigint; v_debit bigint;
  v_open_item public.contact_transactions%rowtype;
  v_open_left bigint := 0;
  v_ctx uuid;
  v_entry uuid;
  v_lines jsonb;
  v_result jsonb;
  v_acc jsonb := '[]'::jsonb;
  r record;
  q bigint; l_taxable bigint; l_tax bigint;
  v_cur_qty bigint; v_cur_value numeric; v_take bigint; v_unit bigint; v_rem bigint;
  v_out bigint := 0; v_moves jsonb := '[]'::jsonb; v_diff bigint;
begin
  if v_uid is null then raise exception 'forbidden' using errcode = '42501'; end if;
  if not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_key is null or length(btrim(p_key)) not between 8 and 120 then
    raise exception 'invalid idempotency key' using errcode = '22023';
  end if;
  if p_refund_minor is null or p_refund_minor !~ '^(0|[1-9][0-9]{0,17})$' then
    raise exception 'invalid refund amount' using errcode = '22023';
  end if;
  v_refund := p_refund_minor::bigint;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) not between 1 and 500 then
    raise exception 'between 1 and 500 lines are required' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_lines) e
    where jsonb_typeof(e) <> 'object'
       or coalesce(e->>'invoice_line_id', '') !~ '^[1-9][0-9]{0,18}$'
       or coalesce(e->>'qty_milli', '') !~ '^[1-9][0-9]{0,15}$'
  ) then raise exception 'invalid line' using errcode = '22023'; end if;
  if (select count(*) from jsonb_array_elements(p_lines)) <>
     (select count(distinct e->>'invoice_line_id') from jsonb_array_elements(p_lines) e) then
    raise exception 'each invoice line may appear once' using errcode = '22023';
  end if;

  v_hash := extensions.digest(convert_to(jsonb_build_object(
    'op', 'purchase_return', 'invoice', p_invoice, 'refund', v_refund,
    'cashbox', case when v_refund > 0 then p_cashbox end, 'date', v_date, 'reason', nullif(btrim(coalesce(p_reason, '')), ''),
    'lines', (select jsonb_agg(jsonb_build_array((e->>'invoice_line_id')::bigint, (e->>'qty_milli')::bigint)
                               order by (e->>'invoice_line_id')::bigint) from jsonb_array_elements(p_lines) e)
  )::text, 'UTF8'), 'sha256');

  perform pg_advisory_xact_lock(hashtextextended(p_org::text || ':' || p_key, 52));
  select * into v_old from public.operation_requests where org_id = p_org and idempotency_key = p_key;
  if found then
    if v_old.operation <> 'purchase_return' or v_old.request_hash <> v_hash then
      raise exception 'idempotency key already used with different data' using errcode = '23505';
    end if;
    return v_old.result || jsonb_build_object('replayed', true);
  end if;

  -- The invoice row lock serializes concurrent returns (and a cancel) of the same purchase.
  select * into v_inv from public.invoices where id = p_invoice and org_id = p_org for update;
  if not found or v_inv.kind <> 'purchase' or v_inv.status <> 'posted' then
    raise exception 'only a posted purchase invoice of this organization can be returned' using errcode = '22023';
  end if;
  if v_date < v_inv.issue_date then
    raise exception 'return date cannot be before the invoice date' using errcode = '22023';
  end if;
  select * into v_set from public.org_settings where org_id = p_org;
  if v_set.payable_account_id is null then
    raise exception 'payable account is not configured' using errcode = '22023';
  end if;

  for r in
    select (e->>'invoice_line_id')::bigint as line_id, (e->>'qty_milli')::bigint as q_req,
           rem.product_id, rem.qty_left, rem.taxable_left, rem.tax_left, rem.unit_minor,
           il.discount_bp, il.tax_bp,
           -- Inventory or expense follows what this purchase did (did it put stock on the shelf?),
           -- not the item's tracking flag today, which may have been switched on since.
           exists (select 1 from public.stock_movements sm
                   where sm.org_id = p_org and sm.invoice_id = p_invoice and sm.product_id = rem.product_id and sm.qty_milli > 0) as track_stock
    from jsonb_array_elements(p_lines) e
    left join public.purchase_return_remaining(p_invoice) rem on rem.invoice_line_id = (e->>'invoice_line_id')::bigint
    left join public.invoice_lines il on il.id = rem.invoice_line_id
    order by 1
  loop
    if r.product_id is null then raise exception 'line does not belong to this invoice' using errcode = '22023'; end if;
    q := r.q_req;
    if q > r.qty_left then raise exception 'return quantity exceeds what is left to return' using errcode = '22023'; end if;
    if q = r.qty_left then
      l_taxable := r.taxable_left; l_tax := r.tax_left;
    else
      l_taxable := (round(q::numeric * r.unit_minor / 1000) - round(round(q::numeric * r.unit_minor / 1000) * r.discount_bp / 10000.0))::bigint;
      l_tax := round(l_taxable * r.tax_bp / 10000.0)::bigint;
      if l_taxable > r.taxable_left then l_taxable := r.taxable_left; end if;
      if l_tax > r.tax_left then l_tax := r.tax_left; end if;
    end if;
    v_acc := v_acc || jsonb_build_object('line', r.line_id, 'product_id', r.product_id, 'track', coalesce(r.track_stock, false),
                                         'qty', q, 'taxable', l_taxable, 'tax', l_tax);
    v_taxable := v_taxable + l_taxable; v_tax := v_tax + l_tax;
    if coalesce(r.track_stock, false) then v_stock := v_stock + l_taxable; else v_expense := v_expense + l_taxable; end if;
  end loop;

  v_total := v_taxable + v_tax;
  if v_total <= 0 then raise exception 'return total must be positive' using errcode = '22023'; end if;
  if v_refund > v_total then raise exception 'refund exceeds the return total' using errcode = '22023'; end if;
  v_debit := v_total - v_refund;

  -- Items are locked first, in a fixed order, as sales and purchases do (no lock-order deadlock
  -- with a cash sale). Goods that already left the branch cannot go back to the supplier. They
  -- leave at the branch's current moving-average cost, like cancel_purchase: the last units take
  -- the remaining value exactly, and two integer cost layers make the value exact. The gap from
  -- the purchase value goes to cost of goods sold, so the stock left keeps the right value.
  for r in
    select (a->>'product_id')::uuid as product_id, sum((a->>'qty')::bigint)::bigint as q
    from jsonb_array_elements(v_acc) a where (a->>'track')::boolean group by 1 order by 1
  loop
    perform 1 from public.products where id = r.product_id and org_id = p_org for update;
    select coalesce(sum(qty_milli), 0), coalesce(sum(qty_milli::numeric * unit_cost_minor), 0) / 1000
      into v_cur_qty, v_cur_value
    from public.stock_movements
    where org_id = p_org and product_id = r.product_id and branch_id is not distinct from v_inv.branch_id;
    if v_cur_qty < r.q then
      raise exception 'insufficient stock to return to the supplier' using errcode = '22023';
    end if;
    if v_cur_value < 0 then
      raise exception 'inventory carrying value is negative; review stock history before selling' using errcode = '22023';
    end if;
    v_take := round(case when v_cur_qty = r.q then v_cur_value else v_cur_value * r.q / v_cur_qty end)::bigint;
    v_unit := floor(v_take::numeric * 1000 / r.q)::bigint;
    v_rem := (v_take::numeric * 1000 - v_unit::numeric * r.q)::bigint;  -- value×1000 = rem×(unit+1) + (q−rem)×unit
    if v_rem > 0 then
      v_moves := v_moves || jsonb_build_object('product_id', r.product_id, 'qty', v_rem, 'unit', v_unit + 1);
    end if;
    if r.q - v_rem > 0 then
      v_moves := v_moves || jsonb_build_object('product_id', r.product_id, 'qty', r.q - v_rem, 'unit', v_unit);
    end if;
    v_out := v_out + v_take;
  end loop;
  v_diff := v_stock - v_out;  -- > 0: refunded more than the shelf value (cost of goods sold falls)

  -- The debit note can only cancel what the shop still owes on this invoice; what was already
  -- paid comes back from the supplier in cash.
  if v_debit > 0 then
    if v_inv.contact_id is null then
      raise exception 'a cash purchase is returned with a full cash refund' using errcode = '22023';
    end if;
    select * into v_open_item from public.contact_transactions
      where org_id = p_org and source_type = 'invoice' and source_id = p_invoice and kind = 'purchase_bill'
      for update;
    if not found then raise exception 'the purchase has no supplier balance to reduce' using errcode = '22023'; end if;
    v_open_left := v_open_item.amount_minor - coalesce((select sum(amount_minor) from public.contact_allocations
                                                        where open_transaction_id = v_open_item.id), 0);
    if v_debit > v_open_left then
      raise exception 'debit exceeds what the shop still owes on this purchase; take the rest in cash' using errcode = '22023';
    end if;
  end if;
  if v_refund > 0 then
    select * into v_box from public.cashboxes
      where id = p_cashbox and org_id = p_org and currency = v_inv.currency
        and (branch_id is null or branch_id = v_inv.branch_id)
      for update;
    if not found then raise exception 'cashbox must belong to this organization, branch and currency' using errcode = '22023'; end if;
  end if;
  if v_diff <> 0 and v_set.cogs_account_id is null then raise exception 'cost of goods sold account is not configured' using errcode = '22023'; end if;
  if (v_stock > 0 or v_out > 0) and v_set.inventory_account_id is null then raise exception 'inventory account is not configured' using errcode = '22023'; end if;
  if v_expense > 0 and v_set.cogs_account_id is null then raise exception 'purchase expense account is not configured' using errcode = '22023'; end if;
  if v_tax > 0 and v_set.input_tax_account_id is null then raise exception 'input tax asset account is not configured' using errcode = '22023'; end if;

  insert into public.invoice_number_counters(org_id, kind, year, last_value) values (p_org, 'purchase_return', v_year, 1)
  on conflict (org_id, kind, year) do update set last_value = public.invoice_number_counters.last_value + 1
  returning last_value into v_n;
  v_number := 'PR' || v_year::text || '-' || case when v_n < 1000000 then lpad(v_n::text, 6, '0') else v_n::text end;

  v_lines := '[]'::jsonb;
  if v_debit > 0 then
    v_lines := v_lines || jsonb_build_object('account_id', v_set.payable_account_id, 'currency', v_inv.currency, 'debit', v_debit, 'credit', 0);
  end if;
  if v_refund > 0 then
    v_lines := v_lines || jsonb_build_object('account_id', v_box.account_id, 'currency', v_inv.currency, 'debit', v_refund, 'credit', 0);
  end if;
  if v_out > 0 then
    v_lines := v_lines || jsonb_build_object('account_id', v_set.inventory_account_id, 'currency', v_inv.currency, 'debit', 0, 'credit', v_out);
  end if;
  if v_diff <> 0 then
    v_lines := v_lines || jsonb_build_object('account_id', v_set.cogs_account_id, 'currency', v_inv.currency,
                                             'debit', greatest(-v_diff, 0), 'credit', greatest(v_diff, 0));
  end if;
  if v_expense > 0 then
    v_lines := v_lines || jsonb_build_object('account_id', v_set.cogs_account_id, 'currency', v_inv.currency, 'debit', 0, 'credit', v_expense);
  end if;
  if v_tax > 0 then
    v_lines := v_lines || jsonb_build_object('account_id', v_set.input_tax_account_id, 'currency', v_inv.currency, 'debit', 0, 'credit', v_tax);
  end if;
  v_entry := public.post_journal_entry(p_org, v_inv.branch_id, v_date, 'Purchase return ' || v_number || ' of ' || v_inv.number,
                                       p_key || ':purchase-return-ledger', v_lines);

  if v_debit > 0 then
    insert into public.contact_transactions(
      org_id, contact_id, branch_id, account_side, kind, currency, amount_minor, direction,
      due_date, source_type, source_id, journal_entry_id, idempotency_key, request_hash, created_by
    ) values (
      p_org, v_inv.contact_id, v_inv.branch_id, 'payable', 'debit_note', v_inv.currency, v_debit, -1,
      null, 'purchase_return', v_ret, v_entry, p_key || ':purchase-return-debit', v_hash, v_uid
    ) returning id into v_ctx;
    insert into public.contact_allocations(org_id, payment_transaction_id, open_transaction_id, amount_minor)
      values (p_org, v_ctx, v_open_item.id, v_debit);
  end if;

  insert into public.purchase_returns(id, org_id, branch_id, invoice_id, number, return_date, currency, taxable_minor, tax_minor,
                                      total_minor, refund_minor, debit_minor, cashbox_id, journal_entry_id,
                                      contact_transaction_id, reason, created_by)
    values (v_ret, p_org, v_inv.branch_id, p_invoice, v_number, v_date, v_inv.currency, v_taxable, v_tax,
            v_total, v_refund, v_debit, case when v_refund > 0 then p_cashbox end, v_entry,
            v_ctx, nullif(btrim(coalesce(p_reason, '')), ''), v_uid);
  insert into public.purchase_return_lines(return_id, org_id, invoice_line_id, product_id, qty_milli, taxable_minor, tax_minor)
    select v_ret, p_org, (a->>'line')::bigint, (a->>'product_id')::uuid, (a->>'qty')::bigint, (a->>'taxable')::bigint, (a->>'tax')::bigint
    from jsonb_array_elements(v_acc) a order by (a->>'line')::bigint;

  -- Goods leave the shelf (as cancel_purchase does).
  for r in select * from jsonb_to_recordset(v_moves) as m(product_id uuid, qty bigint, unit bigint) loop
    insert into public.stock_movements(org_id, product_id, branch_id, qty_milli, unit_cost_minor, purchase_return_id, created_by)
      values (p_org, r.product_id, v_inv.branch_id, -r.qty, r.unit, v_ret, v_uid);
  end loop;

  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
    values (p_org, v_uid, 'post', 'purchase_return', v_ret,
            jsonb_build_object('invoice', p_invoice, 'number', v_number, 'total', v_total, 'refund', v_refund, 'debit', v_debit));

  v_result := jsonb_build_object('return_id', v_ret, 'number', v_number, 'total_minor', v_total::text,
                                 'refund_minor', v_refund::text, 'debit_minor', v_debit::text, 'journal_entry_id', v_entry);
  insert into public.operation_requests(org_id, idempotency_key, operation, request_hash, result, created_by)
    values (p_org, p_key, 'purchase_return', v_hash, v_result, v_uid);
  return v_result || jsonb_build_object('replayed', false);
end $$;
revoke all on function public.record_purchase_return(uuid, uuid, jsonb, text, uuid, text, date, text) from public, anon;
grant execute on function public.record_purchase_return(uuid, uuid, jsonb, text, uuid, text, date, text) to authenticated;

-- What the return screen needs: returnable lines with names, and how much can come off the
-- supplier's balance on this invoice (the rest comes back in cash).
create function public.purchase_return_context(p_invoice uuid) returns jsonb
language plpgsql stable security definer set search_path = public, extensions, pg_temp as $$
declare
  v_inv public.invoices%rowtype;
  v_room bigint := 0;
begin
  select * into v_inv from public.invoices where id = p_invoice;
  if not found or not public.has_role(v_inv.org_id, array['owner','admin','accountant','cashier','viewer']::public.member_role[]) then
    raise exception 'invoice not found' using errcode = 'P0002';
  end if;
  if v_inv.kind <> 'purchase' or v_inv.status <> 'posted' then
    raise exception 'only a posted purchase invoice of this organization can be returned' using errcode = '22023';
  end if;
  if v_inv.contact_id is not null then
    select ct.amount_minor - coalesce((select sum(a.amount_minor) from public.contact_allocations a where a.open_transaction_id = ct.id), 0)
      into v_room
    from public.contact_transactions ct
    where ct.org_id = v_inv.org_id and ct.source_type = 'invoice' and ct.source_id = p_invoice and ct.kind = 'purchase_bill';
  end if;
  return jsonb_build_object(
    'invoice_id', v_inv.id, 'number', v_inv.number, 'currency', v_inv.currency, 'has_contact', v_inv.contact_id is not null,
    'credit_room_minor', coalesce(v_room, 0)::text,
    'returned_minor', coalesce((select sum(total_minor) from public.purchase_returns where invoice_id = p_invoice), 0)::text,
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
        'invoice_line_id', r.invoice_line_id::text, 'product_id', r.product_id, 'name', p.name,
        'qty_sold', r.qty_bought::text, 'qty_left', r.qty_left::text, 'unit_minor', r.unit_minor::text,
        'discount_bp', il.discount_bp, 'tax_bp', il.tax_bp,
        'taxable_left', r.taxable_left::text, 'tax_left', r.tax_left::text) order by r.invoice_line_id)
      from public.purchase_return_remaining(p_invoice) r
      join public.invoice_lines il on il.id = r.invoice_line_id
      join public.products p on p.id = r.product_id
    ), '[]'::jsonb));
end $$;
revoke all on function public.purchase_return_context(uuid) from public, anon;
grant execute on function public.purchase_return_context(uuid) to authenticated;

CREATE OR REPLACE FUNCTION public.cancel_purchase(p_org uuid, p_invoice uuid, p_key text, p_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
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
  -- 0081: part of this purchase went back to the supplier; cancelling now would undo it twice.
  -- The app cancels it by returning what is left instead.
  if exists (select 1 from public.purchase_returns where invoice_id = p_invoice and org_id = p_org) then
    raise exception 'a purchase with returns is cancelled by returning what is left' using errcode = '55000';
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
end $function$;

commit;
