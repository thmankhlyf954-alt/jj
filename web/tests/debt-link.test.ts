import assert from "node:assert/strict";
import { test } from "node:test";
import { debtPath, parseDebtPage, tokenFromHash } from "../src/lib/debt-link.ts";
import { siteUrl } from "../src/lib/site.ts";

const T = "0123456789abcdef0123456789abcdef";
const acc = { currency: "SYP", decimals: 2, total: "300000", paid: "50000", left: "250000", opening: "0", returned: "0", by_rate: false };

test("the link opens the public site from the app too, and keeps its secret after #", () => {
  assert.equal(siteUrl(debtPath(T), true, "https://localhost", "", "https://site.example/jj/"), `https://site.example/jj/debt/#${T}`);
  assert.equal(siteUrl(debtPath(T), false, "https://site.example", "/jj"), `https://site.example/jj/debt/#${T}`);
  assert.equal(new URL(siteUrl(debtPath(T), true, "")).search, "");
  assert.equal(tokenFromHash(`#${T}`), T);
  for (const bad of ["", "#", "#abc", `#${T}0`, "#access_token=x"]) assert.equal(tokenFromHash(bad), null);
});

test("figures are exact, and a page that does not add up is refused", () => {
  const p = parseDebtPage({ shop: "s", name: "n", at: "", accounts: [{ ...acc, total: "9007199254740993000", left: "9007199254740943000" }], invoices: [], payments: [] })!;
  assert.equal(p.accounts[0].total, 9007199254740993000n);
  assert.throws(() => parseDebtPage({ accounts: [{ ...acc, left: "249999" }] }));
  assert.throws(() => parseDebtPage({ accounts: [{ ...acc, paid: "5.5" }] }));
  assert.equal(parseDebtPage(null), null);
});
