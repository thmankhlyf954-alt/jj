#!/usr/bin/env bash
# Read-speed benchmark on a disposable database: seeds one shop with N operations (default 30000:
# cash and credit sales, purchases, expenses, debt payments) through the real RPCs, then times
# every read a shop screen makes, as the shop owner (RLS on). Fails when any read is slower than
# LIMIT_MS (default 100) as the median of 5 runs.
# Usage: DB_URL=postgresql://postgres@/sama?host=/tmp&port=54329 N=30000 bash scripts/perf_bench.sh
# SKIP_SEED=1 times the reads again on a database seeded by an earlier run.
set -euo pipefail
: "${DB_URL:?DB_URL is required}"
N=${N:-30000}
LIMIT_MS=${LIMIT_MS:-100}
ORG=a7700000-0000-0000-0000-000000000001
USR=c7700000-0000-0000-0000-000000000001
BR=e7700000-0000-0000-0000-000000000001
CB=f7710000-0000-0000-0000-000000000001
q() { psql "$DB_URL" -X -q -At -v ON_ERROR_STOP=1 "$@"; }
AS="select set_config('request.jwt.claims', '{\"sub\":\"$USR\",\"role\":\"authenticated\"}', false); select set_config('request.jwt.claim.sub', '$USR', false);"

if [ -z "${SKIP_SEED:-}" ]; then
q <<SQL
insert into auth.users(id, email) values ('$USR', 'bench@sama.local') on conflict do nothing;
insert into organizations(id, name, base_currency) values ('$ORG', 'Bench', 'USD');
insert into memberships(org_id, user_id, role) values ('$ORG', '$USR', 'owner');
insert into subscriptions(org_id, plan_code) values ('$ORG', 'free') on conflict do nothing;
insert into branches(id, org_id, name) values ('$BR', '$ORG', 'Main');
insert into accounts(id, org_id, code, name, type) values
 ('d7700000-0000-0000-0000-000000000001','$ORG','1100','AR','asset'),
 ('d7700000-0000-0000-0000-000000000002','$ORG','4000','Sales','revenue'),
 ('d7700000-0000-0000-0000-000000000003','$ORG','2200','Tax','liability'),
 ('d7700000-0000-0000-0000-000000000004','$ORG','1300','Inventory','asset'),
 ('d7700000-0000-0000-0000-000000000005','$ORG','5000','COGS','expense'),
 ('d7700000-0000-0000-0000-000000000006','$ORG','2100','AP','liability'),
 ('d7700000-0000-0000-0000-000000000007','$ORG','1000','Cash','asset'),
 ('d7700000-0000-0000-0000-000000000008','$ORG','1410','Input tax','asset'),
 ('d7700000-0000-0000-0000-000000000009','$ORG','3000','Equity','equity'),
 ('d7700000-0000-0000-0000-000000000010','$ORG','6000','Expenses','expense');
insert into cashboxes(id, org_id, branch_id, name, currency, account_id) values ('$CB','$ORG','$BR','Main','USD','d7700000-0000-0000-0000-000000000007');
insert into org_settings(org_id, receivable_account_id, sales_account_id, tax_account_id, inventory_account_id, cogs_account_id, payable_account_id, input_tax_account_id)
values ('$ORG','d7700000-0000-0000-0000-000000000001','d7700000-0000-0000-0000-000000000002','d7700000-0000-0000-0000-000000000003',
        'd7700000-0000-0000-0000-000000000004','d7700000-0000-0000-0000-000000000005','d7700000-0000-0000-0000-000000000006','d7700000-0000-0000-0000-000000000008')
