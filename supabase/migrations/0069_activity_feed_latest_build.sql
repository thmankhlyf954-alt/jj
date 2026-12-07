-- 0069: «سجل العمليات» for the notifications sheet, and the latest app build kept in our own
-- database (the in-app update check no longer depends on GitHub's rate-limited API).
--
-- get_activity_feed(org, before, limit): newest first, one row per operation the shop owner
-- recognises: sale, purchase, sales return, customer/supplier payment, expense, stock change.
-- owner/admin/accountant see everyone's operations; cashier and viewer see only their own.

alter table public.platform_settings add column latest_build int check (latest_build is null or latest_build > 0);

create or replace function public.get_latest_build() returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select latest_build from public.platform_settings where id
$$;
revoke all on function public.get_latest_build() from public, anon;
grant execute on function public.get_latest_build() to authenticated;

create or replace function public.get_activity_feed(p_org uuid, p_before timestamptz default null, p_limit int default 40)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_all boolean;
  v_me uuid := auth.uid();
  v_before timestamptz := coalesce(p_before, 'infinity'::timestamptz);
  v_limit int := least(greatest(coalesce(p_limit, 40), 1), 100);
begin
  if not public.has_role(p_org, array['owner','admin','accountant','cashier','viewer']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  v_all := public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]);
  return coalesce((
    select jsonb_agg(to_jsonb(f) order by f.at desc)
    from (
      select * from (
        -- Sales and purchases
        select case when i.kind = 'purchase' then 'purchase' else 'sale' end as kind, i.number as ref,
               i.party_name as party, i.total_minor::text as amount_minor, i.paid_minor::text as paid_minor,
               i.currency, i.created_at as at, i.created_by as by
        from public.invoices i
        where i.org_id = p_org and i.status = 'posted' and i.created_at < v_before and (v_all or i.created_by = v_me)
        union all
        -- Sales returns
        select 'return', r.number, null, r.total_minor::text, r.refund_minor::text, r.currency, r.created_at, r.created_by
        from public.sales_returns r
        where r.org_id = p_org and r.created_at < v_before and (v_all or r.created_by = v_me)
        union all
        -- Payments received from customers or paid to suppliers (not the cash part of an invoice)
        select case when t.account_side = 'payable' then 'paid' else 'received' end, null, c.name,
               t.amount_minor::text, null, t.currency, t.created_at, t.created_by
        from public.contact_transactions t join public.contacts c on c.id = t.contact_id
        where t.org_id = p_org and t.source_type = 'payment' and t.created_at < v_before and (v_all or t.created_by = v_me)
        union all
        -- Expenses and stock changes recorded as journal entries of their own
        select case when e.memo like 'Inventory adjustment%' or e.memo like 'Opening stock%' or e.memo like 'إدخال مخزون%' then 'stock' else 'expense' end,
               null, nullif(btrim(regexp_replace(e.memo, '^(Inventory adjustment:|Opening stock)\s*', '')), ''),
               (select sum(l.debit)::text from public.journal_lines l where l.entry_id = e.id), null,
               (select max(l.currency) from public.journal_lines l where l.entry_id = e.id), e.created_at, e.created_by
        from public.journal_entries e
        where e.org_id = p_org and e.created_at < v_before and e.reverses_entry_id is null
          and (v_all or e.created_by = v_me)
          and e.memo not like 'Sales invoice%' and e.memo not like 'Cash sale%' and e.memo not like 'Purchase invoice%'
          and e.memo not like 'Cash purchase%' and e.memo not like 'Sales return%' and e.memo not like 'Customer receipt%'
          and e.memo not like 'Supplier payment%' and e.memo not like 'Opening balance%'
          and (e.memo like 'Inventory adjustment%' or e.memo like 'Opening stock%' or e.memo like 'إدخال مخزون%'
               or exists (select 1 from public.journal_lines l join public.accounts a on a.id = l.account_id
                          where l.entry_id = e.id and l.debit > 0 and a.type = 'expense'))
      ) u
      order by u.at desc
      limit v_limit
    ) f), '[]'::jsonb);
end $$;
revoke all on function public.get_activity_feed(uuid, timestamptz, int) from public, anon;
grant execute on function public.get_activity_feed(uuid, timestamptz, int) to authenticated;
