import test from "node:test";
import assert from "node:assert/strict";
import { addDays, addMonth, loadDues, planReminders, savedDues, setDue } from "../src/lib/debt-plan.ts";
import { idMapKey, writeIdMap } from "../src/lib/outbox.ts";
import type { Balance, ShopContext } from "../src/lib/shop.ts";

const row = (id: string, name: string, amount: bigint, side: "receivable" | "payable" = "receivable"): Balance => ({ contactId: id, name, phone: null, side, amount });
const money = (v: bigint) => `${v}`;
const now = new Date(2026, 11, 25, 15, 0);

test("days: across months, years and the clock change", () => {
  assert.equal(addDays("2026-12-31", 1), "2027-01-01"); assert.equal(addDays("2026-03-28", 7), "2026-04-04"); assert.equal(addDays("2028-02-28", 1), "2028-02-29");
  assert.equal(addMonth("2026-12-25"), "2027-01-25"); assert.equal(addMonth("2027-01-31"), "2027-02-28");
});

test("one person: his name and what he owes, at ten that morning, and once more the day after", () => {
  const p = planReminders([row("a", "أحمد", 500n), row("s", "مورد", 900n, "payable"), row("b", "بلا موعد", 70n)], [{ contactId: "a", date: "2026-12-28" }, { contactId: "s", date: "2026-12-28" }], now, money);
  assert.equal(p.length, 2);
  assert.equal(p[0].title, "اليوم موعد تسديد أحمد"); assert.match(p[0].body, /^الباقي عليه 500\./);
  assert.deepEqual([p[0].at.getFullYear(), p[0].at.getMonth(), p[0].at.getDate(), p[0].at.getHours()], [2026, 11, 28, 10]);
  assert.equal(p[1].title, "أحمد تأخر عن موعده"); assert.equal(p[1].at.getDate(), 29);
  assert.ok(p[0].id !== p[1].id && p.every((x) => x.id >= 700_000_000 && x.id <= 799_999_999 && Number.isInteger(x.id)));
});

test("many on one day are one notification with the sum; who is late from the day before is added", () => {
  const rows = ["أ", "ب", "ج", "د", "هـ"].map((n, i) => row(n, n, BigInt(100 * (i + 1))));
  const p = planReminders([...rows, row("x", "سامر", 40n)], [...rows.map((r) => ({ contactId: r.contactId, date: "2026-12-27" })), { contactId: "x", date: "2026-12-26" }], now, money);
  const day = p.find((x) => x.at.getDate() === 27)!;
  assert.equal(day.title, "اليوم موعد تسديد 5 زبائن"); assert.match(day.body, /المجموع 1500\./); assert.match(day.body, /و1 غيرهم/); assert.match(day.body, /متأخر من أمس: سامر 40\./);
  assert.equal(new Set(p.map((x) => x.id)).size, p.length); assert.equal(new Set(p.map((x) => x.at.toDateString())).size, p.length);
});

test("paid, past, and today after ten: nothing is sent late or for nothing", () => {
  assert.deepEqual(planReminders([row("a", "أ", 0n)], [{ contactId: "a", date: "2026-12-28" }], now, money), []);
  assert.deepEqual(planReminders([row("a", "أ", 5n)], [{ contactId: "a", date: "2026-12-20" }], now, money), []);
  assert.deepEqual(planReminders([row("a", "أ", 5n)], [{ contactId: "a", date: "2026-12-25" }], now, money).map((x) => x.at.getDate()), [26]);
  const many = Array.from({ length: 300 }, (_, i) => row(`${i}`, `ز${i}`, 1n));
  assert.ok(planReminders(many, many.map((r, i) => ({ contactId: r.contactId, date: addDays("2026-12-26", i) })), now, money).length <= 60);
});

test("a day said offline, for a name not sent yet, waits and goes under the real name; a refusal is told and dropped", async () => {
  const m = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); }, key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size; } };
  try {
    const ctx = { orgId: "o", userId: "u" } as ShopContext; let mode = "off"; const sent: unknown[] = []; const server = new Map<string, string>();
    const sb = { rpc: async (fn: string, a: { p_contact: string; p_date: string | null }) => {
      if (mode === "off") return { data: null, error: { message: "TypeError: Failed to fetch" } };
      if (fn === "list_debt_dues") return { data: [...server].map(([contact_id, due_date]) => ({ contact_id, due_date })), error: null };
      sent.push([a.p_contact, a.p_date]);
      if (mode === "no") return { data: null, error: { message: "customer not found" } };
      if (a.p_date) server.set(a.p_contact, a.p_date); else server.delete(a.p_contact);
      return { data: null, error: null };
    } } as never;
    await setDue(sb, ctx, "local-9", "2026-12-30"); await setDue(sb, ctx, "c1", "2026-12-28");
    assert.deepEqual(savedDues(ctx).map((d) => d.contactId).sort(), ["c1", "local-9"]);
    mode = "on"; await loadDues(sb, ctx);
    assert.ok(JSON.stringify(sent).includes("c1") && !JSON.stringify(sent).includes("local-"));
    writeIdMap(idMapKey("o", "u"), new Map([["local-9", "c9"]]));
    assert.deepEqual((await loadDues(sb, ctx)).map((d) => `${d.contactId} ${d.date}`).sort(), ["c1 2026-12-28", "c9 2026-12-30"]);
    assert.ok(![...m.keys()].some((k) => k.startsWith("sama-due-waiting")));
    await setDue(sb, ctx, "c1", null); assert.deepEqual(savedDues(ctx).map((d) => d.contactId), ["c9"]);
    mode = "no"; await assert.rejects(setDue(sb, ctx, "c5", "2026-12-29"), /customer not found/); assert.deepEqual(savedDues(ctx).map((d) => d.contactId), ["c9"]);
  } finally { delete (globalThis as { localStorage?: unknown }).localStorage; }
});
