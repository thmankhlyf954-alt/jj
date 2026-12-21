import { test } from "node:test";
import assert from "node:assert/strict";
import { bearer, parseStaffRequest, passwordProblem, staffEmail } from "../supabase/functions/staff-accounts/helpers.ts";
import { signInEmail, staffLoginOf } from "../web/src/lib/staff-login.ts";

const org = "11111111-1111-1111-1111-111111111111";
const good = { action: "create", org_id: org, login: " Ahmad ", name: "أحمد", role: "cashier", password: "k7mw-29pt" };

test("a complete request is read, the name in small letters", () => {
  const r = parseStaffRequest(good);
  assert.ok(r.ok && r.req.action === "create" && r.req.login === "ahmad");
  assert.ok(parseStaffRequest({ action: "reset", org_id: org, user_id: org, password: "k7mw-29pt" }).ok);
});
test("bad requests are refused before anything happens", () => {
  for (const bad of [null, {}, { ...good, org_id: "x" }, { ...good, login: "ab" }, { ...good, login: "أحمد" }, { ...good, login: "a@b.com" }, { ...good, name: " " },
    { ...good, role: "owner" }, { ...good, password: "short" }, { ...good, action: "delete" }, { action: "reset", org_id: org, user_id: "1", password: "k7mw-29pt" }]) {
    assert.equal(parseStaffRequest(bad).ok, false, JSON.stringify(bad));
  }
});
test("easy passwords are refused", () => {
  for (const p of ["11111111", "12345678", "ahmad123", 5, ""]) assert.ok(passwordProblem(p, "ahmad"), String(p));
  assert.equal(passwordProblem("k7mw-29pt", "ahmad"), null);
});
test("the app and the server agree on the sign-in address", () => {
  assert.equal(signInEmail(" Ahmad "), staffEmail("ahmad"));
  assert.equal(signInEmail("Me@Gmail.com"), "me@gmail.com");
  assert.equal(staffLoginOf(staffEmail("ahmad")), "ahmad");
  assert.equal(staffLoginOf("me@gmail.com"), null);
  assert.equal(bearer("Bearer abc"), "abc");
  assert.equal(bearer("abc"), null);
});
