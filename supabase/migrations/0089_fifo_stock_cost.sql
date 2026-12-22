-- 0089: cost of goods sold, first in first out (FIFO).
--
-- Until now goods left stock at the branch's moving-average cost (0021, 0034). From here on the
-- oldest goods leave first, at what those goods cost: buy 10 at 100 then 10 at 200, sell 10, and
-- the profit is counted against 100.
--
-- How it is kept:
--   * stock_cost_layers holds what is left of each receipt (quantity and exact value), per
--     organization, item and branch. A trigger on stock_movements keeps it, so every path that
--     moves stock, present or future, keeps it right (a transfer only adds where its goods came from).
--   * fifo_plan() says which layers the next N units come from; issue_stock_fifo() writes the
--     outgoing movements from that plan and returns the value for the ledger.
--   * Each issue is worth a whole number of minor units, so the inventory account keeps equalling
--     the value of the movements exactly, as before.
--
-- What does not change: past movements, journal entries and profits. The stock on hand today enters
-- as one opening layer per item and branch, at exactly the value the books carry now.
--
--   * Customer returns go to the head of the queue at the cost they left with (as if not sold).
--   * Returning or cancelling a purchase takes back that purchase's own goods first.
--   * A branch transfer carries its layers to the other branch, with their age and their purchase.
begin;

create table public.stock_cost_layers (
  id bigint generated always as identity primary key,
  org_id uuid not null,
  product_id uuid not null,
  branch_id uuid,
  movement_id bigint unique references public.stock_movements(id),  -- null: the opening layer of 0089
  -- The purchase it came from, if any; follows the goods between branches. No foreign key: the movement
  -- has it, and re-checking it here would lock the purchase in the middle of a sale (deadlock with a cancel).
  invoice_id uuid,
  queue_no smallint not null default 1 check (queue_no in (0, 1)),  -- 0: back from a customer, leaves first
  age_no bigint not null,                                           -- the movement that first brought the goods in: oldest first
  qty_milli bigint not null check (qty_milli > 0),
  remaining_milli bigint not null check (remaining_milli between 0 and qty_milli),
  remaining_value numeric not null check (remaining_value >= 0),    -- quantity (milli) x cost (minor), exact
  created_at timestamptz not null default now(),
  check (remaining_milli > 0 or remaining_value = 0),
  foreign key (product_id, org_id) references public.products(id, org_id),
  foreign key (branch_id, org_id) references public.branches(id, org_id)
);
create index stock_cost_layers_product_idx on public.stock_cost_layers (product_id, org_id);
create index stock_cost_layers_branch_idx on public.stock_cost_layers (branch_id, org_id);
create index stock_cost_layers_open_idx on public.stock_cost_layers (org_id, product_id, branch_id, queue_no, age_no, id) where remaining_milli > 0;

alter table public.stock_cost_layers enable row level security;
revoke all on public.stock_cost_layers from public, anon, authenticated;
grant select on public.stock_cost_layers to authenticated;
create policy stock_cost_layers_read on public.stock_cost_layers for select to authenticated
  using (org_id in (select public.member_org_ids(array['owner','admin','accountant','cashier','viewer']::public.member_role[])));
comment on table public.stock_cost_layers is
  'FIFO cost layers: what is left of each stock receipt. Kept by the stock_movements trigger.';

-- Which layers the next p_qty units come from. p_first_invoice: that purchase's own goods first.
-- One or two rows per layer, with whole unit costs; together worth a whole number of minor units
-- unless they empty the shelf (then exactly what is left).
create function public.fifo_plan(p_org uuid, p_product uuid, p_branch uuid, p_qty bigint, p_first_invoice uuid)
returns table(seq int, qty_milli bigint, unit_cost_minor bigint, from_invoice uuid, from_queue smallint, from_age bigint)
language plpgsql stable set search_path = pg_catalog, public, extensions, pg_temp as $$
declare
  l record;
  need bigint := p_qty;
  q bigint[] := '{}'; v numeric[] := '{}';
  inv uuid[] := '{}'; que smallint[] := '{}'; age bigint[] := '{}';
  n int := 0;
  total numeric := 0;
  shelf numeric;      -- value of everything on the shelf
  has_rest boolean := false;
  d numeric; take numeric;
  unit numeric; rem bigint;
begin
  if p_qty is null or p_qty <= 0 then raise exception 'invalid stock quantity' using errcode = '22023'; end if;
  for l in
    select c.remaining_milli, c.remaining_value, c.invoice_id, c.queue_no, c.age_no from public.stock_cost_layers c
    where c.org_id = p_org and c.product_id = p_product and c.branch_id is not distinct from p_branch and c.remaining_milli > 0
    order by (p_first_invoice is not null and c.invoice_id is not distinct from p_first_invoice) desc, c.queue_no, c.age_no, c.id
  loop
    if need = 0 then
      has_rest := true; exit;
    end if;
    n := n + 1; inv[n] := l.invoice_id; que[n] := l.queue_no; age[n] := l.age_no;
    if l.remaining_milli <= need then
      q[n] := l.remaining_milli; v[n] := l.remaining_value;
      need := need - l.remaining_milli;
    else
      q[n] := need; v[n] := round(l.remaining_value * need / l.remaining_milli);
      has_rest := true;
      need := 0;
    end if;
    total := total + v[n];
    exit when has_rest;
  end loop;
  if need > 0 then raise exception 'insufficient stock' using errcode = '23514'; end if;

  if has_rest and mod(total, 1000) <> 0 then
    -- Half away from zero like the rest of the books; down when the shelf is not worth that much.
    select sum(c.remaining_value) into shelf from public.stock_cost_layers c
      where c.org_id = p_org and c.product_id = p_product and c.branch_id is not distinct from p_branch and c.remaining_milli > 0;
    d := round(total / 1000) * 1000 - total;
    if total + d > shelf then d := floor(total / 1000) * 1000 - total; end if;
    if d > 0 then
      v[n] := v[n] + d;
    else
      for i in reverse n..1 loop  -- never below zero: what the last slice cannot give, the one before gives
        take := least(-d, v[i]); v[i] := v[i] - take; d := d + take;
        exit when d = 0;
      end loop;
    end if;
  end if;

  for i in 1..n loop
    unit := floor(v[i] / q[i]);
    rem := (v[i] - unit * q[i])::bigint;
    if unit >= 9223372036854775807 then raise exception 'stock unit cost is out of range' using errcode = '22003'; end if;
    from_invoice := inv[i]; from_queue := que[i]; from_age := age[i];
    if q[i] - rem > 0 then
      seq := i * 2 - 1; qty_milli := q[i] - rem; unit_cost_minor := unit::bigint; return next;
    end if;
    if rem > 0 then
      seq := i * 2; qty_milli := rem; unit_cost_minor := (unit + 1)::bigint; return next;
    end if;
  end loop;
end $$;

create function public.fifo_value(p_org uuid, p_product uuid, p_branch uuid, p_qty bigint, p_first_invoice uuid)
returns bigint language sql stable set search_path = pg_catalog, public, extensions, pg_temp as $$
  select round(sum(f.qty_milli::numeric * f.unit_cost_minor) / 1000)::bigint
  from public.fifo_plan(p_org, p_product, p_branch, p_qty, p_first_invoice) f
$$;

