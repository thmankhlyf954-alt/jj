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
language plpgsql stable security definer set search_path = public, extensions, pg_temp as $$
declare
  v_items uuid[]; v_amounts bigint[]; v_from int[]; v_to int[]; v_part bigint[]; v_caps bigint[]; v_next bigint[]; v_limit bigint;
begin
  -- Every item reached through cancelled payments, each once; the invoice's own item is first.
  with recursive reach(id) as (
    select t.id from public.contact_transactions t
    where t.org_id = p_org and t.source_type = 'invoice' and t.source_id = p_invoice and t.kind in ('sales_invoice', 'purchase_bill')
    union
    select x.contact_transaction_id
    from reach i
    join public.contact_allocations a on a.org_id = p_org and a.open_transaction_id = i.id
    join public.operation_cancellations x on x.org_id = p_org and x.source_kind = 'payment' and x.source_id = a.payment_transaction_id
    where x.contact_transaction_id is not null
  )
  select array_agg(t.id order by (t.source_type = 'invoice') desc, t.created_at, t.id), array_agg(t.amount_minor order by (t.source_type = 'invoice') desc, t.created_at, t.id)
    into v_items, v_amounts
  from reach join public.contact_transactions t on t.org_id = p_org and t.id = reach.id;
  if v_items is null then return; end if;
  v_limit := v_amounts[1] - coalesce((select sum(s.total_minor) from public.sales_returns s where s.org_id = p_org and s.invoice_id = p_invoice), 0)
                          - coalesce((select sum(s.total_minor) from public.purchase_returns s where s.org_id = p_org and s.invoice_id = p_invoice), 0);

  if cardinality(v_items) > 1 then
    select array_agg(array_position(v_items, a.open_transaction_id)), array_agg(array_position(v_items, x.contact_transaction_id)), array_agg(a.amount_minor)
      into v_from, v_to, v_part
    from public.contact_allocations a
    join public.operation_cancellations x on x.org_id = p_org and x.source_kind = 'payment' and x.source_id = a.payment_transaction_id
    where a.org_id = p_org and a.open_transaction_id = any(v_items) and x.contact_transaction_id <> a.open_transaction_id;
  end if;

  -- The invoice's part of an item: what its payment covered of the items before it. An item can be
  -- reached in several ways, so the parts are passed on until nothing changes.
  v_caps := array_fill(0::bigint, array[cardinality(v_items)]);
  v_caps[1] := v_amounts[1];
  for step in 1..cardinality(v_items) loop
    select array_agg(case when n.i = 1 then v_amounts[1] else least(v_amounts[n.i]::numeric, coalesce((
             select sum(least(e.part, v_caps[e.f])) from unnest(v_from, v_to, v_part) e(f, t, part) where e.t = n.i), 0))::bigint end order by n.i)
      into v_next from generate_subscripts(v_items, 1) n(i);
    exit when v_next = v_caps;
    v_caps := v_next;
  end loop;

  return query
  with used as (
    select n.i, v_items[n.i] as id, v_amounts[n.i] as amount, v_caps[n.i] as cap,
      coalesce(sum(a.amount_minor), 0) as taken,
      coalesce(sum(a.amount_minor) filter (where
        (p.source_type = 'sales_return' and exists (select 1 from public.sales_returns s where s.id = p.source_id and s.org_id = p_org and s.invoice_id = p_invoice))
        or (p.source_type = 'purchase_return' and exists (select 1 from public.purchase_returns s where s.id = p.source_id and s.org_id = p_org and s.invoice_id = p_invoice))), 0) as returned,
      coalesce(sum(a.amount_minor) filter (where p.source_type not in ('sales_return', 'purchase_return', 'purchase_cancel', 'fx_revaluation')
        and not exists (select 1 from public.operation_cancellations x
                        where x.org_id = p_org and x.source_kind = 'payment' and x.source_id = p.id)), 0) as received
    from generate_subscripts(v_items, 1) n(i)
    left join public.contact_allocations a on a.org_id = p_org and a.open_transaction_id = v_items[n.i]
    left join public.contact_transactions p on p.org_id = p_org and p.id = a.payment_transaction_id
    group by n.i
  )
  , parts as (
    select u.i, u.id, greatest(0, least(u.amount - u.taken, u.cap - u.returned)) as room,
           greatest(0, least(u.received, u.cap - u.returned - (u.amount - u.taken))) as paid
    from used u
  )
  -- Together never more than the part of the invoice that has not been returned.
  select q.id, greatest(0, least(q.room, v_limit - (sum(q.room) over (order by q.i) - q.room)))::bigint, q.paid::bigint
  from parts q order by q.i;
