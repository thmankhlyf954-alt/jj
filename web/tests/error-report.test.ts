import { test } from "node:test";
import assert from "node:assert/strict";
import { installErrorReporting, toReport } from "../src/lib/error-report.ts";

test("reports real errors, drops network noise and query strings", () => {
  const r = toReport(new TypeError("x is undefined"), "/jj/?code=abc#t=1", "45");
  assert.equal(r?.message, "TypeError: x is undefined");
  assert.equal(r?.path, "/jj/");
  assert.equal(r?.build, "45");
  assert.equal(toReport(new TypeError("Failed to fetch"), "/", null), null);
  assert.equal(toReport("Network request timeout after 45000 ms", "/", null), null);
  assert.equal(toReport("ResizeObserver loop limit exceeded", "/", null), null);
  assert.equal(toReport(undefined, "/", null), null);
  assert.equal(toReport("x".repeat(900), "/", null)?.message.length, 500);
});

test("each message is sent once, at most 10 per session, and a failing send never throws", async () => {
  const listeners: Record<string, (e: unknown) => void> = {};
  const win = {
    location: { pathname: "/jj/" },
    addEventListener: (t: string, f: (e: unknown) => void) => { listeners[t] = f; },
    removeEventListener: (t: string) => { delete listeners[t]; },
  } as unknown as Window;
  const sent: string[] = [];
  const stop = installErrorReporting(async (r) => { sent.push(r.message); throw new Error("offline"); }, null, win);
  listeners.error({ error: new Error("a") });
  listeners.error({ error: new Error("a") });
  listeners.unhandledrejection({ reason: new Error("b") });
  for (let i = 0; i < 20; i++) listeners.error({ error: new Error(`n${i}`) });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(sent[0], "Error: a");
  assert.equal(sent.filter((m) => m === "Error: a").length, 1);
  assert.equal(sent.length, 10);
  stop();
  assert.equal(Object.keys(listeners).length, 0);
});
