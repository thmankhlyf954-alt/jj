-- 0101: the day a customer promised to pay. It only reminds: no money, stock or entry depends on it.
begin;
set local lock_timeout = '10s';

create table public.debt_due_dates (
  contact_id uuid primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  due_date date not null,
  set_by uuid not null,
  set_at timestamptz not null default clock_timestamp(),
  foreign key (contact_id, org_id) references public.contacts(id, org_id) on delete cascade
);
create index debt_due_dates_org_idx on public.debt_due_dates(org_id, due_date);
create index debt_due_dates_contact_org_idx on public.debt_due_dates(contact_id, org_id);
alter table public.debt_due_dates enable row level security;
revoke all on public.debt_due_dates from public, anon, authenticated; -- only through the functions below

-- Null takes the day away. The same call twice leaves the same day.
create function public.set_debt_due(p_org uuid, p_contact uuid, p_date date) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant','cashier']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not exists (select 1 from public.contacts where id = p_contact and org_id = p_org and kind in ('customer', 'both')) then
    raise exception 'customer not found' using errcode = 'P0002';
  end if;
  if p_date is null then delete from public.debt_due_dates where contact_id = p_contact and org_id = p_org; return; end if;
  if p_date < public.shop_today() - 1 or p_date > public.shop_today() + 1100 then
    raise exception 'invalid payment day' using errcode = '22023';
  end if;
  insert into public.debt_due_dates(contact_id, org_id, due_date, set_by) values (p_contact, p_org, p_date, auth.uid())
    on conflict (contact_id) do update set due_date = excluded.due_date, set_by = excluded.set_by, set_at = clock_timestamp();
end $$;

-- A day whose debt was paid in full since it was set is over: a later debt does not inherit it.
create function public.list_debt_dues(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant','cashier','viewer']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('contact_id', d.contact_id, 'due_date', d.due_date) order by d.due_date, d.contact_id)
    from public.debt_due_dates d join public.organizations o on o.id = d.org_id
    where d.org_id = p_org and not exists (
      select 1 from (
        select t.created_at, sum(t.amount_minor::numeric * t.direction) over (order by t.created_at) as owed -- a sale and its first payment share the moment
        from public.contact_transactions t
        where t.org_id = d.org_id and t.contact_id = d.contact_id and t.account_side = 'receivable'
          and t.currency = coalesce(o.default_currency, o.base_currency)) r
      where r.created_at > d.set_at and r.owed <= 0)), '[]'::jsonb);
end $$;

revoke all on function public.set_debt_due(uuid, uuid, date), public.list_debt_dues(uuid) from public, anon;
grant execute on function public.set_debt_due(uuid, uuid, date), public.list_debt_dues(uuid) to authenticated;
commit;
