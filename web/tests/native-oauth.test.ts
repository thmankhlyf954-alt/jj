import { test } from "node:test";
import assert from "node:assert/strict";
import { NATIVE_REDIRECT, parseCallback } from "../src/lib/native-oauth.ts";

test("deep link: a code comes back for exchange; other links are ignored", () => {
  assert.deepEqual(parseCallback(`${NATIVE_REDIRECT}?code=abc-123`), { code: "abc-123" });
  assert.equal(parseCallback("https://example.com/?code=x"), null);
  assert.equal(parseCallback("com.other.app://login-callback?code=x"), null);
});

test("deep link: Google or Supabase errors are reported, in the query or the fragment", () => {
  assert.deepEqual(parseCallback(`${NATIVE_REDIRECT}?error=access_denied&error_description=User%20cancelled`), { error: "User cancelled" });
  assert.deepEqual(parseCallback(`${NATIVE_REDIRECT}#error=server_error`), { error: "server_error" });
  assert.deepEqual(parseCallback(`${NATIVE_REDIRECT}`), { error: "no code" });
});
