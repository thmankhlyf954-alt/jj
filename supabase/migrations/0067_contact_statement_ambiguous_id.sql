-- 0067: get_contact_statement failed with «column reference "id" is ambiguous» (the OUT column id
-- shadowed contacts.id), so every statement showed «تعذر تحميل الدفعات اللاحقة». Same body, qualified.
create or replace function public.get_contact_statement(p_org uuid, p_contact uuid, p_side text, p_currency text)
returns table(id uuid, kind text, amount_minor text, balance_after_minor text, currency text, note text, due_date date, created_at timestamptz, journal_entry_id uuid)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.has_role(p_org, array['owner','admin','accountant','cashier','viewer']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not exists (select 1 from public.contacts c where c.id = p_contact and c.org_id = p_org) then
    raise exception 'contact not found' using errcode = 'P0002';
  end if;
  return query
  select t.id, t.kind, t.amount_minor::text,
    sum(t.direction::bigint * t.amount_minor) over (order by t.created_at, t.id rows between unbounded preceding and current row)::text,
    t.currency, coalesce(t.source_type, '') || case when t.source_id is not null then ' #' || t.source_id::text else '' end,
    t.due_date, t.created_at, t.journal_entry_id
  from public.contact_transactions t
  where t.org_id = p_org and t.contact_id = p_contact
    and t.account_side = p_side and t.currency = p_currency
  order by t.created_at desc, t.id desc;
end $$;
revoke all on function public.get_contact_statement(uuid, uuid, text, text) from public, anon;
grant execute on function public.get_contact_statement(uuid, uuid, text, text) to authenticated;
