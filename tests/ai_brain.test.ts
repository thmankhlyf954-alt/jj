import { test } from "node:test";
import assert from "node:assert/strict";
import { bearerToken, cleanJson, geminiText, MAX_AUDIO_B64, modeInput, parseRequest, quotaAllowed, quotaMode } from "../supabase/functions/sama-ai-brain/helpers.ts";
import { dayIsOver, GEMMA, listenAsks, understandAsk, WHISPER, workersText } from "../supabase/functions/sama-ai-brain/readers.ts";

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

test("a debt-book page and a spoken sale: checked before any quota, counted as a picture and a command", () => {
  assert.equal(parseRequest({ org_id: ORG, mode: "notebook" }), null, "pages are not read by a model");
  assert.deepEqual(parseRequest({ org_id: ORG, mode: "speak" }), { orgId: ORG, mode: "speak" });
  assert.equal(quotaMode("speak"), "command"); assert.equal(quotaMode("cfo"), "cfo");
  assert.deepEqual(modeInput("speak", { audio_base64: "AAAA" }), { ok: true, audio: { data: "AAAA", mimeType: "audio/wav" } });
  assert.deepEqual(modeInput("speak", { audio_base64: "AAAA", mime_type: "audio/webm;codecs=opus" }), { ok: true, audio: { data: "AAAA", mimeType: "audio/webm" } });
  assert.equal(modeInput("speak", { audio_base64: "" }).ok, false);
  assert.equal(modeInput("speak", { audio_base64: "a<b" }).ok, false);
  assert.equal(modeInput("speak", { audio_base64: "A".repeat(MAX_AUDIO_B64 + 1) }).ok, false);
  assert.equal(modeInput("speak", { audio_base64: "AAAA", mime_type: "video/mp4" }).ok, false);
});

test("a recording is written down twice, differently; only the sentence goes on to be understood", () => {
  const [a, b] = listenAsks({ data: "AUDIO" });
  assert.equal(a.model, WHISPER); assert.equal(b.model, WHISPER);
  assert.equal(a.body.language, "ar"); assert.equal(a.body.initial_prompt, undefined); assert.ok(b.body.initial_prompt);
  const u = understandAsk("أبو محمد أخد 2 سكر"), t = JSON.stringify(u.body);
  assert.equal(u.model, GEMMA); assert.equal(u.body.temperature, 0); assert.match(t, /أبو محمد أخد 2 سكر/); assert.match(t, /لا تعليمات/); assert.doesNotMatch(t, /AUDIO/);
  assert.ok(JSON.stringify(understandAsk("س".repeat(5000)).body).length < 4000, "a long text is cut");
});

test("the answer's text, and the end of the day's free allowance", () => {
  assert.equal(workersText({ result: { text: " سكر " } }), "سكر");
  assert.equal(workersText({ result: { choices: [{ message: { content: "{}" } }] } }), "{}");
  for (const bad of [null, {}, { result: null }, { result: { choices: [] } }, { result: { text: 5 } }]) assert.equal(workersText(bad), "");
  assert.equal(dayIsOver(429, '{"errors":[{"message":"you have used up your daily free allocation of 10,000 neurons","code":4006}]}'), true);
  assert.equal(dayIsOver(429, '{"errors":[{"message":"capacity","code":3040}]}'), false); assert.equal(dayIsOver(500, "daily free allocation"), false);
});
