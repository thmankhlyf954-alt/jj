-- 0094: mistakes that had not happened yet, but would have.
--   1. An item first typed during a SALE was created without stock counting, and a later purchase of it
--      was booked as an expense: no stock, and a false loss. Nobody had decided that; such items are
--      now marked (stock_undecided), and the first purchase starts counting them. Editing such an item
--      (its price, its barcode) is not a decision either; an item created as «not counted» stays so.
--   2. A date after tomorrow (a phone with a wrong clock) is refused for entries and exchange rates.
--   3. The books are closed through yesterday at most: closing today refused every sale until midnight.
--   4. Stock received by barcode without a supplier was booked as a debt to nobody, which could never be
--      paid. It is now the owner's own money, as opening stock is.
--   5. The ledger search looks the accounts up once instead of for every entry.
--   6. Money operations of one shop wait for each other instead of colliding: with several devices at work
--      some were rolled back by a deadlock and had to be sent again.
--   7. save_product takes a key: a new item whose answer was lost is not created twice.
--   8. get_operation_result also knows operations recorded only in the ledger.
begin;
set local lock_timeout = '10s';

create function pg_temp.patch_0094(p_fn text, p_old text, p_new text, p_times int default 1) returns void language plpgsql as $$
declare f text; n int;
begin
  select pg_get_functiondef(oid) into strict f from pg_proc where pronamespace = 'public'::regnamespace and proname = p_fn;
  n := (length(f) - length(replace(f, p_old, ''))) / length(p_old);
  if n <> p_times then raise exception 'patch %: expected % match(es), found %', p_fn, p_times, n; end if;
  execute replace(f, p_old, p_new);
end $$;

-- 1.
alter table public.products add column stock_undecided boolean not null default false;
comment on column public.products.stock_undecided is 'Created by typing a name or scanning a code in a sale: the first purchase starts counting its stock (0094).';
update public.products p set stock_undecided = true
  where not p.track_stock and not exists (select 1 from public.stock_movements m where m.product_id = p.id)
    and exists (select 1 from public.invoice_lines l join public.invoices i on i.id = l.invoice_id where l.product_id = p.id and i.kind = 'sales');
select pg_temp.patch_0094('upsert_barcode_product', $o$insert into public.products(org_id, sku, name, currency, price_minor, cost_minor, track_stock)
    values (p_org, btrim(p_sku), btrim(p_name), upper(p_currency), v_price, v_cost, coalesce(p_track_stock, false))$o$,
  $n$insert into public.products(org_id, sku, name, currency, price_minor, cost_minor, track_stock, stock_undecided)
    values (p_org, btrim(p_sku), btrim(p_name), upper(p_currency), v_price, v_cost, coalesce(p_track_stock, false), not coalesce(p_track_stock, false))$n$);
select pg_temp.patch_0094('upsert_quick_product', $o$insert into public.products(org_id,sku,name,currency,price_minor,cost_minor,track_stock)
    values(p_org,v_sku,btrim(p_name),upper(p_currency),v_price,v_cost,coalesce(p_track_stock,false))$o$,
  $n$insert into public.products(org_id,sku,name,currency,price_minor,cost_minor,track_stock,stock_undecided)
    values(p_org,v_sku,btrim(p_name),upper(p_currency),v_price,v_cost,coalesce(p_track_stock,false),not coalesce(p_track_stock,false))$n$);
select pg_temp.patch_0094('post_purchase_invoice', $o$      and p.id in (select product_id from public.invoice_lines where invoice_id=p_invoice)
    order by p.id for update;
$o$, $n$      and p.id in (select product_id from public.invoice_lines where invoice_id=p_invoice)
    order by p.id for update;
  update public.products p set track_stock=true, stock_undecided=false
    where p.org_id=v_inv.org_id and p.stock_undecided and not p.track_stock
      and p.id in (select product_id from public.invoice_lines where invoice_id=p_invoice);
$n$);

