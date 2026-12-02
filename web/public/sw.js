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
      const network = fetch(request).then((response) => {
        if (isShell && response.ok && response.type === "basic") cache.put(SHELL, response.clone());
        return response;
      });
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
