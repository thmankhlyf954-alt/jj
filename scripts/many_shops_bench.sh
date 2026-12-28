#!/usr/bin/env bash
# Many shops at once, on a DISPOSABLE database: opens SHOPS shops with OPS operations each through the real
# RPCs, then CLIENTS cashiers sell, take debt payments and open screens in random shops for SECS seconds.
# Fails on any error, on a slow 95th percentile (LIMIT_MS), or when a ledger, cash or stock figure is wrong after.
# Usage: DB_URL=... SHOPS=500 OPS=100 CLIENTS=30 SECS=60 bash scripts/many_shops_bench.sh   (SKIP_SEED=1 reuses the shops)
set -euo pipefail
: "${DB_URL:?DB_URL is required}"
SHOPS=${SHOPS:-500}; OPS=${OPS:-100}; CLIENTS=${CLIENTS:-30}; SECS=${SECS:-60}; LIMIT_MS=${LIMIT_MS:-500}; JOBS=${JOBS:-2}
q() { psql "$DB_URL" -X -q -At -v ON_ERROR_STOP=1 "$@"; }
W=$(mktemp -d); trap 'rm -rf "$W"' EXIT

if [ -z "${SKIP_SEED:-}" ]; then
q <<'SQL'
drop table if exists public.bench_shops;
create table public.bench_shops(i int primary key, usr uuid, org uuid, br uuid, cb uuid, prods uuid[], custs uuid[]);
grant select, insert on public.bench_shops to authenticated;
SQL
seed() { # from to
  for ((n = $1; n <= $2; n++)); do cat <<SQL
begin;
do \$s\$
declare u uuid := gen_random_uuid(); o uuid; b uuid; x uuid; p uuid[] := '{}'; c uuid[] := '{}'; j int; d date;
begin
  insert into auth.users(id, email) values (u, 'many-$n@sama.local');
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true), set_config('request.jwt.claim.sub', u::text, true);
  set local role authenticated;
  o := public.create_organization('Shop $n', 'USD');
  select id into b from public.branches where org_id = o limit 1;
  x := public.ensure_shop_cashbox(o, b, 'USD');
  for j in 1..20 loop
    p := p || public.save_product(o, null, 'S-' || j, 'Item ' || j, null, 'unit', 'USD', '150', '80', true, null);
    perform public.record_opening_stock(o, b, p[j], '100000000', '80', public.shop_today(), 'many-open-' || j);
  end loop;
  for j in 1..10 loop
    c := c || public.create_contact(o, 'Customer ' || j, 'customer', 'USD', null, null, null, null, null, null, null, b, 'many-cust-' || j);
  end loop;
  for j in 1..$OPS loop
    d := public.shop_today() - (($OPS - j) * 60 / $OPS);
    if j % 5 < 3 then perform public.record_shop_trade(o, b, 'sales', null, 'USD', jsonb_build_array(jsonb_build_object('product_id', p[1 + j % 20], 'qty_milli', '1000', 'unit_minor', '150')), '150', x, 'many-trade-' || j, d);
    else perform public.record_shop_trade(o, b, 'sales', c[1 + j % 10], 'USD', jsonb_build_array(jsonb_build_object('product_id', p[1 + j % 20], 'qty_milli', '1000', 'unit_minor', '150')), '0', x, 'many-trade-' || j, d); end if;
  end loop;
  insert into public.bench_shops values ($n, u, o, b, x, p, c);
end \$s\$;
commit;
SQL
  done | q >/dev/null
}
s=$(date +%s); per=$(( (SHOPS + JOBS - 1) / JOBS )); pids=()
for ((k = 0; k < JOBS; k++)); do a=$((k * per + 1)); z=$(( (k + 1) * per < SHOPS ? (k + 1) * per : SHOPS )); seed $a $z & pids+=($!); done
for p in "${pids[@]}"; do wait "$p"; done
q -c "analyze;"
echo "seeded $SHOPS shops, $((SHOPS * OPS)) sales in $(( $(date +%s) - s ))s"
fi

