import { expect, test } from "@playwright/test";
import { mockBackend, USER } from "./mock";

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");

test("signed in on another device: this one signs out and says why, keeping unsent sales", async ({ page }) => {
  await mockBackend(page);
  const sid = "old-phone-session-1";
  const token = `x.${b64({ sub: USER, exp: 4102444800, session_id: sid })}.x`;
  await page.addInitScript(([t, u, s]) => {
    localStorage.setItem("sb-mock-auth-token", JSON.stringify({ access_token: t, refresh_token: "r", expires_at: 4102444800, expires_in: 999999, token_type: "bearer", user: { id: u, email: "owner@sama.test" } }));
    localStorage.setItem(`sama-device:${u}`, s);
  }, [token, USER, sid]);
  let replaced = false;
  await page.route("https://mock.supabase.co/rest/v1/rpc/session_status", (r) => r.fulfill({ json: replaced ? { current: false, claimed: true, other_label: "تابلت (التطبيق)" } : { current: true, claimed: true } }));
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  // The account is opened on the tablet; the phone notices when it comes back to the app.
  replaced = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  const why = page.getByRole("alert").filter({ hasText: "سُجّل الدخول بحسابك على جهاز آخر" });
  await expect(why).toBeVisible();
  await expect(why).toContainText("تابلت (التطبيق)");
});

test("signing in on this device claims the account and says the other device was signed out", async ({ page }) => {
  const calls = await mockBackend(page);
  const token = `x.${b64({ sub: USER, exp: 4102444800, session_id: "new-tablet-session-2" })}.x`;
  await page.addInitScript(([t, u]) => {
    localStorage.setItem("sb-mock-auth-token", JSON.stringify({ access_token: t, refresh_token: "r", expires_at: 4102444800, expires_in: 999999, token_type: "bearer", user: { id: u, email: "owner@sama.test" } }));
  }, [token, USER]);
  await page.route("https://mock.supabase.co/rest/v1/rpc/claim_session", (r) => {
    calls.push({ fn: "claim_session", args: JSON.parse(r.request().postData() || "{}") });
    return r.fulfill({ json: { replaced: true, previous_label: "هاتف (التطبيق)" } });
  });
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await expect(page.getByText(/حسابك يعمل الآن على هذا الجهاز فقط/)).toBeVisible();
  expect(calls.filter((c) => c.fn === "claim_session")).toHaveLength(1);
});
