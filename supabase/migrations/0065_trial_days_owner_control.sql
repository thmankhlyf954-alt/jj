-- 0065: 3-day free trial set by the platform owner, the owner's full control, and read access fixes.
--
-- 1. Production had no SELECT grant for authenticated on subscriptions (and the 0064 tables), so
--    every shop showed «free, no expiry». RLS policies already limit each row to its members:
--    subscriptions → members, subscription_payments → owner/admin, packages → active, plans → all.
-- 2. platform_settings.trial_days (default 3): trial_period() reads it, so new shops get it.
--    Trials already running keep their end date; the owner can change any shop's end.
-- 3. The platform owner is never blocked by an ended subscription, and sees shop owners' e-mails.
-- 4. owner_set_trial_days; owner_list_packages returns trial_days and the owner's e-mail.

grant select on public.subscriptions, public.subscription_payments, public.subscription_packages, public.plans to authenticated;

alter table public.platform_settings
  add column trial_days int not null default 3 check (trial_days between 1 and 90);

create or replace function public.trial_period() returns interval
language sql stable security definer set search_path = public, pg_temp as $$
  select make_interval(days => coalesce((select trial_days from public.platform_settings where id), 3))
$$;
revoke all on function public.trial_period() from public, anon;

create or replace function public.enforce_active_subscription() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_end timestamptz; v_found boolean;
begin
  if auth.uid() is null or public.is_platform_owner() then
    return new;
  end if;
  select s.period_end, true into v_end, v_found from public.subscriptions s where s.org_id = new.org_id;
  if v_found and v_end is not null and v_end < now() then
    raise exception 'subscription expired' using errcode = 'P0001',
      hint = 'Redeem an activation code to continue recording operations.';
  end if;
  return new;
end $$;
revoke all on function public.enforce_active_subscription() from public, anon, authenticated;

create or replace function public.owner_set_trial_days(p_days int) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_platform_owner() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_days is null or p_days not between 1 and 90 then raise exception 'trial days must be between 1 and 90' using errcode = '22023'; end if;
  update public.platform_settings set trial_days = p_days, updated_at = now() where id;
end $$;

create or replace function public.owner_list_packages() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_platform_owner() then raise exception 'forbidden' using errcode = '42501'; end if;
  return jsonb_build_object(
    'packages', coalesce((select jsonb_agg(jsonb_build_object(
        'code', code, 'name_ar', name_ar, 'name_en', name_en, 'plan_code', plan_code, 'months', months,
        'price_minor', price_minor::text, 'currency', currency, 'badge_ar', badge_ar, 'badge_en', badge_en,
        'sort', sort, 'active', active) order by sort, months)
      from public.subscription_packages), '[]'::jsonb),
    'plans', coalesce((select jsonb_agg(jsonb_build_object('code', code, 'name', name,
        'max_branches', max_branches, 'max_members', max_members) order by max_members)
      from public.plans), '[]'::jsonb),
    'whatsapp', (select support_whatsapp from public.platform_settings where id),
    'note', (select support_note from public.platform_settings where id),
    'trial_days', (select trial_days from public.platform_settings where id),
    'owner_emails', coalesce((select jsonb_agg(u.email order by u.email) from public.platform_owners po join auth.users u on u.id = po.user_id), '[]'::jsonb));
end $$;

drop function public.owner_subscriptions();
create function public.owner_subscriptions() returns table (
  org_id uuid, org_name text, created_at timestamptz, plan_code text, period_end timestamptz,
  members bigint, entries bigint, last_package text, last_paid_at timestamptz, paid_minor bigint, owner_email text
)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_platform_owner() then raise exception 'forbidden' using errcode = '42501'; end if;
  return query
    select o.id, o.name, o.created_at, s.plan_code, s.period_end,
           (select count(*) from public.memberships m where m.org_id = o.id),
           (select count(*) from public.journal_entries e where e.org_id = o.id),
           (select sp.package_code from public.subscription_payments sp where sp.org_id = o.id order by sp.created_at desc limit 1),
           (select max(sp.created_at) from public.subscription_payments sp where sp.org_id = o.id),
           (select coalesce(sum(sp.price_minor), 0)::bigint from public.subscription_payments sp where sp.org_id = o.id and sp.currency = 'USD'),
           (select u.email::text from public.memberships m join auth.users u on u.id = m.user_id
             where m.org_id = o.id and m.role = 'owner' order by m.user_id limit 1)
    from public.organizations o left join public.subscriptions s on s.org_id = o.id
    order by o.created_at desc
    limit 1000;
end $$;

revoke all on function public.owner_set_trial_days(int), public.owner_list_packages(), public.owner_subscriptions() from public, anon;
grant execute on function public.owner_set_trial_days(int), public.owner_list_packages(), public.owner_subscriptions() to authenticated;
