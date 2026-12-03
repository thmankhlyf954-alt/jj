-- 0064: subscription packages with prices, owner controls, and a sales log.
--
-- 1. subscription_packages: what a shop can buy (name, plan limits, months, price). Shops read the
--    active ones; only the platform owner changes them (owner_save_package).
-- 2. platform_settings: the WhatsApp number a shop taps to buy a package.
-- 3. subscription_payments: every paid extension (a package code redeemed or a manual grant by the
--    owner), with the price at that moment. Shop owners/admins read their own history.
-- 4. Codes may now be issued per package (owner_issue_package_code); redeeming one logs the payment.
-- 5. Owner tools: owner_subscriptions, owner_sales_summary, owner_grant_subscription,
--    owner_set_subscription_end, owner_set_support.
-- Additive only: no existing row is changed except the redeem function's body.

create table public.subscription_packages (
  code text primary key check (code ~ '^[a-z0-9_]{2,30}$'),
  name_ar text not null check (length(btrim(name_ar)) between 1 and 60),
  name_en text not null check (length(btrim(name_en)) between 1 and 60),
  plan_code text not null references public.plans(code),
  months int not null check (months between 1 and 36),
  price_minor bigint not null check (price_minor between 0 and 100000000),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  badge_ar text check (badge_ar is null or length(badge_ar) <= 30),
  badge_en text check (badge_en is null or length(badge_en) <= 30),
  sort int not null default 0 check (sort between 0 and 1000),
  active boolean not null default true,
  updated_at timestamptz not null default now()
);
create index subscription_packages_plan_code_idx on public.subscription_packages(plan_code);
alter table public.subscription_packages enable row level security;
create policy subscription_packages_read_active on public.subscription_packages
  for select to authenticated using (active);
revoke all on public.subscription_packages from anon;
revoke insert, update, delete, truncate on public.subscription_packages from authenticated;

insert into public.subscription_packages(code, name_ar, name_en, plan_code, months, price_minor, currency, badge_ar, badge_en, sort) values
  ('monthly',   'شهري',     'Monthly',  'shop', 1,  300,  'USD', null,       null,          1),
  ('half_year', '6 أشهر',   '6 months', 'shop', 6,  1000, 'USD', 'الأكثر طلباً', 'Most popular', 2),
  ('yearly',    'سنوي',     'Yearly',   'shop', 12, 1700, 'USD', 'الأوفر',   'Best value',  3);

create table public.platform_settings (
  id boolean primary key default true check (id),
  support_whatsapp text check (support_whatsapp is null or support_whatsapp ~ '^\+?[0-9]{6,16}$'),
  support_note text check (support_note is null or length(support_note) <= 200),
  updated_at timestamptz not null default now()
);
insert into public.platform_settings(id) values (true);
alter table public.platform_settings enable row level security; -- no policies: read through RPCs only
revoke all on public.platform_settings from anon, authenticated;

alter table public.activation_codes
  add column package_code text references public.subscription_packages(code),
  add column price_minor bigint check (price_minor is null or price_minor >= 0),
  add column currency text check (currency is null or currency ~ '^[A-Z]{3}$');
create index activation_codes_package_code_idx on public.activation_codes(package_code);

create table public.subscription_payments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  package_code text references public.subscription_packages(code),
  plan_code text not null references public.plans(code),
  months int not null check (months between 1 and 36),
  price_minor bigint not null check (price_minor >= 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  source text not null check (source in ('code', 'manual')),
  period_end timestamptz not null,
  actor uuid references auth.users(id),
  note text check (note is null or length(note) <= 200),
  created_at timestamptz not null default clock_timestamp()
);
create index subscription_payments_org_idx on public.subscription_payments(org_id, created_at desc);
create index subscription_payments_package_code_idx on public.subscription_payments(package_code);
create index subscription_payments_plan_code_idx on public.subscription_payments(plan_code);
create index subscription_payments_actor_idx on public.subscription_payments(actor);
alter table public.subscription_payments enable row level security;
create policy subscription_payments_read_own on public.subscription_payments
  for select to authenticated using (public.has_role(org_id, array['owner','admin']::public.member_role[]));
revoke all on public.subscription_payments from anon;
revoke insert, update, delete, truncate on public.subscription_payments from authenticated;

create or replace function public.subscription_packages_touch() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin new.updated_at := now(); return new; end $$;
create trigger subscription_packages_touch before update on public.subscription_packages
  for each row execute function public.subscription_packages_touch();
revoke all on function public.subscription_packages_touch() from public, anon, authenticated;

-- What a shop sees on its subscription screen.
create or replace function public.get_subscription_offer() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '42501'; end if;
  return jsonb_build_object(
    'packages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'code', p.code, 'name_ar', p.name_ar, 'name_en', p.name_en, 'plan_code', p.plan_code,
        'months', p.months, 'price_minor', p.price_minor::text, 'currency', p.currency,
        'badge_ar', p.badge_ar, 'badge_en', p.badge_en,
        'max_branches', pl.max_branches, 'max_members', pl.max_members) order by p.sort, p.months)
      from public.subscription_packages p join public.plans pl on pl.code = p.plan_code
      where p.active), '[]'::jsonb),
    'whatsapp', (select support_whatsapp from public.platform_settings where id),
    'note', (select support_note from public.platform_settings where id));
