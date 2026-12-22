-- 0092: what a cashier, an accountant or another shop could do by calling the API directly.
--
--   1. post_journal_entry is internal again: a cashier could post any entry, and one to the customers'
--      account without a customer. The app uses post_journal_entry_safe (accountant and above).
--   2. barcode_stock_in: accountant and above, and always with its ledger entry.
--      upsert_quick_product: a cashier's sale of a known item never changes its price or cost.
--   3. create_contact: an opening debt needs an accountant or above. (A cashier could invent a debt to a
--      supplier, then pay it out of the box.) Names without a debt are as before.
--   4. reverse_journal_entry refuses the entries of returns, barcode receipts, till counts, opening stock
--      and the switch to the lira: their goods and records would stay.
--   5. contacts: only descriptive columns can be edited directly, not the dollar link of the debt.
--   6. A staff account made by one shop cannot be attached to another, nor open a shop of its own.
--   7. record_sales_return: a cashier gives back in cash at most what was paid on that invoice. (He could
--      sell on credit to an invented name, take the goods back and the «refund» out of the box.)
--   8. invoices: only the columns of a draft are written directly. A draft pointing at another entry kept
--      the owner from cancelling that entry.
--
-- No data is changed.
begin;
set local lock_timeout = '10s';

create function pg_temp.patch_0092(p_fn text, p_old text, p_new text) returns void language plpgsql as $$
declare f regprocedure; def text; n int;
begin
  select oid::regprocedure into strict f from pg_proc where pronamespace = 'public'::regnamespace and proname = p_fn;
  def := pg_get_functiondef(f);
  n := (length(def) - length(replace(def, p_old, ''))) / length(p_old);
  if n <> 1 then raise exception 'patch %: expected one match, found %', p_fn, n; end if;
  execute replace(def, p_old, p_new);
end $$;

-- 1. Every caller inside the database is SECURITY DEFINER, so they keep working.
revoke execute on function public.post_journal_entry(uuid, uuid, date, text, text, jsonb) from public, anon, authenticated;

-- 2.
select pg_temp.patch_0092('barcode_stock_in', $o$array['owner','admin','accountant','cashier']$o$, $n$array['owner','admin','accountant']$n$);
select pg_temp.patch_0092('barcode_stock_in', $o$  if p_barcode is null or$o$, $n$  if not coalesce(p_post_entry, true) then
    raise exception 'stock cannot be received without its ledger entry' using errcode='22023';
  end if;
  if p_barcode is null or$n$);
select pg_temp.patch_0092('upsert_quick_product', $o$  if v_id is not null then
    update$o$, $n$  if v_id is not null and not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    -- Filling in a price nobody set yet is allowed, as for barcodes (0063).
    update public.products set price_minor = case when price_minor = 0 then v_price else price_minor end, is_active = true
    where id = v_id and org_id = p_org;
  elsif v_id is not null then
    update$n$);

-- 3.
select pg_temp.patch_0092('create_contact', $o$  if v_amount > 0 then
$o$, $n$  if v_amount > 0 then
    if not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
      raise exception 'forbidden' using errcode = '42501';
    end if;
$n$);

-- 4.
select pg_temp.patch_0092('reverse_journal_entry_core', $o$  -- A cancel (0072) is itself$o$, $n$  if exists (select 1 from public.sales_returns r where r.org_id = e.org_id and r.journal_entry_id = v_source_entry)
     or exists (select 1 from public.purchase_returns r where r.org_id = e.org_id and r.journal_entry_id = v_source_entry) then
    raise exception 'return entries cannot be reversed' using errcode = '55000';
  end if;
  if exists (select 1 from public.cash_counts c where c.org_id = e.org_id and c.journal_entry_id = v_source_entry) then
    raise exception 'a till count is corrected by counting again' using errcode = '55000';
  end if;
  if exists (select 1 from public.audit_logs al where al.org_id = e.org_id and al.action = 'barcode_stock_in'
             and e.idempotency_key = (al.data->>'key') || ':ledger')
     or exists (select 1 from public.audit_logs al where al.org_id = e.org_id and al.action = 'inventory_adjustment'
             and e.idempotency_key = (al.data->>'key') || ':opening') then
    raise exception 'inventory adjustments require a compensating stock adjustment' using errcode = '55000';
  end if;
  if e.idempotency_key like 'lira:' || e.org_id::text || ':%' then
    raise exception 'the switch to the lira cannot be reversed' using errcode = '55000';
  end if;

  -- A cancel (0072) is itself$n$);

-- 5. The dollar link is changed by set_contact_debt_link only.
revoke update on public.contacts from authenticated;
grant update (name, phone, email, tax_number, credit_limit_minor, notes, is_active) on public.contacts to authenticated;

-- 6. The answer is the one for an unknown email: it tells nothing about the other shop.
select pg_temp.patch_0092('add_member', $o$  select p.max_members$o$, $n$  if exists (select 1 from public.staff_accounts a where a.user_id = p_user and a.org_id <> p_org) then
    raise exception 'no account uses this email yet' using errcode = 'P0002';
  end if;
  select p.max_members$n$);

-- The refusal is create_organization's own for someone who already has a shop.
select pg_temp.patch_0092('create_organization', $o$  if p_name is null or length(btrim(p_name)) not between 2 and 200 then$o$, $n$  if exists (select 1 from public.staff_accounts a where a.user_id = auth.uid()) then
    raise exception 'this account already has a shop' using errcode = '23505';
  end if;
  if p_name is null or length(btrim(p_name)) not between 2 and 200 then$n$);

-- 7.
select pg_temp.patch_0092('record_sales_return', $o$  v_credit := v_total - v_refund;
$o$, $n$  v_credit := v_total - v_refund;

  if v_refund > 0 and v_inv.contact_id is not null
     and not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[])
     and v_refund > coalesce((
       select sum(a.amount_minor) from public.contact_transactions o
       join public.contact_allocations a on a.open_transaction_id = o.id and a.org_id = o.org_id
       join public.contact_transactions p on p.id = a.payment_transaction_id and p.org_id = a.org_id
       where o.org_id = p_org and o.source_type = 'invoice' and o.source_id = p_invoice and o.kind = 'sales_invoice'
         and p.source_type is distinct from 'sales_return' and p.source_type is distinct from 'fx_revaluation'
         and not exists (select 1 from public.operation_cancellations x
                         where x.org_id = p.org_id and x.source_kind = 'payment' and x.source_id = p.id)), 0)
       - coalesce((select sum(s.refund_minor) from public.sales_returns s where s.org_id = p_org and s.invoice_id = p_invoice), 0) then
    raise exception 'cash refund exceeds what was paid on this invoice' using errcode = '42501';
  end if;
$n$);

-- 8.
revoke insert, update on public.invoices from authenticated;
grant insert (id, org_id, branch_id, kind, number, party_name, contact_id, currency, issue_date, due_date, status, total_minor, paid_minor, created_by) on public.invoices to authenticated;
grant update (branch_id, number, party_name, contact_id, currency, issue_date, due_date, total_minor, paid_minor) on public.invoices to authenticated;

commit;
