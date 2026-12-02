-- 0052: atomic shop trades, server-side idempotency and invoice numbering; dashboard totals on the server.
--
-- Problems fixed:
--   * A sale/purchase was three client calls (insert draft, insert lines, post). A dropped
--     connection after the server committed made the client retry with a NEW draft and a NEW
--     key, so the same sale could be recorded twice. Failed lines/posting left orphan drafts.
--   * Invoice numbers came from Date.now() on the device.
-- Now one SECURITY DEFINER function does draft + lines + posting in a single transaction,
-- keyed by a client idempotency key that is stored with a fingerprint of the request and the
-- result. A retry with the same key and data returns the first result; the same key with
-- different data is rejected. Numbers come from a per-organization counter (S2026-000001).
-- Existing invoices and their numbers are untouched.

-- ---------------------------------------------------------------- invoice numbering
create table public.invoice_number_counters (
  org_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('sales','purchase')),
  year int not null check (year between 2000 and 9999),
  last_value bigint not null default 0 check (last_value >= 0),
  primary key (org_id, kind, year)
);
alter table public.invoice_number_counters enable row level security;
revoke all on public.invoice_number_counters from public, anon, authenticated;

-- Internal: the row lock taken by the upsert serializes concurrent callers of the same
-- organization/kind/year; a rolled-back transaction also rolls back its increment, so
-- numbers stay gap-free for committed invoices.
create function public.next_invoice_number(p_org uuid, p_kind text, p_date date)
returns text
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_year int := extract(year from p_date)::int;
  v_n bigint;
  v_number text;
begin
  if p_kind not in ('sales','purchase') then
    raise exception 'invalid invoice kind' using errcode = '22023';
  end if;
  insert into public.invoice_number_counters(org_id, kind, year, last_value)
    values (p_org, p_kind, v_year, 1)
  on conflict (org_id, kind, year)
    do update set last_value = public.invoice_number_counters.last_value + 1
  returning last_value into v_n;
  loop
    v_number := (case when p_kind = 'sales' then 'S' else 'P' end) || v_year::text || '-'
                || case when v_n < 1000000 then lpad(v_n::text, 6, '0') else v_n::text end;
    exit when not exists (
      select 1 from public.invoices where org_id = p_org and kind = p_kind and number = v_number
    );
    update public.invoice_number_counters set last_value = last_value + 1
      where org_id = p_org and kind = p_kind and year = v_year
      returning last_value into v_n;
  end loop;
  return v_number;
end $$;
revoke all on function public.next_invoice_number(uuid, text, date) from public, anon, authenticated;

-- Public: numbers for drafts created by the advanced, OCR and voice screens. A number reserved
-- for a draft that is later abandoned leaves a documented gap; posted trades never do.
create function public.reserve_invoice_number(p_org uuid, p_kind text, p_date date default null)
returns text
language plpgsql security definer set search_path = public, extensions as $$
begin
  if not public.has_role(p_org,
       case when p_kind = 'sales'
         then array['owner','admin','accountant','cashier']::public.member_role[]
         else array['owner','admin','accountant']::public.member_role[] end) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return public.next_invoice_number(p_org, p_kind, coalesce(p_date, (now() at time zone 'utc')::date));
end $$;
revoke all on function public.reserve_invoice_number(uuid, text, date) from public, anon;
grant execute on function public.reserve_invoice_number(uuid, text, date) to authenticated;

-- ---------------------------------------------------------------- operation requests
create table public.operation_requests (
  org_id uuid not null references public.organizations(id) on delete cascade,
  idempotency_key text not null check (length(btrim(idempotency_key)) between 8 and 150),
  operation text not null,
  request_hash bytea not null,
  result jsonb not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  primary key (org_id, idempotency_key)
);
alter table public.operation_requests enable row level security;
revoke all on public.operation_requests from public, anon, authenticated;
grant select on public.operation_requests to authenticated;
create policy operation_requests_read on public.operation_requests for select to authenticated
  using (public.has_role(org_id, array['owner','admin','accountant','cashier','viewer']::public.member_role[]));

