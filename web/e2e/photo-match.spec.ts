import { expect, test } from "@playwright/test";
import { mockBackend } from "./mock";

test("a photo it does not know: the seller names it once, and the next photo finds it", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 360, height: 780 });
  // A camera that shows a drawn box of goods; its colour is changed by the test.
  await page.addInitScript(() => {
    const w = window as unknown as { hue: string }; w.hue = "#c22";
    navigator.mediaDevices.getUserMedia = async () => {
      const c = document.createElement("canvas"); c.width = 1280; c.height = 720; const g = c.getContext("2d")!;
      setInterval(() => { g.fillStyle = "#ddd"; g.fillRect(0, 0, 1280, 720); g.fillStyle = w.hue; g.fillRect(480, 200, 320, 320); g.fillStyle = "#fff"; g.font = "60px sans-serif"; g.fillText("SOAP", 540, 380); }, 50);
      return c.captureStream(20);
    };
  });
  await mockBackend(page);
  const saved: Array<{ product: string; prints: Array<{ vec: string; scale: number }> }> = [];
  const rpc = "https://mock.supabase.co/rest/v1/rpc/";
  await page.route(`${rpc}product_image_prints_signature`, (r) => r.fulfill({ json: `v${saved.length}` }));
  await page.route(`${rpc}list_product_image_prints`, (r) => r.fulfill({ json: saved.flatMap((s, i) => s.prints.map((p, j) => ({ id: `${i}-${j}`, product_id: s.product, ...p }))) }));
  await page.route(`${rpc}save_product_image_prints`, (r) => { const a = JSON.parse(r.request().postData() || "{}"); saved.splice(0, saved.length, ...saved.filter((s) => s.product !== a.p_product), { product: a.p_product, prints: a.p_prints }); return r.fulfill({ json: a.p_prints.length }); });
  await page.goto("/"); await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click(); await page.getByRole("dialog").getByText("المبيعات والفواتير").click();
  await page.getByRole("button", { name: /صابون غار حلبي/ }).first().waitFor();
  const shoot = async () => { await page.getByRole("button", { name: "التعرّف على القطعة بالصورة" }).click(); const b = page.getByRole("button", { name: "التقط الصورة" }); await expect(b).toBeEnabled(); await page.waitForTimeout(400); await b.click(); };
  const sheet = page.getByRole("dialog", { name: "التعرّف بالصورة" });
  await shoot();
  await expect(sheet.getByText("لم أعرفها بعد", { exact: false })).toBeVisible({ timeout: 60_000 });
  await page.screenshot({ path: "test-results/photo-teach.png" });
  await sheet.getByLabel("ابحث عن الصنف").fill("صابون");
  await sheet.getByRole("button", { name: /صابون غار حلبي/ }).click();
  await expect(page.getByRole("region", { name: "فاتورة البيع" })).toContainText("صابون غار حلبي");
  expect(saved).toHaveLength(0); // a tap teaches nothing until it is sold
  const sell = async () => { await page.getByRole("button", { name: "بيع", exact: true }).last().click(); await page.waitForTimeout(800); await page.keyboard.press("Escape"); await page.waitForTimeout(500); };
  await sell();
  await expect.poll(() => saved.length).toBe(1);
  expect(Buffer.from(saved[0].prints[0].vec, "base64").length).toBe(1424);
  // Another item, another colour.
  await page.evaluate(() => { (window as unknown as { hue: string }).hue = "#26c"; });
  await shoot();
  await sheet.getByRole("button", { name: "ليست أياً منها" }).click({ timeout: 60_000 });
  await sheet.getByRole("button", { name: /مياه معدنية/ }).click();
  await sell();
  await expect.poll(() => saved.length).toBe(2);
  // Now the first again: it comes first.
  await page.evaluate(() => { (window as unknown as { hue: string }).hue = "#c22"; });
  await shoot();
  await expect(sheet.locator("li").first()).toContainText("صابون غار حلبي", { timeout: 60_000 });
  await expect(sheet.locator("li").first()).toContainText("الأقرب");
  await page.screenshot({ path: "test-results/photo-found.png" });
});
