import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { mockBackend } from "./mock";

type Note = { id: number; title: string; body: string; schedule: { at: string } };
/** The Android shell's notification plugin, as the app sees it. */
async function phone(page: Page, permission: "granted" | "denied") {
  await page.addInitScript((perm) => {
    const w = window as unknown as Record<string, unknown> & { kept: Note[]; tap?: (n: unknown) => void };
    type Note = { id: number };
    w.kept = JSON.parse(localStorage.getItem("test-kept") ?? "[]") as never[];
    const save = () => localStorage.setItem("test-kept", JSON.stringify(w.kept));
    const methods = ["checkPermissions", "requestPermissions", "getPending", "cancel", "createChannel", "schedule"].map((name) => ({ name, rtype: "promise" }));
    w.androidBridge = { postMessage: () => undefined };
    w.Capacitor = {
      PluginHeaders: [{ name: "LocalNotifications", methods: [...methods, { name: "addListener", rtype: "callback" }, { name: "removeListener", rtype: "promise" }] }],
      nativeCallback: (_p: string, _m: string, _o: unknown, cb: (n: unknown) => void) => { w.tap = cb; return "1"; },
      nativePromise: async (_p: string, m: string, o: { notifications: Note[] }) => {
        if (m === "checkPermissions") return { display: localStorage.getItem("test-perm") ?? "prompt" };
        if (m === "requestPermissions") { localStorage.setItem("test-perm", perm); return { display: perm }; }
        if (m === "getPending") return { notifications: w.kept };
        if (m === "cancel") { w.kept = w.kept.filter((n) => !o.notifications.some((x) => x.id === (n as Note).id)); save(); return; }
        if (m === "schedule") { w.kept.push(...(JSON.parse(JSON.stringify(o.notifications)) as never[])); save(); return { notifications: [] }; }
      },
    };
  }, permission);
}
const kept = (page: Page) => page.evaluate(() => (window as unknown as { kept: Note[] }).kept);

test("a credit sale with a day: the phone keeps the reminder, paying takes it away, a tap opens the debts", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await phone(page, "granted");
  await mockBackend(page);
  let owes = "0"; let day: string | null = null; const rest = "https://mock.supabase.co/rest/v1/";
  await page.route(`${rest}v_contacts_safe*`, (r) => r.fulfill({ json: [{ id: "c1", name: "أحمد", kind: "customer", phone: "0935", currency: "SYP" }] }));
  await page.route(`${rest}v_contact_balances*`, (r) => r.fulfill({ json: owes === "0" ? [] : [{ contact_id: "c1", name: "أحمد", phone: "0935", account_side: "receivable", currency: "SYP", balance_minor: owes }] }));
  await page.route(`${rest}rpc/set_debt_due`, (r) => { day = (JSON.parse(r.request().postData()!) as { p_date: string | null }).p_date; return r.fulfill({ json: null }); });
  await page.route(`${rest}rpc/list_debt_dues`, (r) => r.fulfill({ json: day ? [{ contact_id: "c1", due_date: day }] : [] }));
  await page.route(`${rest}rpc/record_shop_trade`, (r) => { owes = "150"; return r.fulfill({ json: { invoice_id: "i1", number: "S1", replayed: false } }); });
  await page.goto("/"); await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click(); await page.getByRole("dialog").getByText("المبيعات والفواتير").click();
  await page.getByRole("button", { name: /صابون غار حلبي/ }).first().click();
  const bill = page.getByRole("region", { name: "فاتورة البيع" });
  await bill.getByRole("button", { name: "دَين", exact: true }).click();
  await bill.locator("select").first().selectOption("c1");
  const pick = bill.getByRole("group", { name: "موعد التسديد" });
  await pick.getByRole("button", { name: "بعد أسبوع" }).click();
  await pick.scrollIntoViewIfNeeded(); await page.screenshot({ path: "test-results/due-sale.png" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole("button", { name: "بيع", exact: true }).last().click();
  await expect.poll(async () => (await kept(page)).map((n) => n.title)).toEqual(["اليوم موعد تسديد أحمد", "أحمد تأخر عن موعده"]);
  const [n] = await kept(page);
  expect(n.body).toContain("1.50 ل.س"); expect(new Date(n.schedule.at).getHours()).toBe(10);
  // Tapped: the debts, with his day under his name; another day moves the reminder.
  await page.keyboard.press("Escape"); await page.waitForTimeout(500);
  await page.evaluate(() => (window as unknown as { tap: (n: unknown) => void }).tap({ actionId: "tap", notification: { extra: { tab: "debts" } } }));
  await expect(page.locator("[data-due]")).toContainText("موعده");
  await page.getByRole("button", { name: /أحمد/ }).first().click();
  await page.getByRole("group", { name: "موعد التسديد" }).getByRole("button", { name: "غداً" }).click();
  await expect(page.locator("[data-due]")).toHaveText("موعده غداً");
  await expect.poll(async () => (await kept(page)).length).toBe(2);
  await expect(page.locator(".sama-toast")).toHaveCount(0, { timeout: 15_000 });
  await page.screenshot({ path: "test-results/due-debts.png" });
  // Paid on another phone: opening the app is enough.
  owes = "0"; await page.reload(); await page.locator(".p-fab").waitFor();
  await expect.poll(async () => (await kept(page)).length).toBe(0);
});

test("notifications refused: the sale and the day are kept, and he is told where to allow them", async ({ page }) => {
  await phone(page, "denied");
  await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/v_contact_balances*", (r) => r.fulfill({ json: [{ contact_id: "c1", name: "أحمد", phone: null, account_side: "receivable", currency: "SYP", balance_minor: "500" }] }));
  await page.goto("/"); await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click(); await page.getByRole("dialog").getByText("الديون", { exact: false }).first().click();
  await page.getByRole("button", { name: /أحمد/ }).first().click();
  await page.getByRole("group", { name: "موعد التسديد" }).getByRole("button", { name: "بعد شهر" }).click();
  await expect(page.getByText(/لتصلك الإشعارات/)).toBeVisible();
  expect(await kept(page)).toEqual([]);
});
