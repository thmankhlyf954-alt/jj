import { expect, test } from "@playwright/test";
import { mockBackend } from "./mock";

test("AI assistant: nothing is sent until the owner agrees; the owner can turn it on and off", async ({ page }) => {
  const calls = await mockBackend(page);
  let consented = false;
  await page.route("https://mock.supabase.co/rest/v1/ai_consents*", (r) => r.fulfill({ json: consented ? { org_id: "x" } : null }));
  let asked = 0;
  await page.route("https://mock.supabase.co/functions/v1/sama-ai-brain", (r) => { asked++; return r.fulfill({ json: { ok: true, model: "m", quota: {}, reply: "عندك 3 زبائن مدينين." } }); });
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("الدعم", { exact: true }).click();
  await page.getByRole("tab", { name: "المساعد الذكي" }).click();

  await expect(page.getByText("المساعد يحتاج موافقة صاحب المحل")).toBeVisible();
  await expect(page.getByText(/Google Gemini/)).toBeVisible();
  await page.getByLabel("سؤالك").fill("كم زبون مدين؟");
  await expect(page.getByRole("button", { name: "إرسال" })).toBeDisabled();
  expect(asked).toBe(0);

  consented = true;
  await page.getByRole("button", { name: "أوافق، فعّل المساعد" }).click();
  await expect.poll(() => calls.filter((c) => c.fn === "set_ai_consent").length).toBe(1);
  expect(calls.find((c) => c.fn === "set_ai_consent")!.args).toMatchObject({ p_on: true });
  await expect(page.getByText("المساعد يحتاج موافقة صاحب المحل")).toHaveCount(0);
  await page.getByRole("button", { name: "إرسال" }).click();
  await expect(page.getByText("عندك 3 زبائن مدينين.")).toBeVisible();
  expect(asked).toBe(1);

  await page.getByRole("button", { name: "إيقاف مشاركة بيانات المحل مع المساعد" }).click();
  await expect.poll(() => calls.filter((c) => c.fn === "set_ai_consent").length).toBe(2);
  expect(calls.filter((c) => c.fn === "set_ai_consent")[1].args).toMatchObject({ p_on: false });
  await expect(page.getByText("المساعد يحتاج موافقة صاحب المحل")).toBeVisible();
});
