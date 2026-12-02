-- 0058: debts linked to the dollar (دَين مربوط بالدولار).
--
-- A customer can be linked to a currency (normally USD). From then on every receivable movement of
-- that customer in the shop currency also records what it was worth in the linked currency at the
-- rate of its day (contact_fx_links). The customer owes the linked balance; in the shop currency
-- that is   due_today = round(linked_balance × today's rate).
--
-- The ledger stays in the shop currency. Before a payment (or on request) the receivable is revalued
-- to due_today with one balanced entry against "exchange differences":
--   lira weakened  -> Dr Receivables  Cr Exchange differences (gain)
--   lira stronger  -> Dr Exchange differences (loss)  Cr Receivables
-- and a matching subledger adjustment, so books, subledger and the customer's dollar balance agree.
-- Linked amounts keep 12 decimals of minor units, so paying exactly due_today settles to zero.

-- ---------------------------------------------------------------- settings
alter table public.contacts
  add column debt_link_currency text references public.currencies(code),
  add column debt_link_since timestamptz,
  add column debt_link_opening numeric(38,12) not null default 0,
  -- Incremented on every link: only links of the current epoch count, so re-linking starts clean.
  add column debt_link_epoch integer not null default 0,
  -- Rate on the day of linking: the value of anything sold before the link.
  add column debt_link_rate numeric(30,10) check (debt_link_rate is null or debt_link_rate > 0),
  add constraint contacts_debt_link_pair check ((debt_link_currency is null) = (debt_link_since is null));
create index contacts_debt_link_currency_idx on public.contacts(debt_link_currency);

alter table public.org_settings add column if not exists fx_gain_loss_account_id uuid;
alter table public.org_settings add constraint org_settings_fx_gain_loss_fk
  foreign key (fx_gain_loss_account_id, org_id) references public.accounts(id, org_id);
create index if not exists org_settings_fx_gain_loss_idx on public.org_settings(fx_gain_loss_account_id, org_id);

-- ---------------------------------------------------------------- links
create table public.contact_fx_links (
  contact_transaction_id uuid primary key,
  org_id uuid not null,
  contact_id uuid not null,
  link_currency text not null references public.currencies(code),
  -- Unsigned linked value in minor units of link_currency (12 decimals); sign comes from direction.
  link_amount numeric(38,12) not null check (link_amount >= 0),
  direction smallint not null check (direction in (-1, 1)),
  rate numeric(30,10) not null check (rate > 0),
  epoch integer not null,
  created_at timestamptz not null default now(),
  foreign key (contact_transaction_id, org_id) references public.contact_transactions(id, org_id),
  foreign key (contact_id, org_id) references public.contacts(id, org_id)
);
create index contact_fx_links_tx_idx on public.contact_fx_links(contact_transaction_id, org_id);
create index contact_fx_links_contact_idx on public.contact_fx_links(contact_id, org_id);
create index contact_fx_links_currency_idx on public.contact_fx_links(link_currency);

alter table public.contact_fx_links enable row level security;
revoke all on public.contact_fx_links from public, anon, authenticated;
grant select on public.contact_fx_links to authenticated;
create policy contact_fx_links_read on public.contact_fx_links for select to authenticated
  using (public.has_role(org_id, array['owner','admin','accountant','cashier','viewer']::public.member_role[]));
create trigger contact_fx_links_no_change before update or delete on public.contact_fx_links
  for each row execute function public.sales_returns_append_only();

-- Every receivable movement of a linked customer gets its linked value at the day's rate.
-- A return's credit uses the rate of the sale it returns; a revaluation adjustment has no linked value.
create function public.link_contact_transaction() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare
  c public.contacts%rowtype;
  v_rate numeric;
  v_amount numeric;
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
create trigger contact_transactions_fx_link after insert on public.contact_transactions
  for each row execute function public.link_contact_transaction();

-- A return credits the dollar value it was sold at: the sale's linked rate, or the rate on the day
-- of linking for goods sold before the customer was linked.
create function public.link_sales_return_credit() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare
  ct public.contact_transactions%rowtype;
  c public.contacts%rowtype;
  v_rate numeric;
begin
  if new.contact_transaction_id is null then return null; end if;
  select * into ct from public.contact_transactions where id = new.contact_transaction_id and org_id = new.org_id;
  select * into c from public.contacts where id = ct.contact_id and org_id = new.org_id;
  if c.debt_link_currency is null or c.debt_link_currency = ct.currency then return null; end if;
  select l.rate into v_rate
  from public.contact_transactions inv
  join public.contact_fx_links l on l.contact_transaction_id = inv.id and l.epoch = c.debt_link_epoch
  where inv.org_id = new.org_id and inv.source_type = 'invoice' and inv.source_id = new.invoice_id and inv.kind = 'sales_invoice';
  v_rate := coalesce(v_rate, c.debt_link_rate, public.effective_rate(new.org_id, c.debt_link_currency, ct.currency));
  if v_rate is null then raise exception 'set the exchange rate first' using errcode = '22023'; end if;
  insert into public.contact_fx_links(contact_transaction_id, org_id, contact_id, link_currency, link_amount, direction, rate, epoch)
    values (ct.id, new.org_id, ct.contact_id, c.debt_link_currency,
            round(ct.amount_minor::numeric / v_rate
                  * power(10::numeric, (select decimals from public.currencies where code = c.debt_link_currency)
                                      - (select decimals from public.currencies where code = ct.currency)), 12),
            ct.direction, v_rate, c.debt_link_epoch);
  return null;
end $$;
revoke all on function public.link_sales_return_credit() from public, anon, authenticated;
create trigger sales_returns_fx_link after insert on public.sales_returns
  for each row execute function public.link_sales_return_credit();

-- ---------------------------------------------------------------- state
-- Linked balance, today's rate, the receivable as booked and what it should be today (internal).
create function public.linked_debt_state(p_org uuid, p_contact uuid, out link_currency text, out shop_currency text,
  out linked numeric, out rate numeric, out book bigint, out due bigint)
language plpgsql stable security definer set search_path = public, extensions as $$
declare c public.contacts%rowtype;
begin
  select * into c from public.contacts where id = p_contact and org_id = p_org;
  if not found then raise exception 'contact not found' using errcode = 'P0002'; end if;
  link_currency := c.debt_link_currency;
  shop_currency := c.currency;
  select coalesce(sum(direction::numeric * amount_minor), 0)::bigint into book
  from public.contact_transactions
  where org_id = p_org and contact_id = p_contact and account_side = 'receivable' and currency = c.currency;
  if c.debt_link_currency is null then return; end if;
  select c.debt_link_opening + coalesce(sum(l.direction * l.link_amount), 0) into linked
  from public.contact_fx_links l join public.contact_transactions t on t.id = l.contact_transaction_id
  where l.org_id = p_org and l.contact_id = p_contact and l.link_currency = c.debt_link_currency
    and t.currency = c.currency and l.epoch = c.debt_link_epoch;
  rate := public.effective_rate(p_org, c.debt_link_currency, c.currency);
  if rate is not null then
    due := round(linked * rate * power(10::numeric, (select decimals from public.currencies where code = c.currency)
                                                   - (select decimals from public.currencies where code = c.debt_link_currency)))::bigint;
  end if;
end $$;
revoke all on function public.linked_debt_state(uuid, uuid) from public, anon, authenticated;

create function public.get_linked_debt(p_org uuid, p_contact uuid) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare s record;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant','cashier','viewer']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into s from public.linked_debt_state(p_org, p_contact);
  return jsonb_build_object(
    'contact_id', p_contact, 'link_currency', s.link_currency, 'currency', s.shop_currency,
    'linked_minor', case when s.linked is null then null else round(s.linked)::bigint::text end,
    'rate', case when s.rate is null then null else trim_scale(s.rate)::text end,
    'book_minor', s.book::text, 'due_minor', s.due::text);
end $$;
revoke all on function public.get_linked_debt(uuid, uuid) from public, anon;
grant execute on function public.get_linked_debt(uuid, uuid) to authenticated;

-- Every linked customer of the organization in one call (debts screen).
create function public.list_linked_debts(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare v jsonb := '[]'::jsonb; c record; s record;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant','cashier','viewer']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  for c in select id from public.contacts where org_id = p_org and debt_link_currency is not null order by name loop
    select * into s from public.linked_debt_state(p_org, c.id);
    v := v || jsonb_build_object('contact_id', c.id, 'link_currency', s.link_currency, 'currency', s.shop_currency,
      'linked_minor', round(s.linked)::bigint::text, 'rate', case when s.rate is null then null else trim_scale(s.rate)::text end,
      'book_minor', s.book::text, 'due_minor', s.due::text);
  end loop;
  return v;
end $$;
revoke all on function public.list_linked_debts(uuid) from public, anon;
grant execute on function public.list_linked_debts(uuid) to authenticated;

-- ---------------------------------------------------------------- revaluation
-- Brings the receivable to today's value of the linked balance (internal; callers check roles).
create function public.revalue_linked_debt_internal(p_org uuid, p_contact uuid, p_branch uuid, p_key text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  s record;
  v_diff bigint;
  v_acc uuid;
  v_set public.org_settings%rowtype;
  v_entry uuid;
  v_tx uuid;
  v_remaining bigint;
  v_alloc bigint;
  r record;
begin
  perform 1 from public.contacts where id = p_contact and org_id = p_org for update;
  select * into s from public.linked_debt_state(p_org, p_contact);
  if s.link_currency is null then raise exception 'customer debt is not linked to a currency' using errcode = '22023'; end if;
  if s.rate is null then raise exception 'set the exchange rate first' using errcode = '22023'; end if;
  v_diff := s.due - s.book;
  if v_diff = 0 then return jsonb_build_object('difference_minor', '0', 'due_minor', s.due::text); end if;

  select * into v_set from public.org_settings where org_id = p_org;
  if v_set.receivable_account_id is null then raise exception 'receivable account is not configured' using errcode = '22023'; end if;
  v_acc := v_set.fx_gain_loss_account_id;
  if v_acc is null then
    v_acc := public.ensure_system_account(p_org, '4300', 'فروقات أسعار الصرف (أرباح وخسائر)', 'revenue');
    update public.org_settings set fx_gain_loss_account_id = coalesce(fx_gain_loss_account_id, v_acc) where org_id = p_org
      returning fx_gain_loss_account_id into v_acc;
  end if;

  v_entry := public.post_journal_entry(p_org, p_branch, (now() at time zone 'utc')::date,
    'Exchange revaluation of customer debt', p_key || ':fx-reval',
    case when v_diff > 0 then jsonb_build_array(
      jsonb_build_object('account_id', v_set.receivable_account_id, 'currency', s.shop_currency, 'debit', v_diff, 'credit', 0),
      jsonb_build_object('account_id', v_acc, 'currency', s.shop_currency, 'debit', 0, 'credit', v_diff))
    else jsonb_build_array(
      jsonb_build_object('account_id', v_acc, 'currency', s.shop_currency, 'debit', -v_diff, 'credit', 0),
      jsonb_build_object('account_id', v_set.receivable_account_id, 'currency', s.shop_currency, 'debit', 0, 'credit', -v_diff)) end);

  insert into public.contact_transactions(org_id, contact_id, branch_id, account_side, kind, currency, amount_minor, direction,
                                          source_type, source_id, journal_entry_id, idempotency_key, request_hash, created_by)
    values (p_org, p_contact, p_branch, 'receivable', 'adjustment', s.shop_currency, abs(v_diff), sign(v_diff)::smallint,
            'fx_revaluation', null, v_entry, p_key || ':fx-reval-tx',
            extensions.digest(convert_to(p_key || ':' || v_diff::text, 'UTF8'), 'sha256'), auth.uid())
    returning id into v_tx;

  -- A downward revaluation settles open items oldest first, like a credit.
  if v_diff < 0 then
    v_remaining := -v_diff;
    for r in
      select t.id, t.amount_minor - coalesce((select sum(a.amount_minor) from public.contact_allocations a where a.open_transaction_id = t.id), 0) as open_minor
      from public.contact_transactions t
      where t.org_id = p_org and t.contact_id = p_contact and t.account_side = 'receivable' and t.currency = s.shop_currency and t.direction = 1
      order by t.due_date nulls last, t.created_at, t.id
      for update
    loop
      exit when v_remaining = 0;
      continue when r.open_minor <= 0;
      v_alloc := least(v_remaining, r.open_minor);
      insert into public.contact_allocations(org_id, payment_transaction_id, open_transaction_id, amount_minor) values (p_org, v_tx, r.id, v_alloc);
      v_remaining := v_remaining - v_alloc;
    end loop;
  end if;

  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
    values (p_org, auth.uid(), 'fx_revalue', 'contact', p_contact,
            jsonb_build_object('rate', s.rate, 'linked', s.linked, 'book', s.book, 'due', s.due, 'difference', v_diff));
  return jsonb_build_object('difference_minor', v_diff::text, 'due_minor', s.due::text, 'journal_entry_id', v_entry);
end $$;
revoke all on function public.revalue_linked_debt_internal(uuid, uuid, uuid, text) from public, anon, authenticated;

create function public.revalue_linked_debt(p_org uuid, p_contact uuid, p_branch uuid, p_key text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_old public.operation_requests%rowtype; v_hash bytea; v_result jsonb;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant','cashier']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_key is null or length(btrim(p_key)) not between 8 and 120 then raise exception 'invalid idempotency key' using errcode = '22023'; end if;
  if p_branch is not null and not exists (select 1 from public.branches where id = p_branch and org_id = p_org) then
    raise exception 'branch does not belong to this organization' using errcode = '22023';
  end if;
  v_hash := extensions.digest(convert_to(jsonb_build_object('op', 'fx_revalue', 'contact', p_contact, 'branch', p_branch)::text, 'UTF8'), 'sha256');
  perform pg_advisory_xact_lock(hashtextextended(p_org::text || ':' || p_key, 52));
  select * into v_old from public.operation_requests where org_id = p_org and idempotency_key = p_key;
  if found then
    if v_old.operation <> 'fx_revalue' or v_old.request_hash <> v_hash then
      raise exception 'idempotency key already used with different data' using errcode = '23505';
    end if;
    return v_old.result || jsonb_build_object('replayed', true);
  end if;
  v_result := public.revalue_linked_debt_internal(p_org, p_contact, p_branch, p_key);
  insert into public.operation_requests(org_id, idempotency_key, operation, request_hash, result, created_by)
    values (p_org, p_key, 'fx_revalue', v_hash, v_result, auth.uid());
  return v_result || jsonb_build_object('replayed', false);
end $$;
revoke all on function public.revalue_linked_debt(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.revalue_linked_debt(uuid, uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------- payment
-- Revalue to today's rate, then take the payment through the existing tested payment path,
-- in one transaction.
create function public.receive_linked_payment(
  p_org uuid, p_contact uuid, p_branch uuid, p_cashbox uuid, p_amount_minor text, p_date date, p_key text
) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c public.contacts%rowtype;
  v_old public.operation_requests%rowtype;
  v_hash bytea;
  v_reval jsonb;
  v_payment uuid;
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
  if c.debt_link_currency is null then raise exception 'customer debt is not linked to a currency' using errcode = '22023'; end if;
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

-- ---------------------------------------------------------------- link / unlink
-- Linking converts what the customer owes now at today's rate; unlinking first revalues, so the
-- lira balance that remains is today's value of the linked debt.
create function public.set_contact_debt_link(p_org uuid, p_contact uuid, p_currency text, p_key text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c public.contacts%rowtype;
  v_cur text := nullif(upper(btrim(coalesce(p_currency, ''))), '');
  s record;
  v_rate numeric;
  v_reval jsonb;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into c from public.contacts where id = p_contact and org_id = p_org for update;
  if not found then raise exception 'contact does not belong to this organization' using errcode = '22023'; end if;
  if c.kind not in ('customer', 'both') then raise exception 'only a customer debt can be linked' using errcode = '22023'; end if;

  if v_cur is null then
    if c.debt_link_currency is null then return jsonb_build_object('contact_id', p_contact, 'link_currency', null); end if;
    if p_key is null or length(btrim(p_key)) not between 8 and 120 then raise exception 'invalid idempotency key' using errcode = '22023'; end if;
    v_reval := public.revalue_linked_debt_internal(p_org, p_contact, null, p_key);
    update public.contacts set debt_link_currency = null, debt_link_since = null, debt_link_opening = 0, debt_link_rate = null where id = p_contact;
    insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
      values (p_org, auth.uid(), 'debt_unlink', 'contact', p_contact, jsonb_build_object('revaluation', v_reval));
    return jsonb_build_object('contact_id', p_contact, 'link_currency', null, 'revaluation_minor', v_reval->>'difference_minor');
  end if;

  if c.debt_link_currency is not null then
    if c.debt_link_currency = v_cur then return jsonb_build_object('contact_id', p_contact, 'link_currency', v_cur); end if;
    raise exception 'unlink the customer before linking to another currency' using errcode = '22023';
  end if;
  if v_cur = c.currency then raise exception 'link currency must differ from the customer currency' using errcode = '22023'; end if;
  if not exists (select 1 from public.currencies where code = v_cur) then raise exception 'unknown currency' using errcode = '22023'; end if;
  v_rate := public.effective_rate(p_org, v_cur, c.currency);
  if v_rate is null then raise exception 'set the exchange rate first' using errcode = '22023'; end if;
  select * into s from public.linked_debt_state(p_org, p_contact);
  update public.contacts
    set debt_link_currency = v_cur, debt_link_since = now(), debt_link_epoch = c.debt_link_epoch + 1, debt_link_rate = v_rate,
        debt_link_opening = round(s.book::numeric / v_rate
                                  * power(10::numeric, (select decimals from public.currencies where code = v_cur)
                                                      - (select decimals from public.currencies where code = c.currency)), 12)
  where id = p_contact;
  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
    values (p_org, auth.uid(), 'debt_link', 'contact', p_contact, jsonb_build_object('currency', v_cur, 'rate', v_rate, 'book', s.book));
  return jsonb_build_object('contact_id', p_contact, 'link_currency', v_cur, 'rate', trim_scale(v_rate)::text);
end $$;
revoke all on function public.set_contact_debt_link(uuid, uuid, text, text) from public, anon;
grant execute on function public.set_contact_debt_link(uuid, uuid, text, text) to authenticated;

-- The contact list shows which customers are linked.
create or replace view public.v_contacts_safe
with (security_invoker = true) as
select
  c.id, c.org_id, c.name, c.kind, c.phone, c.email, c.tax_number,
  c.currency, c.credit_limit_minor::text as credit_limit_minor,
  c.notes, c.is_active, c.created_by, c.created_at,
  c.debt_link_currency
from public.contacts c;
