#!/usr/bin/env bash
# Concurrency probe for record_shop_trade (migration 0052), run against a disposable database.
#  A) 8 simultaneous requests with the SAME idempotency key  -> exactly 1 invoice, 7 replays.
#  B) 30 simultaneous requests with different keys           -> 30 invoices, gap-free unique numbers.
#  Then: stock moved exactly once per invoice and every journal entry is balanced.
#  C) Sales returns (0055): 10 simultaneous 1-unit returns of a 5-unit sale -> exactly 5 accepted,
#     never more than sold; 6 simultaneous returns with one key -> 1 return, 5 replays.
# Usage: DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres bash scripts/trade_concurrency_probe.sh
set -euo pipefail
: "${DB_URL:?DB_URL is required}"
ORG=a5300000-0000-0000-0000-000000000001
USR=c5300000-0000-0000-0000-000000000001
q() { psql "$DB_URL" -X -q -At -v ON_ERROR_STOP=1 "$@"; }

q <<SQL
insert into auth.users(id, email) values ('$USR', 'probe@sama.local') on conflict do nothing;
insert into organizations(id, name, base_currency) values ('$ORG', 'Concurrency Probe', 'USD');
insert into memberships(org_id, user_id, role) values ('$ORG', '$USR', 'owner');
insert into subscriptions(org_id, plan_code) values ('$ORG', 'free') on conflict do nothing;
insert into branches(id, org_id, name) values ('e5300000-0000-0000-0000-000000000001', '$ORG', 'Main');
insert into accounts(id, org_id, code, name, type) values
 ('d5300000-0000-0000-0000-000000000001','$ORG','1100','AR','asset'),
 ('d5300000-0000-0000-0000-000000000002','$ORG','4000','Sales','revenue'),
 ('d5300000-0000-0000-0000-000000000003','$ORG','2200','Tax','liability'),
 ('d5300000-0000-0000-0000-000000000004','$ORG','1300','Inventory','asset'),
 ('d5300000-0000-0000-0000-000000000005','$ORG','5000','COGS','expense'),
 ('d5300000-0000-0000-0000-000000000006','$ORG','2100','AP','liability'),
 ('d5300000-0000-0000-0000-000000000007','$ORG','1000','Cash','asset'),
 ('d5300000-0000-0000-0000-000000000008','$ORG','1410','Input tax','asset');
insert into cashboxes(id, org_id, branch_id, name, currency, account_id) values
 ('f5310000-0000-0000-0000-000000000001','$ORG','e5300000-0000-0000-0000-000000000001','Main','USD','d5300000-0000-0000-0000-000000000007');
insert into org_settings(org_id, receivable_account_id, sales_account_id, tax_account_id, inventory_account_id,
  cogs_account_id, payable_account_id, input_tax_account_id) values
 ('$ORG','d5300000-0000-0000-0000-000000000001','d5300000-0000-0000-0000-000000000002','d5300000-0000-0000-0000-000000000003',
  'd5300000-0000-0000-0000-000000000004','d5300000-0000-0000-0000-000000000005','d5300000-0000-0000-0000-000000000006','d5300000-0000-0000-0000-000000000008')
 on conflict (org_id) do update set receivable_account_id = excluded.receivable_account_id, sales_account_id = excluded.sales_account_id,
  tax_account_id = excluded.tax_account_id, inventory_account_id = excluded.inventory_account_id, cogs_account_id = excluded.cogs_account_id,
  payable_account_id = excluded.payable_account_id, input_tax_account_id = excluded.input_tax_account_id;
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp) values
 ('f5300000-0000-0000-0000-000000000001','$ORG','PROBE-1','Probe item','USD',1000,600,0);
insert into stock_movements(org_id, product_id, branch_id, qty_milli, unit_cost_minor, created_by) values
 ('$ORG','f5300000-0000-0000-0000-000000000001','e5300000-0000-0000-0000-000000000001',1000000,600,'$USR');
SQL

sale() {
  q <<SQL
begin;
select set_config('request.jwt.claims', '{"sub":"$USR","role":"authenticated"}', true);
select set_config('request.jwt.claim.sub', '$USR', true);
set local role authenticated;
select public.record_shop_trade('$ORG','e5300000-0000-0000-0000-000000000001','sales',null,'USD',
 '[{"product_id":"f5300000-0000-0000-0000-000000000001","qty_milli":"1000","unit_minor":"1000"}]','1000',
 'f5310000-0000-0000-0000-000000000001','$1','2026-04-01')->>'replayed';
select pg_sleep(0.2);
commit;
SQL
}

