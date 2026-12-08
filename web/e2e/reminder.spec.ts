import { expect, test } from "@playwright/test";
import { mockBackend } from "./mock";

test("debt reminder as a picture: a PNG card with the shop, the customer and the amount", async ({ page }) => {
  await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/v_contact_balances*", (r) => r.fulfill({ json: [
    { contact_id: "c1", name: "أبو خالد", phone: "0944000000", account_side: "receivable", currency: "USD", balance_minor: "1250" },
  ] }));
  // No share sheet in the test browser: the picture is downloaded instead.
  await page.addInitScript(() => { Object.defineProperty(navigator, "canShare", { value: undefined }); });
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("العملاء والديون").click();
  await page.getByRole("button", { name: /أبو خالد/ }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "تذكير كصورة" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^sama-\d{4}-\d{2}-\d{2}-\d+\.png$/);
  const path = await file.path();
  const fs = await import("node:fs");
  fs.copyFileSync(path!, "test-results/reminder.png");
  const head = fs.readFileSync(path!).subarray(0, 8);
  expect(head.toString("hex")).toBe("89504e470d0a1a0a"); // a real PNG
  // The text reminder is still one tap away.
  await expect(page.getByRole("button", { name: /تذكير نصي بواتساب/ })).toBeVisible();
});
