-- 0059: image prints (بصمات الصور) for recognising an item from a photo on the phone.
--
-- The phone computes a feature vector from each photo with a small on-device model and stores
-- only that vector here, never the photo. A vector is L2-normalised, then quantised to signed
-- 8-bit values with one scale per vector: value_i ~= int8_i * scale. `model` names the model
-- that produced it, so vectors from different models are never compared.
--
-- Nothing here touches money, stock or the ledger: a match only suggests items, and the seller
-- confirms one before it is added to a sale.

create table public.product_image_prints (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  product_id uuid not null,
  model text not null check (model ~ '^[a-z0-9_.-]{1,64}$'),
  vec bytea not null check (length(vec) between 64 and 2048),
  scale real not null check (scale > 0 and scale < 'Infinity'::real),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  foreign key (product_id, org_id) references public.products(id, org_id) on delete cascade
);
create index product_image_prints_org_model_idx on public.product_image_prints(org_id, model);
create index product_image_prints_product_idx on public.product_image_prints(product_id, org_id);

alter table public.product_image_prints enable row level security;
revoke all on public.product_image_prints from public, anon, authenticated;
grant select on public.product_image_prints to authenticated;
create policy product_image_prints_read on public.product_image_prints for select to authenticated
  using (public.has_role(org_id, array['owner','admin','accountant','cashier','viewer']::public.member_role[]));
-- Writes go only through the functions below.

-- ---------------------------------------------------------------- save (replace) one item's prints
-- Replaces every print of this item for this model with the given ones (1 to 5), in one
-- transaction. Repeating the same call leaves the same state, so a retry cannot duplicate.
-- p_prints: [{"vec": "<base64 of int8 bytes>", "scale": 0.0123}, ...]
create function public.save_product_image_prints(p_org uuid, p_product uuid, p_model text, p_prints jsonb)
returns integer language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_item jsonb;
  v_vec bytea;
  v_scale real;
  v_len integer;
  v_count integer;
begin
  if v_uid is null or not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_model is null or p_model !~ '^[a-z0-9_.-]{1,64}$' then
    raise exception 'invalid image model' using errcode = '22023';
  end if;
  if p_prints is null or jsonb_typeof(p_prints) <> 'array' then
    raise exception 'invalid image prints' using errcode = '22023';
  end if;
  v_count := jsonb_array_length(p_prints);
  if v_count < 1 or v_count > 5 then
    raise exception 'between 1 and 5 photos per item' using errcode = '22023';
  end if;
  -- Lock the item row: two phones saving photos of one item at once end with one set, not a mix.
  perform 1 from public.products where id = p_product and org_id = p_org for no key update;
  if not found then raise exception 'product must belong to this organization' using errcode = '22023'; end if;

  delete from public.product_image_prints where org_id = p_org and product_id = p_product and model = p_model;
  for v_item in select value from jsonb_array_elements(p_prints) loop
    begin
      v_vec := decode(v_item->>'vec', 'base64');
      v_scale := (v_item->>'scale')::real;
    exception when others then
      raise exception 'invalid image prints' using errcode = '22023';
    end;
    if v_vec is null or length(v_vec) < 64 or length(v_vec) > 2048 or v_scale is null
       or v_scale <= 0 or v_scale >= 'Infinity'::real then  -- NaN sorts above Infinity in Postgres
      raise exception 'invalid image prints' using errcode = '22023';
    end if;
    if v_len is not null and length(v_vec) <> v_len then
      raise exception 'invalid image prints' using errcode = '22023';
    end if;
    v_len := length(v_vec);
    insert into public.product_image_prints(org_id, product_id, model, vec, scale, created_by)
    values (p_org, p_product, p_model, v_vec, v_scale, v_uid);
  end loop;
  -- Every print of one model has one length, across the organization.
  if exists (select 1 from public.product_image_prints
             where org_id = p_org and model = p_model and length(vec) <> v_len) then
    raise exception 'invalid image prints' using errcode = '22023';
  end if;
  return v_count;
end $$;
revoke all on function public.save_product_image_prints(uuid, uuid, text, jsonb) from public, anon;
grant execute on function public.save_product_image_prints(uuid, uuid, text, jsonb) to authenticated;

-- ---------------------------------------------------------------- clear one item's prints
create function public.clear_product_image_prints(p_org uuid, p_product uuid)
returns integer language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_count integer;
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  delete from public.product_image_prints where org_id = p_org and product_id = p_product;
  get diagnostics v_count = row_count;
  return v_count;
end $$;
revoke all on function public.clear_product_image_prints(uuid, uuid) from public, anon;
grant execute on function public.clear_product_image_prints(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------- read for the phone
-- A short signature of the organization's prints for one model: the phone keeps its copy and
-- downloads again only when the signature changes (a print added, replaced or removed).
create function public.product_image_prints_signature(p_org uuid, p_model text)
returns text language plpgsql stable security definer set search_path = public, extensions, pg_temp as $$
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant','cashier','viewer']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- Same rows as list_product_image_prints, so hiding an item also changes the signature.
  return (select count(*)::text || ':' || coalesce(md5(string_agg(p.id::text, ',' order by p.id)), '')
          from public.product_image_prints p
          join public.products pr on pr.id = p.product_id and pr.org_id = p.org_id
          where p.org_id = p_org and p.model = p_model and pr.is_active);
end $$;
revoke all on function public.product_image_prints_signature(uuid, text) from public, anon;
grant execute on function public.product_image_prints_signature(uuid, text) to authenticated;

-- Every print of active items for one model, with the vector as base64 (smaller than hex).
create function public.list_product_image_prints(p_org uuid, p_model text)
returns table(id uuid, product_id uuid, vec text, scale real)
language plpgsql stable security definer set search_path = public, extensions, pg_temp as $$
begin
  if auth.uid() is null or not public.has_role(p_org, array['owner','admin','accountant','cashier','viewer']::public.member_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
    select p.id, p.product_id, replace(encode(p.vec, 'base64'), E'\n', ''), p.scale
    from public.product_image_prints p
    join public.products pr on pr.id = p.product_id and pr.org_id = p.org_id
    where p.org_id = p_org and p.model = p_model and pr.is_active
    order by p.product_id, p.id;
end $$;
revoke all on function public.list_product_image_prints(uuid, text) from public, anon;
grant execute on function public.list_product_image_prints(uuid, text) to authenticated;
