-- 0054: dated exchange rates with their source, shared by every device of the organization.
-- A rate means: 1 unit of base_currency = rate units of quote_currency (e.g. 1 USD = 13000 SYP).
-- History is append-only (no update/delete through the API); the newest rate on or before a
-- date is the one in force. Stored amounts are NOT converted by this table: it is the rate
-- reference for display, input conversion and (later) revaluation.

create table public.exchange_rates (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  base_currency text not null references public.currencies(code),
  quote_currency text not null references public.currencies(code),
  rate numeric(30,10) not null check (rate > 0),
  rate_date date not null,
  source text not null default 'manual' check (length(btrim(source)) between 1 and 60),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  check (base_currency <> quote_currency)
);
create index exchange_rates_lookup_idx
  on public.exchange_rates(org_id, base_currency, quote_currency, rate_date desc, created_at desc);
create index exchange_rates_base_idx on public.exchange_rates(base_currency);
create index exchange_rates_quote_idx on public.exchange_rates(quote_currency);
alter table public.exchange_rates enable row level security;
revoke all on public.exchange_rates from public, anon, authenticated;
grant select on public.exchange_rates to authenticated;
create policy exchange_rates_read on public.exchange_rates for select to authenticated
  using (public.has_role(org_id, array['owner','admin','accountant','cashier','viewer']::public.member_role[]));

create function public.set_exchange_rate(
  p_org uuid, p_base text, p_quote text, p_rate text, p_date date default null, p_source text default 'manual'
) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_id uuid;
  v_base text := upper(btrim(coalesce(p_base, '')));
  v_quote text := upper(btrim(coalesce(p_quote, '')));
  v_rate numeric;
begin
  if not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_rate is null or p_rate !~ '^[0-9]{1,18}(\.[0-9]{1,10})?$' then
    raise exception 'invalid exchange rate' using errcode = '22023';
  end if;
  v_rate := p_rate::numeric;
  if v_rate <= 0 then raise exception 'invalid exchange rate' using errcode = '22023'; end if;
  if v_base = v_quote or not exists (select 1 from public.currencies where code = v_base)
     or not exists (select 1 from public.currencies where code = v_quote) then
    raise exception 'unknown currency pair' using errcode = '22023';
  end if;
  insert into public.exchange_rates(org_id, base_currency, quote_currency, rate, rate_date, source, created_by)
    values (p_org, v_base, v_quote, v_rate, coalesce(p_date, (now() at time zone 'utc')::date),
            coalesce(nullif(btrim(p_source), ''), 'manual'), auth.uid())
    returning id into v_id;
  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
    values (p_org, auth.uid(), 'set', 'exchange_rate', v_id,
            jsonb_build_object('base', v_base, 'quote', v_quote, 'rate', v_rate::text, 'date', coalesce(p_date, (now() at time zone 'utc')::date)));
  return v_id;
end $$;
revoke all on function public.set_exchange_rate(uuid, text, text, text, date, text) from public, anon;
grant execute on function public.set_exchange_rate(uuid, text, text, text, date, text) to authenticated;

-- Latest rate in force on p_date for every quote currency of one base (default USD).
create function public.get_exchange_rates(p_org uuid, p_base text default 'USD', p_date date default null)
returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare v jsonb;
begin
  if not public.has_role(p_org, array['owner','admin','accountant','cashier','viewer']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'quote', quote_currency, 'rate', trim_scale(rate)::text, 'rate_date', rate_date, 'source', source, 'set_at', created_at)
           order by quote_currency), '[]'::jsonb)
    into v
  from (
    select distinct on (quote_currency) quote_currency, rate, rate_date, source, created_at
    from public.exchange_rates
    where org_id = p_org and base_currency = upper(coalesce(p_base, 'USD'))
      and rate_date <= coalesce(p_date, (now() at time zone 'utc')::date)
    order by quote_currency, rate_date desc, created_at desc
  ) latest;
  return v;
end $$;
revoke all on function public.get_exchange_rates(uuid, text, date) from public, anon;
grant execute on function public.get_exchange_rates(uuid, text, date) to authenticated;
