-- 0098: the platform owner's phone hears about every new shop, and test shops are kept out of his figures.
--
-- * platform_shop_marks: one row per shop that is a test or was already announced. No table access:
--   everything goes through these functions, and a shop never learns it is marked.
-- * Every shop that exists today is a test (the owner said so): marked, never announced, nothing else
--   about it changes. A real shop has no row until it is announced.
begin;
set local lock_timeout = '10s';

create table public.platform_shop_marks (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  is_test boolean not null default false,
  announced_at timestamptz
);
alter table public.platform_shop_marks enable row level security;
revoke all on public.platform_shop_marks from public, anon, authenticated;

insert into public.platform_shop_marks(org_id, is_test, announced_at)
  select id, true, now() from public.organizations where created_at < timestamptz '2026-12-23 08:22:00+00';

create function public.owner_test_shops() returns uuid[]
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_platform_owner() then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select array_agg(org_id) from public.platform_shop_marks where is_test), '{}');
end $$;

create function public.owner_mark_test(p_org uuid, p_test boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_platform_owner() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_test is null then raise exception 'say whether it is a test' using errcode = '22023'; end if;
  if not exists (select 1 from public.organizations where id = p_org) then raise exception 'unknown shop' using errcode = 'P0002'; end if;
  -- The owner is looking at it, so it is no news any more.
  insert into public.platform_shop_marks(org_id, is_test, announced_at) values (p_org, p_test, now())
    on conflict (org_id) do update set is_test = excluded.is_test, announced_at = coalesce(platform_shop_marks.announced_at, now());
end $$;

-- The same figures as 0064 without the test shops.
create or replace function public.owner_sales_summary() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_platform_owner() then raise exception 'forbidden' using errcode = '42501'; end if;
  return (
    with pay as (
      select p.price_minor, p.currency, p.created_at from public.subscription_payments p
      where not exists (select 1 from public.platform_shop_marks t where t.org_id = p.org_id and t.is_test)
    ), sub as (
      select s.plan_code, s.period_end from public.subscriptions s
      where not exists (select 1 from public.platform_shop_marks t where t.org_id = s.org_id and t.is_test)
    )
    select jsonb_build_object(
      'currency', 'USD',
      'month_minor', (select coalesce(sum(price_minor), 0)::text from pay where currency = 'USD' and created_at >= date_trunc('month', now())),
      'year_minor', (select coalesce(sum(price_minor), 0)::text from pay where currency = 'USD' and created_at >= date_trunc('year', now())),
      'total_minor', (select coalesce(sum(price_minor), 0)::text from pay where currency = 'USD'),
      'payments', (select count(*) from pay),
      'active', (select count(*) from sub where plan_code <> 'free' and (period_end is null or period_end > now())),
      'trial', (select count(*) from sub where plan_code = 'free' and period_end > now()),
      'expired', (select count(*) from sub where period_end <= now()),
      'expiring_7d', (select count(*) from sub where period_end > now() and period_end <= now() + interval '7 days'),
      'codes_unused', (select count(*) from public.activation_codes where redeemed_at is null)));
end $$;

-- Called by the support-notify function right after a user made his shop. Takes every shop not
-- announced yet (one whose alert was lost goes out with the next), once. null: nothing to say.
create function public.new_shop_push_job(p_user uuid, p_org uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_ids uuid[]; v_org uuid; v_shop text; v_email text;
begin
  if not exists (select 1 from public.memberships where org_id = p_org and user_id = p_user and role = 'owner') then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended('new_shop_push', 98));
  with fresh as (
    insert into public.platform_shop_marks(org_id, announced_at)
      select o.id, now() from public.organizations o
      where not exists (select 1 from public.memberships m join public.platform_owners po on po.user_id = m.user_id
                        where m.org_id = o.id and m.role = 'owner')
    on conflict (org_id) do update set announced_at = now()
      where platform_shop_marks.announced_at is null and not platform_shop_marks.is_test
    returning org_id
  ) select array_agg(org_id) into v_ids from fresh;
  if v_ids is null then return null; end if;
  -- The caller's shop is the one named; without it (announced before), the newest of the others.
  select o.id, o.name into v_org, v_shop from public.organizations o where o.id = any(v_ids) order by (o.id = p_org) desc, o.created_at desc limit 1;
  select u.email into v_email from public.memberships m join auth.users u on u.id = m.user_id
    where m.org_id = v_org and m.role = 'owner' order by m.user_id limit 1;
  return jsonb_build_object('ids', to_jsonb(v_ids), 'org', v_org, 'count', cardinality(v_ids), 'shop', v_shop, 'email', v_email,
    'devices', coalesce((select jsonb_agg(jsonb_build_object('endpoint', d.endpoint, 'p256dh', d.p256dh, 'auth', d.auth))
      from public.support_alert_devices d join public.platform_owners po on po.user_id = d.user_id), '[]'::jsonb));
end $$;

-- No phone could be reached: these go out with the next alert.
create function public.new_shop_push_failed(p_orgs uuid[]) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.platform_shop_marks set announced_at = null where org_id = any(p_orgs) and not is_test
$$;

revoke all on function public.owner_test_shops(), public.owner_mark_test(uuid, boolean),
  public.new_shop_push_job(uuid, uuid), public.new_shop_push_failed(uuid[]) from public, anon, authenticated;
grant execute on function public.owner_test_shops(), public.owner_mark_test(uuid, boolean) to authenticated;
grant execute on function public.new_shop_push_job(uuid, uuid), public.new_shop_push_failed(uuid[]) to service_role;

commit;
