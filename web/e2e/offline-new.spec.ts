import { expect, test } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import { mockBackend, ORG, USER } from "./mock";

/** Every server call fails while `state.offline` is true (mocked routes would otherwise still answer). */
async function cutWhenOffline(page: Page, state: { offline: boolean }) {
  await page.route("https://mock.supabase.co/**", (r) => (state.offline ? r.abort("internetdisconnected") : r.fallback()));
}
async function goOffline(context: BrowserContext, state: { offline: boolean }) { await context.setOffline(true); state.offline = true; }
async function goOnline(page: Page, context: BrowserContext, state: { offline: boolean }) {
  await context.setOffline(false); state.offline = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
}

test("offline: a purchase of a new item from a new supplier on credit is kept, then sent in order", async ({ page, context }) => {
  const calls = await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/rpc/create_contact", async (r) => {
    calls.push({ fn: "create_contact", args: JSON.parse(r.request().postData() || "{}") });
    return r.fulfill({ json: "c-new" });
  });
  await page.route("https://mock.supabase.co/rest/v1/rpc/upsert_quick_product", async (r) => {
    calls.push({ fn: "upsert_quick_product", args: JSON.parse(r.request().postData() || "{}") });
    return r.fulfill({ json: { id: "p-new" } });
  });
  const state = { offline: false };
  await cutWhenOffline(page, state);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المخزون", { exact: true }).first().click();
  await page.getByRole("button", { name: "فاتورة مورد" }).click();
  await goOffline(context, state);
  await page.getByRole("button", { name: "إضافة يدوية بدون كاميرا" }).click();
  await page.getByPlaceholder("اسم الصنف", { exact: true }).fill("زيت 1 لتر");
  await page.getByRole("textbox", { name: "العدد" }).fill("3");
  await page.getByPlaceholder("سعر الشراء").fill("2");
  await page.getByRole("button", { name: "دَين" }).click();
  await page.getByPlaceholder("اسم مورد جديد").fill("مؤسسة النور");
  await page.getByRole("button", { name: "شراء", exact: true }).click();
  await expect(page.getByText("حُفظ الشراء على الجهاز")).toBeVisible();
  await expect(page.getByText("2 عملية بانتظار الإرسال")).toBeVisible();
  expect(calls.filter((c) => ["create_contact", "upsert_quick_product", "record_shop_trade"].includes(c.fn))).toHaveLength(0);

  await goOnline(page, context, state);
  await expect.poll(() => calls.filter((c) => c.fn === "record_shop_trade").length, { timeout: 15_000 }).toBe(1);
  const order = calls.filter((c) => ["create_contact", "upsert_quick_product", "record_shop_trade"].includes(c.fn)).map((c) => c.fn);
  expect(order).toEqual(["create_contact", "upsert_quick_product", "record_shop_trade"]);
  expect(calls.find((c) => c.fn === "create_contact")!.args).toMatchObject({ p_name: "مؤسسة النور", p_kind: "supplier" });
  const trade = calls.find((c) => c.fn === "record_shop_trade")!;
  expect(trade.args).toMatchObject({ p_kind: "purchase", p_contact: "c-new", p_paid_minor: "0" });
  expect(trade.args.p_lines).toEqual([{ product_id: "p-new", qty_milli: "3000", unit_minor: "200" }]);
  await expect(page.getByText(/عملية بانتظار الإرسال/)).toHaveCount(0);
});

test("offline: a customer added offline appears at once and can buy on credit", async ({ page, context }) => {
  const calls = await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/rpc/create_contact", async (r) => {
    calls.push({ fn: "create_contact", args: JSON.parse(r.request().postData() || "{}") });
    return r.fulfill({ json: "c-new" });
  });
  const state = { offline: false };
  await cutWhenOffline(page, state);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  // The app keeps its screens once opened with internet (the phone app has them built in).
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("العملاء والديون").click();
  await page.getByRole("tab", { name: "الأسماء" }).click();
  await expect(page.getByRole("button", { name: "إضافة" }).first()).toBeVisible();
  await goOffline(context, state);
  await page.getByRole("button", { name: "إضافة" }).first().click();
  await page.locator("#contact-name").fill("أم محمد");
  await page.getByRole("button", { name: "حفظ", exact: true }).click();
  await expect(page.getByText("حُفظ أم محمد على الجهاز")).toBeVisible();
  await expect(page.getByText("أم محمد").first()).toBeVisible();
  // The new name is ready for a credit sale at once, still offline.
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المبيعات والفواتير").click();
  await page.getByPlaceholder("ابحث عن صنف أو اكتب اسماً جديداً").fill("مياه");
  await page.getByRole("button", { name: /مياه معدنية 500 مل/ }).first().click();
  await page.getByRole("button", { name: "دَين" }).click();
  await page.getByRole("combobox", { name: "الزبون" }).selectOption({ label: "أم محمد" });
  await page.getByRole("button", { name: "بيع", exact: true }).click();
  await expect(page.getByText("حُفظ البيع على الجهاز")).toBeVisible();
  expect(calls.filter((c) => c.fn === "create_contact" || c.fn === "record_shop_trade")).toHaveLength(0);
  await goOnline(page, context, state);
  await expect.poll(() => calls.filter((c) => c.fn === "record_shop_trade").length, { timeout: 15_000 }).toBe(1);
  expect(calls.filter((c) => c.fn === "create_contact")).toHaveLength(1);
  const trade = calls.find((c) => c.fn === "record_shop_trade")!;
  expect(trade.args).toMatchObject({ p_kind: "sales", p_contact: "c-new", p_paid_minor: "0" });
});

