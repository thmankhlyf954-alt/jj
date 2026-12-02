// Learns which actions this user opens most on this device and ranks them for the home screen.
// Scores decay with a 14-day half-life so recent habits win over old ones. Stored locally only.
import type { Tab } from "./types";

export type ActionId = Exclude<Tab, "home" | "settings" | "help" | "owner"> | "scan" | "till";

type Entry = { s: number; t: number };
type Store = Record<string, Entry>;

const HALF_LIFE_MS = 14 * 86_400_000;
const key = (orgId: string, userId: string) => `sama-usage:${orgId}:${userId}`;

function read(k: string): Store {
  try {
    const raw = window.localStorage.getItem(k);
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    return v && typeof v === "object" ? (v as Store) : {};
  } catch { return {}; }
}

export function decayed(e: Entry | undefined, now: number): number {
  if (!e || !Number.isFinite(e.s) || !Number.isFinite(e.t)) return 0;
  return e.s * Math.pow(0.5, Math.max(0, now - e.t) / HALF_LIFE_MS);
}

export function recordUse(orgId: string, userId: string, id: ActionId, now = Date.now()) {
  if (!orgId || !userId) return;
  const k = key(orgId, userId);
  const store = read(k);
  store[id] = { s: decayed(store[id], now) + 1, t: now };
  try { window.localStorage.setItem(k, JSON.stringify(store)); } catch { /* storage unavailable */ }
}

/** Allowed actions ranked by learned use; ties and new users fall back to the given default order. */
export function rankActions(orgId: string, userId: string, allowed: ActionId[], now = Date.now()): ActionId[] {
  const store = typeof window === "undefined" ? {} : read(key(orgId, userId));
  return allowed
    .map((id, i) => ({ id, i, s: decayed(store[id], now) }))
    .sort((a, b) => (b.s - a.s) || (a.i - b.i))
    .map((x) => x.id);
}

export function hasHabits(orgId: string, userId: string): boolean {
  return typeof window !== "undefined" && Object.keys(read(key(orgId, userId))).length > 0;
}
