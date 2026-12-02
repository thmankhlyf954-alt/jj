import test from "node:test";
import assert from "node:assert/strict";
import { loadContext } from "../src/lib/shop.ts";

type Rows = Record<string, unknown[]>;
function fake(rows: Rows) {
  const chain = (table: string) => {
    const filters: Array<[string, unknown]> = [];
    const api = {
      select: () => api, order: () => api, limit: () => api, in: () => api,
      eq: (c: string, v: unknown) => { filters.push([c, v]); return api; },
      maybeSingle: () => Promise.resolve({ data: run()[0] ?? null, error: null }),
      then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: run(), error: null }).then(ok),
    };
    const run = () => (rows[table] ?? []).filter((r) => filters.every(([c, v]) => c === "user_id" || (r as Record<string, unknown>)[c] === v));
    return api;
  };
  return {
    auth: { getUser: () => Promise.resolve({ data: { user: { id: "u1", email: "a@b.c" } } }) },
    from: chain,
    rpc: () => Promise.resolve({ data: false, error: null }),
  } as unknown as Parameters<typeof loadContext>[0];
}

const org = (id: string, name: string) => ({ org_id: id, role: "owner", organizations: { name, base_currency: "USD", default_currency: "USD" } });
const base: Rows = {
  currencies: [{ code: "USD", decimals: 2 }],
  subscriptions: [{ org_id: "o1", plan_code: "shop", period_end: null }],
};

test("several companies and no saved choice: the user must choose", async () => {
  const c = await loadContext(fake({ ...base, memberships: [org("o1", "A"), org("o2", "B")] }), null);
  assert.equal(c?.needsOrgChoice, true);
  assert.equal(c?.orgId, "");
  assert.deepEqual(c?.orgs?.map((o) => o.id), ["o1", "o2"]);
});

test("a saved company is used; a single company is chosen automatically", async () => {
  const two = await loadContext(fake({ ...base, memberships: [org("o1", "A"), org("o2", "B")], branches: [{ org_id: "o2", id: "b9", name: "Main" }] }), "o2");
  assert.equal(two?.orgId, "o2");
  assert.equal(two?.branchId, "b9", "the only branch is selected");
  const one = await loadContext(fake({ ...base, memberships: [org("o1", "A")], branches: [{ org_id: "o1", id: "b1", name: "Main" }] }), null);
  assert.equal(one?.orgId, "o1");
  assert.equal(one?.needsOrgChoice, undefined);
});

test("several branches: no branch and no cashbox until one is chosen", async () => {
  const rows: Rows = {
    ...base,
    memberships: [org("o1", "A")],
    branches: [{ org_id: "o1", id: "b1", name: "North" }, { org_id: "o1", id: "b2", name: "South" }],
    cashboxes: [
      { org_id: "o1", currency: "USD", id: "cb1", branch_id: "b1" },
      { org_id: "o1", currency: "USD", id: "cb2", branch_id: "b2" },
    ],
  };
  const none = await loadContext(fake(rows), null, () => null);
  assert.equal(none?.branchId, "");
  assert.equal(none?.cashboxId, null, "never fall back to another branch's cashbox");
  const south = await loadContext(fake(rows), null, () => "b2");
  assert.equal(south?.branchId, "b2");
  assert.equal(south?.cashboxId, "cb2", "cashbox follows the chosen branch");
  const stale = await loadContext(fake(rows), null, () => "deleted-branch");
  assert.equal(stale?.branchId, "", "a branch that no longer exists is not used");
});
