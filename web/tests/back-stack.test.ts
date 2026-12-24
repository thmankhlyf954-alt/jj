import { test } from "node:test";
import assert from "node:assert/strict";
import { createBackStack } from "../src/lib/back-stack.ts";

function fakeWindow() {
  let listener: () => void = () => {};
  let depth = 0;
  const win = {
    history: {
      pushState: () => { depth++; },
      back: () => { depth--; queueMicrotask(() => listener()); },
    },
    addEventListener: (_t: "popstate", f: () => void) => { listener = f; },
  };
  return { win, pressBack: () => { depth--; listener(); }, depth: () => depth };
}

test("Back closes the newest layer first, then the screen, never the app while one is open", async () => {
  const w = fakeWindow();
  const s = createBackStack(w.win);
  const closed: string[] = [];
  s.push(() => closed.push("screen"));
  s.push(() => closed.push("sheet"));
  w.pressBack();
  assert.deepEqual(closed, ["sheet"]);
  w.pressBack();
  assert.deepEqual(closed, ["sheet", "screen"]);
  assert.equal(s.size(), 0);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(w.depth(), 0, "history is back where it started: the next Back may leave the app");
});

test("a window that refuses to close keeps its place: the next Back asks it again, not the screen under it", () => {
  const w = fakeWindow();
  const s = createBackStack(w.win);
  let busy = true; const closed: string[] = [];
  s.push(() => closed.push("screen"));
  s.push(() => { if (busy) return false; closed.push("sheet"); return true; });
  w.pressBack(); w.pressBack();
  assert.deepEqual(closed, []); assert.equal(s.size(), 2);
  busy = false; w.pressBack();
  assert.deepEqual(closed, ["sheet"]);
});

test("a layer closed by its own button removes its history step without closing anything else", async () => {
  const w = fakeWindow();
  const s = createBackStack(w.win);
  const closed: string[] = [];
  s.push(() => closed.push("screen"));
  const release = s.push(() => closed.push("sheet"));
  release();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(closed, [], "the screen stays open");
  assert.equal(s.size(), 1);
  assert.equal(w.depth(), 1, "one step while anything is open");
  release(); // twice is harmless
  w.pressBack();
  assert.deepEqual(closed, ["screen"]);
});

test("closing a menu and opening a section in the same moment keeps one step", async () => {
  const w = fakeWindow();
  const s = createBackStack(w.win);
  const closed: string[] = [];
  const menu = s.push(() => closed.push("menu"));
  menu();
  s.push(() => closed.push("section"));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(w.depth(), 1);
  w.pressBack();
  assert.deepEqual(closed, ["section"]);
  assert.equal(w.depth(), 0);
});
