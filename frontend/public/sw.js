/* Printex service worker.
 *
 * Deliberately conservative — this is a live inventory system, so stale data is
 * worse than no data:
 *   - /api/*, /_next/*, and anything non-GET are NEVER cached or touched.
 *   - Part artwork (/parts/*) and icons are cached (they never change per URL).
 *   - Page navigations go to the network; only if the network is down do we show
 *     the small offline page, so staff aren't left with a browser error.
 */
const VERSION = "printex-v2";
const STATIC = `${VERSION}-static`;
const OFFLINE_URL = "/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(STATIC).then((c) => c.addAll([OFFLINE_URL, "/icons/icon-192.png"])));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api") || url.pathname.startsWith("/_next")) return;

  if (url.pathname.startsWith("/parts/") || url.pathname.startsWith("/icons/")) {
    // Show the cached copy instantly but always refresh it in the background, so a
    // replaced photo appears on the next visit instead of staying stale forever.
    event.respondWith(
      caches.open(STATIC).then(async (cache) => {
        const hit = await cache.match(req);
        const fresh = fetch(req).then((res) => {
          if (res.ok) cache.put(req, res.clone());
          return res;
        });
        if (hit) { fresh.catch(() => {}); return hit; }
        return fresh;
      })
    );
    return;
  }

  if (req.mode === "navigate") {
    event.respondWith(fetch(req).catch(() => caches.match(OFFLINE_URL)));
  }
});
