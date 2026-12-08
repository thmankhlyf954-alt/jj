-- 0076: the AI assistant records how each request ended, a failed request gives its quota back,
-- and no shop data is sent to the AI provider until the shop owner agrees.
--
-- * consume_ai_quota returns the reservation id (usage_id) and refuses with reason
--   'consent_required' while the owner has not agreed.
-- * finish_ai_usage(usage_id, ok) closes a reservation as 'ok' or 'failed'. Only the Edge Function
--   (service_role) may call it, so a user cannot mark a successful request failed to win quota back.
-- * The monthly count is reserved + ok: a failed or denied request does not use the quota.
-- * set_ai_consent(org, on): owner only. Who agreed and when is kept.
begin;

create table if not exists public.ai_consents (
  org_id uuid primary key references public.organizations(id),
  granted_by uuid not null references auth.users(id),
  granted_at timestamptz not null default now()
);

create index if not exists ai_consents_granted_by_idx on public.ai_consents(granted_by);

alter table public.ai_consents enable row level security;

drop policy if exists ai_consents_read on public.ai_consents;
create policy ai_consents_read on public.ai_consents
for select to authenticated
using (
  public.has_role(
    org_id,
    array['owner','admin','accountant','cashier','viewer']::public.member_role[]
  )
);

revoke all on public.ai_consents from public, anon, authenticated;
grant select on public.ai_consents to authenticated;

alter table public.ai_usage_logs add column if not exists finished_at timestamptz;

create or replace function public.set_ai_consent(p_org uuid, p_on boolean)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $function$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null or not public.has_role(p_org, array['owner']::public.member_role[]) then
    raise exception 'only an owner can allow the AI assistant to read shop data' using errcode = '42501';
  end if;
  if p_on is null then
    raise exception 'invalid consent value' using errcode = '22023';
  end if;
  if p_on then
    insert into public.ai_consents(org_id, granted_by) values (p_org, v_user)
    on conflict (org_id) do update set granted_by = excluded.granted_by, granted_at = now();
  else
    delete from public.ai_consents where org_id = p_org;
  end if;
  return jsonb_build_object('org_id', p_org, 'consent', p_on);
end;
$function$;

revoke all on function public.set_ai_consent(uuid, boolean) from public, anon;
grant execute on function public.set_ai_consent(uuid, boolean) to authenticated;

create or replace function public.consume_ai_quota(
  p_org uuid,
  p_mode text,
  p_model text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $function$
declare
  v_plan_code text;
  v_effective_plan text;
  v_period_end timestamptz;
  v_month_start timestamptz;
  v_month_end timestamptz;
  v_limit integer;
  v_used integer;
  v_user uuid;
  v_id bigint;
begin
  v_user := auth.uid();
  if v_user is null or not public.has_role(
    p_org,
    array['owner','admin','accountant','cashier','viewer']::public.member_role[]
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_mode is null or p_mode not in ('command','ocr','cfo')
     or p_model is null or length(btrim(p_model)) not between 1 and 160 then
    raise exception 'invalid AI mode or model' using errcode = '22023';
  end if;

  -- No shop data leaves for the AI provider before the owner agrees.
  if not exists (select 1 from public.ai_consents c where c.org_id = p_org) then
    return jsonb_build_object('allowed', false, 'reason', 'consent_required');
  end if;

  -- The subscription row serializes concurrent quota reservations for one org.
  select s.plan_code, s.period_end
  into v_plan_code, v_period_end
  from public.subscriptions s
  where s.org_id = p_org
  for update;

  if not found then
    raise exception 'organization subscription is not configured' using errcode = '23503';
  end if;

  v_effective_plan := case
    when v_period_end is not null and v_period_end <= statement_timestamp()
      then 'free'
    else v_plan_code
  end;

  select p.ai_monthly_quota
  into v_limit
  from public.plans p
  where p.code = v_effective_plan;

  if not found or v_limit is null or v_limit < 0 then
    raise exception 'AI quota plan is missing or invalid' using errcode = '22023';
  end if;

  v_month_start := date_trunc('month', timezone('UTC', statement_timestamp())) at time zone 'UTC';
  v_month_end := (date_trunc('month', timezone('UTC', statement_timestamp())) + interval '1 month') at time zone 'UTC';

  -- In flight (reserved) and answered (ok) requests count; failed and denied ones do not.
  select count(*)::integer
  into v_used
  from public.ai_usage_logs l
  where l.org_id = p_org
    and l.created_at >= v_month_start
    and l.created_at < v_month_end
    and l.status in ('reserved','ok');

  if v_used >= v_limit then
    return jsonb_build_object(
      'allowed', false,
      'reason', 'quota_exceeded',
      'plan', v_effective_plan,
      'used', v_used,
      'limit', v_limit,
      'remaining', 0,
      'month_start', v_month_start
    );
  end if;

  insert into public.ai_usage_logs(org_id,user_id,mode,model,status)
  values (p_org,v_user,p_mode,btrim(p_model),'reserved')
  returning id into v_id;

  return jsonb_build_object(
    'allowed', true,
    'usage_id', v_id,
    'plan', v_effective_plan,
    'used', v_used + 1,
    'limit', v_limit,
    'remaining', greatest(v_limit - v_used - 1, 0),
    'month_start', v_month_start
  );
end;
$function$;

revoke all on function public.consume_ai_quota(uuid,text,text) from public, anon;
grant execute on function public.consume_ai_quota(uuid,text,text) to authenticated;

-- Closes a reservation once, within a day of it. Returns false when there was nothing to close.
create or replace function public.finish_ai_usage(p_usage bigint, p_ok boolean)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_rows integer;
begin
  if p_usage is null or p_ok is null then
    raise exception 'invalid AI usage outcome' using errcode = '22023';
  end if;
  update public.ai_usage_logs
     set status = case when p_ok then 'ok' else 'failed' end,
         finished_at = now()
   where id = p_usage
     and status = 'reserved'
     and created_at > now() - interval '1 day';
  get diagnostics v_rows = row_count;
  return v_rows = 1;
end;
$function$;

revoke all on function public.finish_ai_usage(bigint, boolean) from public, anon, authenticated;
grant execute on function public.finish_ai_usage(bigint, boolean) to service_role;

comment on table public.ai_consents is
  'The owner agreed that the AI assistant may send this shop''s data (items, balances, invoices) to the AI provider.';
comment on function public.finish_ai_usage(bigint, boolean) is
  'Edge Function only: marks a reserved AI request ok or failed. Failed requests do not count toward the monthly quota.';

commit;