end $$;

-- Owner: every package, active or not.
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
    'note', (select support_note from public.platform_settings where id));
end $$;

create or replace function public.owner_save_package(
  p_code text, p_name_ar text, p_name_en text, p_plan text, p_months int, p_price_minor text,
  p_badge_ar text, p_badge_en text, p_sort int, p_active boolean
) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_platform_owner() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_code is null or p_code !~ '^[a-z0-9_]{2,30}$' then raise exception 'invalid package code' using errcode = '22023'; end if;
  if p_price_minor is null or p_price_minor !~ '^(0|[1-9][0-9]{0,8})$' then raise exception 'invalid price' using errcode = '22023'; end if;
  if p_months is null or p_months not between 1 and 36 then raise exception 'months must be between 1 and 36' using errcode = '22023'; end if;
  if not exists (select 1 from public.plans where code = p_plan) then raise exception 'unknown plan' using errcode = '22023'; end if;
  insert into public.subscription_packages(code, name_ar, name_en, plan_code, months, price_minor, badge_ar, badge_en, sort, active)
  values (p_code, btrim(p_name_ar), btrim(p_name_en), p_plan, p_months, p_price_minor::bigint,
          nullif(btrim(p_badge_ar), ''), nullif(btrim(p_badge_en), ''), coalesce(p_sort, 0), coalesce(p_active, true))
  on conflict (code) do update set
    name_ar = excluded.name_ar, name_en = excluded.name_en, plan_code = excluded.plan_code,
    months = excluded.months, price_minor = excluded.price_minor, badge_ar = excluded.badge_ar,
    badge_en = excluded.badge_en, sort = excluded.sort, active = excluded.active;
end $$;