-- Takes p_qty units off the shelf and returns their value in minor units, for the ledger.
-- p_invoice: the sale, or the purchase being cancelled or returned. Internal: callers check roles.
create function public.issue_stock_fifo(p_org uuid, p_product uuid, p_branch uuid, p_qty bigint, p_invoice uuid, p_purchase_return uuid)
returns bigint language plpgsql security definer set search_path = pg_catalog, public, extensions, pg_temp as $$
declare v_value bigint;
begin
  perform 1 from public.products where id = p_product and org_id = p_org for update;
  with plan as materialized (
    select f.seq, f.qty_milli, f.unit_cost_minor from public.fifo_plan(p_org, p_product, p_branch, p_qty, p_invoice) f
  ), moved as (
    insert into public.stock_movements(org_id, product_id, branch_id, qty_milli, unit_cost_minor, invoice_id, purchase_return_id, created_by)
      select p_org, p_product, p_branch, -plan.qty_milli, plan.unit_cost_minor,
             case when p_purchase_return is null then p_invoice end, p_purchase_return, auth.uid()
      from plan order by plan.seq
  )
  select round(sum(plan.qty_milli::numeric * plan.unit_cost_minor) / 1000)::bigint into v_value from plan;
  return v_value;
end $$;

-- Keeps stock_cost_layers equal to the movements.
create function public.stock_movement_layers() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, extensions, pg_temp as $$
declare
  l record;
  need bigint := -new.qty_milli;
  worth numeric := -new.qty_milli::numeric * new.unit_cost_minor;
  first_invoice uuid := new.invoice_id;
  take numeric;
  residue numeric := 0;
begin
  if new.qty_milli > 0 then
    -- Sales before 0034 rounded the unit cost, so an empty shelf of that time may still be worth a
    -- fraction (or less than nothing). The next receipt takes it in, as the moving average did.
    if not exists (select 1 from public.stock_cost_layers c where c.org_id = new.org_id and c.product_id = new.product_id
                   and c.branch_id is not distinct from new.branch_id and c.remaining_milli > 0) then
      for i in 1..2 loop  -- once to look, once more under the item's lock when there is something to take
        select coalesce(sum(m.qty_milli::numeric * m.unit_cost_minor), 0) into residue from public.stock_movements m
          where m.org_id = new.org_id and m.product_id = new.product_id and m.branch_id is not distinct from new.branch_id and m.id < new.id;
        exit when residue = 0 or i = 2;
        perform 1 from public.products where id = new.product_id and org_id = new.org_id for update;
      end loop;
      if residue <> 0 and exists (select 1 from public.stock_cost_layers c where c.org_id = new.org_id and c.product_id = new.product_id
                   and c.branch_id is not distinct from new.branch_id and c.remaining_milli > 0) then residue := 0; end if;
    end if;
    insert into public.stock_cost_layers(org_id, product_id, branch_id, movement_id, invoice_id, queue_no, age_no, qty_milli, remaining_milli, remaining_value, created_at)
      values (new.org_id, new.product_id, new.branch_id, new.id, new.invoice_id, case when new.sales_return_id is null then 1 else 0 end, new.id,
              new.qty_milli, new.qty_milli, greatest(new.qty_milli::numeric * new.unit_cost_minor + residue, 0), new.created_at);
    return null;
  end if;

  if new.purchase_return_id is not null then
    select pr.invoice_id into first_invoice from public.purchase_returns pr where pr.id = new.purchase_return_id;
  end if;
  -- Same order as fifo_plan. A layer that is emptied gives all it was worth; the last one touched
  -- gives the rest of the movement's value, so what is left always equals the movements' balance.
  for l in
    select c.id, c.remaining_milli, c.remaining_value from public.stock_cost_layers c
    where c.org_id = new.org_id and c.product_id = new.product_id and c.branch_id is not distinct from new.branch_id and c.remaining_milli > 0
    order by (first_invoice is not null and c.invoice_id is not distinct from first_invoice) desc, c.queue_no, c.age_no, c.id
    for update
  loop
    if need = 0 then
      take := least(worth, l.remaining_value);
      if take <> 0 then
        update public.stock_cost_layers set remaining_value = remaining_value - take where id = l.id;
        worth := worth - take;
      end if;
    elsif l.remaining_milli <= need then
      update public.stock_cost_layers set remaining_milli = 0, remaining_value = 0 where id = l.id;
      need := need - l.remaining_milli; worth := worth - l.remaining_value;
    else
      take := least(worth, l.remaining_value);
      update public.stock_cost_layers set remaining_milli = remaining_milli - need, remaining_value = remaining_value - take where id = l.id;
      need := 0; worth := worth - take;
    end if;
    exit when need = 0 and worth = 0;
  end loop;
  return null;
end $$;

revoke all on function public.fifo_plan(uuid, uuid, uuid, bigint, uuid) from public, anon, authenticated;
revoke all on function public.fifo_value(uuid, uuid, uuid, bigint, uuid) from public, anon, authenticated;
revoke all on function public.issue_stock_fifo(uuid, uuid, uuid, bigint, uuid, uuid) from public, anon, authenticated;
revoke all on function public.stock_movement_layers() from public, anon, authenticated;

-- Opening layers: today's stock at today's carrying value, to the last digit. The lock keeps a sale
-- from slipping in between the count and the trigger.
lock table public.stock_movements in share row exclusive mode;
do $$
begin
  if exists (select 1 from public.stock_movements group by org_id, product_id, branch_id
             having sum(qty_milli) < 0 or (sum(qty_milli) > 0 and sum(qty_milli::numeric * unit_cost_minor) < 0)) then
    raise exception 'negative stock or carrying value exists; review it before switching to FIFO';
  end if;
end $$;
insert into public.stock_cost_layers(org_id, product_id, branch_id, age_no, qty_milli, remaining_milli, remaining_value)
  select org_id, product_id, branch_id, max(id), sum(qty_milli), sum(qty_milli), sum(qty_milli::numeric * unit_cost_minor)
  from public.stock_movements group by org_id, product_id, branch_id having sum(qty_milli) > 0
  order by org_id, product_id, branch_id;
create trigger stock_movements_layers after insert on public.stock_movements
  for each row execute function public.stock_movement_layers();

-- From here: the current functions, changed only where they value outgoing goods.