head_sql='\set n random(1, '$SHOPS')
\set k random(1, 20)
\set c random(1, 10)
select usr, org, br, cb, prods[:k] as prod, custs[:c] as cust from bench_shops where i = :n \gset
begin;
select set_config($$request.jwt.claim.sub$$, $$:usr$$, true), set_config($$request.jwt.claims$$, $${"sub":":usr","role":"authenticated"}$$, true);
set local role authenticated;'
# pgbench replaces :name inside quotes too, so the ids above are plain text substitutions.
mk() { printf '%s\n%s\ncommit;\n' "$head_sql" "$2" > "$W/$1.sql"; }
L='[{"product_id":":prod","qty_milli":"1000","unit_minor":"150"}]'
mk sale   "select public.record_shop_trade(\$\$:org\$\$::uuid, \$\$:br\$\$::uuid, 'sales', null, 'USD', \$\$$L\$\$::jsonb, '150', \$\$:cb\$\$::uuid, gen_random_uuid()::text, public.shop_today());"
mk debt   "select public.record_shop_trade(\$\$:org\$\$::uuid, \$\$:br\$\$::uuid, 'sales', \$\$:cust\$\$::uuid, 'USD', \$\$$L\$\$::jsonb, '0', \$\$:cb\$\$::uuid, gen_random_uuid()::text, public.shop_today());"
mk home   "select public.get_executive_dashboard(\$\$:org\$\$::uuid, 30); select public.get_shop_boxes(\$\$:org\$\$::uuid);"
mk debts  "select count(*) from public.v_contact_balances where org_id = \$\$:org\$\$::uuid and currency = 'USD';"
mk stock  "select count(*) from public.v_stock_on_hand where org_id = \$\$:org\$\$::uuid; select count(*) from public.v_products_safe where org_id = \$\$:org\$\$::uuid and is_active;"
mk feed   "select public.get_activity_feed(\$\$:org\$\$::uuid, null, 40);"

before=$(q -c "select count(*) from invoices")
set +e
(cd "$W" && pgbench "$DB_URL" -n -c "$CLIENTS" -j "$JOBS" -T "$SECS" -l --log-prefix=lat -f sale.sql@4 -f debt.sql@2 -f home.sql@3 -f debts.sql@2 -f stock.sql@2 -f feed.sql@2 > out.txt 2> err.txt); rc=$?
set -e
grep -E "^(tps|number of transactions actually|number of failed)" "$W/out.txt" || true
[ "$rc" = 0 ] && ! grep -qiE "error|abort" "$W/err.txt" || { echo "FAIL: errors under load"; grep -iE "error|abort" "$W/err.txt" | sort | uniq -c | head -5; exit 1; }
names=(sale debt home debts stock feed); bad=0
printf '%-8s %8s %8s %8s\n' action count "p50 ms" "p95 ms"
for k in 0 1 2 3 4 5; do
  cat "$W"/lat.* | awk -v k=$k '$4==k{print $3/1000}' | sort -n > "$W/v"; n=$(wc -l < "$W/v"); [ "$n" -gt 0 ] || continue
  p50=$(sed -n "$(( (n + 1) / 2 ))p" "$W/v"); p95=$(sed -n "$(( (n * 95 + 99) / 100 ))p" "$W/v")
  printf '%-8s %8d %8.0f %8.0f\n' "${names[$k]}" "$n" "$p50" "$p95"
  awk -v a="$p95" -v l="$LIMIT_MS" 'BEGIN{exit !(a>l)}' && bad=1
done
sold=$(cat "$W"/lat.* | awk '$4<2' | wc -l); after=$(q -c "select count(*) from invoices")
unbalanced=$(q -c "select count(*) from (select 1 from journal_lines group by entry_id, currency having sum(debit) <> sum(credit)) x")
crossed=$(q -c "select count(*) from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id where a.org_id <> e.org_id")
dup=$(q -c "select count(*) from (select 1 from invoices where number is not null group by org_id, kind, number having count(*) > 1) x")
stock=$(q -c "select count(*) from bench_shops b where (select sum(qty_milli) from stock_movements where org_id = b.org) <> 2000000000 - 1000 * (select count(*) from invoices where org_id = b.org)")
echo "sales recorded: $((after - before)) of $sold sent; unbalanced=$unbalanced other-shop lines=$crossed repeated numbers=$dup wrong stock=$stock"
[ $((after - before)) = "$sold" ] && [ "$unbalanced$crossed$dup$stock" = 0000 ] || { echo "FAIL: wrong figures after the load"; exit 1; }
[ "$bad" = 0 ] && echo "PASS: 95% of every action under ${LIMIT_MS}ms with $CLIENTS cashiers in $SHOPS shops" || { echo "FAIL: too slow under load"; exit 1; }