tmp=$(mktemp -d)
for i in 1 2 3 4 5 6 7 8; do sale probe-same-key-0001 > "$tmp/same$i" & done; wait
created=$(cat "$tmp"/same* | grep -c '^false$' || true)
replayed=$(cat "$tmp"/same* | grep -c '^true$' || true)
echo "same key x8: created=$created replayed=$replayed"
[ "$created" = "1" ] && [ "$replayed" = "7" ] || { echo "FAIL: same-key requests were not deduplicated"; exit 1; }

for i in $(seq -w 1 30); do sale "probe-diff-key-00$i" > /dev/null & done; wait

read -r inv distinct mn mx < <(q -F ' ' -c "select count(*), count(distinct number), min(number), max(number) from invoices where org_id='$ORG'")
stock=$(q -c "select sum(qty_milli) from stock_movements where org_id='$ORG'")
unbalanced=$(q -c "select count(*) from (select 1 from journal_lines where org_id='$ORG' group by entry_id, currency having sum(debit) <> sum(credit)) x")
echo "invoices=$inv distinct_numbers=$distinct range=$mn..$mx stock_milli=$stock unbalanced_entries=$unbalanced"
[ "$inv" = "31" ] && [ "$distinct" = "31" ] && [ "$mn" = "S2026-000001" ] && [ "$mx" = "S2026-000031" ] \
  && [ "$stock" = "969000" ] && [ "$unbalanced" = "0" ] || { echo "FAIL: concurrency invariants broken"; exit 1; }
echo "PASS: no duplicates, gap-free numbering, exact stock, balanced ledger"

# ---------------------------------------------------------------- C) sales returns
as_user() { printf "begin;\nselect set_config('request.jwt.claims', '{\"sub\":\"%s\",\"role\":\"authenticated\"}', true);\nselect set_config('request.jwt.claim.sub', '%s', true);\nset local role authenticated;\n" "$USR" "$USR"; }
sell_n() { { as_user; cat <<SQL
select public.record_shop_trade('$ORG','e5300000-0000-0000-0000-000000000001','sales',null,'USD',
 '[{"product_id":"f5300000-0000-0000-0000-000000000001","qty_milli":"$2","unit_minor":"1000"}]','$(( $2 ))',
 'f5310000-0000-0000-0000-000000000001','$1','2026-04-02')->>'invoice_id';
commit;
SQL
} | q | tail -1; }
ret_one() { { as_user; cat <<SQL
select public.record_sales_return('$ORG','$1',
 jsonb_build_array(jsonb_build_object('invoice_line_id', (select id from invoice_lines where invoice_id='$1')::text, 'qty_milli', '1000')),
 '1000','f5310000-0000-0000-0000-000000000001','$2','2026-04-03')->>'replayed';
select pg_sleep(0.2);
commit;
SQL
} | q 2>/dev/null | grep -E '^(true|false)$' || echo refused; }

inv5=$(sell_n probe-ret-sale-five 5000)
for i in $(seq -w 1 10); do ret_one "$inv5" "probe-ret-diff-00$i" > "$tmp/ret$i" & done; wait
accepted=$(cat "$tmp"/ret* | grep -c '^false$' || true)
returned=$(q -c "select coalesce(sum(rl.qty_milli),0) from sales_return_lines rl join sales_returns r on r.id = rl.return_id where r.invoice_id='$inv5'")
echo "10 concurrent returns of a 5-unit sale: accepted=$accepted returned_milli=$returned"
[ "$accepted" = "5" ] && [ "$returned" = "5000" ] || { echo "FAIL: concurrent returns exceeded the sold quantity"; exit 1; }

inv1=$(sell_n probe-ret-sale-one 1000)
for i in 1 2 3 4 5 6; do ret_one "$inv1" probe-ret-same-key-01 > "$tmp/rsame$i" & done; wait
rc=$(cat "$tmp"/rsame* | grep -c '^false$' || true); rr=$(cat "$tmp"/rsame* | grep -c '^true$' || true)
echo "same return key x6: created=$rc replayed=$rr"
[ "$rc" = "1" ] && [ "$rr" = "5" ] || { echo "FAIL: same-key returns were not deduplicated"; exit 1; }

