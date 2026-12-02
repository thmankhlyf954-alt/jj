-- 0056: closing the till (إغلاق الصندوق) and the shift summary.
--
-- The expected cash is always the cash box account's ledger balance (debits - credits in its
-- currency); it is never stored or typed. A count records what is physically in the drawer and,
-- when it differs, posts one balanced entry against "cash over / short" so the books follow the
-- drawer:  shortage  Dr cash over/short  Cr cash box;  overage  Dr cash box  Cr cash over/short.
-- After a count the ledger balance equals the counted amount exactly.

-- ---------------------------------------------------------------- system accounts
alter table public.org_settings add column if not exists cash_over_short_account_id uuid;
alter table public.org_settings add constraint org_settings_cash_over_short_fk
  foreign key (cash_over_short_account_id, org_id) references public.accounts(id, org_id);
create index if not exists org_settings_cash_over_short_idx on public.org_settings(cash_over_short_account_id, org_id);

-- Finds the account with this code, or creates it; refuses a code already used by another type.
-- Internal helper (no API grant): callers are role-checked SECURITY DEFINER functions.
create function public.ensure_system_account(p_org uuid, p_code text, p_name text, p_type public.account_type)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare v_id uuid; v_type public.account_type;
begin
  select id, type into v_id, v_type from public.accounts where org_id = p_org and code = p_code;
  if found then
    if v_type <> p_type then
      raise exception 'account code % is already used by another account type', p_code using errcode = '22023';
    end if;
    return v_id;
  end if;
  insert into public.accounts(org_id, code, name, type) values (p_org, p_code, p_name, p_type)
  on conflict (org_id, code) do nothing returning id into v_id;
  if v_id is null then
    select id into v_id from public.accounts where org_id = p_org and code = p_code and type = p_type;
    if v_id is null then raise exception 'account code % is already used by another account type', p_code using errcode = '22023'; end if;
  end if;
  return v_id;
end $$;
revoke all on function public.ensure_system_account(uuid, text, text, public.account_type) from public, anon, authenticated;

-- ---------------------------------------------------------------- counts
create table public.cash_counts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  branch_id uuid,
  cashbox_id uuid not null,
  currency text not null references public.currencies(code),
  -- Ledger balance at the previous count (or 0 for the first) and now, before any adjustment.
  opening_minor bigint not null,
  expected_minor bigint not null,
  counted_minor bigint not null check (counted_minor >= 0),
  difference_minor bigint not null,
  period_start timestamptz,
  -- Highest journal line id when the count was taken (including its own adjustment): the next
  -- shift lists lines after this mark.
  ledger_mark bigint not null default 0,
  journal_entry_id uuid,
  note text check (note is null or length(note) <= 300),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (id, org_id),
  check (difference_minor = counted_minor - expected_minor),
  check ((difference_minor = 0) = (journal_entry_id is null)),
  foreign key (cashbox_id) references public.cashboxes(id),
  foreign key (branch_id, org_id) references public.branches(id, org_id),
  foreign key (journal_entry_id, org_id) references public.journal_entries(id, org_id)
);
create index cash_counts_cashbox_idx on public.cash_counts(cashbox_id, created_at desc);
create index cash_counts_org_idx on public.cash_counts(org_id, created_at desc);
create index cash_counts_branch_idx on public.cash_counts(branch_id, org_id);
create index cash_counts_journal_idx on public.cash_counts(journal_entry_id, org_id);
create index cash_counts_currency_idx on public.cash_counts(currency);

alter table public.cash_counts enable row level security;
revoke all on public.cash_counts from public, anon, authenticated;
grant select on public.cash_counts to authenticated;
create policy cash_counts_read on public.cash_counts for select to authenticated
  using (public.has_role(org_id, array['owner','admin','accountant','cashier','viewer']::public.member_role[]));
create trigger cash_counts_no_change before update or delete on public.cash_counts
  for each row execute function public.sales_returns_append_only();

