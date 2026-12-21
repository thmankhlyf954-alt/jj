import { test } from "node:test";
import assert from "node:assert/strict";
import { collectDebt } from "../src/lib/collect-debt.ts";

function fake(link: unknown, linkError: { message: string } | null = null) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const q = { select: () => q, eq: () => q, then: (ok: (r: unknown) => unknown) => Promise.resolve({ data: [{ id: "shared", branch_id: null }, { id: "mine", branch_id: "b" }], error: null }).then(ok) };
  const sb = {
    from: () => q,
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return fn === "get_linked_debt" ? { data: link, error: linkError } : { data: {}, error: null };
    },
  };
  return { sb: sb as never, calls };
}
const args = { orgId: "o", branchId: "b", contactId: "c", amountMinor: 2000n, date: "2026-12-22", key: "key-12345" };

test("a linked debt is collected through the revaluing call, into the branch's box", async () => {
  const { sb, calls } = fake({ contact_id: "c", link_currency: "USD", currency: "SYP", linked_minor: "20", rate: "10000", book_minor: "1250", due_minor: "2000" });
  await collectDebt(sb, args);
  assert.deepEqual(calls.map((c) => c.fn), ["get_linked_debt", "receive_linked_payment"]);
  assert.equal(calls[1].args.p_cashbox, "mine");
  assert.equal(calls[1].args.p_amount_minor, "2000");
});

test("an ordinary debt keeps the plain call; an unknown link state posts nothing", async () => {
  const plain = fake({ contact_id: "c", link_currency: null, currency: "SYP", book_minor: "2000", due_minor: null });
  await collectDebt(plain.sb, args);
  assert.deepEqual(plain.calls.map((c) => c.fn), ["get_linked_debt", "post_debt_collection"]);
  const down = fake(null, { message: "boom" });
  await assert.rejects(collectDebt(down.sb, args), /boom/);
  assert.equal(down.calls.length, 1);
});
