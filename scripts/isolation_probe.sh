#!/usr/bin/env bash
# Probes tenant isolation on a Supabase database that holds real data (the validation copy).
# Everything runs in ONE transaction that is rolled back: nothing is left behind.
# As a fresh user B with a brand-new organization, and then as anon, it counts rows of every
# public table/view that role may SELECT and fails if any row of another organization is visible.
set -euo pipefail
: "${DB_URL:?}"
B=d1500000-0000-0000-0000-00000000000b

probe() {  # $1 = label
cat <<SQL
do \$\$
declare r record; n bigint; g bigint; fails int := coalesce(nullif(current_setting('iso.fails', true), ''), '0')::int;
        orgb uuid := nullif(current_setting('iso.org_b', true), '')::uuid; has_org boolean;
begin
  for r in
    select c.oid, c.relname from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
    where ns.nspname = 'public' and c.relkind in ('r','v','m','p')
      and has_table_privilege(current_user, c.oid, 'SELECT')
    order by c.relname
  loop
    select exists (select 1 from pg_attribute where attrelid = r.oid and attname = 'org_id' and not attisdropped) into has_org;
    begin
      if has_org then
        execute format('select count(*) filter (where org_id is not null and org_id is distinct from \$1), count(*) filter (where org_id is null) from public.%I', r.relname)
          into n, g using orgb;
        if n > 0 then
          fails := fails + 1;
          raise notice 'ISO|FAIL|$1|%|% rows of another organization visible', r.relname, n;
        elsif g > 0 then
          raise notice 'ISO|review|$1|%|% global rows (org_id null)', r.relname, g;
        else
          raise notice 'ISO|ok|$1|%', r.relname;
        end if;
      elsif r.relname = 'organizations' then
        execute 'select count(*) from public.organizations where id is distinct from \$1' into n using orgb;
        if n > 0 then
          fails := fails + 1;
          raise notice 'ISO|FAIL|$1|organizations|% other organizations visible', n;
        else
          raise notice 'ISO|ok|$1|organizations';
        end if;
      else
        execute format('select count(*) from public.%I', r.relname) into n;
        raise notice 'ISO|review|$1|%|% rows visible (no org_id column)', r.relname, n;
      end if;
    exception when others then
      raise notice 'ISO|blocked|$1|%|%', r.relname, sqlstate;
    end;
  end loop;
  perform set_config('iso.fails', fails::text, true);
end \$\$;
SQL
}

{
cat <<SQL
\set ON_ERROR_STOP on
begin;
insert into auth.users(id, email) values ('$B', 'isolation-probe-b@test.local');
select set_config('request.jwt.claims', json_build_object('sub', '$B', 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', '$B', true);
set local role authenticated;
select set_config('iso.org_b', public.create_organization('Isolation Probe B', 'USD')::text, true);
SQL
probe authenticated
cat <<SQL
reset role;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select set_config('request.jwt.claim.sub', '', true);
set local role anon;
SQL
probe anon
cat <<SQL
reset role;
do \$\$ declare f record; begin
  for f in select p.proname from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
           where ns.nspname = 'public' and p.prosecdef and has_function_privilege('anon', p.oid, 'EXECUTE')
           order by 1
  loop raise notice 'ISO|review|anon-exec|%|security definer function executable by anon', f.proname; end loop;
end \$\$;
select 'ISO_FAILS=' || current_setting('iso.fails', true);
rollback;
SQL
} | psql "$DB_URL" -X -q -At 2>&1 | sed -n 's/^.*NOTICE:  //p; /^ISO_FAILS=/p' | tee isolation.log

fails=$(sed -n 's/^ISO_FAILS=//p' isolation.log)
[ -n "$fails" ] || { echo "probe did not finish"; exit 1; }
echo "Failures: $fails"
[ "$fails" = "0" ]
