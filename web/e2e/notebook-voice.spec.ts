import { expect, test, type Page } from "@playwright/test";
import { mockBackend, type Calls } from "./mock";

const BRAIN = "https://mock.supabase.co/functions/v1/sama-ai-brain";
const CONTACTS = "https://mock.supabase.co/rest/v1/v_contacts_safe*";
const made = (c: Calls) => c.filter((x) => x.fn === "create_contact");
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
const brain = (page: Page, reads: unknown[], sent?: unknown[]) => page.route(BRAIN, (r) => { sent?.push(r.request().postDataJSON()); return r.fulfill({ json: { ok: true, quota: {}, reads } }); });

const TITLE = "انقل دفترك القديم";
async function openNotebook(page: Page, lira = /^القديمة/) {
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("العملاء والديون", { exact: true }).click();
  await page.getByRole("button", { name: TITLE }).click();
  const sheet = page.getByRole("dialog", { name: TITLE });
  await expect(sheet.getByRole("button", { name: "من الصور" })).toBeDisabled(); // the lira is asked first, never assumed
  await sheet.getByRole("button", { name: lira }).click();
  await sheet.locator('input[type="file"]').last().setInputFiles("e2e/files/debt-page.jpg");
  await expect(sheet.getByAltText("صفحة الدفتر")).toBeVisible();
  return sheet;
}
type SheetBox = Awaited<ReturnType<typeof openNotebook>>;
async function type(sheet: SheetBox, name: string, amount: string) {
  await sheet.getByLabel("الاسم").fill(name);
  await sheet.getByLabel("المبلغ", { exact: true }).fill(amount);
  await sheet.getByRole("button", { name: "أضف", exact: true }).click();
}
const contactOk = (page: Page, calls: Calls, answer?: (n: number) => "ok" | "drop" | "refuse") => page.route("https://mock.supabase.co/rest/v1/rpc/create_contact", (r) => {
  const n = made(calls).length + 1;
  calls.push({ fn: "create_contact", args: r.request().postDataJSON() });
  const a = answer?.(n) ?? "ok";
  return a === "drop" ? r.abort("connectionreset") : a === "refuse" ? r.fulfill({ status: 400, json: { message: "forbidden", code: "42501" } }) : r.fulfill({ json: `c-${n}` });
});