-- 2.
select pg_temp.patch_0094('post_journal_entry', $o$    return v_old_id;
  end if;
$o$, $n$    return v_old_id;
  end if;
  if p_date > public.shop_today() + 1 then
    raise exception 'the date is in the future' using errcode = '22023';
  end if;
$n$);
select pg_temp.patch_0094('set_exchange_rate', $o$  if v_rate <= 0 then raise exception 'invalid exchange rate' using errcode = '22023'; end if;
$o$, $n$  if v_rate <= 0 then raise exception 'invalid exchange rate' using errcode = '22023'; end if;
  if p_date > public.shop_today() + 1 then raise exception 'the date is in the future' using errcode = '22023'; end if;
$n$);

select pg_temp.patch_0094('cancel_date', $o$coalesce(p_not_before, '-infinity'::date)$o$, $n$least(coalesce(p_not_before, '-infinity'::date), public.shop_today() + 1)$n$);
select pg_temp.patch_0094('reverse_journal_entry', $o$
begin
$o$, $n$
begin
  if p_date > public.shop_today() + 1 then raise exception 'the date is in the future' using errcode = '22023'; end if;
$n$);

-- 3.
select pg_temp.patch_0094('close_books', $o$p_through > public.shop_today() then
    raise exception 'closing date must be today or earlier'$o$, $n$p_through >= public.shop_today() then
    raise exception 'closing date must be before today'$n$);

-- 4.
select pg_temp.patch_0094('barcode_stock_in', $o$if v_settings.inventory_account_id is null or v_settings.payable_account_id is null then
        raise exception 'inventory or payable account is not configured'$o$, $n$if v_settings.inventory_account_id is null then
        raise exception 'inventory account is not configured'$n$);
