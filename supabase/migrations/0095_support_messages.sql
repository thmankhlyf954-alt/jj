-- 0095: «الدعم الفني»: a user writes to the platform owner from inside the app and reads the answer
-- there; the owner's phone gets an outside notification (Web Push, sent by the support-notify function).
--
-- * One conversation per user and shop. Users reach only their own; the owner reaches all.
-- * No table is readable directly: everything goes through these functions.
-- * An ended subscription does not stop a shop from asking for help.
-- * The phone that receives alerts is registered with a one-time code made in the app, so it needs no
--   sign-in of its own (one account works on one device, 0079).
begin;

create table public.support_threads (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  -- Highest message id each side has seen.
  user_read bigint not null default 0,
  owner_read bigint not null default 0,
  unique (org_id, user_id)
);
create index support_threads_user_idx on public.support_threads(user_id);
create index support_threads_last_idx on public.support_threads(last_at desc);

create table public.support_messages (
  id bigint generated always as identity primary key,
  thread_id uuid not null references public.support_threads(id) on delete cascade,
  from_support boolean not null,
  sender uuid references auth.users(id) on delete set null,
  body text not null check (length(btrim(body)) between 1 and 2000),
  app_build text check (app_build is null or length(app_build) <= 60),
  client_key uuid not null,
  created_at timestamptz not null default now(),
  pushed_at timestamptz,
  unique (thread_id, client_key)
);
create index support_messages_sender_idx on public.support_messages(sender, created_at);

-- One-time codes that let a phone's browser receive the owner's alerts (only the hash is kept).
create table public.support_alert_codes (
  code_hash bytea primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null
);
create index support_alert_codes_user_idx on public.support_alert_codes(user_id);

create table public.support_alert_devices (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  -- Browser push services only: the function sends nowhere else.
  endpoint text not null unique check (length(endpoint) <= 1000 and endpoint ~
    '^https://([a-z0-9-]+\.)*(googleapis\.com|google\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)/'),
  p256dh text not null check (p256dh ~ '^[A-Za-z0-9_-]{80,100}$'),
  auth text not null check (auth ~ '^[A-Za-z0-9_-]{16,40}$'),
  created_at timestamptz not null default now()
);
create index support_alert_devices_user_idx on public.support_alert_devices(user_id);

-- The server's own push key pair, made by the function on first use. Service role only.
create table public.support_push_keys (
  id boolean primary key default true check (id),
  public_key text not null,
  private_key text not null
);