-- ---------------------------------------------------------------- shift summary
-- Movements of the cash box since its last count, grouped by what the other side of each entry is.
-- The groups always add up to (balance now - opening): anything unclassified, or committed out of
-- order around the last count, is shown as "other" so the summary reconciles to the ledger.
create function public.get_cash_shift(p_org uuid, p_cashbox uuid) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  v_box public.cashboxes%rowtype;
  v_set public.org_settings%rowtype;
  v_last public.cash_counts%rowtype;
  v_since timestamptz;
  v_mark bigint := 0;
  v_opening bigint := 0;
  v_balance bigint;
  v_groups jsonb;
  v_in bigint; v_out bigint;
  v_sales_count bigint;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant','cashier','viewer']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into v_box from public.cashboxes where id = p_cashbox and org_id = p_org;
  if not found then raise exception 'cashbox must belong to this organization' using errcode = '22023'; end if;
  select * into v_set from public.org_settings where org_id = p_org;
  select * into v_last from public.cash_counts where cashbox_id = p_cashbox order by created_at desc, id desc limit 1;
  if found then v_since := v_last.created_at; v_mark := v_last.ledger_mark; v_opening := v_last.counted_minor; end if;

  select coalesce(sum(debit - credit), 0)::bigint into v_balance
  from public.journal_lines where org_id = p_org and account_id = v_box.account_id and currency = v_box.currency;

  with mine as (
    select jl.entry_id, jl.debit, jl.credit
    from public.journal_lines jl
    where jl.org_id = p_org and jl.account_id = v_box.account_id and jl.currency = v_box.currency
      and jl.id > v_mark
      and not exists (select 1 from public.cash_counts cc where cc.journal_entry_id = jl.entry_id)
  ), classified as (
    select m.debit, m.credit,
      case
        -- Paid-at-invoice cash is posted as the invoice's own settlement entry.
        when exists (select 1 from public.invoices i where i.org_id = p_org and i.settlement_journal_entry_id = m.entry_id and i.kind = 'sales') then 'sales'
        when exists (select 1 from public.invoices i where i.org_id = p_org and i.settlement_journal_entry_id = m.entry_id and i.kind = 'purchase') then 'purchases'
        when exists (select 1 from public.sales_returns sr where sr.org_id = p_org and sr.journal_entry_id = m.entry_id) then 'returns'
        when exists (select 1 from public.journal_lines o where o.entry_id = m.entry_id and o.account_id = v_set.sales_account_id and o.credit > 0) then 'sales'
        when exists (select 1 from public.journal_lines o where o.entry_id = m.entry_id and o.account_id = v_set.sales_account_id and o.debit > 0) then 'returns'
        when exists (select 1 from public.journal_lines o where o.entry_id = m.entry_id and o.account_id = v_set.receivable_account_id and o.credit > 0) then 'collections'
        when exists (select 1 from public.journal_lines o where o.entry_id = m.entry_id and o.account_id = v_set.payable_account_id and o.debit > 0) then 'supplier_payments'
        when exists (select 1 from public.journal_lines o where o.entry_id = m.entry_id and o.account_id = v_set.inventory_account_id and o.debit > 0) then 'purchases'
        when exists (select 1 from public.journal_lines o join public.accounts a on a.id = o.account_id
                     where o.entry_id = m.entry_id and a.type = 'expense' and o.debit > 0 and o.account_id <> v_box.account_id) then 'expenses'
        when exists (select 1 from public.journal_lines o join public.cashboxes cb on cb.account_id = o.account_id
                     where o.entry_id = m.entry_id and o.account_id <> v_box.account_id) then 'transfers'
        else 'other'
      end as grp
    from mine m
  ), agg as (
    select grp, sum(debit)::bigint as cash_in, sum(credit)::bigint as cash_out, count(*) as n from classified group by grp
  )
  select coalesce(jsonb_object_agg(grp, jsonb_build_object('in', cash_in::text, 'out', cash_out::text, 'count', n)), '{}'::jsonb),
         coalesce(sum(cash_in), 0), coalesce(sum(cash_out), 0)
    into v_groups, v_in, v_out from agg;

  -- Reconcile: whatever the time window missed goes to "other".
  if v_balance - v_opening <> v_in - v_out then
    v_groups := jsonb_set(v_groups, '{other}', jsonb_build_object(
      'in',  (coalesce((v_groups->'other'->>'in')::bigint, 0)  + greatest(v_balance - v_opening - (v_in - v_out), 0))::text,
      'out', (coalesce((v_groups->'other'->>'out')::bigint, 0) + greatest((v_in - v_out) - (v_balance - v_opening), 0))::text,
      'count', coalesce((v_groups->'other'->>'count')::int, 0)));
  end if;

  select count(*) into v_sales_count from public.invoices
  where org_id = p_org and kind = 'sales' and status = 'posted' and currency = v_box.currency
    and (v_box.branch_id is null or branch_id = v_box.branch_id)
    and (v_since is null or created_at >= v_since)
    and (v_last.id is null or settlement_journal_entry_id is null or exists (
          select 1 from public.journal_lines jl where jl.entry_id = invoices.settlement_journal_entry_id and jl.id > v_mark));

  return jsonb_build_object(
    'cashbox_id', v_box.id, 'cashbox_name', v_box.name, 'currency', v_box.currency,
    'since', v_since, 'opening_minor', v_opening::text, 'expected_minor', v_balance::text,
    'groups', v_groups, 'sales_count', v_sales_count,
    'last_count', case when v_last.id is null then null else jsonb_build_object(
      'at', v_last.created_at, 'counted_minor', v_last.counted_minor::text, 'difference_minor', v_last.difference_minor::text) end);
