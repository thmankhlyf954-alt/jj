// The reminder of a day a customer promised to pay (debt-plan.ts): a notification the phone itself keeps,
// so it comes with the app closed, without internet, and after a restart. One that cannot be kept never
// stops a sale.
import type { SupabaseClient } from "@supabase/supabase-js";
import { FIRST_ID, LAST_ID, loadDues, owedDues, planReminders, type Reminder } from "./debt-plan.ts";
import { formatMinor } from "./money.ts";
import { isNative } from "./native-share.ts";
import { loadBalancesCopy, offlineBalances, todayISO, type ShopContext } from "./shop.ts";

const CHANNEL = "debt-due";
// The module, never the plugin itself: a plugin answers to every name, «then» too, so awaiting one never ends.
const plugin = () => import("@capacitor/local-notifications");

/** Asks once for the phone's permission; false when reminders cannot come (refused, or not the app). */
export async function mayRemind(ask: boolean): Promise<boolean> {
  if (!isNative()) return false;
  try {
    const { LocalNotifications: p } = await plugin(), s = await p.checkPermissions();
    if (s.display === "granted") return true;
    return ask ? (await p.requestPermissions()).display === "granted" : false;
  } catch { return false; } // an older app shell without the plugin
}

let turn: Promise<unknown> = Promise.resolve();
/** Makes the phone keep exactly these reminders (its other notifications are left alone). */
function keepReminders(plan: Reminder[]): Promise<void> {
  const run = async () => {
    if (!isNative()) return;
    const { LocalNotifications: p } = await plugin();
    const old = (await p.getPending()).notifications.filter((n) => n.id >= FIRST_ID && n.id <= LAST_ID);
    if (old.length) await p.cancel({ notifications: old.map((n) => ({ id: n.id })) });
    if (!plan.length || (await p.checkPermissions()).display !== "granted") return;
    await p.createChannel({ id: CHANNEL, name: "مواعيد تسديد الديون", description: "تذكير بالزبائن الذين حان موعدهم", importance: 4, visibility: 0 });
    await p.schedule({ notifications: plan.map((r) => ({ id: r.id, title: r.title, body: r.body, largeBody: r.body, channelId: CHANNEL, schedule: { at: r.at, allowWhileIdle: true }, extra: { tab: "debts" } })) });
  };
  const next = turn.then(run, run).catch(() => undefined);
  turn = next;
  return next;
}

const currencySign = (c: string) => (c === "SYP" ? "ل.س" : c);
/** Brings the phone's reminders in line with today's debts; returns who is due today or late, for the bell. */
export async function refreshReminders(sb: SupabaseClient, ctx: ShopContext): Promise<{ today: number; late: number }> {
  const dues = await loadDues(sb, ctx), copy = loadBalancesCopy(ctx);
  if (!copy) return { today: 0, late: 0 }; // debts never read here: nothing is known, nothing is changed
  const rows = offlineBalances(ctx, copy), day = todayISO();
  await keepReminders(planReminders(rows, dues, new Date(), (v) => `${formatMinor(v, ctx.decimals)} ${currencySign(ctx.currency)}`));
  const owed = owedDues(rows, dues);
  return { today: owed.filter((x) => x.date === day).length, late: owed.filter((x) => x.date < day).length };
}
/** On sign-out: another person's phone says nothing about this shop. */
export const forgetReminders = (): Promise<void> => keepReminders([]);

/** Runs when a reminder is tapped, also when the tap opened the app. */
export function onReminderTap(open: () => void): () => void {
  if (!isNative()) return () => undefined;
  let gone = false, off: (() => void) | undefined;
  void plugin().then(({ LocalNotifications: p }) => p.addListener("localNotificationActionPerformed", (e) => { if ((e.notification.extra as { tab?: string } | undefined)?.tab === "debts") open(); }))
    .then((h) => { if (gone) void h.remove(); else off = () => void h.remove(); }).catch(() => undefined);
  return () => { gone = true; off?.(); };
}