read -r nret dret rmn rmx < <(q -F ' ' -c "select count(*), count(distinct number), min(number), max(number) from sales_returns where org_id='$ORG'")
stock=$(q -c "select sum(qty_milli) from stock_movements where org_id='$ORG'")
unbalanced=$(q -c "select count(*) from (select 1 from journal_lines where org_id='$ORG' group by entry_id, currency having sum(debit) <> sum(credit)) x")
cogs=$(q -c "select sum(debit) - sum(credit) from journal_lines where account_id='d5300000-0000-0000-0000-000000000005'")
echo "returns=$nret distinct=$dret range=$rmn..$rmx stock_milli=$stock unbalanced_entries=$unbalanced cogs_net=$cogs"
[ "$nret" = "6" ] && [ "$dret" = "6" ] && [ "$rmn" = "R2026-000001" ] && [ "$rmx" = "R2026-000006" ] \
  && [ "$stock" = "969000" ] && [ "$unbalanced" = "0" ] && [ "$cogs" = "18600" ] || { echo "FAIL: return invariants broken"; exit 1; }
echo "PASS: returns never exceed the sale, no duplicates, gap-free numbers, stock and cost restored exactly"

# ---------------------------------------------------------------- D) cancelling a payment (0072)
q -c "insert into contacts(id, org_id, name, kind, currency, created_by, creation_key, request_hash)
      values ('c5300000-0000-0000-0000-000000000009', '$ORG', 'Probe customer', 'customer', 'USD', '$USR', 'probe-cus', '\x00')" > /dev/null
pay_id=$({ as_user; cat <<SQL
select public.record_shop_trade('$ORG','e5300000-0000-0000-0000-000000000001','sales','c5300000-0000-0000-0000-000000000009','USD',
 '[{"product_id":"f5300000-0000-0000-0000-000000000001","qty_milli":"1000","unit_minor":"1000"}]','0',null,'probe-cancel-sale','2026-04-04');
select public.post_contact_payment('c5300000-0000-0000-0000-000000000009','receivable','e5300000-0000-0000-0000-000000000001',
 'f5310000-0000-0000-0000-000000000001','USD','600','2026-04-04','probe-cancel-pay');
commit;
SQL
} | q | grep -E '^[0-9a-f-]{36}$' | tail -1)
cancel_one() { { as_user; cat <<SQL
select public.cancel_contact_payment('$ORG','$pay_id','$1')->>'replayed';
select pg_sleep(0.2);
commit;
SQL
} | q 2>/dev/null | grep -E '^(true|false)$' || echo refused; }
for i in $(seq -w 1 8); do cancel_one "probe-cancel-diff-0$i" > "$tmp/can$i" & done; wait
cacc=$(cat "$tmp"/can* | grep -c '^false$' || true)
winner=$(q -c "select idempotency_key from operation_requests where org_id='$ORG' and operation='cancel_payment'")
for i in 1 2 3 4 5; do cancel_one "$winner" > "$tmp/csame$i" & done; wait
crep=$(cat "$tmp"/csame* | grep -c '^true$' || true)
bal=$(q -c "select sum(direction::bigint * amount_minor) from contact_transactions where contact_id='c5300000-0000-0000-0000-000000000009'")
ncan=$(q -c "select count(*) from operation_cancellations where org_id='$ORG'")
unbalanced=$(q -c "select count(*) from (select 1 from journal_lines where org_id='$ORG' group by entry_id, currency having sum(debit) <> sum(credit)) x")
echo "8 concurrent cancels of one payment: accepted=$cacc; same key x5 replayed=$crep; balance=$bal cancellations=$ncan unbalanced=$unbalanced"
[ "$cacc" = "1" ] && [ "$crep" = "5" ] && [ "$bal" = "1000" ] && [ "$ncan" = "1" ] && [ "$unbalanced" = "0" ] \
  || { echo "FAIL: a payment was cancelled more than once"; exit 1; }
echo "PASS: a payment is cancelled exactly once under concurrency"