end $$;
revoke all on function public.get_cash_shift(uuid, uuid) from public, anon;
grant execute on function public.get_cash_shift(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------- close the till
create function public.record_cash_count(
  p_org uuid, p_cashbox uuid, p_counted_minor text, p_key text, p_note text default null
) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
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
  v_result jsonb;
begin
  if v_uid is null or not public.has_role(p_org, array['owner','admin','accountant','cashier']::public.member_role[]) then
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
  v_hash := extensions.digest(convert_to(jsonb_build_object('op', 'cash_count', 'cashbox', p_cashbox, 'counted', v_counted, 'note', v_note)::text, 'UTF8'), 'sha256');

  perform pg_advisory_xact_lock(hashtextextended(p_org::text || ':' || p_key, 52));
  select * into v_old from public.operation_requests where org_id = p_org and idempotency_key = p_key;
  if found then
    if v_old.operation <> 'cash_count' or v_old.request_hash <> v_hash then
      raise exception 'idempotency key already used with different data' using errcode = '23505';
    end if;
    return v_old.result || jsonb_build_object('replayed', true);
  end if;

  -- The cash box row lock serializes counts of the same drawer.
  select * into v_box from public.cashboxes where id = p_cashbox and org_id = p_org for update;
  if not found then raise exception 'cashbox must belong to this organization' using errcode = '22023'; end if;
  select * into v_last from public.cash_counts where cashbox_id = p_cashbox order by created_at desc, id desc limit 1;
  if found then v_opening := v_last.counted_minor; end if;
  select coalesce(sum(debit - credit), 0)::bigint into v_expected
  from public.journal_lines where org_id = p_org and account_id = v_box.account_id and currency = v_box.currency;
  v_diff := v_counted - v_expected;

  if v_diff <> 0 then
    select cash_over_short_account_id into v_acc from public.org_settings where org_id = p_org;
    if v_acc is null then
      v_acc := public.ensure_system_account(p_org, '6100', 'فروقات الصندوق (عجز وزيادة)', 'expense');
      insert into public.org_settings(org_id, cash_over_short_account_id) values (p_org, v_acc)
      on conflict (org_id) do update set cash_over_short_account_id = coalesce(public.org_settings.cash_over_short_account_id, excluded.cash_over_short_account_id);
      select cash_over_short_account_id into v_acc from public.org_settings where org_id = p_org;
    end if;
    v_entry := public.post_journal_entry(
      p_org, v_box.branch_id, (now() at time zone 'utc')::date,
      case when v_diff < 0 then 'عجز صندوق ' else 'زيادة صندوق ' end || v_box.name,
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
            jsonb_build_object('cashbox', p_cashbox, 'expected', v_expected, 'counted', v_counted, 'difference', v_diff));

  v_result := jsonb_build_object('count_id', v_id, 'expected_minor', v_expected::text, 'counted_minor', v_counted::text,
                                 'difference_minor', v_diff::text, 'journal_entry_id', v_entry);
  insert into public.operation_requests(org_id, idempotency_key, operation, request_hash, result, created_by)
    values (p_org, p_key, 'cash_count', v_hash, v_result, v_uid);
  return v_result || jsonb_build_object('replayed', false);
end $$;
revoke all on function public.record_cash_count(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.record_cash_count(uuid, uuid, text, text, text) to authenticated;