for (const theme of ["light", "dark"]) {
  test(`the old book: typed under its picture, which never leaves the phone (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.addInitScript((t) => localStorage.setItem("sama-appearance", t), theme);
    const calls = await mockBackend(page);
    const sent: unknown[] = [];
    await brain(page, [], sent);
    const big: string[] = [];
    page.on("request", (r) => { if ((r.postData() ?? "").length > 5000) big.push(r.url()); });
    const sheet = await openNotebook(page);
    await contactOk(page, calls);
    const img = sheet.getByAltText("صفحة الدفتر");
    const shape = () => img.evaluate((i: HTMLImageElement) => i.naturalWidth > i.naturalHeight);
    const was = await shape();
    await sheet.getByRole("button", { name: "أدر الصورة" }).click();
    await expect.poll(shape).toBe(!was);
    for (let i = 0; i < 3; i++) { await sheet.getByRole("button", { name: "أدر الصورة" }).click({ timeout: 5000 }); await page.waitForTimeout(250); }
    await sheet.getByRole("button", { name: "كبّر" }).click();
    // Name, Enter, amount, Enter: the next name is ready to be typed.
    await sheet.getByLabel("الاسم").fill("أبو محمد");
    await sheet.getByLabel("الاسم").press("Enter");
    await page.keyboard.type("12500");
    await expect(sheet.locator("[data-preview]")).toContainText("125.00"); // the old lira, divided by 100
    await page.keyboard.press("Enter");
    await expect(sheet.getByLabel("الاسم")).toBeFocused();
    await expect(sheet.locator("[data-row]")).toHaveCount(1);
    // «٥٦٠ ألف»
    await sheet.getByLabel("الاسم").fill("أنور");
    await sheet.getByLabel("المبلغ", { exact: true }).fill("٥٦٠");
    await sheet.getByRole("button", { name: "ضرب المبلغ بألف" }).click();
    await expect(sheet.getByLabel("المبلغ", { exact: true })).toHaveValue("560000");
    await expect(sheet.getByRole("button", { name: "ضرب المبلغ بألف" })).toBeDisabled(); // never twice
    await sheet.getByRole("button", { name: "أضف", exact: true }).click();
    await expect(sheet.locator("[data-row]").first()).toContainText("5,600.00");
    await sheet.getByLabel("مجموع الصفحة").fill("572000");
    await expect(sheet.locator("[data-totals]")).toContainText("المجموعان مختلفان");
    await sheet.getByLabel("مجموع الصفحة").fill("572500");
    await expect(sheet.locator("[data-totals]")).toContainText("المجموعان متطابقان");
    await fits(page);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `test-results/notebook-${theme}.png` });
    expect(made(calls)).toHaveLength(0);
    await sheet.getByRole("button", { name: /^حفظ 2/ }).dblclick();
    await expect(sheet.locator('[data-state="saved"]')).toHaveCount(2);
    expect(made(calls).map((c) => [c.args.p_name, c.args.p_opening_balance_minor, c.args.p_opening_side, c.args.p_kind, c.args.p_currency])).toEqual([["أبو محمد", "12500", "receivable", "customer", "SYP"], ["أنور", "560000", "receivable", "customer", "SYP"]]);
    expect(new Set(made(calls).map((c) => c.args.p_key)).size).toBe(2);
    expect(sent).toHaveLength(0); expect(big).toEqual([]);
    await sheet.getByRole("button", { name: "صفحة أخرى" }).click();
    await expect(sheet.getByRole("button", { name: "من الصور" })).toBeDisabled(); // the lira is asked again for each page
  });
}

test("the new lira is not divided; a lost reply is sent again as the very same line, and a refusal is shown", async ({ page }) => {
  const calls = await mockBackend(page);
  const sheet = await openNotebook(page, /^الجديدة/);
  await contactOk(page, calls, (n) => (n === 1 ? "drop" : n === 3 ? "refuse" : "ok"));
  await type(sheet, "أبو محمد", "12500"); await type(sheet, "حسين", "7800");
  const row = (n: string) => sheet.locator("[data-row]").filter({ hasText: n });
  await sheet.getByRole("button", { name: /^حفظ 2/ }).click();
  await expect(row("أبو محمد")).toContainText("لن يتكرر");
  await expect(row("أبو محمد").getByRole("button")).toHaveCount(0); // what was sent cannot be changed now
  await sheet.getByRole("button", { name: /^حفظ 2/ }).click();
  await expect(row("أبو محمد")).toHaveAttribute("data-state", "saved");
  await expect(row("حسين")).toContainText("لم يُحفظ الدين");
  const c = made(calls);
  expect(c[0].args).toEqual(c[1].args); // same key, same line
  expect(c[0].args.p_opening_balance_minor).toBe("1250000");
});

test("a name already saved, or typed twice, and an unclear amount are never added", async ({ page }) => {
  const calls = await mockBackend(page);
  let names = [{ id: "c1", name: "ابو محمد", kind: "customer", phone: null, currency: "SYP" }];
  await page.route(CONTACTS, (r) => r.fulfill({ json: names }));
  const sheet = await openNotebook(page);
  await contactOk(page, calls);
  await type(sheet, "أبو محمد", "100"); await expect(sheet.getByRole("alert")).toContainText("مسجّل عندك");
  await type(sheet, "زيد", "1.500"); await expect(sheet.getByRole("alert")).toContainText("أرقاماً فقط");
  await type(sheet, "زيد", "1500"); await expect(sheet.locator("[data-row]")).toHaveCount(1);
  await type(sheet, "زيد", "300"); await expect(sheet.getByRole("alert")).toContainText("كتبت هذا الاسم");
  // A row still being typed is never forgotten by the save.
  await sheet.getByRole("button", { name: /^حفظ 1/ }).click();
  await expect(sheet.getByRole("alert")).toContainText("لم يُضف بعد");
  await type(sheet, "زيد الحلاق", "300");
  await sheet.getByRole("button", { name: "عدّل زيد", exact: true }).click();
  await expect(sheet.getByLabel("المبلغ", { exact: true })).toHaveValue("1500");
  // Closed in the middle of a change: the row is still there.
  await sheet.getByRole("button", { name: "إغلاق" }).last().click();
  await expect(sheet).toHaveCount(0);
  await page.getByRole("button", { name: /دفترك القديم/ }).first().click();
  await expect(sheet.locator("[data-row]")).toHaveCount(2);
  await sheet.getByRole("button", { name: "عدّل زيد", exact: true }).click();
  await sheet.getByRole("button", { name: "عدّل", exact: true }).click();
  await expect(sheet.locator("[data-row]")).toHaveCount(2);
  // Another phone saves the same name meanwhile.
  names = [...names, { id: "c2", name: "زيد الحلاق", kind: "customer", phone: null, currency: "SYP" }];
  await sheet.getByRole("button", { name: /^حفظ 2/ }).click();
  await expect(sheet.locator('[data-state="saved"]')).toHaveCount(1);
  await expect(sheet.locator("[data-row]").filter({ hasText: "زيد الحلاق" })).toContainText("من جهاز آخر");
  expect(made(calls).map((c) => c.args.p_name)).toEqual(["زيد"]);
});

test("✕ and Back close at once, also during a save; what was typed is there again, and is never doubled", async ({ page }) => {
  const calls = await mockBackend(page);
  const sheet = await openNotebook(page);
  const asked: string[] = [];
  page.on("dialog", (d) => { asked.push(d.message()); void d.dismiss(); });
  await type(sheet, "علي", "100"); await type(sheet, "حسن", "200");
  const x = () => sheet.getByRole("button", { name: "إغلاق" }).last().click();
  const again = () => page.getByRole("button", { name: TITLE }).click();
  await x(); await expect(sheet).toHaveCount(0);
  await again(); await expect(sheet.locator("[data-row]")).toHaveCount(2); // straight to the rows
  await page.goBack(); await expect(sheet).toHaveCount(0);
  await again();
  let release = () => {};
  const held = new Promise<void>((r) => { release = r; });
  await page.route("https://mock.supabase.co/rest/v1/rpc/create_contact", async (r) => { calls.push({ fn: "create_contact", args: r.request().postDataJSON() }); await held; return r.fulfill({ json: "c" }); });
  await sheet.getByRole("button", { name: /^حفظ 2/ }).click();
  await expect.poll(() => made(calls).length).toBe(1);
  await x(); await expect(sheet).toHaveCount(0);
  await again();
  await expect(sheet.locator('[data-state="sent"]')).toHaveCount(1); // on its way: locked
  await x(); release(); await page.waitForTimeout(400);
  await again();
  await expect(sheet.locator("[data-row]")).toHaveCount(1); // the first was saved, the second never left
  await expect(sheet.locator("[data-row]")).toContainText("حسن");
  expect(made(calls).map((c) => c.args.p_name)).toEqual(["علي"]); expect(asked).toEqual([]);
});

test("typing needs no connection, whatever the phone says about it", async ({ page }) => {
  await mockBackend(page);
  await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => false }));
  await page.route(CONTACTS, (r) => r.abort("internetdisconnected"));
  const sheet = await openNotebook(page);
  await type(sheet, "علي", "100");
  await expect(sheet.locator("[data-row]")).toHaveCount(1);
  await sheet.getByRole("button", { name: /^حفظ 1/ }).click();
  await expect(page.getByText("الشبكة ضعيفة، لم يُحفظ شيء")).toBeVisible({ timeout: 20_000 });
  await expect(sheet.locator('[data-state="edit"]')).toHaveCount(1);
});

test("a row that was sent stays sendable after another failure, and an unchecked list stops the save", async ({ page }) => {
  const calls = await mockBackend(page);
  const sheet = await openNotebook(page);
  await contactOk(page, calls, (n) => (n === 1 ? "drop" : n === 2 ? "refuse" : "ok"));
  await type(sheet, "علي", "100");
  const first = sheet.locator("[data-row]"), save = sheet.getByRole("button", { name: /^حفظ 1/ });
  await save.click(); await expect(first).toHaveAttribute("data-state", "sent");
  await save.click(); await expect(first).toContainText("لم يُحفظ الدين");
  await page.route(CONTACTS, (r) => r.fulfill({ status: 403, json: { message: "no answer", code: "X" } }));
  await save.click(); await expect(page.getByText("الشبكة ضعيفة، لم يُحفظ شيء")).toBeVisible();
  expect(made(calls)).toHaveLength(2);
  await page.unroute(CONTACTS);
  await save.click(); await expect(first).toHaveAttribute("data-state", "saved");
  expect(new Set(made(calls).map((c) => JSON.stringify(c.args))).size).toBe(1);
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
async function openSales(page: Page) {
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المبيعات والفواتير").click();
}
const bar = (page: Page) => page.locator("[data-voice]");
const doubt = (page: Page) => page.getByRole("dialog", { name: "أكمل الناقص" });
/** One press on the microphone, a sentence, one press on ✓. */
async function speak(page: Page) {
  if (await bar(page).count() === 0) await page.getByRole("button", { name: "بيع بالصوت" }).click();
  await expect(bar(page).getByRole("button", { name: "انتهيت" })).toBeVisible();
  await page.waitForTimeout(1200);
  await bar(page).getByRole("button", { name: "انتهيت" }).click();
}
const heard = { heard: "أبو محمد أخد 2 صابون ومي بالدين", intent: "sale", customer: "أبو محمد", payment: "credit", paid: "" };
const said = (name: string, qty: string) => ({ said: name, qty, unit_price: "", line_total: "" });
const V1 = { ...heard, items: [said("صابون", "2"), said("مي", "1")] };
const V2 = { ...heard, heard: "أبو محمد أخد 2 صابون وعشر مي بالدين", items: [said("صابون", "2"), said("مي", "10")] };

for (const theme of ["light", "dark"]) {
  test(`say it, it writes: the doubt is asked about, the invoice is filled, and only «بيع» records it (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.addInitScript((t) => localStorage.setItem("sama-appearance", t), theme);
    await mic(page, 0.4);
    const calls = await mockBackend(page);
    await page.route("https://mock.supabase.co/rest/v1/v_contacts_safe*", (r) => r.fulfill({ json: [{ id: "c1", name: "أبو محمد", kind: "customer", phone: null, currency: "SYP" }] }));
    const sent: Array<{ mode?: string; audio_base64?: string }> = [];
    await brain(page, [V1, V2], sent);
    await openSales(page);
    await page.getByRole("button", { name: "بيع بالصوت" }).click();
    await expect(bar(page).getByRole("button", { name: "انتهيت" })).toBeVisible();
    await page.waitForTimeout(500); await fits(page);
    await page.screenshot({ path: `test-results/voice-bar-${theme}.png` });
    await speak(page);
    const s = doubt(page);
    await expect(s.getByText(/أبو محمد أخد 2 صابون/)).toBeVisible();
    expect(Object.keys(sent[0]).sort()).toEqual(["audio_base64", "mime_type", "mode", "org_id"]); // no name leaves the phone
    expect(sent[0].mode).toBe("speak"); expect((sent[0] as { mime_type?: string }).mime_type).toBe("audio/webm");
    expect(sent[0].audio_base64!.length).toBeLessThan(20_000); // small enough for a weak line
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

test("a clear sale goes straight onto the invoice, with nothing to press but «بيع»", async ({ page }) => {
  await mic(page, 0.4);
  const calls = await mockBackend(page);
  const plain = { ...heard, heard: "2 صابون", customer: "", payment: "unknown", items: [said("صابون", "2")] };
  await brain(page, [plain, plain]);
  await openSales(page); await speak(page);
  const bill = page.getByRole("region", { name: "فاتورة البيع" });
  await expect(bill).toContainText("صابون غار حلبي");
  await expect(bar(page)).toHaveCount(0); await expect(doubt(page)).toHaveCount(0);
  await expect(page.getByText("«2 صابون»")).toBeVisible();
  expect(calls.filter((c) => c.fn === "record_shop_trade")).toHaveLength(0);
  await page.getByRole("button", { name: "بيع", exact: true }).last().click();
  await expect.poll(() => calls.filter((c) => c.fn === "record_shop_trade").length).toBe(1);
  expect(calls.find((c) => c.fn === "record_shop_trade")!.args).toMatchObject({ p_lines: [{ product_id: "p2", qty_milli: "2000", unit_minor: "150" }] });
});

test("a weak line is tried again quietly; ✕ closes at once; the same words can be sent again", async ({ page }) => {
  await mic(page, 0.4); await mockBackend(page);
  const plain = { ...heard, heard: "2 صابون", customer: "", payment: "unknown", items: [said("صابون", "2")] };
  let n = 0, fail = 1;
  const bodies: string[] = [];
  await page.route(BRAIN, (r) => { n++; bodies.push(r.request().postDataJSON().audio_base64); return n <= fail ? r.abort("connectionreset") : r.fulfill({ json: { ok: true, quota: {}, reads: [plain, plain] } }); });
  await openSales(page); await speak(page);
  await expect(page.getByRole("region", { name: "فاتورة البيع" })).toContainText("صابون غار حلبي"); // the lost one was never mentioned
  expect(n).toBe(2);
  await page.getByRole("button", { name: "تفريغ الفاتورة" }).click();
  n = 0; fail = 3; bodies.length = 0;
  await speak(page);
  await expect(bar(page).getByRole("alert")).toContainText("الشبكة ضعيفة", { timeout: 15_000 });
  await bar(page).getByRole("button", { name: "أعد" }).click();
  await expect(page.getByRole("region", { name: "فاتورة البيع" })).toContainText("صابون غار حلبي");
  expect(new Set(bodies).size).toBe(1); expect(bodies).toHaveLength(4);
  await page.getByRole("button", { name: "تفريغ الفاتورة" }).click();
  await page.unroute(BRAIN);
  await page.route(BRAIN, () => { /* never answers */ });
  await speak(page);
  await expect(bar(page)).toHaveAttribute("data-voice", "reading");
  await bar(page).getByRole("button", { name: "إلغاء" }).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "بيع بالصوت" })).toBeVisible();
});