create or replace function public.owner_set_support(p_whatsapp text, p_note text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_wa text := nullif(regexp_replace(coalesce(p_whatsapp, ''), '[\s\-()]', '', 'g'), '');
begin
  if not public.is_platform_owner() then raise exception 'forbidden' using errcode = '42501'; end if;
  if v_wa is not null and v_wa !~ '^\+?[0-9]{6,16}$' then raise exception 'invalid phone number' using errcode = '22023'; end if;
  update public.platform_settings set support_whatsapp = v_wa, support_note = nullif(btrim(p_note), ''), updated_at = now() where id;
end $$;

-- Owner: codes for a package (price and months fixed at issue time).
create or replace function public.owner_issue_package_code(p_package text, p_count int) returns text[]
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_pkg public.subscription_packages; v_code text; v_out text[] := '{}';
begin
  if not public.is_platform_owner() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_count is null or p_count not between 1 and 50 then raise exception 'count must be between 1 and 50' using errcode = '22023'; end if;
  select * into v_pkg from public.subscription_packages where code = p_package;
  if not found then raise exception 'unknown package' using errcode = '22023'; end if;
  for i in 1..p_count loop
    v_code := upper(encode(gen_random_bytes(8), 'hex'));
    insert into public.activation_codes(code_hash, plan_code, months, agent_id, package_code, price_minor, currency)
    values (digest(convert_to(v_code, 'UTF8'), 'sha256'), v_pkg.plan_code, v_pkg.months, auth.uid(), v_pkg.code, v_pkg.price_minor, v_pkg.currency);
    v_out := v_out || v_code;
  end loop;
  return v_out;
end $$;

-- Redeem: same rules as before (0003), and a package code is logged as a payment.
create or replace function public.redeem_activation_code(p_org uuid, p_code text) returns timestamptz
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_plan text; v_months int; v_end timestamptz; v_pkg text; v_price bigint; v_cur text;
begin
  if not public.has_role(p_org, array['owner','admin']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if (select count(*) from public.redeem_attempts
      where org_id = p_org and at > now() - interval '1 hour') >= 5 then
    raise exception 'too many failed attempts, try again later' using errcode = '54000';
  end if;
  update public.activation_codes set redeemed_org = p_org, redeemed_at = now()
    where code_hash = digest(convert_to(upper(trim(p_code)), 'UTF8'), 'sha256') and redeemed_at is null
    returning plan_code, months, package_code, price_minor, currency into v_plan, v_months, v_pkg, v_price, v_cur;
  if v_plan is null then
    insert into public.redeem_attempts(org_id, user_id) values (p_org, auth.uid());
    return null;
  end if;
  update public.subscriptions
    set plan_code = v_plan,
        period_end = greatest(coalesce(period_end, now()), now()) + make_interval(months => v_months)
    where org_id = p_org returning period_end into v_end;
  insert into public.audit_logs(org_id, actor, action, entity, data)
    values (p_org, auth.uid(), 'redeem', 'activation_code', jsonb_build_object('plan', v_plan, 'months', v_months, 'package', v_pkg));
  insert into public.subscription_payments(org_id, package_code, plan_code, months, price_minor, currency, source, period_end, actor)
    values (p_org, v_pkg, v_plan, v_months, coalesce(v_price, 0), coalesce(v_cur, 'USD'), 'code', v_end, auth.uid());
  return v_end;
end $$;

-- Owner: extend a shop by a package after taking payment directly (cash, transfer).
create or replace function public.owner_grant_subscription(p_org uuid, p_package text, p_note text) returns timestamptz
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_pkg public.subscription_packages; v_end timestamptz;
begin
  if not public.is_platform_owner() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into v_pkg from public.subscription_packages where code = p_package;
  if not found then raise exception 'unknown package' using errcode = '22023'; end if;
  update public.subscriptions
    set plan_code = v_pkg.plan_code,
        period_end = greatest(coalesce(period_end, now()), now()) + make_interval(months => v_pkg.months)
    where org_id = p_org returning period_end into v_end;
  if v_end is null then raise exception 'unknown shop' using errcode = '22023'; end if;
  insert into public.subscription_payments(org_id, package_code, plan_code, months, price_minor, currency, source, period_end, actor, note)
    values (p_org, v_pkg.code, v_pkg.plan_code, v_pkg.months, v_pkg.price_minor, v_pkg.currency, 'manual', v_end, auth.uid(), nullif(left(btrim(p_note), 200), ''));
  insert into public.audit_logs(org_id, actor, action, entity, data)
    values (p_org, auth.uid(), 'owner_grant', 'subscription', jsonb_build_object('package', v_pkg.code, 'months', v_pkg.months, 'period_end', v_end));
  return v_end;
end $$;

-- Owner: correct or stop a subscription (an end in the past stops new transactions; data stays).
create or replace function public.owner_set_subscription_end(p_org uuid, p_end timestamptz, p_note text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old timestamptz;
begin
  if not public.is_platform_owner() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_end is null then raise exception 'end date required' using errcode = '22023'; end if;
  select period_end into v_old from public.subscriptions where org_id = p_org for update;
  if not found then raise exception 'unknown shop' using errcode = '22023'; end if;
  update public.subscriptions set period_end = p_end where org_id = p_org;
  insert into public.audit_logs(org_id, actor, action, entity, data)
    values (p_org, auth.uid(), 'owner_set_end', 'subscription',
            jsonb_build_object('from', v_old, 'to', p_end, 'note', nullif(left(btrim(p_note), 200), '')));
end $$;

-- Owner: every shop with its subscription and what it has paid.
create or replace function public.owner_subscriptions() returns table (
  org_id uuid, org_name text, created_at timestamptz, plan_code text, period_end timestamptz,
  members bigint, entries bigint, last_package text, last_paid_at timestamptz, paid_minor bigint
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
           (select coalesce(sum(sp.price_minor), 0)::bigint from public.subscription_payments sp where sp.org_id = o.id and sp.currency = 'USD')
    from public.organizations o left join public.subscriptions s on s.org_id = o.id
    order by o.created_at desc
    limit 1000;
end $$;

create or replace function public.owner_sales_summary() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_platform_owner() then raise exception 'forbidden' using errcode = '42501'; end if;
  return jsonb_build_object(
    'currency', 'USD',
    'month_minor', (select coalesce(sum(price_minor), 0)::text from public.subscription_payments where currency = 'USD' and created_at >= date_trunc('month', now())),
    'year_minor', (select coalesce(sum(price_minor), 0)::text from public.subscription_payments where currency = 'USD' and created_at >= date_trunc('year', now())),
    'total_minor', (select coalesce(sum(price_minor), 0)::text from public.subscription_payments where currency = 'USD'),
    'payments', (select count(*) from public.subscription_payments),
    'active', (select count(*) from public.subscriptions where plan_code <> 'free' and (period_end is null or period_end > now())),
    'trial', (select count(*) from public.subscriptions where plan_code = 'free' and period_end > now()),
    'expired', (select count(*) from public.subscriptions where period_end <= now()),
    'expiring_7d', (select count(*) from public.subscriptions where period_end > now() and period_end <= now() + interval '7 days'),
    'codes_unused', (select count(*) from public.activation_codes where redeemed_at is null));
end $$;

revoke all on function
  public.get_subscription_offer(), public.owner_list_packages(),
  public.owner_save_package(text, text, text, text, int, text, text, text, int, boolean),
  public.owner_set_support(text, text), public.owner_issue_package_code(text, int),
  public.redeem_activation_code(uuid, text), public.owner_grant_subscription(uuid, text, text),
  public.owner_set_subscription_end(uuid, timestamptz, text), public.owner_subscriptions(), public.owner_sales_summary()
from public, anon;
grant execute on function
  public.get_subscription_offer(), public.owner_list_packages(),
  public.owner_save_package(text, text, text, text, int, text, text, text, int, boolean),
  public.owner_set_support(text, text), public.owner_issue_package_code(text, int),
  public.redeem_activation_code(uuid, text), public.owner_grant_subscription(uuid, text, text),
  public.owner_set_subscription_end(uuid, timestamptz, text), public.owner_subscriptions(), public.owner_sales_summary()
to authenticated;
