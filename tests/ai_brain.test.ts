import { test } from "node:test";
import assert from "node:assert/strict";
import { bearerToken, cleanJson, geminiText, parseRequest, quotaAllowed } from "../supabase/functions/sama-ai-brain/helpers.ts";

const ORG = "a5200000-0000-0000-0000-000000000001";

test("the session token is read only from a well-formed Bearer header", () => {
  assert.equal(bearerToken("Bearer abc.def.ghi"), "abc.def.ghi");
  assert.equal(bearerToken("bearer   tok "), "tok");
  assert.equal(bearerToken(""), "");
  assert.equal(bearerToken(null), "");
  assert.equal(bearerToken("Basic abc"), "");
  assert.equal(bearerToken("Bearer a b"), "", "two tokens are refused");
});

test("requests need a UUID organization and a known mode", () => {
  assert.deepEqual(parseRequest({ org_id: ORG, mode: "cfo" }), { orgId: ORG, mode: "cfo" });
  assert.deepEqual(parseRequest({ org_id: ` ${ORG} `, mode: " ocr " }), { orgId: ORG, mode: "ocr" });
  assert.equal(parseRequest({ org_id: "not-a-uuid", mode: "cfo" }), null);
  assert.equal(parseRequest({ org_id: ORG, mode: "delete_everything" }), null);
  assert.equal(parseRequest({ org_id: 5, mode: "cfo" }), null);
  assert.equal(parseRequest(null), null);
  assert.equal(parseRequest([ORG, "cfo"]), null);
});

test("only an explicit allowed quota lets the request through", () => {
  assert.equal(quotaAllowed({ allowed: true, used: 3 }), true);
  assert.equal(quotaAllowed({ allowed: false }), false);
  assert.equal(quotaAllowed({ allowed: "true" }), false);
  assert.equal(quotaAllowed(null), false);
  assert.equal(quotaAllowed([{ allowed: true }]), false);
});

test("model answers: fences stripped, thoughts excluded, empty when malformed", () => {
  assert.equal(cleanJson("```json\n{\"a\":1}\n```"), "{\"a\":1}");
  assert.equal(geminiText({ candidates: [{ content: { parts: [{ text: "x", thought: true }, { text: " hi " }, { text: "there" }] } }] }), "hi there");
  assert.equal(geminiText({}), "");
  assert.equal(geminiText({ candidates: [{ content: { parts: "oops" } }] }), "");
});

test("mode input is checked before any quota is used", async () => {
  const { modeInput, MAX_TEXT } = await import("../supabase/functions/sama-ai-brain/helpers.ts");
  assert.deepEqual(modeInput("command", { text: "  بعت 3 مياه  " }), { ok: true, text: "بعت 3 مياه" });
  assert.equal(modeInput("command", { text: "" }).ok, false);
  assert.equal(modeInput("cfo", { question: "x".repeat(MAX_TEXT + 1) }).ok, false);
  assert.equal(modeInput("cfo", { text: "wrong field" }).ok, false);
  assert.equal(modeInput("ocr", { image_base64: "aGVsbG8=", mime_type: "image/png" }).ok, true);
  assert.equal(modeInput("ocr", { image_base64: "aGVsbG8=", mime_type: "application/pdf" }).ok, false);
  assert.equal(modeInput("ocr", { image_base64: "<script>", mime_type: "image/png" }).ok, false);
  assert.equal(modeInput("ocr", { image_base64: "a".repeat(5_500_001) }).ok, false);
});
