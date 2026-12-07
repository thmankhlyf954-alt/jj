-- 0070: «سجل العمليات» gains a cancel button. Read-only change: the feed now returns each
-- operation's id and whether it was already cancelled. No data is touched.
--
-- Cancelling itself uses the existing, tested server workflows (no new money path):
--   sale    → a full sales return (record_sales_return, 0055): goods back in stock, the
--             customer's debt on the invoice is credited first, the cash part refunded.
--   expense → reverse_journal_entry (0047), which already refuses any entry linked to an
--             invoice, a party ledger, a cashbox transfer or a stock adjustment.
-- Other kinds have no cancel yet (the client shows no button for them).
--
-- id: invoices.id (sale/purchase), sales_returns.id, contact_transactions.id, journal_entries.id.
-- voided: sale fully returned; expense already reversed.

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
        select i.id::text as id, case when i.kind = 'purchase' then 'purchase' else 'sale' end as kind, i.number as ref,
               i.party_name as party, i.total_minor::text as amount_minor, i.paid_minor::text as paid_minor,
               i.currency, i.created_at as at, i.created_by as by,
               (i.kind = 'sales' and coalesce((select sum(r.total_minor) from public.sales_returns r
                                                where r.org_id = i.org_id and r.invoice_id = i.id), 0) >= i.total_minor) as voided
        from public.invoices i
        where i.org_id = p_org and i.status = 'posted' and i.created_at < v_before and (v_all or i.created_by = v_me)
        union all
        -- Sales returns
        select r.id::text, 'return', r.number, null, r.total_minor::text, r.refund_minor::text, r.currency, r.created_at, r.created_by, false
        from public.sales_returns r
        where r.org_id = p_org and r.created_at < v_before and (v_all or r.created_by = v_me)
        union all
        -- Payments received from customers or paid to suppliers (not the cash part of an invoice)
        select t.id::text, case when t.account_side = 'payable' then 'paid' else 'received' end, null, c.name,
               t.amount_minor::text, null, t.currency, t.created_at, t.created_by, false
        from public.contact_transactions t join public.contacts c on c.id = t.contact_id
        where t.org_id = p_org and t.source_type = 'payment' and t.created_at < v_before and (v_all or t.created_by = v_me)
        union all
        -- Expenses and stock changes recorded as journal entries of their own
        select e.id::text,
               case when e.memo like 'Inventory adjustment%' or e.memo like 'Opening stock%' or e.memo like 'إدخال مخزون%' then 'stock' else 'expense' end,
               null, nullif(btrim(regexp_replace(e.memo, '^(Inventory adjustment:|Opening stock)\s*', '')), ''),
               (select sum(l.debit)::text from public.journal_lines l where l.entry_id = e.id), null,
               (select max(l.currency) from public.journal_lines l where l.entry_id = e.id), e.created_at, e.created_by,
               exists (select 1 from public.journal_entries x where x.org_id = e.org_id and x.reverses_entry_id = e.id)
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
