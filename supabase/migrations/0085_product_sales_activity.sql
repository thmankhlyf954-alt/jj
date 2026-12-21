-- 0085: when each item last sold and first came in, for the inventory alerts (2026-12-21).
--
-- «راكد» (an item with stock that has not sold for 30 days) needs the last sale date of every
-- item. Reading every sale line in the app would grow with the shop; this returns one row per
-- item instead. Read-only; every member of the company may read it, like the stock itself.
--
-- last_sold_at: the newest stock movement out of the shelf for a SALES invoice. A cancelled
--               purchase also writes negative movements with its (purchase) invoice id, so the
--               invoice kind is checked; returns carry their own ids and no invoice id.
-- last_in_at:   the newest restock (purchase, opening stock, count), not a customer's return,
--               so goods that just arrived are not called stagnant.

create function public.get_product_sales_activity(p_org uuid)
returns table (product_id uuid, last_sold_at timestamptz, last_in_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant','cashier','viewer']::public.member_role[]) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
    select m.product_id,
           max(m.created_at) filter (where m.qty_milli < 0 and i.kind = 'sales'),
           max(m.created_at) filter (where m.qty_milli > 0 and m.sales_return_id is null)
      from public.stock_movements m
      left join public.invoices i on i.id = m.invoice_id and i.org_id = m.org_id
     where m.org_id = p_org
     group by m.product_id;
end $$;

revoke all on function public.get_product_sales_activity(uuid) from public, anon;
grant execute on function public.get_product_sales_activity(uuid) to authenticated;