do $$ declare t text; begin
  foreach t in array array['support_threads','support_messages','support_alert_codes','support_alert_devices','support_push_keys'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- the user's side
create function public.support_send(p_org uuid, p_body text, p_key uuid, p_build text default null) returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_thread uuid;
  v_id bigint;
begin
  if v_uid is null or not public.has_role(p_org, array['owner','admin','accountant','cashier','viewer']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_key is null or p_body is null or length(btrim(p_body)) not between 1 and 2000 then
    raise exception 'write a message of up to 2000 letters' using errcode = '22023';
  end if;
  -- Calls of one user run one after the other, so the limit holds and a repeated tap is one message.
  perform pg_advisory_xact_lock(hashtextextended(v_uid::text || ':support', 95));
  insert into public.support_threads(org_id, user_id) values (p_org, v_uid)
    on conflict (org_id, user_id) do nothing;
  select id into v_thread from public.support_threads where org_id = p_org and user_id = v_uid;
  select id into v_id from public.support_messages where thread_id = v_thread and client_key = p_key;
  if found then return v_id; end if;
  if (select count(*) from public.support_messages where sender = v_uid and not from_support and created_at > now() - interval '10 minutes') >= 20 then
    raise exception 'too many support messages' using errcode = '54000';
  end if;
  insert into public.support_messages(thread_id, from_support, sender, body, app_build, client_key)
    values (v_thread, false, v_uid, btrim(p_body), left(nullif(btrim(p_build), ''), 60), p_key) returning id into v_id;
  -- Writing does not mark an unseen answer as read (support_thread does, when it is shown).
  update public.support_threads set last_at = now() where id = v_thread;
  return v_id;
end $$;

-- ---------------------------------------------------------------- the platform owner's side
create function public.support_reply(p_thread uuid, p_body text, p_key uuid) returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id bigint;
begin
  if not public.is_platform_owner() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_key is null or p_body is null or length(btrim(p_body)) not between 1 and 2000 then
    raise exception 'write a message of up to 2000 letters' using errcode = '22023';
  end if;
  perform 1 from public.support_threads where id = p_thread for update;
  if not found then raise exception 'support conversation not found' using errcode = 'P0002'; end if;
  select id into v_id from public.support_messages where thread_id = p_thread and client_key = p_key;
  if found then return v_id; end if;
  insert into public.support_messages(thread_id, from_support, sender, body, client_key)
    values (p_thread, true, auth.uid(), btrim(p_body), p_key) returning id into v_id;
  update public.support_threads set last_at = now() where id = p_thread;
  return v_id;
end $$;

create function public.support_inbox() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_platform_owner() then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', q.id, 'shop', q.shop, 'email', q.email, 'role', q.role, 'last_at', q.last_at,
        'text', q.body, 'from_support', q.from_support, 'unread', q.unread) order by q.last_at desc)
    from (
      select t.id, o.name as shop, u.email, m.role, t.last_at, l.body, l.from_support,
        (select count(*) from public.support_messages x where x.thread_id = t.id and not x.from_support and x.id > t.owner_read) as unread
      from public.support_threads t
      join public.organizations o on o.id = t.org_id
      join auth.users u on u.id = t.user_id
      left join public.memberships m on m.org_id = t.org_id and m.user_id = t.user_id
      cross join lateral (select left(x.body, 160) as body, x.from_support from public.support_messages x where x.thread_id = t.id order by x.id desc limit 1) l
      order by t.last_at desc limit 200
    ) q), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------- both sides
-- The newest 200 messages, oldest first, and marks them as seen by the reader.
-- p_thread null: the caller's own conversation in p_org. Otherwise the owner reads that conversation.
create function public.support_thread(p_org uuid, p_thread uuid default null) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
  v_last bigint;
  v jsonb;
begin
  if p_thread is null then
    if v_uid is null or not public.has_role(p_org, array['owner','admin','accountant','cashier','viewer']::public.member_role[]) then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    select id into v_id from public.support_threads where org_id = p_org and user_id = v_uid;
  else
    if not public.is_platform_owner() then raise exception 'forbidden' using errcode = '42501'; end if;
    select id into v_id from public.support_threads where id = p_thread;
  end if;
  if v_id is null then return '[]'::jsonb; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', q.id::text, 'from_support', q.from_support, 'body', q.body, 'at', q.created_at,
      'build', case when p_thread is not null then q.app_build end) order by q.id), '[]'::jsonb), max(q.id) into v, v_last
  from (select * from public.support_messages where thread_id = v_id order by id desc limit 200) q;
  if p_thread is null then
    update public.support_threads set user_read = v_last where id = v_id and user_read < v_last;
  else
    update public.support_threads set owner_read = v_last where id = v_id and owner_read < v_last;
  end if;
  return v;
end $$;

-- mine: answers the user has not seen. inbox: conversations waiting for the platform owner.
create function public.support_unread(p_org uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'mine', (select count(*) from public.support_threads t join public.support_messages x on x.thread_id = t.id
             where t.org_id = p_org and t.user_id = (select auth.uid()) and public.session_ok() and x.from_support and x.id > t.user_read),
    'inbox', case when public.is_platform_owner() then
      (select count(*) from public.support_threads t
       where exists (select 1 from public.support_messages x where x.thread_id = t.id and not x.from_support and x.id > t.owner_read)) else 0 end)
$$;

-- ---------------------------------------------------------------- alerts on the owner's phone
create function public.support_alert_code() returns text
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_code text := encode(extensions.gen_random_bytes(16), 'hex');
begin
  if not public.is_platform_owner() then raise exception 'forbidden' using errcode = '42501'; end if;
  delete from public.support_alert_codes where user_id = auth.uid() or expires_at < now();
  insert into public.support_alert_codes(code_hash, user_id, expires_at)
    values (extensions.digest(v_code, 'sha256'), auth.uid(), now() + interval '15 minutes');
  return v_code;