select pg_temp.patch_0094('barcode_stock_in', $o$jsonb_build_object('account_id',v_settings.payable_account_id,$o$, $n$jsonb_build_object('account_id',public.owner_equity_account(p_org),$n$);

-- 5.
select pg_temp.patch_0094('list_journal_entries_page', $o$  v_total bigint;
$o$, $n$  v_total bigint;
  v_accounts uuid[];
$n$);
select pg_temp.patch_0094('list_journal_entries_page', $o$          select 1 from public.journal_lines sl
          join public.accounts sa on sa.id=sl.account_id and sa.org_id=sl.org_id
          where sl.entry_id=e.id and sl.org_id=e.org_id
            and (sa.name ilike '%'||btrim(p_search)||'%' or sa.code ilike '%'||btrim(p_search)||'%')
$o$, $n$          select 1 from public.journal_lines sl
          where sl.entry_id=e.id and sl.account_id=any(v_accounts)
$n$, 2);
select pg_temp.patch_0094('list_journal_entries_page', $o$  with filtered as (
    select e.id,e.entry_date,e.memo,e.created_at
    from public.journal_entries e
    where e.org_id=p_org
      and (p_from is null or e.entry_date>=p_from)
      and (p_to is null or e.entry_date<=p_to)
      and (nullif(btrim(p_search),'') is null
        or coalesce(e.memo,'') ilike '%'||btrim(p_search)||'%'
        or e.id::text ilike '%'||btrim(p_search)||'%'
        or exists (
          select 1 from public.journal_lines sl
          where sl.entry_id=e.id and sl.account_id=any(v_accounts)
        ))
  )
  select count(*)$o$, $n$  select coalesce(array_agg(sa.id),'{}') into v_accounts from public.accounts sa
  where sa.org_id=p_org and nullif(btrim(p_search),'') is not null
    and (sa.name ilike '%'||btrim(p_search)||'%' or sa.code ilike '%'||btrim(p_search)||'%');

  with filtered as (
    select e.id,e.entry_date,e.memo,e.created_at
    from public.journal_entries e
    where e.org_id=p_org
      and (p_from is null or e.entry_date>=p_from)
      and (p_to is null or e.entry_date<=p_to)
      and (nullif(btrim(p_search),'') is null
        or coalesce(e.memo,'') ilike '%'||btrim(p_search)||'%'
        or e.id::text ilike '%'||btrim(p_search)||'%'
        or exists (
          select 1 from public.journal_lines sl
          where sl.entry_id=e.id and sl.account_id=any(v_accounts)
        ))
  )
  select count(*)$n$);

-- 6. The first thing every money operation does, so the order of all its other locks no longer matters.
do $do$
declare r record; f text; org text; n int;
begin
  for r in select p.oid, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in (
    'barcode_stock_in', 'cancel_contact_payment', 'cancel_purchase', 'create_contact', 'post_contact_payment', 'post_journal_entry_safe',
    'post_purchase_invoice', 'post_sales_invoice_pro', 'post_smart_debt_in', 'post_smart_expense', 'receive_linked_payment', 'set_exchange_rate', 'record_cash_count',
    'record_inventory_adjustment', 'record_opening_stock', 'record_owner_funded_purchase', 'record_purchase_return', 'record_sales_return',
    'record_shop_trade', 'reverse_journal_entry', 'switch_shop_to_lira', 'transfer_cashbox_balance', 'transfer_inventory_between_branches') loop
    org := case r.proname
      when 'post_contact_payment' then '(select org_id from public.contacts where id = p_contact)'
      when 'post_purchase_invoice' then '(select org_id from public.invoices where id = p_invoice)'
      when 'post_sales_invoice_pro' then '(select org_id from public.invoices where id = p_invoice)'
      when 'reverse_journal_entry' then '(select org_id from public.journal_entries where id = p_entry)'
      else 'p_org' end;
    f := pg_get_functiondef(r.oid);
    n := strpos(f, E'\nbegin\n');
    if n = 0 then raise exception 'no body start in %', r.proname; end if;
    execute substr(f, 1, n + 6) || '  perform pg_advisory_xact_lock(hashtextextended(' || org || '::text || '':shop'', 53));' || E'\n' || substr(f, n + 7);
  end loop;
end $do$;

-- 7.
do $do$
declare f text; g text;
begin
  select pg_get_functiondef(oid) into strict f from pg_proc where pronamespace = 'public'::regnamespace and proname = 'save_product';
  g := replace(f, 'p_min_qty_milli text)', 'p_min_qty_milli text, p_key text DEFAULT NULL::text)');
  if g = f then raise exception 'save_product: arguments not found'; end if;
  f := g;
  g := replace(f, $o$  if v_sku is not null and exists ($o$, $n$  if p_key is not null and p_id is null then
    if length(btrim(p_key)) not between 8 and 120 then raise exception 'invalid idempotency key' using errcode = '22023'; end if;
    perform pg_advisory_xact_lock(hashtextextended(p_org::text || ':' || p_key, 52));
    select (result->>'id')::uuid into v_id from public.operation_requests where org_id = p_org and idempotency_key = p_key and operation = 'save_product';
    if found then return v_id; end if;
  end if;

  if v_sku is not null and exists ($n$);
  if g = f then raise exception 'save_product: barcode check not found'; end if;
  f := g;
  g := replace(f, $o$            coalesce(p_track_stock, true), v_cat, p_min_qty_milli::bigint)
    returning id into v_id;
$o$, $n$            coalesce(p_track_stock, true), v_cat, p_min_qty_milli::bigint)
    returning id into v_id;
    if p_key is not null then
      insert into public.operation_requests(org_id, idempotency_key, operation, request_hash, result, created_by)
        values (p_org, p_key, 'save_product', extensions.digest(convert_to(btrim(p_name), 'UTF8'), 'sha256'), jsonb_build_object('id', v_id), auth.uid());
    end if;
$n$);
  if g = f then raise exception 'save_product: insert not found'; end if;
  drop function public.save_product(uuid, uuid, text, text, text, text, text, text, text, boolean, text);
  execute g;
end $do$;
revoke all on function public.save_product(uuid, uuid, text, text, text, text, text, text, text, boolean, text, text) from public, anon;
grant execute on function public.save_product(uuid, uuid, text, text, text, text, text, text, text, boolean, text, text) to authenticated, service_role;

-- 8.
select pg_temp.patch_0094('get_operation_result', $o$  return v;
$o$, $n$  if v is null then
    select jsonb_build_object('journal_entry_id', e.id) into v from public.journal_entries e
    where e.org_id = p_org and (e.idempotency_key = p_key or starts_with(e.idempotency_key, p_key || ':')) limit 1;
  end if;
  return v;
$n$);

commit;