-- Lets a client that lost the response ask whether its request already succeeded.
create function public.get_operation_result(p_org uuid, p_key text)
returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare v jsonb;
begin
  if not public.has_role(p_org, array['owner','admin','accountant','cashier','viewer']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select result into v from public.operation_requests where org_id = p_org and idempotency_key = p_key;
  return v;
end $$;
revoke all on function public.get_operation_result(uuid, text) from public, anon;
grant execute on function public.get_operation_result(uuid, text) to authenticated;

-- ---------------------------------------------------------------- atomic shop trade
-- p_lines: [{"product_id": uuid, "qty_milli": "1000", "unit_minor": "1750"}, ...]
create function public.record_shop_trade(
  p_org uuid,
  p_branch uuid,
  p_kind text,
  p_contact uuid,
  p_currency text,
  p_lines jsonb,
  p_paid_minor text,
  p_cashbox uuid,
  p_key text,
  p_issue_date date default null
) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := auth.uid();
  v_date date := coalesce(p_issue_date, (now() at time zone 'utc')::date);
  v_currency text := upper(btrim(coalesce(p_currency, '')));
  v_paid bigint;
  v_hash bytea;
  v_old public.operation_requests%rowtype;
  v_inv uuid;
  v_number text;
  v_total bigint;
  v_entry uuid;
  v_result jsonb;
  v_count int;
begin
  if v_uid is null then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_kind is null or p_kind not in ('sales','purchase') then
    raise exception 'invalid trade kind' using errcode = '22023';
  end if;
  if not public.has_role(p_org,
       case when p_kind = 'sales'
         then array['owner','admin','accountant','cashier']::public.member_role[]
         else array['owner','admin','accountant']::public.member_role[] end) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_key is null or length(btrim(p_key)) not between 8 and 140 then
    raise exception 'invalid idempotency key' using errcode = '22023';
  end if;
  if p_paid_minor is null or p_paid_minor !~ '^(0|[1-9][0-9]{0,17})$' then
    raise exception 'invalid paid amount' using errcode = '22023';
  end if;
  v_paid := p_paid_minor::bigint;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array'
     or jsonb_array_length(p_lines) not between 1 and 500 then
    raise exception 'between 1 and 500 lines are required' using errcode = '22023';
  end if;
  select count(*) into v_count
  from jsonb_array_elements(p_lines) e
  where jsonb_typeof(e) <> 'object'
     or coalesce(e->>'product_id', '') !~ '^[0-9a-fA-F-]{36}$'
     or coalesce(e->>'qty_milli', '') !~ '^[1-9][0-9]{0,15}$'
     or coalesce(e->>'unit_minor', '') !~ '^(0|[1-9][0-9]{0,17})$';
  if v_count > 0 then raise exception 'invalid line' using errcode = '22023'; end if;
  -- Order-preserving fingerprint of everything that changes the money, stock or party effect.
  v_hash := extensions.digest(convert_to(jsonb_build_object(
    'op', 'shop_trade', 'kind', p_kind, 'branch', p_branch, 'contact', p_contact,
    'currency', v_currency, 'paid', v_paid, 'cashbox', case when v_paid > 0 then p_cashbox end,
    'date', v_date,
    'lines', (select jsonb_agg(jsonb_build_array(e->>'product_id', (e->>'qty_milli')::bigint, (e->>'unit_minor')::bigint) order by o)
              from jsonb_array_elements(p_lines) with ordinality as t(e, o))
  )::text, 'UTF8'), 'sha256');

  -- Serialize concurrent requests carrying the same key.
  perform pg_advisory_xact_lock(hashtextextended(p_org::text || ':' || p_key, 52));
  select * into v_old from public.operation_requests where org_id = p_org and idempotency_key = p_key;
  if found then
    if v_old.operation <> 'shop_trade' or v_old.request_hash <> v_hash then
      raise exception 'idempotency key already used with different data' using errcode = '23505';
    end if;
    return v_old.result || jsonb_build_object('replayed', true);
  end if;

  -- Scope checks run after the replay lookup, so a genuine retry of a committed trade is answered
  -- even if a cash box, product or contact changed since; new trades are fully validated.
  if not exists (select 1 from public.branches where id = p_branch and org_id = p_org) then
    raise exception 'branch does not belong to this organization' using errcode = '22023';
  end if;
  if v_paid > 0 and not exists (
    select 1 from public.cashboxes
    where id = p_cashbox and org_id = p_org and currency = v_currency
      and (branch_id is null or branch_id = p_branch)
  ) then
    raise exception 'cashbox must belong to this organization, branch and currency' using errcode = '22023';
  end if;
  if p_contact is not null and not exists (
    select 1 from public.contacts where id = p_contact and org_id = p_org
  ) then
    raise exception 'contact does not belong to this organization' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_lines) e
    where not exists (
      select 1 from public.products p where p.id = (e->>'product_id')::uuid and p.org_id = p_org
    )
  ) then
    raise exception 'product does not belong to this organization' using errcode = '22023';
  end if;


  v_number := public.next_invoice_number(p_org, p_kind, v_date);
  insert into public.invoices(org_id, branch_id, kind, number, contact_id, currency, issue_date,
                              status, total_minor, paid_minor, created_by)
    values (p_org, p_branch, p_kind, v_number, p_contact, v_currency, v_date,
            'draft', 0, 0, v_uid)
    returning id into v_inv;
  insert into public.invoice_lines(invoice_id, org_id, product_id, qty_milli, unit_minor, discount_bp, tax_bp)
    select v_inv, p_org, (e->>'product_id')::uuid, (e->>'qty_milli')::bigint, (e->>'unit_minor')::bigint, 0, 0
    from jsonb_array_elements(p_lines) with ordinality as t(e, o)
    order by o;

  if p_kind = 'sales' then
    v_entry := public.post_sales_invoice_pro(v_inv, v_paid::text, p_contact, null, p_key || ':post',
                                             case when v_paid > 0 then p_cashbox end);
  else
    v_entry := public.post_purchase_invoice(v_inv, p_key || ':post', v_paid::text, p_contact, null,
                                            case when v_paid > 0 then p_cashbox end);
  end if;

  select total_minor into v_total from public.invoices where id = v_inv;
  v_result := jsonb_build_object('invoice_id', v_inv, 'number', v_number, 'kind', p_kind,
                                 'total_minor', v_total::text, 'paid_minor', v_paid::text,
                                 'journal_entry_id', v_entry);
  insert into public.operation_requests(org_id, idempotency_key, operation, request_hash, result, created_by)
    values (p_org, p_key, 'shop_trade', v_hash, v_result, v_uid);
  return v_result || jsonb_build_object('replayed', false);
