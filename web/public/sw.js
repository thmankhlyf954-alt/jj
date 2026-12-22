const CACHE_NAME = "sama-static-v4";
const scopePath = new URL(self.registration.scope).pathname;
const BASE_PATH = scopePath.endsWith("/") ? scopePath : `${scopePath}/`;
const assetUrl = (path) => {
  const normalized = String(path).split("/").filter(Boolean).join("/");
  return `${BASE_PATH}${normalized}`;
};
const STATIC_ASSETS = [assetUrl("offline.html"), assetUrl("icons/sama-icon.svg")];
// The app page itself is a static shell (no user or financial data: everything is fetched after
// sign-in), so it is kept to open the app at once on a weak or missing connection.
const SHELL = assetUrl("");
// How long the page waits for the network before opening the kept copy.
const NAV_WAIT_MS = 3500;

// Keeps the new page only once its scripts are kept: a page without them opens to nothing offline.
// Until then the previous page stays, with its own scripts.
async function keepShell(cache, response) {
  const html = await response.clone().text();
  const files = new Set();
  for (const m of html.matchAll(/(?:_next\/)?(static\/(?:chunks|css|media)\/[^"'\\\s)<>]+)/g)) files.add(assetUrl(`_next/${m[1]}`));
  await Promise.all([...files].map(async (path) => {
    if (await cache.match(path)) return;
    const file = await fetch(path);
    if (!file.ok) throw new Error(`not kept: ${path}`);
    await cache.put(path, file);
  }));
  await cache.put(SHELL, response);
}
const NEXT_STATIC_PREFIX = assetUrl("_next/static/");
const ICONS_PREFIX = assetUrl("icons/");
// The on-device image model (4.4 MB, shipped in /models/): kept after its first use, so
// recognising by photo then works offline in the browser (the Android app bundles it).
const MODELS_PREFIX = assetUrl("models/");

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((key) => key.startsWith("sama-static-") && key !== CACHE_NAME)
        .map((key) => caches.delete(key))
    ))
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never cache API/RPC responses, user files, or financial data (they are on another origin and
  // are not touched here). Only the static app page is kept: the newest copy from the network when
  // it answers quickly, otherwise the kept one, so a weak connection never blocks opening the app.
  if (request.mode === "navigate") {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const isShell = url.pathname === SHELL || url.pathname === `${SHELL}index.html`;
      const network = fetch(request);
      // Before anything reads the answer, and outliving it: the page may open from the kept copy meanwhile.
      if (isShell) event.waitUntil(network.then((r) => (r.ok && r.type === "basic" ? keepShell(cache, r.clone()) : undefined)).catch(() => undefined));
      const kept = isShell ? await cache.match(SHELL) : undefined;
      if (!kept) {
        return network.catch(async () => (await cache.match(assetUrl("offline.html"))) || Response.error());
      }
      const timeout = new Promise((resolve) => setTimeout(() => resolve(kept), NAV_WAIT_MS));
      return Promise.race([network.catch(() => kept), timeout]);
    })());
    return;
  }

  // Model files never change under one name (a new model gets a new folder): cache first, no refetch.
  if (url.pathname.startsWith(MODELS_PREFIX)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok) cache.put(request, response.clone());
      return response;
    })());
    return;
  }

  if (url.pathname.startsWith(NEXT_STATIC_PREFIX) || url.pathname.startsWith(ICONS_PREFIX)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      const network = fetch(request).then((response) => {
        if (response.ok) cache.put(request, response.clone());
        return response;
      });
      return cached || network;
    })());
  }
});

// Support alerts on the platform owner's phone (0095), shown even when no page is open.
self.addEventListener("push", (event) => {
  let alert = {};
  try { alert = event.data ? event.data.json() : {}; } catch { /* shown with the default words */ }
  event.waitUntil(self.registration.showNotification(alert.title || "سما: رسالة دعم", {
    body: alert.body || "افتح التطبيق لقراءتها.",
    tag: alert.tag || "sama-support",
    renotify: true,
    icon: assetUrl("icons/sama-192.png"),
    badge: assetUrl("icons/sama-192.png"),
    lang: "ar", dir: "rtl",
    vibrate: [200, 100, 200],
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow(assetUrl("alerts/")));
});
