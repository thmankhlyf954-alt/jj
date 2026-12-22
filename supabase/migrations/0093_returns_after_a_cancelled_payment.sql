-- 0093: returning an invoice after one of its payments was cancelled.
--
-- Cancelling a payment (0072) keeps the payment's allocation to the invoice (allocations are never
-- changed) and opens a new item with the same amount. Returns looked at the invoice's own item only,
-- so the invoice still counted as paid: cancelling the sale paid out money nobody had received, and the
-- customer went on owing it. The same for a purchase whose payment to the supplier was cancelled.
--   1. invoice_debt_items: the invoice's own item and the items its cancelled payments reopened.
--   2. Returns lower those first; the screen's «still owed» (credit_room_minor) counts them.
--   3. A purchase paid at once from a supplier who owes the shop (a paid purchase was cancelled) was
--      refused: «payment exceeds total outstanding party balance». The payment is for that purchase,
--      so only what is open on the purchase limits it.
--   4. Removed: run_background_system_audit and trial_balance. The app has not used them since the
--      premium screens replaced the old interface (2026-12-02).
begin;
set local lock_timeout = '10s';

create function pg_temp.patch_0093(p_fn text, p_old text, p_new text) returns void language plpgsql as $$
declare f text; n int;
begin
  select pg_get_functiondef(oid) into strict f from pg_proc where pronamespace = 'public'::regnamespace and proname = p_fn;
  n := (length(f) - length(replace(f, p_old, ''))) / length(p_old);
  if n <> 1 then raise exception 'patch %: expected one match, found %', p_fn, n; end if;
  execute replace(f, p_old, p_new);
end $$;

-- cap:  the part of the item that belongs to this invoice (a payment may have covered several).
-- room: what is still owed of that part. Returns of this invoice already took their share of it.
-- paid: money really received for it. In an item shared by invoices, what is open counts against each
--       of them, so the same money is never given back twice.
create function public.invoice_debt_items(p_org uuid, p_invoice uuid)
returns table(item_id uuid, room bigint, paid bigint)
language sql stable security definer set search_path = public, extensions, pg_temp as $$
  with recursive items(id, cap, amount, depth) as (
    select t.id, t.amount_minor, t.amount_minor, 0
    from public.contact_transactions t
    where t.org_id = p_org and t.source_type = 'invoice' and t.source_id = p_invoice and t.kind in ('sales_invoice', 'purchase_bill')
    union all
    select c.id, least(i.cap, a.amount_minor), c.amount_minor, i.depth + 1
    from items i
    join public.contact_allocations a on a.org_id = p_org and a.open_transaction_id = i.id
    join public.operation_cancellations x on x.org_id = p_org and x.source_kind = 'payment' and x.source_id = a.payment_transaction_id
    join public.contact_transactions c on c.org_id = p_org and c.id = x.contact_transaction_id
    where c.id <> i.id and i.depth < 100
  ), used as (
    select i.id, i.cap, i.amount, i.depth,
      coalesce(sum(a.amount_minor), 0) as taken,
      coalesce(sum(a.amount_minor) filter (where p.source_id = any(r.ids)), 0) as returned,
      coalesce(sum(a.amount_minor) filter (where p.source_type not in ('sales_return', 'purchase_return', 'purchase_cancel', 'fx_revaluation')
        and not exists (select 1 from public.operation_cancellations x
                        where x.org_id = p_org and x.source_kind = 'payment' and x.source_id = p.id)), 0) as received
    -- An item reached in two ways (a cancelled payment covered the invoice and an item reopened from
    -- it) counts once, with both parts.
    from (select g.id, least(max(g.amount), sum(g.cap)) as cap, max(g.amount) as amount, min(g.depth) as depth from items g group by g.id) i
    cross join (select array(select s.id from public.sales_returns s where s.org_id = p_org and s.invoice_id = p_invoice
                             union all select s.id from public.purchase_returns s where s.org_id = p_org and s.invoice_id = p_invoice) as ids) r
    left join public.contact_allocations a on a.org_id = p_org and a.open_transaction_id = i.id
    left join public.contact_transactions p on p.org_id = p_org and p.id = a.payment_transaction_id
    group by i.id, i.cap, i.amount, i.depth
  )
  select u.id, greatest(0, least(u.amount - u.taken, u.cap - u.returned))::bigint,
         greatest(0, least(u.received, u.cap - u.returned - (u.amount - u.taken)))::bigint
  from used u order by u.depth, u.id
$$;
revoke all on function public.invoice_debt_items(uuid, uuid) from public, anon, authenticated;

-- Lowers what is owed on the invoice by p_amount, its own item first.
create function public.credit_invoice_items(p_org uuid, p_invoice uuid, p_credit_transaction uuid, p_amount bigint)
returns void language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_left bigint := p_amount; i record;
begin
  for i in select * from public.invoice_debt_items(p_org, p_invoice) where room > 0 loop
    exit when v_left <= 0;
    insert into public.contact_allocations(org_id, payment_transaction_id, open_transaction_id, amount_minor)
      values (p_org, p_credit_transaction, i.item_id, least(v_left, i.room));
    v_left := v_left - least(v_left, i.room);
  end loop;
  if v_left > 0 then raise exception 'credit exceeds what is still owed on this invoice' using errcode = '22023'; end if;
