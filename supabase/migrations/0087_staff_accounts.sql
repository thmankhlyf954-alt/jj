-- Staff accounts made by the shop owner: a sign-in name and a password, no e-mail needed.
-- The account itself is created by the staff-accounts edge function (only the service role may
-- create sign-ins); every rule about who may do it, for which shop and how many is here.
-- Only accounts created this way can have their password reset by the owner: a person who signed
-- up with their own e-mail or Google keeps full control of it.
create table public.staff_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  login text not null unique check (login ~ '^[a-z][a-z0-9._-]{2,23}$'),
  display_name text not null check (length(btrim(display_name)) between 1 and 80),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);
create index staff_accounts_org_id_idx on public.staff_accounts(org_id, created_at desc);
create index staff_accounts_created_by_idx on public.staff_accounts(created_by);
alter table public.staff_accounts enable row level security;
revoke all on public.staff_accounts from public, anon, authenticated;
grant select on public.staff_accounts to authenticated;
create policy staff_accounts_read on public.staff_accounts for select to authenticated
  using (org_id in (select public.member_org_ids(array['owner','admin']::public.member_role[])));

-- Before the sign-in is created (called with the owner's own session).
create function public.staff_account_check(p_org uuid, p_login text, p_role public.member_role)
returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_max int;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_role is null or p_role not in ('cashier', 'accountant', 'admin') then
    raise exception 'invalid staff role' using errcode = '22023';
  end if;
  if p_role = 'admin' and not public.has_role(p_org, array['owner']::public.member_role[]) then
    raise exception 'only an owner can add a manager' using errcode = '42501';
  end if;
  if p_login is null or p_login !~ '^[a-z][a-z0-9._-]{2,23}$' then
    raise exception 'invalid staff login' using errcode = '22023';
  end if;
  if exists (select 1 from public.staff_accounts where login = p_login) then
    raise exception 'staff login is taken' using errcode = '23505';
  end if;
  select p.max_members into v_max from public.subscriptions s join public.plans p on p.code = s.plan_code where s.org_id = p_org;
  if (select count(*) from public.memberships where org_id = p_org) >= coalesce(v_max, 0) then
    raise exception 'member limit of the plan reached' using errcode = '53400';
  end if;
  if (select count(*) from public.staff_accounts where org_id = p_org and created_at > now() - interval '1 day') >= 20 then
    raise exception 'too many staff accounts today' using errcode = '53400';
  end if;
  return true;
end $$;
revoke all on function public.staff_account_check(uuid, text, public.member_role) from public, anon;
grant execute on function public.staff_account_check(uuid, text, public.member_role) to authenticated;

-- After it is created: membership and record together, or neither (server only; checks again).
create function public.register_staff_account(p_org uuid, p_actor uuid, p_user uuid, p_login text, p_name text, p_role public.member_role)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_actor_role public.member_role; v_max int;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_org::text || ':staff', 87));
  select role into v_actor_role from public.memberships where org_id = p_org and user_id = p_actor;
  if v_actor_role is null or v_actor_role not in ('owner', 'admin') or p_role not in ('cashier', 'accountant', 'admin')
     or (p_role = 'admin' and v_actor_role <> 'owner') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select p.max_members into v_max from public.subscriptions s join public.plans p on p.code = s.plan_code where s.org_id = p_org;
  if (select count(*) from public.memberships where org_id = p_org) >= coalesce(v_max, 0) then
    raise exception 'member limit of the plan reached' using errcode = '53400';
  end if;
  insert into public.staff_accounts(user_id, org_id, login, display_name, created_by) values (p_user, p_org, p_login, btrim(p_name), p_actor);
  insert into public.memberships(org_id, user_id, role) values (p_org, p_user, p_role);
  insert into public.audit_logs(org_id, actor, action, entity, data)
    values (p_org, p_actor, 'create_staff_account', 'membership', jsonb_build_object('user', p_user, 'login', p_login, 'role', p_role));
end $$;
revoke all on function public.register_staff_account(uuid, uuid, uuid, text, text, public.member_role) from public, anon, authenticated;
grant execute on function public.register_staff_account(uuid, uuid, uuid, text, text, public.member_role) to service_role;

-- May the caller set a new password for this person? Only for an account this shop created, still
-- working in it; a manager never for another manager.
create function public.staff_reset_check(p_org uuid, p_user uuid)
returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.staff_accounts a join public.memberships m on m.org_id = a.org_id and m.user_id = a.user_id
    where a.org_id = p_org and a.user_id = p_user and m.role <> 'owner'
      and (m.role <> 'admin' or public.has_role(p_org, array['owner']::public.member_role[]))
      -- Someone who also works in another shop is not this owner's to reset.
      and not exists (select 1 from public.memberships o where o.user_id = p_user and o.org_id <> p_org)
  ) then
    raise exception 'this account was not created by the shop' using errcode = '42501';
  end if;
  return true;
end $$;
revoke all on function public.staff_reset_check(uuid, uuid) from public, anon;
grant execute on function public.staff_reset_check(uuid, uuid) to authenticated;

-- A new password signs the old phone out at once.
create function public.finish_staff_reset(p_org uuid, p_actor uuid, p_user uuid)
returns void
language plpgsql security definer set search_path = public, auth, pg_temp as $$
begin
  if not exists (select 1 from public.staff_accounts where org_id = p_org and user_id = p_user) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  delete from auth.sessions where user_id = p_user;
  -- The old phone's access token lives up to an hour more. The account is held by a device that does
  -- not exist (never "no device", which lets any token in) until the new sign-in claims it.
  insert into public.device_sessions(user_id, session_id, device_label, claimed_at)
    values (p_user, 'reset:' || gen_random_uuid()::text, null, now())
    on conflict (user_id) do update set session_id = excluded.session_id, device_label = null, claimed_at = now();
  insert into public.audit_logs(org_id, actor, action, entity, data)
    values (p_org, p_actor, 'reset_staff_password', 'membership', jsonb_build_object('user', p_user));
end $$;
revoke all on function public.finish_staff_reset(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.finish_staff_reset(uuid, uuid, uuid) to service_role;

-- After a reset only a sign-in that still exists may claim the account: the old phone's token does not.
create or replace function public.claim_session(p_label text)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, auth, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_sid text := public.jwt_session_id();
  v_old public.device_sessions%rowtype;
begin
  if v_user is null then raise exception 'not authenticated' using errcode = '42501'; end if;
  if v_sid is null then raise exception 'no session in the access token' using errcode = '22023'; end if;
  select * into v_old from public.device_sessions where user_id = v_user for update;
  if v_old.session_id like 'reset:%' and not exists (select 1 from auth.sessions x where x.id::text = v_sid and x.user_id = v_user) then
    raise exception 'signed in on another device: sign in again here' using errcode = '42501';
  end if;
  if v_old.user_id is not null and v_old.session_id <> v_sid
     and public.session_started(v_sid) is not null and public.session_started(v_old.session_id) is not null
     and public.session_started(v_sid) < public.session_started(v_old.session_id) then
    raise exception 'signed in on another device: sign in again here' using errcode = '42501';
  end if;
  insert into public.device_sessions(user_id, session_id, device_label, claimed_at)
  values (v_user, v_sid, left(nullif(btrim(coalesce(p_label, '')), ''), 120), now())
  on conflict (user_id) do update set session_id = excluded.session_id, device_label = excluded.device_label, claimed_at = now();
  return jsonb_build_object(
    'replaced', v_old.user_id is not null and v_old.session_id <> v_sid,
    'previous_label', case when v_old.user_id is not null and v_old.session_id <> v_sid then v_old.device_label end);
end $$;
