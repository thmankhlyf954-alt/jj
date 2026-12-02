-- 0062: production error log.
--
-- The app reports its own unexpected errors (a crashed screen, an unhandled rejection) here, so a
-- problem on a customer's phone is seen without asking them for a screenshot. Only signed-in users
-- can write, only through log_client_error (lengths capped, 30 reports per user per hour), and only
-- the platform owner can read. No money or customer data is stored: the message, a short stack, the
-- page path (no query string) and the app build.

create table public.client_errors (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id uuid not null,
  org_id uuid,
  message text not null check (length(message) between 1 and 500),
  stack text check (stack is null or length(stack) <= 2000),
  path text check (path is null or length(path) <= 200),
  app_build text check (app_build is null or length(app_build) <= 20)
);
create index client_errors_user_at_idx on public.client_errors(user_id, at desc);
create index client_errors_at_idx on public.client_errors(at desc);

alter table public.client_errors enable row level security;
revoke all on public.client_errors from public, anon, authenticated;
grant select on public.client_errors to authenticated;
create policy client_errors_owner_read on public.client_errors
  for select to authenticated using (public.is_platform_owner());

create function public.log_client_error(p_message text, p_stack text, p_path text, p_build text, p_org uuid default null)
returns boolean language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
begin
  if v_uid is null then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_message is null or length(btrim(p_message)) = 0 then return false; end if;
  -- At most 30 reports per user per hour: a crash loop cannot fill the table. The lock makes
  -- parallel calls of one user count one after the other, so the limit holds under concurrency.
  perform pg_advisory_xact_lock(hashtextextended(v_uid::text || ':client_errors', 62));
  if (select count(*) from public.client_errors where user_id = v_uid and at > now() - interval '1 hour') >= 30 then
    return false;
  end if;
  -- The organization is kept only when the user belongs to it.
  if p_org is not null and exists (select 1 from public.memberships where org_id = p_org and user_id = v_uid) then
    v_org := p_org;
  end if;
  insert into public.client_errors(user_id, org_id, message, stack, path, app_build)
  values (v_uid, v_org, left(btrim(p_message), 500), left(p_stack, 2000), left(split_part(p_path, '?', 1), 200), left(p_build, 20));
  return true;
end $$;
revoke all on function public.log_client_error(text, text, text, text, uuid) from public, anon;
grant execute on function public.log_client_error(text, text, text, text, uuid) to authenticated;