# ---------------------------------------------------------------- E) purchase returns (0081)
# 8 simultaneous 1-unit returns of a 4-unit cash purchase -> exactly 4 accepted, never more than
# bought; 5 with one key -> 1 created, 4 replayed.
buy_n() { { as_user; cat <<SQL
select public.record_shop_trade('$ORG','e5300000-0000-0000-0000-000000000001','purchase',null,'USD',
 '[{"product_id":"f5300000-0000-0000-0000-000000000001","qty_milli":"$2","unit_minor":"600"}]','$(( $2 * 600 / 1000 ))',
 'f5310000-0000-0000-0000-000000000001','$1','2026-04-05')->>'invoice_id';
commit;
SQL
} | q | grep -E '^[0-9a-f-]{36}$' | tail -1; }
pret_one() { { as_user; cat <<SQL
select public.record_purchase_return('$ORG','$1',
 jsonb_build_array(jsonb_build_object('invoice_line_id', (select id from invoice_lines where invoice_id='$1')::text, 'qty_milli', '1000')),
 '600','f5310000-0000-0000-0000-000000000001','$2','2026-04-06')->>'replayed';
select pg_sleep(0.2);
commit;
SQL
} | q 2>/dev/null | grep -E '^(true|false)$' || echo refused; }
pinv=$(buy_n probe-pret-buy-four 4000)
for i in $(seq -w 1 8); do pret_one "$pinv" "probe-pret-diff-0$i" > "$tmp/pret$i" & done; wait
pacc=$(cat "$tmp"/pret* | grep -c '^false$' || true)
pret=$(q -c "select coalesce(sum(rl.qty_milli),0) from purchase_return_lines rl join purchase_returns r on r.id = rl.return_id where r.invoice_id='$pinv'")
pinv1=$(buy_n probe-pret-buy-one 1000)
for i in 1 2 3 4 5; do pret_one "$pinv1" probe-pret-same-key-01 > "$tmp/psame$i" & done; wait
pc=$(cat "$tmp"/psame* | grep -c '^false$' || true); pr=$(cat "$tmp"/psame* | grep -c '^true$' || true)
unbalanced=$(q -c "select count(*) from (select 1 from journal_lines where org_id='$ORG' group by entry_id, currency having sum(debit) <> sum(credit)) x")
inv_gl=$(q -c "select sum(debit) - sum(credit) from journal_lines where account_id='d5300000-0000-0000-0000-000000000004'")
inv_stock=$(q -c "select round(sum(qty_milli::numeric * unit_cost_minor) / 1000) from stock_movements where org_id='$ORG'")
echo "8 concurrent purchase returns of 4 units: accepted=$pacc returned_milli=$pret; same key x5 created=$pc replayed=$pr; unbalanced=$unbalanced"
# The seed puts 1,000 units at cost 600 straight into stock with no journal entry (600,000), so
# the inventory account must equal the stock value less that seed, to the minor unit.
seeded=600000
[ "$(( inv_stock - seeded ))" = "$inv_gl" ] || { echo "FAIL: inventory GL $inv_gl <> stock value $inv_stock - seed $seeded"; exit 1; }
[ "$pacc" = "4" ] && [ "$pret" = "4000" ] && [ "$pc" = "1" ] && [ "$pr" = "4" ] && [ "$unbalanced" = "0" ] \
  || { echo "FAIL: purchase returns exceeded the purchase or were duplicated"; exit 1; }
echo "PASS: purchase returns never exceed the purchase, no duplicates, balanced ledger, inventory GL = stock value ($inv_gl)"

# ---------------------------------------------------------------- F) goods bought with the owner's money (0083)
# 5 simultaneous taps with one key -> 1 created, 4 replayed, and the owner's money entered once.
own_one() { { as_user; cat <<SQL
select public.record_owner_funded_purchase('$ORG','e5300000-0000-0000-0000-000000000001',null,'USD',
 '[{"product_id":"f5300000-0000-0000-0000-000000000001","qty_milli":"2000","unit_minor":"700"}]',
 'f5310000-0000-0000-0000-000000000001','probe-owner-same-01','2026-04-07')->>'replayed';
select pg_sleep(0.2);
commit;
SQL
} | q 2>/dev/null | grep -E '^(true|false)$' || echo refused; }
for i in 1 2 3 4 5; do own_one > "$tmp/own$i" & done; wait
oc=$(cat "$tmp"/own* | grep -c '^false$' || true); orp=$(cat "$tmp"/own* | grep -c '^true$' || true)
ofunds=$(q -c "select count(*) from journal_entries where org_id='$ORG' and idempotency_key = 'probe-owner-same-01:owner-funds'")
unbalanced=$(q -c "select count(*) from (select 1 from journal_lines where org_id='$ORG' group by entry_id, currency having sum(debit) <> sum(credit)) x")
echo "owner-funded purchase, same key x5: created=$oc replayed=$orp owner-funds entries=$ofunds unbalanced=$unbalanced"
[ "$oc" = "1" ] && [ "$orp" = "4" ] && [ "$ofunds" = "1" ] && [ "$unbalanced" = "0" ] \
  || { echo "FAIL: an owner-funded purchase was duplicated"; exit 1; }
