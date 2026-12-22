-- 0097: a package can last for ever («للأبد»).
--
-- 1. months may be 1-36 as before, or 1200 (a hundred years), which means «for ever». A real, far
--    date is stored instead of an empty one, so every reader keeps working: the write guard, the
--    AI quota, the codes, the payments log, and phones that have not updated the app yet.
--    The app shows any end from 2099 on as «مدى الحياة».
-- 2. owner_save_package accepts 1200, so the owner sets it in the same «edit plan» window.
-- 3. The package the owner named «دائم» was stored as 12 months; it becomes 1200. Its price stays.
-- No subscription, code or payment already issued is changed.
begin;
set local lock_timeout = '10s';

alter table public.subscription_packages
  drop constraint subscription_packages_months_check,
  add constraint subscription_packages_months_check check (months between 1 and 36 or months = 1200);
alter table public.activation_codes
  drop constraint activation_codes_months_check,
  add constraint activation_codes_months_check check (months between 1 and 36 or months = 1200);
alter table public.subscription_payments
  drop constraint subscription_payments_months_check,
  add constraint subscription_payments_months_check check (months between 1 and 36 or months = 1200);

create or replace function public.owner_save_package(
  p_code text, p_name_ar text, p_name_en text, p_plan text, p_months int, p_price_minor text,
  p_badge_ar text, p_badge_en text, p_sort int, p_active boolean
) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_platform_owner() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_code is null or p_code !~ '^[a-z0-9_]{2,30}$' then raise exception 'invalid package code' using errcode = '22023'; end if;
  if p_price_minor is null or p_price_minor !~ '^(0|[1-9][0-9]{0,8})$' then raise exception 'invalid price' using errcode = '22023'; end if;
  if p_months is null or not (p_months between 1 and 36 or p_months = 1200) then
    raise exception 'months must be between 1 and 36, or 1200 for ever' using errcode = '22023';
  end if;
  if not exists (select 1 from public.plans where code = p_plan) then raise exception 'unknown plan' using errcode = '22023'; end if;
  insert into public.subscription_packages(code, name_ar, name_en, plan_code, months, price_minor, badge_ar, badge_en, sort, active)
  values (p_code, btrim(p_name_ar), btrim(p_name_en), p_plan, p_months, p_price_minor::bigint,
          nullif(btrim(p_badge_ar), ''), nullif(btrim(p_badge_en), ''), coalesce(p_sort, 0), coalesce(p_active, true))
  on conflict (code) do update set
    name_ar = excluded.name_ar, name_en = excluded.name_en, plan_code = excluded.plan_code,
    months = excluded.months, price_minor = excluded.price_minor, badge_ar = excluded.badge_ar,
    badge_en = excluded.badge_en, sort = excluded.sort, active = excluded.active;
end $$;

update public.subscription_packages set months = 1200
where code = 'yearly' and btrim(name_ar) = 'دائم' and months = 12;

commit;
