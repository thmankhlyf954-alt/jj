import { expect, test, type Page } from "@playwright/test";
import { mockBackend, type Calls } from "./mock";

const BRAIN = "https://mock.supabase.co/functions/v1/sama-ai-brain";
const row = (name: string, amount: string, i: number, struck = false) => ({ name, amount, struck, box_2d: [115 + i * 63, 40, 160 + i * 63, 950] });
const made = (c: Calls) => c.filter((x) => x.fn === "create_contact");
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
const brain = (page: Page, reads: unknown[], sent?: unknown[]) => page.route(BRAIN, (r) => { sent?.push(r.request().postDataJSON()); return r.fulfill({ json: { ok: true, quota: {}, models: ["a", "b"], reads } }); });

const A = { page_kind: "list", total: "٢٣٬٥٥٠", rows: [row("أبو محمد", "١٢٥٠٠", 0), row("خالد السالم", "3250", 1), row("ياسر الحسن", "7400", 2, true), row("حسين جارنا", "7800", 3)] };
const B = { page_kind: "list", total: "23550", rows: [row("ابو محمد", "12,500", 0), row("خالد السالم", "8250", 1), row("ياسر الحسن", "7400", 2, true), row("حسين جارنا", "7800", 3)] };

async function openNotebook(page: Page, lira = /^القديمة/) {
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("العملاء والديون", { exact: true }).click();
  await page.getByRole("button", { name: "صوّر دفترك القديم" }).click();
  const sheet = page.getByRole("dialog", { name: "صوّر دفترك القديم" });
  await expect(sheet.getByRole("button", { name: "من الصور" })).toBeDisabled(); // the lira is asked first, never assumed
  await sheet.getByRole("button", { name: lira }).click();
  await sheet.locator('input[type="file"]').last().setInputFiles("e2e/files/debt-page.jpg");
  await expect(sheet.locator("[data-row]").first()).toBeVisible();
  return sheet;
}
const contactOk = (page: Page, calls: Calls, answer?: (n: number) => "ok" | "drop" | "refuse") => page.route("https://mock.supabase.co/rest/v1/rpc/create_contact", (r) => {
  const n = made(calls).length + 1;
  calls.push({ fn: "create_contact", args: r.request().postDataJSON() });
  const a = answer?.(n) ?? "ok";
  return a === "drop" ? r.abort("connectionreset") : a === "refuse" ? r.fulfill({ status: 400, json: { message: "forbidden", code: "42501" } }) : r.fulfill({ json: `c-${n}` });
});