end $$;
revoke all on function public.credit_invoice_items(uuid, uuid, uuid, bigint) from public, anon, authenticated;

-- Sales returns.
select pg_temp.patch_0093('record_sales_return', $o$     and v_refund > coalesce((
       select sum(a.amount_minor) from public.contact_transactions o
       join public.contact_allocations a on a.open_transaction_id = o.id and a.org_id = o.org_id
       join public.contact_transactions p on p.id = a.payment_transaction_id and p.org_id = a.org_id
       where o.org_id = p_org and o.source_type = 'invoice' and o.source_id = p_invoice and o.kind = 'sales_invoice'
         and p.source_type is distinct from 'sales_return' and p.source_type is distinct from 'fx_revaluation'
         and not exists (select 1 from public.operation_cancellations x
                         where x.org_id = p.org_id and x.source_kind = 'payment' and x.source_id = p.id)), 0)
$o$, $n$     and v_refund > coalesce((select sum(d.paid) from public.invoice_debt_items(p_org, p_invoice) d), 0)
$n$);
select pg_temp.patch_0093('record_sales_return', $o$    v_open_left := v_open_item.amount_minor - coalesce((select sum(amount_minor) from public.contact_allocations
                                                        where open_transaction_id = v_open_item.id), 0);
$o$, $n$    perform 1 from public.contact_transactions t where t.id in (select d.item_id from public.invoice_debt_items(p_org, p_invoice) d)
      order by t.created_at, t.id for update;
    v_open_left := coalesce((select sum(d.room) from public.invoice_debt_items(p_org, p_invoice) d), 0);
$n$);
select pg_temp.patch_0093('record_sales_return', $o$    insert into public.contact_allocations(org_id, payment_transaction_id, open_transaction_id, amount_minor)
      values (p_org, v_ctx, v_open_item.id, v_credit);
$o$, $n$    perform public.credit_invoice_items(p_org, p_invoice, v_ctx, v_credit);
$n$);
select pg_temp.patch_0093('sales_return_context', $o$    select ct.id, ct.amount_minor - coalesce((select sum(a.amount_minor) from public.contact_allocations a where a.open_transaction_id = ct.id), 0)
      into v_item, v_room
    from public.contact_transactions ct
    where ct.org_id = v_inv.org_id and ct.source_type = 'invoice' and ct.source_id = p_invoice and ct.kind = 'sales_invoice';
$o$, $n$    select sum(d.room) into v_room from public.invoice_debt_items(v_inv.org_id, p_invoice) d;
$n$);
select pg_temp.patch_0093('sales_return_context', $o$  v_item uuid;
$o$, '');

-- Purchase returns.
select pg_temp.patch_0093('record_purchase_return', $o$    v_open_left := v_open_item.amount_minor - coalesce((select sum(amount_minor) from public.contact_allocations
                                                        where open_transaction_id = v_open_item.id), 0);
$o$, $n$    perform 1 from public.contact_transactions t where t.id in (select d.item_id from public.invoice_debt_items(p_org, p_invoice) d)
      order by t.created_at, t.id for update;
    v_open_left := coalesce((select sum(d.room) from public.invoice_debt_items(p_org, p_invoice) d), 0);
$n$);
select pg_temp.patch_0093('record_purchase_return', $o$    insert into public.contact_allocations(org_id, payment_transaction_id, open_transaction_id, amount_minor)
      values (p_org, v_ctx, v_open_item.id, v_debit);
$o$, $n$    perform public.credit_invoice_items(p_org, p_invoice, v_ctx, v_debit);
$n$);
select pg_temp.patch_0093('purchase_return_context', $o$    select ct.amount_minor - coalesce((select sum(a.amount_minor) from public.contact_allocations a where a.open_transaction_id = ct.id), 0)
      into v_room
    from public.contact_transactions ct
    where ct.org_id = v_inv.org_id and ct.source_type = 'invoice' and ct.source_id = p_invoice and ct.kind = 'purchase_bill';
$o$, $n$    select sum(d.room) into v_room from public.invoice_debt_items(v_inv.org_id, p_invoice) d;
$n$);

-- 3.
select pg_temp.patch_0093('post_contact_payment_for_item', $o$  select coalesce(sum(direction::bigint*amount_minor),0)::bigint
  into v_balance
  from public.contact_transactions
  where org_id=v_contact.org_id
    and contact_id=p_contact
    and account_side=p_side
    and currency=p_currency;

  if v_amount > v_balance then
    raise exception 'payment exceeds total outstanding party balance' using errcode='22023';
  end if;

$o$, '');
select pg_temp.patch_0093('post_contact_payment_for_item', $o$  v_balance bigint;
$o$, '');

-- 4.
drop function public.run_background_system_audit(uuid);
drop view public.trial_balance;

commit;
