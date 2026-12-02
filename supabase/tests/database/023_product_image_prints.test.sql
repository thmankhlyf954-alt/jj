-- pgTAP: image prints — save replaces, validation, roles, tenant scope, signature, hidden items.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function public.test_as(u uuid) returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', u::text, true);
  set local role authenticated;
end $$;

-- A valid print: 128 bytes of int8 as base64, and a scale.
create function public.test_print(seed int) returns jsonb language sql as $$
  select jsonb_build_object('vec', encode(decode(repeat(lpad(to_hex(seed % 256), 2, '0'), 128), 'hex'), 'base64'), 'scale', 0.01)
$$;
grant execute on function public.test_print(int) to authenticated;

insert into auth.users(id, email) values
 ('c7000000-0000-0000-0000-000000000001', 'owner@t70.local'),
 ('c7000000-0000-0000-0000-000000000002', 'cashier@t70.local'),
 ('c7000000-0000-0000-0000-000000000003', 'viewer@t70.local'),
 ('c7000000-0000-0000-0000-000000000004', 'owner-b@t70.local');
insert into organizations(id, name, base_currency) values
 ('a7000000-0000-0000-0000-000000000001', 'Img A', 'USD'), ('b7000000-0000-0000-0000-000000000001', 'Img B', 'USD');
insert into memberships(org_id, user_id, role) values
 ('a7000000-0000-0000-0000-000000000001', 'c7000000-0000-0000-0000-000000000001', 'owner'),
 ('a7000000-0000-0000-0000-000000000001', 'c7000000-0000-0000-0000-000000000002', 'cashier'),
 ('a7000000-0000-0000-0000-000000000001', 'c7000000-0000-0000-0000-000000000003', 'viewer'),
 ('b7000000-0000-0000-0000-000000000001', 'c7000000-0000-0000-0000-000000000004', 'owner');
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp) values
 ('f7000000-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001','P-1','Brake pad','USD',1000,600,0),
 ('f7000000-0000-0000-0000-000000000002','a7000000-0000-0000-0000-000000000001','P-2','Oil filter','USD',500,300,0),
 ('f7000000-0000-0000-0000-000000000003','b7000000-0000-0000-0000-000000000001','P-1','Other shop item','USD',500,300,0);

create temp table r(k text primary key, v text);
grant all on r to authenticated;

-- 1. The owner saves three photos of an item.
select public.test_as('c7000000-0000-0000-0000-000000000001');
select is(public.save_product_image_prints('a7000000-0000-0000-0000-000000000001','f7000000-0000-0000-0000-000000000001','mobilenet_v2_100_224',
  jsonb_build_array(public.test_print(1), public.test_print(2), public.test_print(3))), 3, 'owner saves three prints');
select is((select count(*)::int from product_image_prints where product_id='f7000000-0000-0000-0000-000000000001'), 3, 'three prints stored');
select is((select length(vec) from product_image_prints limit 1), 128, 'the vector is stored as bytes');
insert into r select 'sig1', public.product_image_prints_signature('a7000000-0000-0000-0000-000000000001','mobilenet_v2_100_224');
select ok((select v from r where k='sig1') like '3:%', 'signature counts the prints');

-- 2. Saving again replaces, never adds.
select is(public.save_product_image_prints('a7000000-0000-0000-0000-000000000001','f7000000-0000-0000-0000-000000000001','mobilenet_v2_100_224',
  jsonb_build_array(public.test_print(4), public.test_print(5))), 2, 'saving again');
select is((select count(*)::int from product_image_prints where product_id='f7000000-0000-0000-0000-000000000001'), 2, 'the new set replaces the old one');
insert into r select 'sig2', public.product_image_prints_signature('a7000000-0000-0000-0000-000000000001','mobilenet_v2_100_224');
select isnt((select v from r where k='sig2'), (select v from r where k='sig1'), 'signature changes when prints change');
select is(public.product_image_prints_signature('a7000000-0000-0000-0000-000000000001','mobilenet_v2_100_224'), (select v from r where k='sig2'), 'and is stable otherwise');

-- 3. The list returns base64 that decodes back to the same bytes.
select is((select count(*)::int from public.list_product_image_prints('a7000000-0000-0000-0000-000000000001','mobilenet_v2_100_224')), 2, 'list returns the prints');
select is((select decode(vec, 'base64') from public.list_product_image_prints('a7000000-0000-0000-0000-000000000001','mobilenet_v2_100_224') limit 1),
  (select vec from product_image_prints where product_id='f7000000-0000-0000-0000-000000000001' order by id limit 1), 'base64 round-trips');
select is((select count(*)::int from public.list_product_image_prints('a7000000-0000-0000-0000-000000000001','other_model')), 0, 'another model sees nothing');

-- 4. Validation.
select throws_ok($$select public.save_product_image_prints('a7000000-0000-0000-0000-000000000001','f7000000-0000-0000-0000-000000000002','mobilenet_v2_100_224','[]')$$,
  '22023', null, 'at least one photo');
select throws_ok($$select public.save_product_image_prints('a7000000-0000-0000-0000-000000000001','f7000000-0000-0000-0000-000000000002','mobilenet_v2_100_224',
  jsonb_build_array(public.test_print(1),public.test_print(1),public.test_print(1),public.test_print(1),public.test_print(1),public.test_print(1)))$$,
  '22023', null, 'at most five photos');
select throws_ok($$select public.save_product_image_prints('a7000000-0000-0000-0000-000000000001','f7000000-0000-0000-0000-000000000002','Bad Model!',jsonb_build_array(public.test_print(1)))$$,
  '22023', null, 'model name is checked');
