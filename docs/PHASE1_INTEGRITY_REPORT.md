# Sama Business — Phase 1 integrity report (critical fixes)

Branch: `claude/phase1-integrity` · Date: 2026-12-02 · Reference before the change: `main` at `53a4a03`.
Production database: **not modified**. Migration 0052 is ready and tested; applying it to production needs the owner's explicit approval.

## 1. What was wrong

| # | Defect | Effect |
|---|--------|--------|
| 1 | A sale/purchase was three client calls: insert draft → insert lines → post, with a new random key per call | A dropped connection after the server committed, then a retry, recorded the sale twice. Failed lines or posting left orphan drafts. |
| 2 | Invoice numbers were `S-` + the last 8 digits of `Date.now()` on the device | Collisions between devices; numbering not sequential; not controlled by the server. |
| 3 | Expenses, debt payments, opening cash, opening stock, stock counts, new contacts, AI/voice commands used a fresh key per attempt | The server's idempotency (already present for journals and payments) could never recognize a retry. |
| 4 | The first company and the first branch were picked silently; the cash box could fall back to another branch | Operations of a multi-company / multi-branch user could land in the wrong company, branch or cash box. |
| 5 | The dashboard downloaded up to 25,000 invoices to the browser and could show "partial" figures | Slow, and not exact for large shops. |
| 6 | Pages deployed on every push to `main`, without waiting for CI | A red build could reach users. |

## 2. What changed

### Database — `supabase/migrations/0052_atomic_trades_numbering_requests.sql`
- `record_shop_trade(...)` (SECURITY DEFINER, `search_path` pinned): validates role (sales: owner/admin/accountant/cashier; purchases: owner/admin/accountant), branch ∈ organization, cash box ∈ organization + branch (or org-wide) + currency, contact ∈ organization, every product ∈ organization, 1–500 well-formed lines, amounts as integers. Then, **in one transaction**: server number → draft → lines → existing tested posting (`post_sales_invoice_pro` / `post_purchase_invoice`) → stored result. Any failure rolls everything back (no orphan draft, no consumed number).
- `operation_requests` (org, key) with SHA-256 fingerprint of the request and the stored result. Same key + same data ⇒ the first result is returned (`replayed: true`). Same key + different data ⇒ error 23505. Concurrent duplicates are serialized with a transaction-scoped advisory lock.
- `invoice_number_counters` + internal `next_invoice_number` (row-locked upsert; gap-free for committed trades): `S2026-000001`, `P2026-000001`, per organization, kind and year. Old invoice numbers are untouched; a collision with an existing number is skipped.
- `reserve_invoice_number` (role- and tenant-checked) for drafts created by the advanced, OCR and voice screens.
- `get_operation_result(org, key)` so a client can check a request after losing the response.
- `get_dashboard_series(...)`: exact per-day/per-month totals and current/previous period sums computed in PostgreSQL; index `invoices(org_id, status, currency, issue_date)`.

### Web
- `web/src/lib/op-key.ts`: stable keys. The same operation (same scope and payload) reuses its key **and business date** across retries and app restarts (localStorage, in-memory fallback), and gets a new key only after the server confirmed it.
- `web/src/lib/shop.ts`: every money operation goes through `keyed()` (sale/purchase via `record_shop_trade`, expense, payment, opening cash, opening stock, stock count, new contact). Network failures say "the operation will not be duplicated, retry".
- Company/branch: several companies ⇒ the user must choose (remembered per device); one branch ⇒ automatic; several ⇒ the user must choose; the cash box always follows the chosen branch and currency; switchers in the profile menu; data reload on switch. The server re-checks branch/cash box/company in every RPC.
- Advanced screens: deterministic posting keys, reversal key per entry, stable keys for manual journal entries, party payments, contacts, AI/voice/OCR commands; server numbers instead of `Date.now()`.
- Dashboard uses `get_dashboard_series` (falls back to the old paging only on a database without 0052).
- Arabic messages for the new server errors.

### CI / deploy
- `pages.yml` now runs only after `ci` succeeded on `main` (`workflow_run`), checks out the exact commit that passed, and uses `.nvmrc` (Node 22.18.0) like the other workflows.
- `ci.yml` database job runs `scripts/trade_concurrency_probe.sh` after pgTAP and the isolation probe.

## 3. Evidence (commands and results)