for (const theme of ["light", "dark"]) {
  test(`the old book: unclear numbers stay empty, nothing is saved before each line is confirmed (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.addInitScript((t) => localStorage.setItem("sama-appearance", t), theme);
    const calls = await mockBackend(page);
    const sent: unknown[] = [];
    await brain(page, [A, B], sent);
    const sheet = await openNotebook(page);
    await contactOk(page, calls);
    expect(sent).toHaveLength(1); expect(sent[0]).toMatchObject({ mode: "notebook", mime_type: "image/jpeg" });
    const rows = sheet.locator("[data-row]");
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(0).getByLabel(/^المبلغ/)).toHaveValue("12500");
    await expect(rows.nth(0)).toContainText("125.00"); // the old lira, divided by 100
    await expect(rows.nth(1).getByLabel(/^المبلغ/)).toHaveValue(""); // the readings differ: never picked
    await expect(rows.nth(1)).toContainText("3250 أو 8250");
    await expect(rows.nth(1).getByRole("button", { name: "مطابق" })).toBeDisabled();
    await expect(rows.nth(2)).toContainText("مشطوب");
    await expect(sheet.locator("[data-totals]")).toContainText("ينقصه أرقام");
    await expect(sheet.getByRole("button", { name: "طابق سطراً واحداً على الأقل" })).toBeDisabled();
    await fits(page);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `test-results/notebook-${theme}.png` });
    await rows.nth(1).getByLabel(/^المبلغ/).fill("3250");
    await expect(sheet.locator("[data-totals]")).toContainText("المجموعان متطابقان");
    await rows.nth(0).getByRole("button", { name: "مطابق" }).click();
    await rows.nth(1).getByRole("button", { name: "مطابق" }).click();
    // Changing a confirmed number takes its confirmation back.
    await rows.nth(1).getByLabel(/^المبلغ/).fill("3260");
    await expect(sheet.locator("[data-totals]")).toContainText("المجموعان مختلفان");
    await expect(sheet.getByRole("button", { name: /^حفظ 1/ })).toContainText("125.00");
    await rows.nth(1).getByLabel(/^المبلغ/).fill("3250");
    await rows.nth(1).getByRole("button", { name: "مطابق" }).click();
    expect(made(calls)).toHaveLength(0);
    await sheet.getByRole("button", { name: /^حفظ 2/ }).dblclick();
    await expect(sheet.locator('[data-state="saved"]')).toHaveCount(2);
    expect(made(calls).map((c) => [c.args.p_name, c.args.p_opening_balance_minor, c.args.p_opening_side, c.args.p_kind, c.args.p_currency])).toEqual([["أبو محمد", "12500", "receivable", "customer", "SYP"], ["خالد السالم", "3250", "receivable", "customer", "SYP"]]);
    expect(new Set(made(calls).map((c) => c.args.p_key)).size).toBe(2);
  });
}

test("the new lira is not divided; a lost reply is sent again as the very same line, and a refusal is shown", async ({ page }) => {
  const calls = await mockBackend(page);
  await brain(page, [A, B]);
  const sheet = await openNotebook(page, /^الجديدة/);
  await contactOk(page, calls, (n) => (n === 1 ? "drop" : n === 3 ? "refuse" : "ok"));
  const rows = sheet.locator("[data-row]");
  await rows.nth(0).getByRole("button", { name: "مطابق" }).click();
  await rows.nth(3).getByRole("button", { name: "مطابق" }).click();
  await sheet.getByRole("button", { name: /^حفظ 2/ }).click();
  await expect(rows.nth(0)).toContainText("لن يتكرر");
  await expect(rows.nth(0).getByLabel("الاسم")).toBeDisabled(); // what was sent cannot be changed now
  await sheet.getByRole("button", { name: /^حفظ 2/ }).click();
  await expect(rows.nth(0)).toHaveAttribute("data-state", "saved");
  await expect(rows.nth(3)).toContainText("لم يُحفظ الدين");
  const c = made(calls);
  expect(c[0].args).toEqual(c[1].args); // same key, same line
  expect(c[0].args.p_opening_balance_minor).toBe("1250000");
});

test("a name already saved, or twice on the page, is never added", async ({ page }) => {
  const calls = await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/v_contacts_safe*", (r) => r.fulfill({ json: [{ id: "c1", name: "ابو محمد", kind: "customer", phone: null, currency: "SYP" }] }));
  const two = { page_kind: "list", total: "", rows: [row("أبو محمد", "100", 0), row("زيد", "200", 1), row("زيد", "300", 2)] };
  await brain(page, [two, two]);
  const sheet = await openNotebook(page);
  await contactOk(page, calls);
  const rows = sheet.locator("[data-row]");
  await expect(rows.nth(0)).toContainText("مسجّل عندك");
  await expect(rows.nth(1)).toContainText("مكرر"); await expect(rows.nth(2)).toContainText("مكرر");
  for (let i = 0; i < 3; i++) await expect(rows.nth(i).getByRole("button", { name: "مطابق" })).toBeDisabled();
  await rows.nth(2).getByLabel("الاسم").fill("زيد الحلاق");
  await rows.nth(1).getByRole("button", { name: "مطابق" }).click();
  await sheet.getByRole("button", { name: /^حفظ 1/ }).click();
  await expect(rows.nth(1)).toHaveAttribute("data-state", "saved");
  expect(made(calls).map((c) => c.args.p_name)).toEqual(["زيد"]);
});

test("nothing is sent before the owner agrees; a failed reading records nothing", async ({ page }) => {
  await mockBackend(page);
  let asked = 0;
  await page.route("https://mock.supabase.co/rest/v1/ai_consents*", (r) => r.fulfill({ json: null }));
  await page.route(BRAIN, (r) => { asked++; return r.fulfill({ status: 500, json: { error: "x" } }); });
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("العملاء والديون", { exact: true }).click();
  await page.getByRole("button", { name: "صوّر دفترك القديم" }).click();
  const sheet = page.getByRole("dialog", { name: "صوّر دفترك القديم" });
  await expect(sheet.getByText("يلزم إذن صاحب المحل")).toBeVisible();
  await expect(sheet.getByRole("button", { name: "من الصور" })).toHaveCount(0);
  await sheet.getByRole("button", { name: "أوافق" }).click();
  await sheet.getByRole("button", { name: /^الجديدة/ }).click();
  expect(asked).toBe(0);
  await sheet.locator('input[type="file"]').last().setInputFiles("e2e/files/debt-page.jpg");
  await expect(sheet.getByRole("alert")).toContainText("لم يُسجَّل شيء");
  expect(asked).toBe(1);
});

/** A microphone that hears a steady tone (or nothing), through the browser's real recorder. */
const mic = (page: Page, volume: number | "refused") => page.addInitScript((v) => {
  navigator.mediaDevices.getUserMedia = async () => {
    if (v === "refused") throw new DOMException("no", "NotAllowedError");
    const c = new AudioContext(), o = c.createOscillator(), g = c.createGain(), d = c.createMediaStreamDestination();
    g.gain.value = v as number; o.connect(g); g.connect(d); o.start(); await c.resume();
    return d.stream;
  };
}, volume);
async function openVoice(page: Page) {
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المبيعات والفواتير").click();
  await page.getByRole("button", { name: "احكِ وهو يكتب" }).click();
  return page.getByRole("dialog", { name: "احكِ وهو يكتب" });
}
async function speak(page: Page) {
  const s = page.getByRole("dialog", { name: "احكِ وهو يكتب" });
  await s.getByRole("button", { name: "ابدأ الكلام" }).click();
  await expect(s.getByRole("button", { name: "انتهيت" })).toBeVisible();
  await page.waitForTimeout(1200);
  await s.getByRole("button", { name: "انتهيت" }).click();
}
const heard = { heard: "أبو محمد أخد 2 صابون ومي بالدين", intent: "sale", customer: "أبو محمد", payment: "credit", paid: "" };
const V1 = { ...heard, items: [{ said: "صابون", product_name: "صابون غار حلبي", qty: "2", unit_price: "" }, { said: "مي", product_name: "", qty: "1", unit_price: "" }] };
const V2 = { ...heard, items: [{ said: "صابون", product_name: "صابون غار حلبي", qty: "2", unit_price: "" }, { said: "مي", product_name: "مياه معدنية 500 مل", qty: "10", unit_price: "" }] };

for (const theme of ["light", "dark"]) {
  test(`say it, it writes: the doubt is asked about, the invoice is filled, and only «بيع» records it (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.addInitScript((t) => localStorage.setItem("sama-appearance", t), theme);
    await mic(page, 0.4);
    const calls = await mockBackend(page);
    await page.route("https://mock.supabase.co/rest/v1/v_contacts_safe*", (r) => r.fulfill({ json: [{ id: "c1", name: "أبو محمد", kind: "customer", phone: null, currency: "SYP" }] }));
    const sent: Array<{ mode?: string; audio_base64?: string }> = [];
    await brain(page, [V1, V2], sent);
    const s = await openVoice(page);
    await speak(page);
    await expect(s.getByText(/أبو محمد أخد 2 صابون/)).toBeVisible();
    expect(sent[0].mode).toBe("speak"); expect(atob(sent[0].audio_base64!.slice(0, 16)).slice(0, 4)).toBe("RIFF");
    await expect(s.getByRole("button", { name: "ضعها في الفاتورة" })).toBeDisabled();
    await expect(s.getByLabel("العدد: مي")).toHaveValue("");
    await expect(s.getByText("1 أو 10")).toBeVisible();
    await expect(s.getByLabel("الزبون")).toHaveValue("c1");
    await fits(page);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `test-results/voice-${theme}.png` });
    await s.getByLabel("الصنف: مي").selectOption("p1");
    await s.getByLabel("العدد: مي").fill("10");
    await s.getByRole("button", { name: "ضعها في الفاتورة" }).click();
    await expect(s).toHaveCount(0);
    expect(calls.filter((c) => c.fn === "record_shop_trade")).toHaveLength(0); // filling is not selling
    await page.getByRole("button", { name: "بيع", exact: true }).last().click();
    await expect.poll(() => calls.filter((c) => c.fn === "record_shop_trade").length).toBe(1);
    expect(calls.find((c) => c.fn === "record_shop_trade")!.args).toMatchObject({ p_contact: "c1", p_paid_minor: "0", p_lines: [{ product_id: "p2", qty_milli: "2000", unit_minor: "150" }, { product_id: "p1", qty_milli: "10000", unit_minor: "75" }] });
  });
}