echo "PASS: an owner-funded purchase is recorded once under concurrency, the owner's money entered once"

# ---------------------------------------------------------------- G) FIFO cost under concurrency (0089)
# 10 units at 100 then 10 at 200; 12 simultaneous one-unit sales take each old unit exactly once:
# cost = 10 x 100 + 2 x 200, and the layers left equal the movements.
FP=f5300000-0000-0000-0000-000000000002
q -c "insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp) values ('$FP','$ORG','PROBE-2','Fifo item','USD',1000,0,0)" > /dev/null
q -c "insert into stock_movements(org_id, product_id, branch_id, qty_milli, unit_cost_minor, created_by) values
 ('$ORG','$FP','e5300000-0000-0000-0000-000000000001',10000,100,'$USR'), ('$ORG','$FP','e5300000-0000-0000-0000-000000000001',10000,200,'$USR')" > /dev/null
fifo_sale() { { as_user; cat <<SQL
select public.record_shop_trade('$ORG','e5300000-0000-0000-0000-000000000001','sales',null,'USD',
 '[{"product_id":"$FP","qty_milli":"1000","unit_minor":"1000"}]','1000','f5310000-0000-0000-0000-000000000001','$1','2026-04-08')->>'replayed';
select pg_sleep(0.1);
commit;
SQL
} | q > /dev/null; }
for i in $(seq -w 1 12); do fifo_sale "probe-fifo-00$i" & done; wait
fcost=$(q -c "select sum(-qty_milli * unit_cost_minor)::bigint / 1000 from stock_movements where product_id='$FP' and qty_milli < 0")
fleft=$(q -c "select string_agg(remaining_milli || '@' || trim_scale(remaining_value / remaining_milli), ' ') from stock_cost_layers where product_id='$FP' and remaining_milli > 0")
fdrift=$(q -c "select trim_scale((select sum(qty_milli::numeric * unit_cost_minor) from stock_movements where org_id='$ORG') - (select sum(remaining_value) from stock_cost_layers where org_id='$ORG'))")
echo "12 concurrent sales across two receipts: cost=$fcost left=$fleft drift=$fdrift"
[ "$fcost" = "1400" ] && [ "$fleft" = "8000@200" ] && [ "$fdrift" = "0" ] || { echo "FAIL: FIFO cost is wrong under concurrency"; exit 1; }
echo "PASS: each unit left once at its own cost; layers equal the movements"

# A sale of a fraction while the purchase it came from is being cancelled must wait, never deadlock.
dl_buy=$({ as_user; cat <<SQL
select public.record_shop_trade('$ORG','e5300000-0000-0000-0000-000000000001','purchase',null,'USD',
 '[{"product_id":"$FP","qty_milli":"1000","unit_minor":"101"}]','101','f5310000-0000-0000-0000-000000000001','probe-dl-buy-01','2026-04-09')->>'invoice_id';
commit;
SQL
} | q | tail -1)
{ as_user; cat <<SQL
select 1 from public.sales_returns limit 0;
reset role;
select 1 from public.invoices where id = '$dl_buy' for update;
select pg_sleep(1);
set local role authenticated;
select 'cancelled ' || (public.cancel_purchase('$ORG','$dl_buy','probe-dl-cancel-01','2026-04-10')->>'number');
commit;
SQL
} | q > "$tmp/dl1" 2>&1 &
sleep 0.4
{ as_user; cat <<SQL
select 'sold ' || (public.record_shop_trade('$ORG','e5300000-0000-0000-0000-000000000001','sales',null,'USD',
 '[{"product_id":"$FP","qty_milli":"8333","unit_minor":"1000"}]','8333','f5310000-0000-0000-0000-000000000001','probe-dl-sell-01','2026-04-10')->>'number');
commit;
SQL
} | q > "$tmp/dl2" 2>&1; wait
grep -qi deadlock "$tmp/dl1" "$tmp/dl2" && { echo "FAIL: a sale and a purchase cancel deadlocked"; cat "$tmp/dl1" "$tmp/dl2"; exit 1; }
grep -q '^sold S' "$tmp/dl2" || { echo "FAIL: the sale did not go through"; cat "$tmp/dl2"; exit 1; }
echo "PASS: a sale does not deadlock with the cancel of the purchase it came from"