| Check | Command | Result |
|-------|---------|--------|
| Migrations on a clean database | 51 files applied in order on PostgreSQL 16 + Supabase auth shim | all applied |
| pgTAP (all) | `supabase test db` equivalent (16 files) | 16/16 files, 454 assertions pass |
| New pgTAP 016 | `016_atomic_trade_idempotency.test.sql` | 50/50: numbering past 999,999, key length, server numbers, replay without new invoice/entry/stock, key reuse refused, instalments, atomic rollback, branch/cash box/product/contact scope, cashier/viewer/foreign owner refused, RLS on requests, dashboard totals |
| Concurrency (real parallel sessions) | `DB_URL=… bash scripts/trade_concurrency_probe.sh` | same key ×8 ⇒ 1 created + 7 replays; 30 parallel sales ⇒ 31 invoices, numbers S2026-000001…000031 without gaps, stock exact, 0 unbalanced entries |
| Tenant isolation probe | `bash scripts/isolation_probe.sh` | 0 failures |
| Web unit tests | `node --test web/tests/*.test.ts` | 120/120 (new: op-key/retry/refusal/replay 9, company/branch 3, dashboard server path 2) |
| Core tests | `npm test` | 18/18 |
| Types | `tsc --noEmit` (root and web) | clean |
| RPC contract | `node scripts/check_rpc_contract.mjs` | every frontend RPC has a SQL definition |
| CI on the pull request (real Supabase stack) | `ci` workflow: core, web, database | all green; pgTAP Files=16 Tests=454 PASS; isolation ISO_FAILS=0; concurrency probe PASS |
| Staging (validation project, PostgreSQL 17) | `apply-migrations` target=validation | 0052 applied (`Done: 1 applied`); re-check: Applied 53, Pending 0 |
| Staging smoke test (rolled back) | one transaction: fixture + `record_shop_trade` twice with the same key | S2026-000001, first `replayed=false`, second `replayed=true`, same invoice, 1 invoice, 2 journal entries, stock 10000→8000, 0 unbalanced; nothing left behind; anon cannot call it; numbering helper not exposed |
| Production migration status (read-only dry run from `main`) | `apply-migrations` target=production dry_run | Applied 51, Pending 0: **0050 and 0051 are applied in production**; 0052 not applied (awaiting approval) |
| Backup/restore script tests | `bash scripts/test_backup_restore_check.sh` | pass |
| Web build | `next build` | success |

The "lost response" test is reproduced at the database level (same key and data after the first commit) and in the client tests (network error, then retry: same key and date, one RPC call per attempt, no client-side writes).

## 3b. Independent review and fixes

A separate reviewer (who did not write the code) audited the diff and probed the local database. No critical findings; server-side tenant scope, roles, grants, atomicity and concurrency were confirmed. Findings and fixes:

| Severity | Finding | Fix |
|----------|---------|-----|
| High | A pending key lived 7 days per shared scope: a later, genuine identical sale could be answered with the earlier result | Keys are scoped per user, live 15 minutes (prompt retries only), replays are shown as "already recorded as #N, not duplicated" (server `replayed` flag; `reused` for other operations), and on start the app checks unconfirmed trades with `get_operation_result` and reports the ones that committed |
| Medium | After a server refusal the key and its date were kept | Keys are kept only for transport failures; any refusal clears them (refusals never commit) |
| Medium | Numbers wrapped after 999,999 (`lpad` truncation) | 7+ digits after 999,999; pgTAP covers it |
| Medium | Barcode POS, AI quick sale and OCR auto-post still used the old multi-call flow (POS also never sent a cash box, so it always failed) | All three now use `record_shop_trade` through the same keyed client path; credit POS sales point to the sales screen (a registered customer is required) |
| Low | Some voice operations sent today's date on retry | They send the key's original date |
| Low | Keys of 146–150 characters always failed downstream | Keys are limited to 140 characters up front |
| Low | Scope checks ran before the replay lookup | The stored result is looked up first; new trades are still fully validated |

## 4. Not done in this phase (and why)

- **Production**: migration 0052 not applied — requires explicit approval and a fresh backup. The web change must be deployed **after** 0052 is live, otherwise selling shows "database needs update 0052".
- Returns/credit notes, bank reconciliation, FIFO, landed costs, dated exchange rates with realized/unrealized differences and revaluation, configurable taxes and e-invoicing, offline outbox, full RLS matrix per role and table, Android device tests, a real restore drill: phases 2–9.
- The advanced invoice screen and the OCR review flow still save drafts in several calls (drafts are an explicit review feature there); duplicates are prevented by the unique number and the deterministic posting key, and every draft is visible and postable.

## 5. Score (rubric of the execution order)

| Area | Max | Before | After | Basis |
|------|----:|------:|-----:|-------|
| Accounting & reports | 25 | 17 | 18 | double entry and posting already tested; dashboard now server-exact; returns/FX/tax reports missing |
| Operation integrity & dedup | 20 | 9 | 17 | atomic trade, server keys + fingerprints, stable client keys, concurrency probe; offline outbox missing |
| Security & isolation | 15 | 11 | 12 | new RPCs tenant/role/branch checked and tested; full per-table role matrix not yet |
| Data, migrations, backup | 10 | 5 | 7 | clean-DB run + pgTAP; staging applied and smoke-tested; 0050/0051 verified in production; prod 0052 and restore drill pending |
| Code, tests, build, CI | 10 | 7 | 8 | +22 tests, concurrency probe in CI, independent review, deploy gated on CI |
| Inventory, currencies, taxes | 10 | 4 | 4 | unchanged in this phase |
| UX, performance, devices | 5 | 4 | 4 | company/branch choice added; device tests pending |
| Operations, subscriptions, deploy | 5 | 2 | 3 | deploy policy decided (after CI), Node unified |
| **Total** | **100** | **59 → 5.9/10** | **73 → 7.3/10** | no points for untested features |

10/10 is not claimed: phases 2–9 and production verification remain.