test("silence is not sent, a refused microphone is explained, and what is not a sale fills nothing", async ({ page, context }) => {
  await mic(page, 0); await mockBackend(page);
  const sent: unknown[] = [];
  await brain(page, [], sent);
  await openSales(page); await speak(page);
  await expect(bar(page).getByRole("alert")).toContainText("لم أسمع شيئاً");
  expect(sent).toHaveLength(0);
  const two = await context.newPage();
  await mic(two, "refused"); await mockBackend(two); await openSales(two);
  await two.getByRole("button", { name: "بيع بالصوت" }).click();
  await expect(bar(two).getByRole("alert")).toContainText("بالميكروفون");
  const three = await context.newPage();
  const paid = { ...heard, heard: "أبو محمد دفع 500", intent: "other", items: [] };
  await mic(three, 0.4); await mockBackend(three); await brain(three, [paid, paid]);
  await openSales(three); await speak(three);
  await expect(bar(three).getByRole("alert")).toContainText("أبو محمد دفع 500");
});

test("speaking on top of an invoice never reprices what is there; a part payment is asked about", async ({ page }) => {
  await mic(page, 0.4);
  const calls = await mockBackend(page);
  const V = { heard: "أبو محمد أخد 2 صابون ودفع 1", intent: "sale", customer: "أبو محمد", payment: "cash", paid: "1", items: [said("صابون", "2")] };
  await brain(page, [V, V]);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المبيعات والفواتير").click();
  await page.getByRole("button", { name: /صابون غار حلبي/ }).first().click();
  const bill = page.getByRole("region", { name: "فاتورة البيع" });
  await bill.getByLabel("السعر (SYP)").fill("1.40");
  await page.getByRole("button", { name: "طيّ الفاتورة" }).click();
  await speak(page);
  const s = doubt(page);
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

test("a number both readings lost is asked for, a lost word is pointed out", async ({ page }) => {
  await mic(page, 0.4);
  await mockBackend(page);
  const slip = { ...heard, heard: "أبو محمد أخذ الاثنين صابون وكيل الشايب الدين", items: [said("صابون", "1")] };
  await brain(page, [slip, slip]);
  await openSales(page); await speak(page);
  const s = doubt(page);
  await expect(s.getByLabel("العدد: صابون")).toHaveValue("");
  await expect(s.getByText("(2؟)")).toBeVisible();
  await expect(s.locator("[data-missed]")).toContainText("الشايب");
  await expect(s.getByRole("button", { name: "ضعها في الفاتورة" })).toBeDisabled();
  await s.getByRole("button", { name: "العدد 2", exact: true }).click();
  await expect(s.getByLabel("العدد: صابون")).toHaveValue("2");
});

test("one listening failed: the sale is asked about in three taps, not refused; the ways to add rest meanwhile", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await mic(page, 0.4); await mockBackend(page);
  const good = { ...heard, heard: "بعت 2 صابون", customer: "", payment: "unknown", items: [said("صابون", "2")] };
  await brain(page, [{ heard: "", intent: "unclear", items: [] }, good]);
  await openSales(page);
  await expect(page.getByRole("button", { name: "بيع بالصوت" })).toBeVisible(); await fits(page);
  await page.screenshot({ path: "test-results/add-ways.png" });
  await page.getByRole("button", { name: "بيع بالصوت" }).click();
  await expect(page.getByRole("button", { name: "إضافة يدوية بدون كاميرا" })).toBeDisabled();
  await speak(page);
  const s = doubt(page);
  await expect(s.getByRole("button", { name: "ضعها في الفاتورة" })).toBeDisabled();
  await page.waitForTimeout(300); await page.screenshot({ path: "test-results/voice-one.png" });
  await s.getByRole("button", { name: "العدد 2", exact: true }).click();
  await s.getByRole("button", { name: "قبضت المبلغ كاملاً" }).click();
  await s.getByRole("button", { name: "ضعها في الفاتورة" }).click();
  await expect(page.getByRole("region", { name: "فاتورة البيع" })).toContainText("صابون غار حلبي");
});

test("an item added by voice to an open debt invoice leaves the debt and the customer as they were", async ({ page }) => {
  await mic(page, 0.4);
  const calls = await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/v_contacts_safe*", (r) => r.fulfill({ json: [{ id: "c1", name: "أبو محمد", kind: "customer", phone: null, currency: "SYP" }] }));
  const plain = { ...heard, heard: "2 صابون", customer: "", payment: "unknown", items: [said("صابون", "2")] };
  await brain(page, [plain, plain]);
  await openSales(page);
  await page.getByRole("button", { name: /مياه معدنية/ }).first().click();
  const bill = page.getByRole("region", { name: "فاتورة البيع" });
  await bill.getByRole("button", { name: "دَين", exact: true }).click();
  await bill.locator("select").first().selectOption("c1");
  await page.getByRole("button", { name: "طيّ الفاتورة" }).click();
  await speak(page);
  await expect(bill).toContainText("صابون غار حلبي");
  await page.getByRole("button", { name: "طيّ الفاتورة" }).click();
  // «نقدي» about one item would turn the whole debt into cash: it is asked, not done.
  await page.unroute(BRAIN);
  const cash = { ...plain, heard: "بعت 3 مياه نقدي", payment: "cash", items: [said("مياه", "3")] };
  await brain(page, [cash, cash]);
  await speak(page);
  await expect(doubt(page).locator("[data-whole]")).toBeVisible();
  await doubt(page).getByRole("button", { name: "إغلاق" }).last().click();
  await page.getByRole("button", { name: "بيع", exact: true }).last().click();
  await expect.poll(() => calls.filter((c) => c.fn === "record_shop_trade").length).toBe(1);
  expect(calls.find((c) => c.fn === "record_shop_trade")!.args).toMatchObject({ p_contact: "c1", p_paid_minor: "0" });
});

test("money already received on a debt survives a spoken item; «بيع» waits for the voice; an emptied invoice starts clean", async ({ page }) => {
  await mic(page, 0.4);
  const calls = await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/rpc/create_contact", (r) => r.fulfill({ json: "c9" }));
  const V = { heard: "سامر أخد 2 صابون بالدين", intent: "sale", customer: "سامر", payment: "credit", paid: "", items: [said("صابون", "2")] };
  await brain(page, [V, V]);
  await openSales(page);
  await page.getByRole("button", { name: /مياه معدنية/ }).first().click();
  const bill = page.getByRole("region", { name: "فاتورة البيع" }), sell = page.getByRole("button", { name: "بيع", exact: true }).last();
  await bill.getByRole("button", { name: "دَين", exact: true }).click();
  await bill.getByPlaceholder(/زبون جديد/).fill("سامر");
  await bill.locator("input[inputmode=\"decimal\"]").last().fill("0.50");
  await page.getByRole("button", { name: "طيّ الفاتورة" }).click();
  await page.getByRole("button", { name: "بيع بالصوت" }).click();
  await expect(bar(page)).toHaveAttribute("data-voice", "listening");
  await expect(sell).toBeDisabled();
  await speak(page);
  await expect(doubt(page).getByLabel("دفع الآن (اختياري)")).toHaveValue("0.50");
  await doubt(page).getByRole("button", { name: "ضعها في الفاتورة" }).click();
  await sell.click();
  await expect.poll(() => calls.filter((c) => c.fn === "record_shop_trade").length).toBe(1);
  expect(calls.find((c) => c.fn === "record_shop_trade")!.args).toMatchObject({ p_contact: "c9", p_paid_minor: "50" });
  // A debt whose items were all removed is over: the next spoken sale is a new one, in cash.
  const W = { ...V, heard: "2 صابون", customer: "", payment: "unknown" };
  const two = await page.context().newPage();
  await mic(two, 0.4);
  const later = await mockBackend(two); await brain(two, [W, W]);
  await openSales(two);
  await two.getByRole("button", { name: /مياه معدنية/ }).first().click();
  const next = two.getByRole("region", { name: "فاتورة البيع" });
  await next.getByRole("button", { name: "دَين", exact: true }).click();
  await next.getByPlaceholder(/زبون جديد/).fill("سامر");
  await next.getByRole("button", { name: /^حذف مياه/ }).click();
  await speak(two);
  await expect(next).toContainText("صابون غار حلبي");
  await two.getByRole("button", { name: "بيع", exact: true }).last().click();
  await expect.poll(() => later.filter((c) => c.fn === "record_shop_trade").length).toBe(1);
  expect(later.find((c) => c.fn === "record_shop_trade")!.args).toMatchObject({ p_contact: null, p_paid_minor: "300" });
});

test("nothing is sent before the owner agrees; a failed reading and a finished day record nothing", async ({ page }) => {
  await mic(page, 0.4);
  await mockBackend(page);
  let asked = 0;
  await page.route("https://mock.supabase.co/rest/v1/ai_consents*", (r) => r.fulfill({ json: null }));
  await page.route(BRAIN, (r) => { asked++; return r.fulfill({ status: 500, json: { error: asked === 1 ? "x" : "The free AI allowance of today is used up" } }); });
  await openSales(page);
  await page.getByRole("button", { name: "بيع بالصوت" }).click();
  await expect(page.getByText("يلزم إذن صاحب المحل")).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  await page.getByRole("button", { name: "أوافق" }).click();
  await expect(bar(page)).toHaveAttribute("data-voice", "listening"); // it listens by itself once allowed
  expect(asked).toBe(0);
  await speak(page);
  await expect(bar(page).getByRole("alert")).toContainText("أعد المحاولة");
  await bar(page).getByRole("button", { name: "أعد" }).click(); // the same words again
  await expect(bar(page).getByRole("alert")).toContainText("3 صباحاً");
  expect(asked).toBe(2);
});
