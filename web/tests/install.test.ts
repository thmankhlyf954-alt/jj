import test from "node:test";
import assert from "node:assert/strict";
import { canInstallApk } from "../src/lib/install.ts";

test("the Android file is offered on Android and computers only, never inside the app", () => {
  const android = "Mozilla/5.0 (Linux; Android 14; SM-A155F) Chrome/143.0 Mobile Safari/537.36";
  assert.equal(canInstallApk(false, android, 5), true);
  assert.equal(canInstallApk(true, android, 5), false);
  assert.equal(canInstallApk(false, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/143.0", 0), true);
  assert.equal(canInstallApk(false, "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1", 5), false);
  assert.equal(canInstallApk(false, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15", 5), false);
  assert.equal(canInstallApk(false, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15", 0), true);
});
