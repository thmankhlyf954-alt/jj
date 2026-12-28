-- The history screen read every shop's ledger lines to find one shop's expenses: PostgreSQL answered the
-- "is this an expense entry" question by hashing the whole table once, so the screen got slower with every
-- shop that joined. Asked as an aggregate over the entry's own lines it is always looked up by entry.
-- Same rows, same order, same permissions: only that condition changed. No data is touched.
CREATE OR REPLACE FUNCTION public.get_activity_feed(p_org uuid, p_before timestamp with time zone DEFAULT NULL::timestamp with time zone, p_limit integer DEFAULT 40)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
      select u.*, (select trim_scale(j.fx_rate)::text from public.journal_entries j where j.id = u.entry_id) as fx_rate
      from (
        -- Sales and purchases
        (
        select i.id::text as id, case when i.kind = 'purchase' then 'purchase' else 'sale' end as kind, i.number as ref,
               i.party_name as party, i.total_minor::text as amount_minor, i.paid_minor::text as paid_minor,
               i.currency, i.created_at as at, i.created_by as by,
               (i.status = 'cancelled'
                or (i.kind = 'sales' and coalesce((select sum(r.total_minor) from public.sales_returns r
                                                   where r.org_id = i.org_id and r.invoice_id = i.id), 0) >= i.total_minor)) as voided,
               i.journal_entry_id as entry_id
        from public.invoices i
        where i.org_id = p_org and i.status in ('posted','cancelled') and i.journal_entry_id is not null
          and i.created_at < v_before and (v_all or i.created_by = v_me)
        order by i.created_at desc
        limit v_limit)
        union all
        -- Sales returns
        (
        select r.id::text, 'return', r.number, null, r.total_minor::text, r.refund_minor::text, r.currency, r.created_at, r.created_by, false,
               r.journal_entry_id
        from public.sales_returns r
        where r.org_id = p_org and r.created_at < v_before and (v_all or r.created_by = v_me)
        order by r.created_at desc
        limit v_limit)
        union all
        -- Payments received from customers or paid to suppliers (not the cash part of an invoice)
        (
        select t.id::text, case when t.account_side = 'payable' then 'paid' else 'received' end, null, c.name,
               t.amount_minor::text, null, t.currency, t.created_at, t.created_by,
               exists (select 1 from public.operation_cancellations x
                       where x.org_id = t.org_id and x.source_kind = 'payment' and x.source_id = t.id),
               t.journal_entry_id
        from public.contact_transactions t join public.contacts c on c.id = t.contact_id
        where t.org_id = p_org and t.source_type = 'payment' and t.created_at < v_before and (v_all or t.created_by = v_me)
        order by t.created_at desc
        limit v_limit)
        union all
        -- Expenses and stock changes recorded as journal entries of their own
        (
        select e.id::text,
               case when e.memo like 'Inventory adjustment%' or e.memo like 'Opening stock%' or e.memo like 'إدخال مخزون%' then 'stock' else 'expense' end,
               null, nullif(btrim(regexp_replace(e.memo, '^(Inventory adjustment:|Opening stock)\s*', '')), ''),
               (select sum(l.debit)::text from public.journal_lines l where l.entry_id = e.id), null,
               (select max(l.currency) from public.journal_lines l where l.entry_id = e.id), e.created_at, e.created_by,
               exists (select 1 from public.journal_entries x where x.org_id = e.org_id and x.reverses_entry_id = e.id),
               e.id
        from public.journal_entries e
        where e.org_id = p_org and e.created_at < v_before and e.reverses_entry_id is null
          and (v_all or e.created_by = v_me)
          and e.memo not like 'Sales invoice%' and e.memo not like 'Cash sale%' and e.memo not like 'Purchase invoice%'
          and e.memo not like 'Cash purchase%' and e.memo not like 'Sales return%' and e.memo not like 'Customer receipt%'
          and e.memo not like 'Supplier payment%' and e.memo not like 'Opening balance%'
          and e.memo not like 'Purchase cancelled%' and e.memo not like 'Purchase payment cancelled%'
          and e.memo not like 'Payment cancelled%'
          and (e.memo like 'Inventory adjustment%' or e.memo like 'Opening stock%' or e.memo like 'إدخال مخزون%'
               or (select coalesce(bool_or(a.type = 'expense'), false) from public.journal_lines l join public.accounts a on a.id = l.account_id
                   where l.entry_id = e.id and l.debit > 0))
        order by e.created_at desc
        limit v_limit)
      ) u
      order by u.at desc
      limit v_limit
    ) f), '[]'::jsonb);
end $function$;
revoke all on function public.get_activity_feed(uuid, timestamptz, integer) from public, anon;
grant execute on function public.get_activity_feed(uuid, timestamptz, integer) to authenticated;