end $$;

-- How many phones/browsers get the alerts; p_off removes them all.
create function public.support_alert_state(p_off boolean default false) returns int
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if not public.is_platform_owner() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_off then delete from public.support_alert_devices where user_id = auth.uid(); end if;
  return (select count(*) from public.support_alert_devices where user_id = auth.uid());
end $$;

-- ---------------------------------------------------------------- the function's own calls (service role)
create function public.support_push_key_pair(p_public text default null, p_private text default null) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if p_public is not null and p_private is not null then
    insert into public.support_push_keys(public_key, private_key) values (p_public, p_private) on conflict (id) do nothing;
  end if;
  return (select jsonb_build_object('public', public_key, 'private', private_key) from public.support_push_keys);
end $$;

create function public.support_alert_register(p_code text, p_endpoint text, p_p256dh text, p_auth text) returns boolean
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_user uuid;
begin
  delete from public.support_alert_codes where code_hash = extensions.digest(coalesce(p_code, ''), 'sha256') and expires_at > now()
    returning user_id into v_user;
  if v_user is null or not exists (select 1 from public.platform_owners where user_id = v_user) then return false; end if;
  insert into public.support_alert_devices(user_id, endpoint, p256dh, auth) values (v_user, p_endpoint, p_p256dh, p_auth)
    on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, created_at = now();
  -- The five newest devices are kept.
  delete from public.support_alert_devices d where d.user_id = v_user
    and d.id not in (select id from public.support_alert_devices where user_id = v_user order by created_at desc, id desc limit 5);
  return true;
end $$;

-- The user's messages not announced yet, taken once, with the phones to tell. null: nothing to send.
create function public.support_push_job(p_user uuid, p_org uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_thread uuid; v_text text; v_n int; v_ids bigint[];
begin
  select id into v_thread from public.support_threads where org_id = p_org and user_id = p_user;
  if v_thread is null then return null; end if;
  with taken as (
    update public.support_messages set pushed_at = now()
    where thread_id = v_thread and not from_support and pushed_at is null
    returning id, body
  ) select count(*), (array_agg(body order by id desc))[1], array_agg(id) into v_n, v_text, v_ids from taken;
  if v_n = 0 then return null; end if;
  return jsonb_build_object('thread', v_thread, 'count', v_n, 'ids', to_jsonb(v_ids), 'text', left(v_text, 300),
    'shop', (select name from public.organizations where id = p_org),
    'devices', coalesce((select jsonb_agg(jsonb_build_object('endpoint', d.endpoint, 'p256dh', d.p256dh, 'auth', d.auth))
      from public.support_alert_devices d join public.platform_owners po on po.user_id = d.user_id), '[]'::jsonb));
end $$;

-- No phone could be reached: the messages go out with the next alert instead of being lost.
create function public.support_push_failed(p_ids bigint[]) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.support_messages set pushed_at = null where id = any(p_ids) and not from_support
$$;

-- A phone that no longer accepts alerts (the browser was removed or the permission withdrawn).
create function public.support_alert_drop(p_endpoint text) returns void
language sql security definer set search_path = public, pg_temp as $$
  delete from public.support_alert_devices where endpoint = p_endpoint
$$;

revoke all on function public.support_send(uuid, text, uuid, text), public.support_reply(uuid, text, uuid), public.support_inbox(),
  public.support_thread(uuid, uuid), public.support_unread(uuid), public.support_alert_code(), public.support_alert_state(boolean),
  public.support_push_key_pair(text, text), public.support_alert_register(text, text, text, text),
  public.support_push_job(uuid, uuid), public.support_push_failed(bigint[]), public.support_alert_drop(text) from public, anon, authenticated;
grant execute on function public.support_send(uuid, text, uuid, text), public.support_reply(uuid, text, uuid), public.support_inbox(),
  public.support_thread(uuid, uuid), public.support_unread(uuid), public.support_alert_code(), public.support_alert_state(boolean) to authenticated;
grant execute on function public.support_push_key_pair(text, text), public.support_alert_register(text, text, text, text),
  public.support_push_job(uuid, uuid), public.support_push_failed(bigint[]), public.support_alert_drop(text) to service_role;

commit;
