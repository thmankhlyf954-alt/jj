-- pgTAP: Data API roles cannot TRUNCATE public tables (migration 0049).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select is(
  (select count(*) from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
      and has_table_privilege('anon', c.oid, 'TRUNCATE'))::int,
  0,
  'anon cannot TRUNCATE any existing public table'
);
select is(
  (select count(*) from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
      and has_table_privilege('authenticated', c.oid, 'TRUNCATE'))::int,
  0,
  'authenticated cannot TRUNCATE any existing public table'
);

-- Tables created after the migration must not regain the privilege by default.
create table public.truncate_privilege_probe (id integer);
select ok(
  not has_table_privilege('anon', 'public.truncate_privilege_probe', 'TRUNCATE'),
  'anon does not receive TRUNCATE on newly created public tables'
);
select ok(
  not has_table_privilege('authenticated', 'public.truncate_privilege_probe', 'TRUNCATE'),
  'authenticated does not receive TRUNCATE on newly created public tables'
);

-- The revoke must not over-reach: normal read access for signed-in clients remains.
select ok(
  has_table_privilege('authenticated', 'public.organizations', 'SELECT'),
  'authenticated keeps SELECT on public.organizations (still gated by RLS)'
);

select * from finish();
rollback;