on conflict (org_id) do nothing;
insert into products(id, org_id, sku, name, currency, price_minor, cost_minor, tax_bp)
select ('f7700000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid, '$ORG', 'B-' || i, 'Item ' || i, 'USD', 100 + i, 60 + i, 0 from generate_series(1, 200) i;
insert into stock_movements(org_id, product_id, branch_id, qty_milli, unit_cost_minor, created_by)
select '$ORG', ('f7700000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid, '$BR', 100000000, 60 + i, '$USR' from generate_series(1, 200) i;
SQL

echo "seeding $N operations…"
start=$(date +%s)
q <<SQL
$AS
set role authenticated;
do \$setup\$
declare i int;
begin
  -- Opening cash, so cash purchases and expenses never hit the no-negative-cash rule.
  perform public.post_journal_entry_safe('$ORG', '$BR', date '2025-01-01', 'opening', 'bench-open',
    jsonb_build_array(jsonb_build_object('account_id','d7700000-0000-0000-0000-000000000007','currency','USD','debit','100000000000','credit','0'),
                      jsonb_build_object('account_id','d7700000-0000-0000-0000-000000000009','currency','USD','debit','0','credit','100000000000')));
  for i in 1..60 loop
    perform public.create_contact('$ORG', 'Customer ' || lpad(i::text, 2, '0'), 'customer', 'USD', null, null, null, null, null, null, null, '$BR', 'bench-c-' || i);
  end loop;
  for i in 1..15 loop
    perform public.create_contact('$ORG', 'Supplier ' || lpad(i::text, 2, '0'), 'supplier', 'USD', null, null, null, null, null, null, null, '$BR', 'bench-s-' || i);
  end loop;
end \$setup\$;
SQL

# One transaction per 1000 operations (a single huge transaction runs out of lock slots).
for ((from = 1; from <= N; from += 1000)); do
  to=$(( from + 999 < N ? from + 999 : N ))
  q <<SQL
$AS
set role authenticated;
do \$seed\$
declare
  c uuid[] := (select array_agg(id order by name) from contacts where org_id = '$ORG' and kind = 'customer');
  s uuid[] := (select array_agg(id order by name) from contacts where org_id = '$ORG' and kind = 'supplier');
  i int; p text; d date;
begin
  for i in $from..$to loop
    p := 'f7700000-0000-0000-0000-' || lpad((1 + i % 200)::text, 12, '0');
    d := date '2025-01-01' + (i * 540 / $N);
    if i % 10 < 5 then        -- cash sale
      perform public.record_shop_trade('$ORG','$BR','sales',null,'USD', jsonb_build_array(jsonb_build_object('product_id',p,'qty_milli','1000','unit_minor','150')), '150', '$CB', 'bench-op-' || lpad(i::text, 8, '0'), d);
    elsif i % 10 < 7 then     -- credit sale
      perform public.record_shop_trade('$ORG','$BR','sales',c[1 + i % 60],'USD', jsonb_build_array(jsonb_build_object('product_id',p,'qty_milli','2000','unit_minor','150')), '0', '$CB', 'bench-op-' || lpad(i::text, 8, '0'), d);
    elsif i % 10 = 7 then     -- purchase, part on credit
      perform public.record_shop_trade('$ORG','$BR','purchase',s[1 + i % 15],'USD', jsonb_build_array(jsonb_build_object('product_id',p,'qty_milli','5000','unit_minor','80')), '200', '$CB', 'bench-op-' || lpad(i::text, 8, '0'), d);
    elsif i % 10 = 8 then     -- expense
      perform public.post_smart_expense('$ORG','$BR', d, 'USD', '50', 'rent', 'bench-op-' || lpad(i::text, 8, '0'));
    else                      -- a customer who bought on credit pays part of it
      perform public.post_contact_payment(c[1 + (i - 3) % 60], 'receivable', '$BR', '$CB', 'USD', '100', d, 'bench-op-' || lpad(i::text, 8, '0'));
    end if;
  end loop;
end \$seed\$;
SQL
done
echo "seeded in $(( $(date +%s) - start ))s"
fi
q -c "analyze;"

C1=$(q -c "select id from contacts where org_id='$ORG' and kind='customer' order by name limit 1")
TODAY=2026-06-30
declare -a NAMES SQLS
add() { NAMES+=("$1"); SQLS+=("$2"); }
add "home: executive dashboard"   "select public.get_executive_dashboard('$ORG', 30)"
add "home: financial summary"     "select public.get_financial_summary('$ORG', date '$TODAY', date '$TODAY')"
add "home: today's sales"         "select count(*) from v_invoices_safe where org_id='$ORG' and kind='sales' and status='posted' and currency='USD' and issue_date=date '$TODAY'"
add "debts: balances"             "select count(*) from v_contact_balances where org_id='$ORG' and currency='USD'"
add "debts: linked"               "select public.list_linked_debts('$ORG')"
add "statement: one customer"     "select public.get_contact_statement('$ORG', '$C1', 'receivable', 'USD')"
add "stock on hand"               "select count(*) from v_stock_on_hand where org_id='$ORG'"
add "items list"                  "select count(*) from v_products_safe where org_id='$ORG' and is_active"
add "invoices: latest 50"         "select id from v_invoices_safe where org_id='$ORG' order by created_at desc limit 50"
add "history: activity feed"      "select public.get_activity_feed('$ORG', null, 40)"
add "cash box: 30 days"           "select public.get_cash_book('$ORG', 'USD', null, 30, date '$TODAY')"
add "home: the four boxes"        "select public.get_shop_boxes('$ORG')"
add "reports: cash flow, year"    "select public.get_cash_flow('$ORG', 'USD', date '2026-01-01', date '$TODAY')"
add "reports: dollar profit, year" "select public.get_profit_loss_usd('$ORG', 'USD', date '2026-01-01', date '$TODAY')"
add "reports: cash statement"     "select public.get_account_statement('$ORG', (select account_id from cashboxes where org_id='$ORG' limit 1), 'USD', date '2026-01-01', date '$TODAY')"

worst=0; failed=0
printf "%-28s %8s\n" "read" "median ms"
for k in "${!NAMES[@]}"; do
  times=$(q <<SQL
$AS
set role authenticated;
\\timing on
${SQLS[$k]};
${SQLS[$k]};
${SQLS[$k]};
${SQLS[$k]};
${SQLS[$k]};
${SQLS[$k]};
SQL
)
  med=$(echo "$times" | grep -oE '^Time: [0-9.]+' | awk '{print $2}' | tail -5 | sort -n | sed -n 3p)
  printf "%-28s %8.1f\n" "${NAMES[$k]}" "$med"
  awk -v m="$med" -v l="$LIMIT_MS" 'BEGIN{exit !(m>l)}' && { echo "  SLOW: over ${LIMIT_MS}ms"; failed=1; }
  worst=$(awk -v a="$worst" -v b="$med" 'BEGIN{print (b>a)?b:a}')
done
echo "operations=$N slowest=${worst}ms limit=${LIMIT_MS}ms"
[ "$failed" = 0 ] && echo "PASS: every screen read is under ${LIMIT_MS}ms" || { echo "FAIL: some reads are too slow"; exit 1; }