select throws_ok($$select public.save_product_image_prints('a7000000-0000-0000-0000-000000000001','f7000000-0000-0000-0000-000000000002','mobilenet_v2_100_224','[{"vec":"AAAA","scale":0.01}]')$$,
  '22023', null, 'too short a vector is rejected');
select throws_ok($$select public.save_product_image_prints('a7000000-0000-0000-0000-000000000001','f7000000-0000-0000-0000-000000000002','mobilenet_v2_100_224','[{"vec":"%%%not base64","scale":0.01}]')$$,
  '22023', null, 'bad base64 is rejected');
select throws_ok($$select public.save_product_image_prints('a7000000-0000-0000-0000-000000000001','f7000000-0000-0000-0000-000000000002','mobilenet_v2_100_224',
  jsonb_build_array(jsonb_set(public.test_print(1), '{scale}', '0')))$$, '22023', null, 'zero scale is rejected');
select throws_ok($$select public.save_product_image_prints('a7000000-0000-0000-0000-000000000001','f7000000-0000-0000-0000-000000000002','mobilenet_v2_100_224',
  jsonb_build_array(jsonb_set(public.test_print(1), '{scale}', '"NaN"')))$$, '22023', null, 'NaN scale is rejected');
select throws_ok($$select public.save_product_image_prints('a7000000-0000-0000-0000-000000000001','f7000000-0000-0000-0000-000000000002','mobilenet_v2_100_224',
  jsonb_build_array(jsonb_build_object('vec', encode(decode(repeat('01', 256), 'hex'), 'base64'), 'scale', 0.01)))$$,
  '22023', null, 'a vector of another length than the model''s other prints is rejected');
select is((select count(*)::int from product_image_prints where product_id='f7000000-0000-0000-0000-000000000002'), 0, 'a rejected save leaves nothing behind');

-- 5. Tenant scope: an item of another organization, and the other organization's owner.
select throws_ok($$select public.save_product_image_prints('a7000000-0000-0000-0000-000000000001','f7000000-0000-0000-0000-000000000003','mobilenet_v2_100_224',jsonb_build_array(public.test_print(1)))$$,
  '22023', null, 'an item of another organization is rejected');
select public.test_as('c7000000-0000-0000-0000-000000000004');
select throws_ok($$select public.save_product_image_prints('a7000000-0000-0000-0000-000000000001','f7000000-0000-0000-0000-000000000001','mobilenet_v2_100_224',jsonb_build_array(public.test_print(1)))$$,
  '42501', null, 'another organization cannot save');
select throws_ok($$select public.list_product_image_prints('a7000000-0000-0000-0000-000000000001','mobilenet_v2_100_224')$$, '42501', null, 'nor list');
select throws_ok($$select public.clear_product_image_prints('a7000000-0000-0000-0000-000000000001','f7000000-0000-0000-0000-000000000001')$$, '42501', null, 'nor clear');
select is((select count(*)::int from product_image_prints), 0, 'and reads no rows through RLS');

-- 6. Roles: the cashier and the viewer read (to recognise when selling) but cannot change.
select public.test_as('c7000000-0000-0000-0000-000000000002');
select is((select count(*)::int from public.list_product_image_prints('a7000000-0000-0000-0000-000000000001','mobilenet_v2_100_224')), 2, 'cashier lists prints');
select throws_ok($$select public.save_product_image_prints('a7000000-0000-0000-0000-000000000001','f7000000-0000-0000-0000-000000000002','mobilenet_v2_100_224',jsonb_build_array(public.test_print(1)))$$,
  '42501', null, 'cashier cannot save prints');
select throws_ok($$insert into product_image_prints(org_id, product_id, model, vec, scale, created_by)
  values ('a7000000-0000-0000-0000-000000000001','f7000000-0000-0000-0000-000000000002','m', decode(repeat('01',128),'hex'), 0.01, 'c7000000-0000-0000-0000-000000000002')$$,
  '42501', null, 'no direct insert');
select public.test_as('c7000000-0000-0000-0000-000000000003');
select is((select count(*)::int from product_image_prints), 2, 'viewer reads prints through RLS');
select throws_ok($$select public.clear_product_image_prints('a7000000-0000-0000-0000-000000000001','f7000000-0000-0000-0000-000000000001')$$, '42501', null, 'viewer cannot clear');
select throws_ok($$delete from product_image_prints$$, '42501', null, 'no direct delete');

-- 7. A hidden item drops out of the list and the signature.
reset role;
update products set is_active = false where id = 'f7000000-0000-0000-0000-000000000001';
select public.test_as('c7000000-0000-0000-0000-000000000001');
select is((select count(*)::int from public.list_product_image_prints('a7000000-0000-0000-0000-000000000001','mobilenet_v2_100_224')), 0, 'prints of a hidden item are not listed');
select is(public.product_image_prints_signature('a7000000-0000-0000-0000-000000000001','mobilenet_v2_100_224'), '0:', 'and the signature follows');
reset role;
update products set is_active = true where id = 'f7000000-0000-0000-0000-000000000001';

-- 8. Clearing removes the item's prints.
select public.test_as('c7000000-0000-0000-0000-000000000001');
select is(public.clear_product_image_prints('a7000000-0000-0000-0000-000000000001','f7000000-0000-0000-0000-000000000001'), 2, 'owner clears the prints');
select is((select count(*)::int from product_image_prints), 0, 'nothing left');

-- 9. Anonymous callers.
reset role;
select ok(not has_function_privilege('anon', 'public.list_product_image_prints(uuid, text)', 'execute'), 'anon cannot list prints');
select ok(not has_function_privilege('anon', 'public.save_product_image_prints(uuid, uuid, text, jsonb)', 'execute'), 'anon cannot save prints');

select * from finish();
rollback;
