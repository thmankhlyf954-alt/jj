// The day a customer promised to pay (0101): kept on the phone and on the server, and what to say about it.
// Nothing here moves money.
import type { SupabaseClient } from "@supabase/supabase-js";
import { idMapKey, isLocalId, loadCache, readIdMap, saveCache } from "./outbox.ts";
import { isNetworkError, isSignInLapse } from "./op-key.ts";
import { todayISO, type Balance, type ShopContext } from "./shop.ts";

export type Due = { contactId: string; date: string };
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const cacheOf = (ctx: ShopContext) => `sama-cache:dues:${ctx.orgId}`;
const waitingOf = (ctx: ShopContext) => `sama-due-waiting:${ctx.orgId}:${ctx.userId}`;

/** Days said without a connection (or for a name not sent yet); null: taken away. */
type Waiting = Record<string, string | null>;
function readWaiting(ctx: ShopContext): Waiting {
  try {
    const v = JSON.parse(localStorage.getItem(waitingOf(ctx)) ?? "{}") as Waiting;
    return Object.fromEntries(Object.entries(v ?? {}).filter(([, d]) => d === null || (typeof d === "string" && DAY.test(d))));
  } catch { return {}; }
}
function writeWaiting(ctx: ShopContext, w: Waiting): void {
  try { if (Object.keys(w).length) localStorage.setItem(waitingOf(ctx), JSON.stringify(w)); else localStorage.removeItem(waitingOf(ctx)); } catch { /* the day is only a help */ }
}

/** Sends the days that wait. One the server refuses is dropped; a lost line keeps the rest. */
async function flush(sb: SupabaseClient, ctx: ShopContext): Promise<string> {
  let refused = "";
  const ids = readIdMap(idMapKey(ctx.orgId, ctx.userId));
  for (const [id, date] of Object.entries(readWaiting(ctx))) {
    const real = isLocalId(id) ? ids.get(id) : id;
    if (!real) continue; // the name itself still waits
    const { error } = await sb.rpc("set_debt_due", { p_org: ctx.orgId, p_contact: real, p_date: date });
    if (error && (isNetworkError(error.message) || isSignInLapse(error.message))) return refused;
    if (error) refused = error.message;
    const now = readWaiting(ctx);
    if (now[id] === date) { delete now[id]; writeWaiting(ctx, now); }
  }
  return refused;
}

const overlay = (ctx: ShopContext, list: Due[]): Due[] => {
  const ids = readIdMap(idMapKey(ctx.orgId, ctx.userId)), m = new Map(list.map((d) => [d.contactId, d.date]));
  for (const [id, date] of Object.entries(readWaiting(ctx))) { const k = ids.get(id) ?? id; if (date) m.set(k, date); else m.delete(k); }
  return [...m].map(([contactId, date]) => ({ contactId, date }));
};
export const savedDues = (ctx: ShopContext): Due[] => overlay(ctx, loadCache<Due>(cacheOf(ctx)).filter((d) => !!d?.contactId && DAY.test(d.date ?? "")));

/** The days as the server has them, or the last known ones without a connection. */
export async function loadDues(sb: SupabaseClient, ctx: ShopContext): Promise<Due[]> {
  try {
    await flush(sb, ctx);
    const { data, error } = await sb.rpc("list_debt_dues", { p_org: ctx.orgId });
    if (error || !Array.isArray(data)) return savedDues(ctx);
    saveCache(cacheOf(ctx), (data as Array<{ contact_id: string; due_date: string }>).map((d) => ({ contactId: d.contact_id, date: d.due_date })));
  } catch { /* offline */ }
  return savedDues(ctx);
}

/** Keeps the day at once, then sends it. Throws only when the server refuses it. */
export async function setDue(sb: SupabaseClient, ctx: ShopContext, contactId: string, date: string | null): Promise<void> {
  if (date !== null && !DAY.test(date)) throw new Error("تاريخ غير صالح");
  writeWaiting(ctx, { ...readWaiting(ctx), [contactId]: date });
  let refused = "";
  try { refused = await flush(sb, ctx); } catch { /* sent with the next opening */ }
  if (refused) throw new Error(refused);
  if (!(contactId in readWaiting(ctx))) saveCache(cacheOf(ctx), [...loadCache<Due>(cacheOf(ctx)).filter((d) => d.contactId !== contactId), ...(date ? [{ contactId, date }] : [])]);
}

export const addDays = (day: string, n: number): string => { const [y, m, d] = day.split("-").map(Number); return todayISO(new Date(y, m - 1, d + n)); };
export const addMonth = (day: string): string => {
  const [y, m, d] = day.split("-").map(Number), last = new Date(y, m + 1, 0).getDate();
  return todayISO(new Date(y, m, Math.min(d, last)));
};

export type Reminder = { id: number; title: string; body: string; at: Date };
/** The hour the reminder comes, on the phone's clock. */
export const REMIND_HOUR = 10;
export const FIRST_ID = 700_000_000, LAST_ID = 799_999_999;
const MOST = 60;
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 40);

/** Who still owes and has a day: soonest first. A paid debt has no reminder. */
export function owedDues(rows: Balance[], dues: Due[]): Array<{ row: Balance; date: string }> {
  const day = new Map(dues.map((d) => [d.contactId, d.date]));
  return rows.filter((r) => r.side === "receivable" && r.amount > 0n && day.has(r.contactId)).map((row) => ({ row, date: day.get(row.contactId)! }))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.row.amount > b.row.amount ? -1 : 1));
}

/** One notification a day at most: who promised that day, and who promised the day before and has not paid. */
export function planReminders(rows: Balance[], dues: Due[], now: Date, money: (v: bigint) => string): Reminder[] {
  const all = owedDues(rows, dues), out: Reminder[] = [];
  for (const day of [...new Set(all.flatMap((x) => [x.date, addDays(x.date, 1)]))].sort()) {
    const [y, m, d] = day.split("-").map(Number), at = new Date(y, m - 1, d, REMIND_HOUR);
    if (at <= now) continue;
    const due = all.filter((x) => x.date === day), late = all.filter((x) => addDays(x.date, 1) === day), main = due.length ? due : late;
    const names = (l: typeof all) => l.slice(0, 4).map((x) => `${oneLine(x.row.name)} ${money(x.row.amount)}`).join("، ") + (l.length > 4 ? ` و${l.length - 4} غيرهم` : "");
    const one = main.length === 1 ? oneLine(main[0].row.name) : "";
    const title = due.length ? (one ? `اليوم موعد تسديد ${one}` : `اليوم موعد تسديد ${due.length} زبائن`) : one ? `${one} تأخر عن موعده` : `${late.length} زبائن تأخروا عن موعدهم`;
    const sum = main.reduce((t, x) => t + x.row.amount, 0n);
    let body = one ? `الباقي عليه ${money(sum)}. اضغط لتذكيره أو تسجيل الدفعة.` : `${names(main)}. المجموع ${money(sum)}.`;
    if (due.length && late.length) body += ` متأخر من أمس: ${names(late)}.`;
    out.push({ id: FIRST_ID + Math.round(Date.UTC(y, m - 1, d) / 86_400_000), title, body, at });
    if (out.length >= MOST) break;
  }
  return out;
}