end $$;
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
$o$, $n$     -- What was received for it, and never more than the part of it that is neither owed nor returned.
     and v_refund > coalesce((select least(sum(d.paid), v_inv.total_minor - sum(d.room)
         - coalesce((select sum(s.credit_minor) from public.sales_returns s where s.org_id = p_org and s.invoice_id = p_invoice), 0))
       from public.invoice_debt_items(p_org, p_invoice) d), 0)
$n$);
select pg_temp.patch_0093('record_sales_return', $o$    raise exception 'only a posted sales invoice of this organization can be returned' using errcode = '22023';
  end if;
$o$, $n$    raise exception 'only a posted sales invoice of this organization can be returned' using errcode = '22023';
  end if;
  -- The same order of locks as posting and payments: invoice, person, box, items.
  perform 1 from public.contacts where id = v_inv.contact_id and org_id = p_org for update;
  if v_refund > 0 then perform 1 from public.cashboxes where id = p_cashbox and org_id = p_org for update; end if;
$n$);
select pg_temp.patch_0093('record_sales_return', $o$    v_open_left := v_open_item.amount_minor - coalesce((select sum(amount_minor) from public.contact_allocations
                                                        where open_transaction_id = v_open_item.id), 0);
$o$, $n$    v_open_left := coalesce((select sum(d.room) from public.invoice_debt_items(p_org, p_invoice) d), 0);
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
select pg_temp.patch_0093('record_purchase_return', $o$    raise exception 'only a posted purchase invoice of this organization can be returned' using errcode = '22023';
  end if;
$o$, $n$    raise exception 'only a posted purchase invoice of this organization can be returned' using errcode = '22023';
  end if;
  -- The same order of locks as posting and payments: invoice, person, box, items.
  perform 1 from public.contacts where id = v_inv.contact_id and org_id = p_org for update;
  if v_refund > 0 then perform 1 from public.cashboxes where id = p_cashbox and org_id = p_org for update; end if;
$n$);
select pg_temp.patch_0093('record_purchase_return', $o$    v_open_left := v_open_item.amount_minor - coalesce((select sum(amount_minor) from public.contact_allocations
                                                        where open_transaction_id = v_open_item.id), 0);
$o$, $n$    v_open_left := coalesce((select sum(d.room) from public.invoice_debt_items(p_org, p_invoice) d), 0);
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

-- Cancelling a purchase: its credit goes to what its own cancelled payments reopened, not to other purchases.
select pg_temp.patch_0093('cancel_purchase_core', $o$      v_open := v_bill.amount_minor - coalesce((select sum(amount_minor) from public.contact_allocations
                                                where org_id = p_org and open_transaction_id = v_bill.id), 0);
      if least(v_open, v_net) > 0 then
        insert into public.contact_allocations(org_id, payment_transaction_id, open_transaction_id, amount_minor)
          values (p_org, v_tx, v_bill.id, least(v_open, v_net));
      end if;
$o$, $n$      v_open := coalesce((select sum(d.room) from public.invoice_debt_items(p_org, p_invoice) d), 0);
      if least(v_open, v_net) > 0 then
        perform public.credit_invoice_items(p_org, p_invoice, v_tx, least(v_open, v_net));
      end if;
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