end $$;
revoke all on function public.record_shop_trade(uuid, uuid, text, uuid, text, jsonb, text, uuid, text, date) from public, anon;
grant execute on function public.record_shop_trade(uuid, uuid, text, uuid, text, jsonb, text, uuid, text, date) to authenticated;

-- ---------------------------------------------------------------- dashboard aggregates
-- Exact per-day or per-month posted sales/purchase totals for one currency, plus the totals of
-- the current and previous ranges, so the dashboard never loads thousands of invoices.
create function public.get_dashboard_series(
  p_org uuid, p_currency text, p_from date, p_to date, p_prev_from date, p_prev_to date, p_monthly boolean default false
) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare v jsonb;
begin
  if not public.has_role(p_org, array['owner','admin','accountant','cashier','viewer']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_prev_from is null or p_prev_to is null
     or p_from > p_to or p_prev_from > p_prev_to or p_to - p_from > 800 then
    raise exception 'invalid date range' using errcode = '22023';
  end if;
  with inv as (
    select issue_date, kind, total_minor::numeric as total
    from public.invoices
    where org_id = p_org and status = 'posted' and currency = upper(p_currency)
      and kind in ('sales','purchase')
      and ((issue_date between p_from and p_to) or (issue_date between p_prev_from and p_prev_to))
  ), cur as (
    select case when p_monthly then to_char(issue_date, 'YYYY-MM') else to_char(issue_date, 'YYYY-MM-DD') end as k,
           sum(total) filter (where kind = 'sales') as s,
           sum(total) filter (where kind = 'purchase') as p
    from inv where issue_date between p_from and p_to
    group by 1
  )
  select jsonb_build_object(
    'buckets', coalesce((select jsonb_agg(jsonb_build_object('k', k, 'sales', coalesce(s, 0)::text, 'purchases', coalesce(p, 0)::text) order by k) from cur), '[]'::jsonb),
    'sales', coalesce((select sum(total) from inv where kind = 'sales' and issue_date between p_from and p_to), 0)::text,
    'purchases', coalesce((select sum(total) from inv where kind = 'purchase' and issue_date between p_from and p_to), 0)::text,
    'sales_count', (select count(*) from inv where kind = 'sales' and issue_date between p_from and p_to),
    'sales_prev', coalesce((select sum(total) from inv where kind = 'sales' and issue_date between p_prev_from and p_prev_to), 0)::text,
    'purchases_prev', coalesce((select sum(total) from inv where kind = 'purchase' and issue_date between p_prev_from and p_prev_to), 0)::text
  ) into v;
  return v;
end $$;
revoke all on function public.get_dashboard_series(uuid, text, date, date, date, date, boolean) from public, anon;
grant execute on function public.get_dashboard_series(uuid, text, date, date, date, date, boolean) to authenticated;

create index if not exists invoices_org_status_currency_date_idx
  on public.invoices(org_id, status, currency, issue_date);