test("refused operations: one tap sends them all again, or deletes them all", async ({ page }) => {
  const calls = await mockBackend(page);
  const failed = (id: string, now: number) => ({
    op: "trade", kind: "sales", key: `offline-sale-${id}`, orgId: ORG, branchId: "b1", currency: "USD", date: "2026-12-08", createdAt: now,
    status: "failed", error: "الكمية المتوفرة في المخزون لا تكفي.", attempts: 1, contactId: null, cashboxId: "cb1",
    lines: [{ product_id: "p1", qty_milli: "1000", unit_minor: "75", name: "مياه" }], paidMinor: "75", totalMinor: "75",
  });
  await page.addInitScript(([key, items]) => { if (!localStorage.getItem(key as string)) localStorage.setItem(key as string, items as string); },
    [`sama-outbox:${ORG}:${USER}`, JSON.stringify([failed("a", 1), failed("b", 2)])]);
  await page.goto("/");
  await page.getByText("2 مرفوض").click();
  await expect(page.getByText(/سجّل استلامها من «المخزون»/)).toBeVisible();
  await page.getByRole("button", { name: "أعد إرسال الكل" }).click();
  await expect.poll(() => calls.filter((c) => c.fn === "record_shop_trade").length, { timeout: 15_000 }).toBe(2);
  await expect(page.getByText(/مرفوض|بانتظار الإرسال/)).toHaveCount(0);
});

test("offline: a sale of an item that ran out is refused at once, like online, with no way around it", async ({ page, context }) => {
  await mockBackend(page);
  const state = { offline: false };
  await cutWhenOffline(page, state);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المبيعات والفواتير").click();
  await expect(page.getByPlaceholder("ابحث عن صنف أو اكتب اسماً جديداً")).toBeVisible();
  await goOffline(context, state);
  await page.getByPlaceholder("ابحث عن صنف أو اكتب اسماً جديداً").fill("صابون");
  await page.getByRole("button", { name: /صابون غار حلبي/ }).first().click();
  for (let i = 0; i < 2; i++) {
    await page.getByRole("button", { name: "بيع", exact: true }).click();
    await expect(page.getByText(/نفد المخزون: المتوفر من «صابون غار حلبي» 0 فقط/).first()).toBeVisible();
  }
  await expect(page.getByText(/بانتظار الإرسال/)).toHaveCount(0);
});

test("waiting operations show in the home figures, the cash box and the history, marked «بانتظار الإرسال»", async ({ page }) => {
  await mockBackend(page);
  // The server cannot be reached for sending, so the sale stays waiting on the device.
  await page.route("https://mock.supabase.co/rest/v1/rpc/record_shop_trade", (r) => r.abort("internetdisconnected"));
  const d = new Date();
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const waiting = {
    op: "trade", kind: "sales", key: "offline-sale-w1", orgId: ORG, branchId: "b1", currency: "USD", date: day, createdAt: Date.now(),
    status: "pending", attempts: 0, contactId: null, cashboxId: "cb1",
    lines: [{ product_id: "p1", qty_milli: "1000", unit_minor: "75", name: "مياه معدنية" }], paidMinor: "75", totalMinor: "75",
  };
  await page.addInitScript(([key, items]) => { if (!localStorage.getItem(key as string)) localStorage.setItem(key as string, items as string); },
    [`sama-outbox:${ORG}:${USER}`, JSON.stringify([waiting])]);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  // The figures panel exists in the wide and the narrow layout; one of them is on screen.
  await expect(page.locator("p:visible", { hasText: "تشمل الأرقام 1 عملية محفوظة على الجهاز بانتظار الإرسال." })).toHaveCount(1);

  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("الصندوق", { exact: true }).click();
  await expect(page.getByText(/محسوبة في الأرقام أعلاه/)).toBeVisible();
  await expect(page.getByText("بيع: مياه معدنية")).toBeVisible();
  await expect(page.getByText("+0.75")).toBeVisible();

  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("سجل العمليات").click();
  await expect(page.getByText("بيع: مياه معدنية")).toBeVisible();
  await expect(page.locator("section").getByText("بانتظار الإرسال", { exact: true })).toBeVisible();
});