test("silence is not sent, a refused microphone is explained, and what is not a sale fills nothing", async ({ page, context }) => {
  await mic(page, 0);
  await mockBackend(page);
  const sent: unknown[] = [];
  await brain(page, [{ ...heard, heard: "أبو محمد دفع 500", intent: "other", items: [] }, { ...heard, intent: "other", items: [] }], sent);
  const s = await openVoice(page);
  await speak(page);
  await expect(s.getByRole("alert")).toContainText("لم أسمع شيئاً");
  expect(sent).toHaveLength(0);
  const two = await context.newPage();
  await mic(two, "refused"); await mockBackend(two);
  const t = await openVoice(two);
  await t.getByRole("button", { name: "ابدأ الكلام" }).click();
  await expect(t.getByRole("alert")).toContainText("بالميكروفون");
  const three = await context.newPage();
  await mic(three, 0.4); await mockBackend(three); await brain(three, [{ ...heard, heard: "أبو محمد دفع 500", intent: "other", items: [] }, { ...heard, intent: "other", items: [] }]);
  const u = await openVoice(three);
  await speak(three);
  await expect(u.getByRole("alert")).toContainText("أبو محمد دفع 500");
});

test("the phone's Back button: closes the picture first, asks before losing rows, and never leaves while saving", async ({ page }) => {
  const calls = await mockBackend(page);
  await brain(page, [A, B]);
  const sheet = await openNotebook(page);
  let release = () => {};
  const held = new Promise<void>((r) => { release = r; });
  await page.route("https://mock.supabase.co/rest/v1/rpc/create_contact", async (r) => { calls.push({ fn: "create_contact", args: r.request().postDataJSON() }); await held; return r.fulfill({ json: "c" }); });
  await sheet.getByRole("button", { name: "الصفحة كاملة" }).click();
  await page.goBack();
  await expect(page.getByRole("button", { name: "إغلاق الصورة" })).toHaveCount(0);
  await expect(sheet).toBeVisible();
  const asked: string[] = [];
  page.on("dialog", (d) => { asked.push(d.message()); void d.dismiss(); });
  await page.goBack(); await expect.poll(() => asked.length).toBe(1);
  await page.goBack(); await expect.poll(() => asked.length).toBe(2);
  await expect(sheet.locator("[data-row]")).toHaveCount(4);
  await sheet.locator("[data-row]").nth(0).getByRole("button", { name: "مطابق" }).click();
  await sheet.getByRole("button", { name: /^حفظ 1/ }).click();
  await expect.poll(() => made(calls).length).toBe(1);
  await page.goBack(); await page.goBack();
  await expect(sheet).toBeVisible();
  release();
  await expect(sheet.locator('[data-state="saved"]')).toHaveCount(1);
});