CREATE OR REPLACE FUNCTION public.post_sales_invoice(p_invoice uuid, p_key text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'extensions', 'auth', 'pg_temp'
AS $function$
declare
  v_inv invoices%rowtype; v_set org_settings%rowtype;
  v_taxable bigint; v_tax bigint; v_cogs bigint; v_total bigint;
  v_count int; v_lines jsonb; v_entry uuid; r record;
begin
  select * into v_inv from invoices where id = p_invoice for update;
  -- "غير موجود" و"ممنوع" برسالة واحدة كي لا يُكشف وجود فواتير شركات أخرى.
  if not found or not has_role(v_inv.org_id, array['owner','admin','accountant','cashier']::member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_inv.status = 'posted' and v_inv.journal_entry_id is not null then
    return v_inv.journal_entry_id;  -- إعادة محاولة آمنة
  end if;
  if v_inv.kind <> 'sales' then
    raise exception 'not a sales invoice' using errcode = '22023';
  end if;
  if v_inv.status <> 'draft' then
    raise exception 'invoice is not a draft' using errcode = '55000';
  end if;

  select * into v_set from org_settings where org_id = v_inv.org_id;
  if not found or v_set.receivable_account_id is null or v_set.sales_account_id is null then
    raise exception 'sales accounts are not configured' using errcode = '22023';
  end if;

  -- أقفل صفوف المنتجات بترتيب ثابت لمنع سباق صرف المخزون.
  perform 1 from products p
    where p.org_id = v_inv.org_id
      and p.id in (select product_id from invoice_lines where invoice_id = p_invoice)
    order by p.id for update;

  -- First in, first out (0089): the oldest goods of this branch leave first, at what they cost.
  -- Product rows are locked above, serializing concurrent postings for each product.
  v_cogs := 0;
  for r in
    select il.product_id, sum(il.qty_milli)::bigint as q
    from invoice_lines il
    join products p on p.id = il.product_id and p.org_id = il.org_id
    where il.invoice_id = p_invoice and p.track_stock
    group by il.product_id
    order by il.product_id
  loop
    v_cogs := v_cogs + public.issue_stock_fifo(v_inv.org_id, r.product_id, v_inv.branch_id, r.q, p_invoice, null);
  end loop;

  -- نفس تقريب invoice.ts: نصف بعيداً عن الصفر (round على numeric).
  with l as (
    select il.qty_milli, il.discount_bp, il.tax_bp,
           round(il.qty_milli::numeric * il.unit_minor / 1000) as net
    from invoice_lines il
    join products p on p.id = il.product_id and p.org_id = il.org_id
    where il.invoice_id = p_invoice
  ), m as (
    select *, net - round(net * discount_bp / 10000.0) as taxable from l
  )
  select count(*), coalesce(sum(taxable), 0)::bigint,
         coalesce(sum(round(taxable * tax_bp / 10000.0)), 0)::bigint
  into v_count, v_taxable, v_tax from m;

  if v_count = 0 then raise exception 'invoice has no lines' using errcode = '22023'; end if;
  v_total := v_taxable + v_tax;
  if v_total <= 0 then raise exception 'invoice total must be positive' using errcode = '22023'; end if;

  v_lines := jsonb_build_array(jsonb_build_object('account_id', v_set.receivable_account_id,
    'currency', v_inv.currency, 'debit', v_total, 'credit', 0));
  if v_taxable > 0 then
    v_lines := v_lines || jsonb_build_object('account_id', v_set.sales_account_id,
      'currency', v_inv.currency, 'debit', 0, 'credit', v_taxable);
  end if;
  if v_tax > 0 then
    if v_set.tax_account_id is null then
      raise exception 'tax account is not configured' using errcode = '22023';
    end if;
    v_lines := v_lines || jsonb_build_object('account_id', v_set.tax_account_id,
      'currency', v_inv.currency, 'debit', 0, 'credit', v_tax);
  end if;
  if v_cogs > 0 then
    if v_set.cogs_account_id is null or v_set.inventory_account_id is null then
      raise exception 'inventory accounts are not configured' using errcode = '22023';
    end if;
    v_lines := v_lines
      || jsonb_build_object('account_id', v_set.cogs_account_id, 'currency', v_inv.currency, 'debit', v_cogs, 'credit', 0)
      || jsonb_build_object('account_id', v_set.inventory_account_id, 'currency', v_inv.currency, 'debit', 0, 'credit', v_cogs);
  end if;

  v_entry := post_journal_entry(v_inv.org_id, v_inv.branch_id, v_inv.issue_date,
                                'Sales invoice ' || v_inv.number, p_key, v_lines);

  update invoices set status = 'posted', total_minor = v_total, journal_entry_id = v_entry
    where id = p_invoice;
  insert into audit_logs(org_id, actor, action, entity, entity_id, data)
    values (v_inv.org_id, auth.uid(), 'post', 'invoice', p_invoice,
            jsonb_build_object('number', v_inv.number, 'total', v_total, 'entry', v_entry));
  return v_entry;
end $function$;

CREATE OR REPLACE FUNCTION public.record_inventory_adjustment(p_org uuid, p_branch uuid, p_product uuid, p_delta_qty_milli text, p_unit_cost_minor text, p_reason text, p_date date, p_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'extensions', 'auth', 'pg_temp'
AS $function$
declare
  v_product public.products%rowtype;
  v_settings public.org_settings%rowtype;
  v_existing jsonb;
  v_request_hash bytea;
  v_onhand numeric;
  v_weighted_value numeric;
  v_delta numeric;
  v_delta_bigint bigint;
  v_unit_cost bigint;
  v_value numeric;
  v_abs_delta bigint;
  v_base_cost numeric;
  v_residual_qty bigint;
  v_after numeric;
  v_entry uuid;
  v_result jsonb;
  v_lines jsonb;
begin
  if auth.uid() is null or not public.has_role(
    p_org, array['owner','admin','accountant']::public.member_role[]
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_key is null or length(btrim(p_key)) not between 1 and 150
     or p_reason is null or length(btrim(p_reason)) not between 1 and 250
     or p_date is null
     or p_delta_qty_milli is null
     or p_delta_qty_milli !~ '^-?[1-9][0-9]{0,18}$' then
    raise exception 'invalid inventory adjustment values' using errcode = '22023';
  end if;

  v_delta := p_delta_qty_milli::numeric;
  if abs(v_delta) > 9223372036854775807::numeric then
    raise exception 'inventory quantity is out of range' using errcode = '22003';
  end if;
  v_delta_bigint := v_delta::bigint;

  if v_delta > 0 then
    if p_unit_cost_minor is null then
      raise exception 'a nonnegative unit cost is required for stock increases' using errcode = '22023';
    end if;
    if p_unit_cost_minor !~ '^(0|[1-9][0-9]{0,18})$' then
      raise exception 'unit cost must be a nonnegative integer minor-unit string' using errcode = '22023';
    end if;
    if p_unit_cost_minor::numeric > 9223372036854775807::numeric then
      raise exception 'unit cost is out of range' using errcode = '22003';
    end if;
    v_unit_cost := p_unit_cost_minor::bigint;
  elsif p_unit_cost_minor is not null then
    raise exception 'unit cost must be omitted for stock decreases; branch average cost is calculated automatically' using errcode = '22023';
  end if;
  v_request_hash := extensions.digest(convert_to(jsonb_build_object(
    'org',p_org,'branch',p_branch,'product',p_product,
    'delta_qty_milli',v_delta_bigint::text,
    'unit_cost_minor',case when v_delta > 0 then v_unit_cost::text else null end,
    'reason',btrim(p_reason),'date',p_date
  )::text,'UTF8'),'sha256');

  perform pg_advisory_xact_lock(hashtextextended(p_org::text||':inventory-adjust:'||btrim(p_key),0));

  select data into v_existing
  from public.audit_logs
  where org_id=p_org and action='inventory_adjustment' and data->>'key'=btrim(p_key)
  order by id desc
  limit 1;

  if v_existing is not null then
    if v_existing->>'request_hash' <> encode(v_request_hash,'hex') then
      raise exception 'idempotency key reused with different inventory adjustment data' using errcode = '23505';
    end if;
    return coalesce(v_existing->'result','{}'::jsonb) || jsonb_build_object('replayed',true);
  end if;

  if not exists (
    select 1 from public.branches b where b.id=p_branch and b.org_id=p_org
  ) then
    raise exception 'invalid branch' using errcode = '22023';
  end if;

  select * into v_product
  from public.products p
  where p.id=p_product and p.org_id=p_org
  for update;

  if not found or not v_product.is_active or not v_product.track_stock then
    raise exception 'active stock-tracked product not found' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.organization_currencies oc
    where oc.org_id=p_org and oc.currency_code=v_product.currency and oc.enabled
  ) then
    raise exception 'product currency is not enabled for this organization' using errcode = '22023';
  end if;

  select coalesce(sum(sm.qty_milli),0)::numeric,
         coalesce(sum(sm.qty_milli::numeric*sm.unit_cost_minor),0)::numeric
  into v_onhand,v_weighted_value
  from public.stock_movements sm
  where sm.org_id=p_org and sm.product_id=p_product
    and sm.branch_id is not distinct from p_branch;

  if v_onhand < 0 or v_weighted_value < 0 then
    raise exception 'negative stock or carrying value exists; review branch history before adjustment' using errcode = '23514';
  end if;

  if v_delta < 0 then
    if abs(v_delta) > v_onhand then
      raise exception 'inventory adjustment exceeds available branch quantity' using errcode = '23514';
    end if;
    if v_onhand = 0 then
      raise exception 'no stock is available in this branch' using errcode = '23514';
    end if;
  end if;

  v_after := v_onhand + v_delta;
  if v_after < 0 then
    raise exception 'inventory cannot become negative' using errcode = '23514';
  end if;

  v_abs_delta := abs(v_delta_bigint);
  if v_delta < 0 then
    -- Goods written off are the oldest ones, at what they cost (0089).
    v_value := public.issue_stock_fifo(p_org, p_product, p_branch, v_abs_delta, null, null);
    v_unit_cost := round(v_value * 1000 / v_abs_delta)::bigint;
  else
    v_value := round(v_abs_delta::numeric * v_unit_cost / 1000);
  end if;

  if v_value > 9223372036854775807::numeric then
    raise exception 'inventory adjustment value is out of range' using errcode='22003';
  end if;

  if v_delta > 0 then
  -- Normalize the rounded accounting value to one/two integer-cost layers.
  -- This keeps movement value (qty_milli * unit_cost_minor) exactly equal to
  -- the journal amount (value_minor * 1000). A decrease was written by issue_stock_fifo above.
  v_base_cost := floor(v_value * 1000 / v_abs_delta::numeric);
  v_residual_qty := mod(v_value * 1000, v_abs_delta::numeric)::bigint;

  if v_base_cost > 9223372036854775807::numeric
     or (v_residual_qty > 0 and v_base_cost >= 9223372036854775807::numeric) then
    raise exception 'inventory adjustment unit cost is out of range' using errcode='22003';
  end if;

  if v_abs_delta - v_residual_qty > 0 then
    insert into public.stock_movements(
      org_id,product_id,branch_id,qty_milli,unit_cost_minor,created_by
    ) values (
      p_org,p_product,p_branch,
      v_abs_delta-v_residual_qty,
      v_base_cost::bigint,auth.uid()
    );
  end if;

  if v_residual_qty > 0 then
    insert into public.stock_movements(
      org_id,product_id,branch_id,qty_milli,unit_cost_minor,created_by
    ) values (
      p_org,p_product,p_branch,
      v_residual_qty,
      (v_base_cost+1)::bigint,auth.uid()
    );
  end if;
  end if;

  if v_value > 0 then
    select * into v_settings from public.org_settings where org_id=p_org;
    if not found or v_settings.inventory_account_id is null or v_settings.cogs_account_id is null then
      raise exception 'inventory and cost-of-goods accounts must be configured before stock adjustments' using errcode = '22023';
    end if;

    if v_delta > 0 then
      v_lines := jsonb_build_array(
        jsonb_build_object('account_id',v_settings.inventory_account_id,'currency',v_product.currency,'debit',v_value::text,'credit','0'),
        jsonb_build_object('account_id',v_settings.cogs_account_id,'currency',v_product.currency,'debit','0','credit',v_value::text)
      );
    else
      v_lines := jsonb_build_array(
        jsonb_build_object('account_id',v_settings.cogs_account_id,'currency',v_product.currency,'debit',v_value::text,'credit','0'),
        jsonb_build_object('account_id',v_settings.inventory_account_id,'currency',v_product.currency,'debit','0','credit',v_value::text)
      );
    end if;

    v_entry := public.post_journal_entry(
      p_org,p_branch,p_date,'Inventory adjustment: '||btrim(p_reason),btrim(p_key)||':ledger',v_lines
    );
  end if;

  v_result := jsonb_build_object(
    'product_id',p_product,
    'branch_id',p_branch,
    'qty_after_milli',v_after::bigint::text,
    'unit_cost_minor',v_unit_cost::text,
    'value_minor',v_value::text,
    'journal_entry_id',v_entry,
    'replayed',false
  );

  insert into public.audit_logs(org_id,actor,action,entity,entity_id,data)
  values (
    p_org,auth.uid(),'inventory_adjustment','product',p_product,
    jsonb_build_object(
      'key',btrim(p_key),
      'request_hash',encode(v_request_hash,'hex'),
      'reason',btrim(p_reason),
      'qty_delta_milli',v_delta_bigint::text,
      'unit_cost_minor',v_unit_cost::text,
      'value_minor',v_value::text,
      'branch_id',p_branch,
      'result',v_result
    )
  );

  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.record_purchase_return(p_org uuid, p_invoice uuid, p_lines jsonb, p_refund_minor text, p_cashbox uuid, p_key text, p_date date DEFAULT NULL::date, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_date date := coalesce(p_date, (now() at time zone 'utc')::date);
  v_inv public.invoices%rowtype;
  v_set public.org_settings%rowtype;
  v_box public.cashboxes%rowtype;
  v_old public.operation_requests%rowtype;
  v_hash bytea;
  v_refund bigint;
  v_ret uuid := gen_random_uuid();
  v_number text;
  v_n bigint;
  v_year int := extract(year from coalesce(p_date, (now() at time zone 'utc')::date))::int;
  v_taxable bigint := 0; v_tax bigint := 0; v_stock bigint := 0; v_expense bigint := 0; v_total bigint; v_debit bigint;
  v_open_item public.contact_transactions%rowtype;
  v_open_left bigint := 0;
  v_ctx uuid;
  v_entry uuid;
  v_lines jsonb;
  v_result jsonb;
  v_acc jsonb := '[]'::jsonb;
  r record;
  q bigint; l_taxable bigint; l_tax bigint;
  v_cur_qty bigint;
  v_out bigint := 0; v_diff bigint;
begin
  if v_uid is null then raise exception 'forbidden' using errcode = '42501'; end if;
  if not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_key is null or length(btrim(p_key)) not between 8 and 120 then
    raise exception 'invalid idempotency key' using errcode = '22023';
  end if;
  if p_refund_minor is null or p_refund_minor !~ '^(0|[1-9][0-9]{0,17})$' then
    raise exception 'invalid refund amount' using errcode = '22023';
  end if;
  v_refund := p_refund_minor::bigint;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) not between 1 and 500 then
    raise exception 'between 1 and 500 lines are required' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_lines) e
    where jsonb_typeof(e) <> 'object'
       or coalesce(e->>'invoice_line_id', '') !~ '^[1-9][0-9]{0,18}$'
       or coalesce(e->>'qty_milli', '') !~ '^[1-9][0-9]{0,15}$'
  ) then raise exception 'invalid line' using errcode = '22023'; end if;
  if (select count(*) from jsonb_array_elements(p_lines)) <>
     (select count(distinct e->>'invoice_line_id') from jsonb_array_elements(p_lines) e) then
    raise exception 'each invoice line may appear once' using errcode = '22023';
  end if;

  v_hash := extensions.digest(convert_to(jsonb_build_object(
    'op', 'purchase_return', 'invoice', p_invoice, 'refund', v_refund,
    'cashbox', case when v_refund > 0 then p_cashbox end, 'date', v_date, 'reason', nullif(btrim(coalesce(p_reason, '')), ''),
    'lines', (select jsonb_agg(jsonb_build_array((e->>'invoice_line_id')::bigint, (e->>'qty_milli')::bigint)
                               order by (e->>'invoice_line_id')::bigint) from jsonb_array_elements(p_lines) e)
  )::text, 'UTF8'), 'sha256');

  perform pg_advisory_xact_lock(hashtextextended(p_org::text || ':' || p_key, 52));
  select * into v_old from public.operation_requests where org_id = p_org and idempotency_key = p_key;
  if found then
    if v_old.operation <> 'purchase_return' or v_old.request_hash <> v_hash then
      raise exception 'idempotency key already used with different data' using errcode = '23505';
    end if;
    return v_old.result || jsonb_build_object('replayed', true);
  end if;

  -- The invoice row lock serializes concurrent returns (and a cancel) of the same purchase.
  select * into v_inv from public.invoices where id = p_invoice and org_id = p_org for update;
  if not found or v_inv.kind <> 'purchase' or v_inv.status <> 'posted' then
    raise exception 'only a posted purchase invoice of this organization can be returned' using errcode = '22023';
  end if;
  if v_date < v_inv.issue_date then
    raise exception 'return date cannot be before the invoice date' using errcode = '22023';
  end if;
  select * into v_set from public.org_settings where org_id = p_org;
  if v_set.payable_account_id is null then
    raise exception 'payable account is not configured' using errcode = '22023';
  end if;

  for r in
    select (e->>'invoice_line_id')::bigint as line_id, (e->>'qty_milli')::bigint as q_req,
           rem.product_id, rem.qty_left, rem.taxable_left, rem.tax_left, rem.unit_minor,
           il.discount_bp, il.tax_bp,
           -- Inventory or expense follows what this purchase did (did it put stock on the shelf?),
           -- not the item's tracking flag today, which may have been switched on since.
           exists (select 1 from public.stock_movements sm
                   where sm.org_id = p_org and sm.invoice_id = p_invoice and sm.product_id = rem.product_id and sm.qty_milli > 0) as track_stock
    from jsonb_array_elements(p_lines) e
    left join public.purchase_return_remaining(p_invoice) rem on rem.invoice_line_id = (e->>'invoice_line_id')::bigint
    left join public.invoice_lines il on il.id = rem.invoice_line_id
    order by 1
  loop
    if r.product_id is null then raise exception 'line does not belong to this invoice' using errcode = '22023'; end if;
    q := r.q_req;
    if q > r.qty_left then raise exception 'return quantity exceeds what is left to return' using errcode = '22023'; end if;
    if q = r.qty_left then
      l_taxable := r.taxable_left; l_tax := r.tax_left;
    else
      l_taxable := (round(q::numeric * r.unit_minor / 1000) - round(round(q::numeric * r.unit_minor / 1000) * r.discount_bp / 10000.0))::bigint;
      l_tax := round(l_taxable * r.tax_bp / 10000.0)::bigint;
      if l_taxable > r.taxable_left then l_taxable := r.taxable_left; end if;
      if l_tax > r.tax_left then l_tax := r.tax_left; end if;
    end if;
    v_acc := v_acc || jsonb_build_object('line', r.line_id, 'product_id', r.product_id, 'track', coalesce(r.track_stock, false),
                                         'qty', q, 'taxable', l_taxable, 'tax', l_tax);
    v_taxable := v_taxable + l_taxable; v_tax := v_tax + l_tax;
    if coalesce(r.track_stock, false) then v_stock := v_stock + l_taxable; else v_expense := v_expense + l_taxable; end if;
  end loop;

  v_total := v_taxable + v_tax;
  if v_total <= 0 then raise exception 'return total must be positive' using errcode = '22023'; end if;
  if v_refund > v_total then raise exception 'refund exceeds the return total' using errcode = '22023'; end if;
  v_debit := v_total - v_refund;

  -- Items are locked first, in a fixed order, as sales and purchases do (no lock-order deadlock
  -- with a cash sale). Goods that already left the branch cannot go back to the supplier. What is
  -- left of this very purchase goes back first, at its own cost; if part of it was sold, the
  -- oldest other goods make up the rest (0089). The gap from the purchase value goes to cost of
  -- goods sold, so the stock left keeps the right value.
  for r in
    select (a->>'product_id')::uuid as product_id, sum((a->>'qty')::bigint)::bigint as q
    from jsonb_array_elements(v_acc) a where (a->>'track')::boolean group by 1 order by 1
  loop
    perform 1 from public.products where id = r.product_id and org_id = p_org for update;
    select coalesce(sum(qty_milli), 0) into v_cur_qty
    from public.stock_movements
    where org_id = p_org and product_id = r.product_id and branch_id is not distinct from v_inv.branch_id;
    if v_cur_qty < r.q then
      raise exception 'insufficient stock to return to the supplier' using errcode = '22023';
    end if;
    v_out := v_out + public.fifo_value(p_org, r.product_id, v_inv.branch_id, r.q, p_invoice);
  end loop;
  v_diff := v_stock - v_out;  -- > 0: refunded more than the shelf value (cost of goods sold falls)

  -- The debit note can only cancel what the shop still owes on this invoice; what was already
  -- paid comes back from the supplier in cash.
  if v_debit > 0 then
    if v_inv.contact_id is null then
      raise exception 'a cash purchase is returned with a full cash refund' using errcode = '22023';
    end if;
    select * into v_open_item from public.contact_transactions
      where org_id = p_org and source_type = 'invoice' and source_id = p_invoice and kind = 'purchase_bill'
      for update;
    if not found then raise exception 'the purchase has no supplier balance to reduce' using errcode = '22023'; end if;
    v_open_left := v_open_item.amount_minor - coalesce((select sum(amount_minor) from public.contact_allocations
                                                        where open_transaction_id = v_open_item.id), 0);
    if v_debit > v_open_left then
      raise exception 'debit exceeds what the shop still owes on this purchase; take the rest in cash' using errcode = '22023';
    end if;
  end if;
  if v_refund > 0 then
    select * into v_box from public.cashboxes
      where id = p_cashbox and org_id = p_org and currency = v_inv.currency
        and (branch_id is null or branch_id = v_inv.branch_id)
      for update;
    if not found then raise exception 'cashbox must belong to this organization, branch and currency' using errcode = '22023'; end if;
  end if;
  if v_diff <> 0 and v_set.cogs_account_id is null then raise exception 'cost of goods sold account is not configured' using errcode = '22023'; end if;
  if (v_stock > 0 or v_out > 0) and v_set.inventory_account_id is null then raise exception 'inventory account is not configured' using errcode = '22023'; end if;
  if v_expense > 0 and v_set.cogs_account_id is null then raise exception 'purchase expense account is not configured' using errcode = '22023'; end if;
  if v_tax > 0 and v_set.input_tax_account_id is null then raise exception 'input tax asset account is not configured' using errcode = '22023'; end if;

  insert into public.invoice_number_counters(org_id, kind, year, last_value) values (p_org, 'purchase_return', v_year, 1)
  on conflict (org_id, kind, year) do update set last_value = public.invoice_number_counters.last_value + 1
  returning last_value into v_n;
  v_number := 'PR' || v_year::text || '-' || case when v_n < 1000000 then lpad(v_n::text, 6, '0') else v_n::text end;

  v_lines := '[]'::jsonb;
  if v_debit > 0 then
    v_lines := v_lines || jsonb_build_object('account_id', v_set.payable_account_id, 'currency', v_inv.currency, 'debit', v_debit, 'credit', 0);
  end if;
  if v_refund > 0 then
    v_lines := v_lines || jsonb_build_object('account_id', v_box.account_id, 'currency', v_inv.currency, 'debit', v_refund, 'credit', 0);
  end if;
  if v_out > 0 then
    v_lines := v_lines || jsonb_build_object('account_id', v_set.inventory_account_id, 'currency', v_inv.currency, 'debit', 0, 'credit', v_out);
  end if;
  if v_diff <> 0 then
    v_lines := v_lines || jsonb_build_object('account_id', v_set.cogs_account_id, 'currency', v_inv.currency,
                                             'debit', greatest(-v_diff, 0), 'credit', greatest(v_diff, 0));
  end if;
  if v_expense > 0 then
    v_lines := v_lines || jsonb_build_object('account_id', v_set.cogs_account_id, 'currency', v_inv.currency, 'debit', 0, 'credit', v_expense);
  end if;
  if v_tax > 0 then
    v_lines := v_lines || jsonb_build_object('account_id', v_set.input_tax_account_id, 'currency', v_inv.currency, 'debit', 0, 'credit', v_tax);
  end if;
  v_entry := public.post_journal_entry(p_org, v_inv.branch_id, v_date, 'Purchase return ' || v_number || ' of ' || v_inv.number,
                                       p_key || ':purchase-return-ledger', v_lines);

  if v_debit > 0 then
    insert into public.contact_transactions(
      org_id, contact_id, branch_id, account_side, kind, currency, amount_minor, direction,
      due_date, source_type, source_id, journal_entry_id, idempotency_key, request_hash, created_by
    ) values (
      p_org, v_inv.contact_id, v_inv.branch_id, 'payable', 'debit_note', v_inv.currency, v_debit, -1,
      null, 'purchase_return', v_ret, v_entry, p_key || ':purchase-return-debit', v_hash, v_uid
    ) returning id into v_ctx;
    insert into public.contact_allocations(org_id, payment_transaction_id, open_transaction_id, amount_minor)
      values (p_org, v_ctx, v_open_item.id, v_debit);
  end if;

  insert into public.purchase_returns(id, org_id, branch_id, invoice_id, number, return_date, currency, taxable_minor, tax_minor,
                                      total_minor, refund_minor, debit_minor, cashbox_id, journal_entry_id,
                                      contact_transaction_id, reason, created_by)
    values (v_ret, p_org, v_inv.branch_id, p_invoice, v_number, v_date, v_inv.currency, v_taxable, v_tax,
            v_total, v_refund, v_debit, case when v_refund > 0 then p_cashbox end, v_entry,
            v_ctx, nullif(btrim(coalesce(p_reason, '')), ''), v_uid);
  insert into public.purchase_return_lines(return_id, org_id, invoice_line_id, product_id, qty_milli, taxable_minor, tax_minor)
    select v_ret, p_org, (a->>'line')::bigint, (a->>'product_id')::uuid, (a->>'qty')::bigint, (a->>'taxable')::bigint, (a->>'tax')::bigint
    from jsonb_array_elements(v_acc) a order by (a->>'line')::bigint;

  -- Goods leave the shelf, with exactly the value credited above.
  v_diff := 0;
  for r in
    select (a->>'product_id')::uuid as product_id, sum((a->>'qty')::bigint)::bigint as q
    from jsonb_array_elements(v_acc) a where (a->>'track')::boolean group by 1 order by 1
  loop
    v_diff := v_diff + public.issue_stock_fifo(p_org, r.product_id, v_inv.branch_id, r.q, p_invoice, v_ret);
  end loop;
  if v_diff <> v_out then raise exception 'stock cost layers do not match' using errcode = '23514'; end if;

  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
    values (p_org, v_uid, 'post', 'purchase_return', v_ret,
            jsonb_build_object('invoice', p_invoice, 'number', v_number, 'total', v_total, 'refund', v_refund, 'debit', v_debit));

  v_result := jsonb_build_object('return_id', v_ret, 'number', v_number, 'total_minor', v_total::text,
                                 'refund_minor', v_refund::text, 'debit_minor', v_debit::text, 'journal_entry_id', v_entry);
  insert into public.operation_requests(org_id, idempotency_key, operation, request_hash, result, created_by)
    values (p_org, p_key, 'purchase_return', v_hash, v_result, v_uid);
  return v_result || jsonb_build_object('replayed', false);
end $function$;

CREATE OR REPLACE FUNCTION public.cancel_purchase_core(p_org uuid, p_invoice uuid, p_key text, p_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_today date;
  v_hash bytea;
  v_old public.operation_requests%rowtype;
  v_inv public.invoices%rowtype;
  v_settings public.org_settings%rowtype;
  v_lines jsonb;
  v_out_value numeric := 0;
  v_in_value numeric := 0;
  v_diff bigint;
  v_cur_qty numeric;
  v_bill public.contact_transactions%rowtype;
  v_paid_at_purchase bigint := 0;
  v_net bigint;
  v_open bigint;
  v_entry uuid;
  v_settle uuid;
  v_tx uuid;
  v_result jsonb;
  r record;
begin
  if v_uid is null or not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_key is null or length(btrim(p_key)) not between 8 and 120 then
    raise exception 'invalid idempotency key' using errcode = '22023';
  end if;
  v_hash := extensions.digest(convert_to(jsonb_build_object('op', 'cancel_purchase', 'invoice', p_invoice)::text, 'UTF8'), 'sha256');
  perform pg_advisory_xact_lock(hashtextextended(p_org::text || ':' || p_key, 52));
  select * into v_old from public.operation_requests where org_id = p_org and idempotency_key = p_key;
  if found then
    if v_old.operation <> 'cancel_purchase' or v_old.request_hash <> v_hash then
      raise exception 'idempotency key already used with different data' using errcode = '23505';
    end if;
    return v_old.result || jsonb_build_object('replayed', true);
  end if;

  select * into v_inv from public.invoices where id = p_invoice and org_id = p_org for update;
  if not found or v_inv.kind <> 'purchase' then
    raise exception 'purchase invoice not found' using errcode = '22023';
  end if;
  if v_inv.status = 'cancelled' or exists (
    select 1 from public.operation_cancellations where org_id = p_org and source_kind = 'purchase' and source_id = p_invoice
  ) then
    raise exception 'operation already cancelled' using errcode = '23505';
  end if;
  if v_inv.status <> 'posted' or v_inv.journal_entry_id is null then
    raise exception 'purchase invoice is not posted' using errcode = '55000';
  end if;
  -- 0081: part of this purchase went back to the supplier; cancelling now would undo it twice.
  -- The app cancels it by returning what is left instead.
  if exists (select 1 from public.purchase_returns where invoice_id = p_invoice and org_id = p_org) then
    raise exception 'a purchase with returns is cancelled by returning what is left' using errcode = '55000';
  end if;

  v_today := public.cancel_date(p_date, v_inv.issue_date);
  -- The supplier's balance changes below: lock it like a payment would.
  if v_inv.contact_id is not null then
    perform 1 from public.contacts where id = v_inv.contact_id and org_id = p_org for update;
  end if;

  -- What is left of this purchase leaves at its own cost; if part of it was sold, the oldest other
  -- goods make up the rest (0089).
  perform 1 from public.products p
    where p.org_id = p_org and p.id in (select product_id from public.stock_movements where invoice_id = p_invoice and org_id = p_org)
    order by p.id for update;
  for r in
    select sm.product_id, sm.branch_id, sum(sm.qty_milli)::bigint as qty, sum(sm.qty_milli::numeric * sm.unit_cost_minor) / 1000 as value
    from public.stock_movements sm
    where sm.org_id = p_org and sm.invoice_id = p_invoice and sm.qty_milli > 0
    group by sm.product_id, sm.branch_id
  loop
    select coalesce(sum(qty_milli), 0) into v_cur_qty
    from public.stock_movements
    where org_id = p_org and product_id = r.product_id and branch_id is not distinct from r.branch_id;
    if v_cur_qty < r.qty then
      raise exception 'purchased goods were already sold' using errcode = '22023';
    end if;
    v_out_value := v_out_value + public.issue_stock_fifo(p_org, r.product_id, r.branch_id, r.qty, p_invoice, null);
    v_in_value := v_in_value + r.value;
  end loop;

  -- The purchase entry reversed; inventory is credited with the value that actually left and the
  -- difference from the purchase cost goes to cost of goods sold. Then the cash paid at purchase
  -- time (if any) comes back exactly.
  v_lines := public.opposite_journal_lines(v_inv.journal_entry_id);
  v_diff := round(v_in_value - v_out_value)::bigint;
  if v_diff <> 0 then
    select * into v_settings from public.org_settings where org_id = p_org;
    if v_settings.inventory_account_id is null or v_settings.cogs_account_id is null then
      raise exception 'inventory account is not configured' using errcode = '22023';
    end if;
    v_lines := v_lines
      || jsonb_build_object('account_id', v_settings.inventory_account_id, 'currency', v_inv.currency,
                            'debit', greatest(v_diff, 0)::text, 'credit', greatest(-v_diff, 0)::text)
      || jsonb_build_object('account_id', v_settings.cogs_account_id, 'currency', v_inv.currency,
                            'debit', greatest(-v_diff, 0)::text, 'credit', greatest(v_diff, 0)::text);
  end if;
  v_entry := public.post_journal_entry(p_org, v_inv.branch_id, v_today, 'Purchase cancelled ' || v_inv.number,
                                       p_key || ':ledger', v_lines);
  if v_inv.settlement_journal_entry_id is not null then
    v_settle := public.post_journal_entry(p_org, v_inv.branch_id, v_today, 'Purchase payment cancelled ' || v_inv.number,
                                          p_key || ':cash', public.opposite_journal_lines(v_inv.settlement_journal_entry_id));
  end if;

  -- The supplier no longer owes for this purchase: credit what was still owed on it.
  select * into v_bill from public.contact_transactions
  where org_id = p_org and source_type = 'invoice' and source_id = p_invoice and kind = 'purchase_bill';
  if found then
    select coalesce(sum(amount_minor), 0) into v_paid_at_purchase from public.contact_transactions
    where org_id = p_org and journal_entry_id = v_inv.settlement_journal_entry_id and kind = 'supplier_payment';
    v_net := v_bill.amount_minor - v_paid_at_purchase;
    if v_net > 0 then
      insert into public.contact_transactions(org_id, contact_id, branch_id, account_side, kind, currency, amount_minor, direction,
                                              source_type, source_id, journal_entry_id, idempotency_key, request_hash, created_by)
        values (p_org, v_bill.contact_id, v_inv.branch_id, 'payable', 'reversal', v_inv.currency, v_net, -1,
                'purchase_cancel', p_invoice, v_entry, p_key || ':ap', v_hash, v_uid)
        returning id into v_tx;
      v_open := v_bill.amount_minor - coalesce((select sum(amount_minor) from public.contact_allocations
                                                where org_id = p_org and open_transaction_id = v_bill.id), 0);
      if least(v_open, v_net) > 0 then
        insert into public.contact_allocations(org_id, payment_transaction_id, open_transaction_id, amount_minor)
          values (p_org, v_tx, v_bill.id, least(v_open, v_net));
      end if;
    end if;
    perform public.match_contact_items(p_org, v_bill.contact_id, 'payable', v_inv.currency);
  end if;

  update public.invoices set status = 'cancelled' where id = p_invoice;
  insert into public.operation_cancellations(org_id, source_kind, source_id, journal_entry_id, settlement_journal_entry_id,
                                             contact_transaction_id, created_by)
    values (p_org, 'purchase', p_invoice, v_entry, v_settle, v_tx, v_uid);
  v_result := jsonb_build_object('invoice_id', p_invoice, 'number', v_inv.number, 'journal_entry_id', v_entry,
                                 'cash_back_minor', (case when v_settle is null then 0 else v_inv.paid_minor end)::text);
  insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
    values (p_org, v_uid, 'cancel', 'purchase_invoice', p_invoice, v_result);
  insert into public.operation_requests(org_id, idempotency_key, operation, request_hash, result, created_by)
    values (p_org, p_key, 'cancel_purchase', v_hash, v_result, v_uid);
  return v_result || jsonb_build_object('replayed', false);
end $function$;

CREATE OR REPLACE FUNCTION public.transfer_inventory_between_branches(p_org uuid, p_source_branch uuid, p_destination_branch uuid, p_product uuid, p_qty_milli text, p_date date, p_reason text, p_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'extensions', 'auth', 'pg_temp'
AS $function$
declare
  v_product public.products%rowtype;
  v_existing public.inventory_transfers%rowtype;
  v_request_hash bytea;
  v_source_onhand numeric;
  v_source_value numeric;
  v_destination_onhand numeric;
  v_destination_value numeric;
  v_qty bigint;
  v_unit_cost bigint;
  v_value numeric;
  v_plan jsonb;
  v_piece record;
  v_move bigint;
  v_transfer_id uuid;
  v_result jsonb;
begin
  if auth.uid() is null or not public.has_role(
    p_org, array['owner','admin','accountant']::public.member_role[]
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_source_branch is null or p_destination_branch is null
     or p_source_branch = p_destination_branch
     or p_date is null
     or p_reason is null or length(btrim(p_reason)) not between 1 and 250
     or p_key is null or length(btrim(p_key)) not between 1 and 150
     or p_qty_milli is null or p_qty_milli !~ '^[1-9][0-9]{0,18}$' then
    raise exception 'invalid inventory transfer values' using errcode = '22023';
  end if;

  if p_qty_milli::numeric > 9223372036854775807::numeric then
    raise exception 'transfer quantity is out of range' using errcode = '22003';
  end if;
  v_qty := p_qty_milli::bigint;

  v_request_hash := extensions.digest(convert_to(jsonb_build_object(
    'org',p_org,
    'source_branch',p_source_branch,
    'destination_branch',p_destination_branch,
    'product',p_product,
    'qty_milli',v_qty::text,
    'date',p_date,
    'reason',btrim(p_reason)
  )::text,'UTF8'),'sha256');

  perform pg_advisory_xact_lock(hashtextextended(
    p_org::text||':inventory-transfer:'||btrim(p_key),0
  ));

  select * into v_existing
  from public.inventory_transfers
  where org_id=p_org and idempotency_key=btrim(p_key)
  limit 1;

  if found then
    if v_existing.request_hash <> encode(v_request_hash,'hex') then
      raise exception 'idempotency key reused with different transfer data' using errcode = '23505';
    end if;
    return jsonb_build_object(
      'transfer_id',v_existing.id,
      'source_branch_id',v_existing.source_branch_id,
      'destination_branch_id',v_existing.destination_branch_id,
      'product_id',v_existing.product_id,
      'qty_milli',v_existing.qty_milli::text,
      'unit_cost_minor',v_existing.unit_cost_minor::text,
      'value_minor',v_existing.value_minor::text,
      'source_qty_after_milli',v_existing.source_qty_after_milli::text,
      'destination_qty_after_milli',v_existing.destination_qty_after_milli::text,
      'replayed',true
    );
  end if;

  if not exists (
    select 1 from public.branches
    where id=p_source_branch and org_id=p_org
  ) or not exists (
    select 1 from public.branches
    where id=p_destination_branch and org_id=p_org
  ) then
    raise exception 'source or destination branch does not belong to this organization' using errcode = '22023';
  end if;

  select * into v_product
  from public.products
  where id=p_product and org_id=p_org
  for update;

  if not found or not v_product.is_active or not v_product.track_stock then
    raise exception 'active stock-tracked product not found' using errcode = '22023';
  end if;

  select coalesce(sum(sm.qty_milli),0)::numeric,
         coalesce(sum(sm.qty_milli::numeric*sm.unit_cost_minor),0)::numeric
  into v_source_onhand,v_source_value
  from public.stock_movements sm
  where sm.org_id=p_org
    and sm.product_id=p_product
    and sm.branch_id=p_source_branch;

  if v_source_onhand < 0 or v_source_value < 0
     or (v_source_onhand = 0 and v_source_value <> 0) then
    raise exception 'source branch has a negative or inconsistent inventory balance' using errcode = '23514';
  end if;
  if v_source_onhand = 0 or v_qty::numeric > v_source_onhand then
    raise exception 'insufficient stock in source branch' using errcode = '23514';
  end if;

  if v_source_onhand > 9223372036854775807::numeric then
    raise exception 'source stock quantity exceeds supported range' using errcode = '22003';
  end if;

  select coalesce(sum(sm.qty_milli),0)::numeric,
         coalesce(sum(sm.qty_milli::numeric*sm.unit_cost_minor),0)::numeric
  into v_destination_onhand,v_destination_value
  from public.stock_movements sm
  where sm.org_id=p_org
    and sm.product_id=p_product
    and sm.branch_id=p_destination_branch;

  -- An empty shelf may carry a fraction left by sales before 0034; the arriving goods take it in.
  if v_destination_onhand < 0 or (v_destination_onhand > 0 and v_destination_value < 0) then
    raise exception 'destination branch has a negative or inconsistent inventory balance' using errcode = '23514';
  end if;

  -- The oldest goods of the source branch move, each at what it cost (0089).
  select jsonb_agg(to_jsonb(f) order by f.seq),
         round(sum(f.qty_milli::numeric * f.unit_cost_minor) / 1000)
    into v_plan, v_value
  from public.fifo_plan(p_org, p_product, p_source_branch, v_qty, null) f;
  if v_value > 9223372036854775807::numeric then
    raise exception 'transfer carrying value is out of range' using errcode = '22003';
  end if;

  v_unit_cost := round(v_value * 1000 / v_qty)::bigint;  -- display metadata: the average of what moved

  v_transfer_id := gen_random_uuid();

  insert into public.inventory_transfers(
    id,org_id,source_branch_id,destination_branch_id,product_id,
    qty_milli,unit_cost_minor,value_minor,source_qty_after_milli,
    destination_qty_after_milli,transfer_date,reason,idempotency_key,
    request_hash,created_by
  ) values (
    v_transfer_id,p_org,p_source_branch,p_destination_branch,p_product,
    v_qty,v_unit_cost,v_value::bigint,
    v_source_onhand-v_qty,v_destination_onhand+v_qty,
    p_date,btrim(p_reason),btrim(p_key),encode(v_request_hash,'hex'),auth.uid()
  );

  -- The same cost layers leave one branch and arrive at the other, with their age and their purchase.
  for v_piece in
    select * from jsonb_to_recordset(v_plan) as x(seq int, qty_milli bigint, unit_cost_minor bigint, from_invoice uuid, from_queue smallint, from_age bigint) order by seq
  loop
    insert into public.stock_movements(org_id,product_id,branch_id,qty_milli,unit_cost_minor,created_by,transfer_id)
      values (p_org,p_product,p_source_branch,-v_piece.qty_milli,v_piece.unit_cost_minor,auth.uid(),v_transfer_id);
    insert into public.stock_movements(org_id,product_id,branch_id,qty_milli,unit_cost_minor,created_by,transfer_id)
      values (p_org,p_product,p_destination_branch,v_piece.qty_milli,v_piece.unit_cost_minor,auth.uid(),v_transfer_id)
      returning id into v_move;
    update public.stock_cost_layers set invoice_id = v_piece.from_invoice, queue_no = v_piece.from_queue, age_no = v_piece.from_age
      where movement_id = v_move;
  end loop;

  insert into public.audit_logs(org_id,actor,action,entity,entity_id,data)
  values (
    p_org,auth.uid(),'inventory_transfer','inventory_transfer',v_transfer_id,
    jsonb_build_object(
      'key',btrim(p_key),
      'request_hash',encode(v_request_hash,'hex'),
      'source_branch_id',p_source_branch,
      'destination_branch_id',p_destination_branch,
      'product_id',p_product,
      'qty_milli',v_qty::text,
      'unit_cost_minor',v_unit_cost::text,
      'value_minor',v_value::bigint::text
    )
  );

  v_result := jsonb_build_object(
    'transfer_id',v_transfer_id,
    'source_branch_id',p_source_branch,
    'destination_branch_id',p_destination_branch,
    'product_id',p_product,
    'qty_milli',v_qty::text,
    'unit_cost_minor',v_unit_cost::text,
    'value_minor',v_value::bigint::text,
    'source_qty_after_milli',(v_source_onhand-v_qty)::text,
    'destination_qty_after_milli',(v_destination_onhand+v_qty)::text,
    'replayed',false
  );

  return v_result;
end;
$function$;

comment on function public.post_sales_invoice(uuid,text) is
  'Posts sales at first-in first-out cost, per organization, item and branch.';
comment on view public.v_stock_value_by_branch is
  'Stock quantity and carrying value (from the movements, equal to the open FIFO layers) per organization, branch and product.';

commit;
