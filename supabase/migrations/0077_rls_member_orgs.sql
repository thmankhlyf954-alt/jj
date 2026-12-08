-- 0077: faster row-level security on the large tables, with the same rules.
--
-- Every policy wrote `has_role(org_id, roles)`. has_role is a SECURITY DEFINER SQL function, so
-- Postgres cannot inline it and calls it once per row: 24k stock movements meant 24k membership
-- lookups (~110 ms for the stock screen at 30k operations).
--
-- The same check becomes `org_id in (select public.member_org_ids(roles))`: the user's
-- organizations for those roles are read once per query and matched with a hash. The result
-- is identical (a row is visible exactly when has_role would say true). Policies are rewritten
-- in place, so their names, commands and roles do not change.
begin;

-- Each ALTER POLICY locks its table until commit: give up quickly on a busy table instead of
-- queueing behind live writes (the migration can simply be run again).
set local lock_timeout = '5s';

create or replace function public.member_org_ids(p_roles public.member_role[])
returns setof uuid
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $function$
  select m.org_id
  from public.memberships m
  where m.user_id = (select auth.uid())
    and m.role = any (p_roles)
$function$;

revoke all on function public.member_org_ids(public.member_role[]) from public, anon;
grant execute on function public.member_org_ids(public.member_role[]) to authenticated, service_role;

comment on function public.member_org_ids(public.member_role[]) is
  'Organizations where the signed-in user holds one of the roles. Used by RLS as org_id in (select …), read once per query.';

do $rewrite$
declare
  p record;
  pat constant text := 'has_role\(org_id, (ARRAY\[[^]]*\])\)';
  rep constant text := '(org_id IN ( SELECT public.member_org_ids(\1)))';
  v_using text;
  v_check text;
  n int := 0;
begin
  for p in
    select schemaname, tablename, policyname, qual, with_check
    from pg_policies
    where schemaname = 'public'
      and (coalesce(qual, '') ~ pat or coalesce(with_check, '') ~ pat)
  loop
    v_using := case when p.qual is null then null else regexp_replace(p.qual, pat, rep, 'g') end;
    v_check := case when p.with_check is null then null else regexp_replace(p.with_check, pat, rep, 'g') end;
    if v_using is not null and v_check is not null then
      execute format('alter policy %I on %I.%I using (%s) with check (%s)', p.policyname, p.schemaname, p.tablename, v_using, v_check);
    elsif v_using is not null then
      execute format('alter policy %I on %I.%I using (%s)', p.policyname, p.schemaname, p.tablename, v_using);
    else
      execute format('alter policy %I on %I.%I with check (%s)', p.policyname, p.schemaname, p.tablename, v_check);
    end if;
    n := n + 1;
  end loop;
  if exists (select 1 from pg_policies where schemaname = 'public'
             and (coalesce(qual, '') ~ pat or coalesce(with_check, '') ~ pat)) then
    raise exception 'policies still call has_role(org_id, …) after the rewrite';
  end if;
  raise notice 'rewrote % policies', n;
end
$rewrite$;

commit;