test("a row that was sent stays sendable after another failure, and an unchecked list stops the save", async ({ page }) => {
  const calls = await mockBackend(page);
  await brain(page, [A, B]);
  const sheet = await openNotebook(page);
  await contactOk(page, calls, (n) => (n === 1 ? "drop" : n === 2 ? "refuse" : "ok"));
  const first = sheet.locator("[data-row]").nth(0);
  await first.getByRole("button", { name: "مطابق" }).click();
  const save = sheet.getByRole("button", { name: /^حفظ 1/ });
  await save.click(); await expect(first).toHaveAttribute("data-state", "sent");
  await save.click(); await expect(first).toContainText("لم يُحفظ الدين");
  await page.route("https://mock.supabase.co/rest/v1/v_contacts_safe*", (r) => r.fulfill({ status: 403, json: { message: "no answer", code: "X" } }));
  await save.click(); await expect(page.getByText("تعذر التأكد من الأسماء")).toBeVisible();
  expect(made(calls)).toHaveLength(2);
  await page.unroute("https://mock.supabase.co/rest/v1/v_contacts_safe*");
  await save.click(); await expect(first).toHaveAttribute("data-state", "saved");
  expect(new Set(made(calls).map((c) => JSON.stringify(c.args))).size).toBe(1);
});

test("speaking on top of an invoice never reprices what is there; a part payment is asked about", async ({ page }) => {
  await mic(page, 0.4);
  const calls = await mockBackend(page);
  const V = { heard: "أبو محمد أخد 2 صابون ودفع 1", intent: "sale", customer: "أبو محمد", payment: "cash", paid: "1", items: [{ said: "صابون", product_name: "صابون غار حلبي", qty: "2", unit_price: "" }] };
  await brain(page, [V, V]);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المبيعات والفواتير").click();
  await page.getByRole("button", { name: /صابون غار حلبي/ }).first().click();
  const bill = page.getByRole("region", { name: "فاتورة البيع" });
  await bill.getByLabel("السعر (SYP)").fill("1.40");
  await page.getByRole("button", { name: "طيّ الفاتورة" }).click();
  await page.getByRole("button", { name: "احكِ وهو يكتب" }).click();
  await speak(page);
  const s = page.getByRole("dialog", { name: "احكِ وهو يكتب" });
  await expect(s).toContainText("في الفاتورة منه 1");
  await expect(s).toContainText("سمعت أنه دفع 1");
  await expect(s.getByRole("button", { name: "ضعها في الفاتورة" })).toBeDisabled();
  await s.getByRole("button", { name: "دَين", exact: true }).click();
  await s.getByRole("button", { name: "ضعها في الفاتورة" }).click();
  await expect(bill.getByLabel("السعر (SYP)")).toHaveCount(2);
  await page.route("https://mock.supabase.co/rest/v1/rpc/create_contact", (r) => r.fulfill({ json: "c9" }));
  await page.getByRole("button", { name: "بيع", exact: true }).last().click();
  await expect.poll(() => calls.filter((c) => c.fn === "record_shop_trade").length).toBe(1);
  expect(calls.find((c) => c.fn === "record_shop_trade")!.args).toMatchObject({ p_contact: "c9", p_paid_minor: "100", p_lines: [{ product_id: "p2", qty_milli: "1000", unit_minor: "140" }, { product_id: "p2", qty_milli: "2000", unit_minor: "150" }] });
});
