-- 0079: one account works on one device at a time.
--
-- Signing in on a new device claims the account for that sign-in session (claim_session). From
-- then on the older session is refused by the server itself: has_role and member_org_ids (used
-- by every policy and every operation) also require that the caller's session is the account's
-- current one. The old device sees "signed in on another device" and signs out.
--
-- The session is the `session_id` claim Supabase puts in every access token; it stays the same
-- when the token is refreshed and changes on each new sign-in. A token without a session_id
-- (service jobs, tests) is not limited.
begin;
set local lock_timeout = '5s';

create table if not exists public.device_sessions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  session_id text not null check (length(session_id) between 8 and 200),
  device_label text check (device_label is null or length(device_label) <= 120),
  claimed_at timestamptz not null default now()
);

alter table public.device_sessions enable row level security;
drop policy if exists device_sessions_own on public.device_sessions;
create policy device_sessions_own on public.device_sessions
for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.device_sessions from public, anon, authenticated;
grant select on public.device_sessions to authenticated;

create or replace function public.jwt_session_id()
returns text
language sql
stable
set search_path = pg_catalog, pg_temp
as $function$
  select nullif(coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb ->> 'session_id', '')
$function$;

-- True when the caller may act: no session in the token, no claimed device yet, or the claimed one.
create or replace function public.session_ok()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $function$
  select public.jwt_session_id() is null
      or not exists (select 1 from public.device_sessions d where d.user_id = (select auth.uid()))
      or exists (select 1 from public.device_sessions d where d.user_id = (select auth.uid()) and d.session_id = public.jwt_session_id())
$function$;

revoke all on function public.jwt_session_id() from public, anon;
revoke all on function public.session_ok() from public, anon;
grant execute on function public.jwt_session_id() to authenticated, service_role;
grant execute on function public.session_ok() to authenticated, service_role;

create or replace function public.has_role(p_org uuid, p_roles public.member_role[])
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, extensions, auth, pg_temp
as $function$
  select exists (
    select 1 from public.memberships
    where org_id = p_org and user_id = (select auth.uid()) and role = any (p_roles)
  ) and public.session_ok()
$function$;

create or replace function public.member_org_ids(p_roles public.member_role[])
returns setof uuid
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $function$
  select m.org_id
  from public.memberships m
  where m.user_id = (select auth.uid())
    and m.role = any (p_roles)
    and public.session_ok()
$function$;

-- Called right after signing in: this session becomes the account's device. Returns the label
-- of the device it replaced (null when there was none or it is the same session).
create or replace function public.claim_session(p_label text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $function$
declare
  v_user uuid := auth.uid();
  v_sid text := public.jwt_session_id();
  v_old public.device_sessions%rowtype;
begin
  if v_user is null then raise exception 'not authenticated' using errcode = '42501'; end if;
  if v_sid is null then raise exception 'no session in the access token' using errcode = '22023'; end if;
  select * into v_old from public.device_sessions where user_id = v_user for update;
  insert into public.device_sessions(user_id, session_id, device_label, claimed_at)
  values (v_user, v_sid, left(nullif(btrim(coalesce(p_label, '')), ''), 120), now())
  on conflict (user_id) do update set session_id = excluded.session_id, device_label = excluded.device_label, claimed_at = now();
  return jsonb_build_object(
    'replaced', v_old.user_id is not null and v_old.session_id <> v_sid,
    'previous_label', case when v_old.user_id is not null and v_old.session_id <> v_sid then v_old.device_label end);
end;
$function$;

-- Is this session still the account's device? (the app asks on start, on return and every minute)
create or replace function public.session_status()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $function$
  select jsonb_build_object(
    'current', public.session_ok(),
    'claimed', exists (select 1 from public.device_sessions d where d.user_id = (select auth.uid())),
    'other_label', (select d.device_label from public.device_sessions d where d.user_id = (select auth.uid()) and d.session_id is distinct from public.jwt_session_id()))
  where (select auth.uid()) is not null
$function$;

revoke all on function public.claim_session(text) from public, anon;
revoke all on function public.session_status() from public, anon;
grant execute on function public.claim_session(text) to authenticated;
grant execute on function public.session_status() to authenticated;

comment on table public.device_sessions is 'The one sign-in session (device) each account may use; set by claim_session at sign-in.';

commit;
