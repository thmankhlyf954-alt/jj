-- 0075: two fixes found by the independent review of 0074 (no data is changed).
--
-- 1. post_smart_expense and post_debt_collection chose the shop-wide cash box before the branch's
--    own box: `order by (branch_id = p_branch) desc` puts NULL (shop-wide) first. Sales, purchases,
--    payments and the app use the branch box, so an expense could leave from another drawer.
--    Now the branch box comes first, as everywhere else (`nulls last`).
-- 2. upsert_quick_product overwrote an existing item's selling price with 0 when a purchase typed
--    the item's name by hand (a purchase sends price 0). A 0 now keeps the price already there,
--    as upsert_barcode_product already did.

create or replace function public.post_smart_expense(p_org uuid, p_branch uuid, p_date date, p_currency text, p_amount_minor text, p_memo text, p_key text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'extensions', 'auth', 'pg_temp'
AS $function$
declare v_amount bigint; v_expense uuid; v_cash uuid; v_lines jsonb;
begin
  if auth.uid() is null or not public.has_role(p_org,array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if p_amount_minor is null or p_amount_minor !~ '^[1-9][0-9]{0,18}$' then raise exception 'expense must be positive' using errcode='22023'; end if;
  v_amount:=p_amount_minor::bigint;
  if not exists(select 1 from public.branches where id=p_branch and org_id=p_org) then raise exception 'invalid branch' using errcode='22023'; end if;
  if not exists(select 1 from public.organization_currencies where org_id=p_org and currency_code=upper(p_currency) and enabled) then raise exception 'currency is not enabled' using errcode='22023'; end if;
  select id into v_expense from public.accounts where org_id=p_org and type='expense' and is_active
  order by case when code='6000' then 0 else 1 end,code limit 1;
  select account_id into v_cash from public.cashboxes
  where org_id=p_org and currency=upper(p_currency) and (branch_id=p_branch or branch_id is null)
  order by (branch_id=p_branch) desc nulls last limit 1;
  if v_expense is null or v_cash is null then raise exception 'expense account or matching cashbox is not configured' using errcode='22023'; end if;
  v_lines:=jsonb_build_array(
    jsonb_build_object('account_id',v_expense,'currency',upper(p_currency),'debit',v_amount::text,'credit','0'),
    jsonb_build_object('account_id',v_cash,'currency',upper(p_currency),'debit','0','credit',v_amount::text)
  );
  return public.post_journal_entry(p_org,p_branch,p_date,coalesce(nullif(btrim(p_memo),''),'مصروف ذكي'),p_key,v_lines);
end;
$function$;

create or replace function public.post_debt_collection(p_org uuid, p_branch uuid, p_contact uuid, p_date date, p_amount_minor text, p_key text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'extensions', 'auth', 'pg_temp'
AS $function$
declare v_currency text; v_cashbox uuid;
begin
  if auth.uid() is null or not public.has_role(p_org,array['owner','admin','accountant','cashier']::public.member_role[]) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  select currency into v_currency from public.contacts where id=p_contact and org_id=p_org;
  if not found then raise exception 'contact not found' using errcode='P0002'; end if;
  select id into v_cashbox from public.cashboxes
  where org_id=p_org and currency=v_currency and (branch_id=p_branch or branch_id is null)
  order by (branch_id=p_branch) desc nulls last limit 1;
  if v_cashbox is null then raise exception 'matching cashbox not found' using errcode='22023'; end if;
  return public.post_contact_payment(p_contact,'receivable',p_branch,v_cashbox,v_currency,p_amount_minor,p_date,p_key);
end;
$function$;

create or replace function public.upsert_quick_product(p_org uuid, p_name text, p_currency text, p_price_minor text, p_cost_minor text, p_track_stock boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'extensions', 'auth', 'pg_temp'
AS $function$
declare v_id uuid; v_sku text; v_price bigint; v_cost bigint;
begin
  if auth.uid() is null or not public.has_role(p_org,array['owner','admin','accountant','cashier']::public.member_role[]) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if p_name is null or length(btrim(p_name)) not between 1 and 200
     or p_currency is null or p_price_minor is null or p_cost_minor is null
     or p_price_minor !~ '^(0|[1-9][0-9]{0,18})$'
     or p_cost_minor !~ '^(0|[1-9][0-9]{0,18})$' then
    raise exception 'invalid product name or amount' using errcode='22023';
  end if;
  v_price:=p_price_minor::bigint; v_cost:=p_cost_minor::bigint;
  if not exists(select 1 from public.organization_currencies where org_id=p_org and currency_code=upper(p_currency) and enabled) then
    raise exception 'product currency is not enabled for this organization' using errcode='22023';
  end if;
  select id into v_id from public.products
  where org_id=p_org and currency=upper(p_currency) and lower(name)=lower(btrim(p_name))
  order by is_active desc,id limit 1 for update;
  if v_id is not null then
    update public.products set price_minor=case when v_price>0 then v_price else public.products.price_minor end,cost_minor=case when v_cost>0 then v_cost else public.products.cost_minor end,
      track_stock=(public.products.track_stock or coalesce(p_track_stock,false)),is_active=true
    where id=v_id and org_id=p_org;
  else
    v_sku:='QK-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,12));
    insert into public.products(org_id,sku,name,currency,price_minor,cost_minor,track_stock)
    values(p_org,v_sku,btrim(p_name),upper(p_currency),v_price,v_cost,coalesce(p_track_stock,false))
    returning id into v_id;
  end if;
  return jsonb_build_object('id',v_id);
end;
$function$;

revoke all on function public.post_smart_expense(uuid,uuid,date,text,text,text,text) from public, anon;
grant execute on function public.post_smart_expense(uuid,uuid,date,text,text,text,text) to authenticated;
revoke all on function public.post_debt_collection(uuid,uuid,uuid,date,text,text) from public, anon;
grant execute on function public.post_debt_collection(uuid,uuid,uuid,date,text,text) to authenticated;
revoke all on function public.upsert_quick_product(uuid,text,text,text,text,boolean) from public, anon;
grant execute on function public.upsert_quick_product(uuid,text,text,text,text,boolean) to authenticated;
