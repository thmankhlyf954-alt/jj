import type { Device } from "./push.ts";

export type Req =
  | { action: "key" }
  | { action: "register"; code: string; device: Device }
  | { action: "notify" | "new_shop"; orgId: string };

/** The words of a new-shop alert. */
export function newShopAlert(j: { org: string; count: number; shop: string; email: string | null }) {
  return {
    title: j.count > 1 ? `${j.count} محلات جديدة، آخرها: ${j.shop}` : `محل جديد: ${j.shop}`,
    body: j.email ? `سجّل الآن: ${j.email}` : "سجّل الآن في التطبيق.",
    tag: `sama-new-shop-${j.org}`, // one alert per shop: the next one does not replace it
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the page or the app asked for, or null when it is not a valid request. */
export function parseRequest(b: unknown): Req | null {
  if (!b || typeof b !== "object") return null;
  const o = b as Record<string, unknown>;
  if (o.action === "key") return { action: "key" };
  if (o.action === "notify" || o.action === "new_shop") return typeof o.org_id === "string" && UUID.test(o.org_id) ? { action: o.action, orgId: o.org_id } : null;
  if (o.action !== "register" || typeof o.code !== "string" || !/^[0-9a-f]{32}$/.test(o.code)) return null;
  const s = o.subscription as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | undefined;
  if (typeof s?.endpoint !== "string" || !s.endpoint.startsWith("https://") || s.endpoint.length > 1000) return null;
  if (typeof s.keys?.p256dh !== "string" || !/^[\w-]{80,100}$/.test(s.keys.p256dh)) return null;
  if (typeof s.keys.auth !== "string" || !/^[\w-]{16,40}$/.test(s.keys.auth)) return null;
  return { action: "register", code: o.code, device: { endpoint: s.endpoint, p256dh: s.keys.p256dh, auth: s.keys.auth } };
}
