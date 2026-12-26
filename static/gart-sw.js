/* ==========================================================================
   GART Chronicle Service Worker
   - Pre-caches only the lightweight core shell (HTML, CSS, JS, route GeoJSON)
   - Opportunistically caches photos, Supernote PNGs, and audio as viewed/played
   - Caps cached media entries so large photo archives never exhaust storage
   ========================================================================== */

const SHELL_CACHE = "gart-shell-v4";
const MEDIA_CACHE = "gart-media-v1";
const MAX_MEDIA_ENTRIES = 140;

const CORE_SHELL_URLS = [
  "/gart",
  "/gart-assets/css/gart.css",
  "/gart-assets/js/gart.js",
  "/gart-assets/data/route.geojson",
  "/gart-assets/data/atlas-detail.json",
  "/gart-assets/fonts/poltawski-nowy-latin.woff2",
  "/gart-assets/fonts/poltawski-nowy-latin-italic.woff2",
  "/gart-assets/fonts/instrument-sans-latin.woff2",
  "/gart-assets/fonts/instrument-sans-latin-italic.woff2",
  "/gart-assets/fonts/kode-mono-latin.woff2",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(CORE_SHELL_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== SHELL_CACHE && k !== MEDIA_CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

async function trimMediaCache(cache) {
  const keys = await cache.keys();
  if (keys.length <= MAX_MEDIA_ENTRIES) return;
  const excess = keys.length - MAX_MEDIA_ENTRIES;
  for (let i = 0; i < excess; i++) {
    await cache.delete(keys[i]);
  }
}

function isMediaRequest(request, url) {
  if (request.destination === "image" || request.destination === "audio") {
    return true;
  }
  return /\.(webp|jpe?g|png|avif|mp3|ogg|m4a)$/i.test(url.pathname);
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // Skip partial byte-range requests (audio scrubbing) — let network handle 206 directly
  if (request.headers.has("range")) return;

  // Navigation requests: network-first with cached shell fallback
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((c) => c.put("/gart", copy));
          }
          return res;
        })
        .catch(() => caches.match("/gart"))
    );
    return;
  }

  // Opportunistic media cache (supports same-origin ./media/ and CORS-enabled R2/CDN)
  if (isMediaRequest(request, url)) {
    event.respondWith(
      caches.open(MEDIA_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const res = await fetch(request);
        if (res.status === 200 && (res.type === "basic" || res.type === "cors")) {
          cache.put(request, res.clone()).then(() => trimMediaCache(cache));
        }
        return res;
      })
    );
    return;
  }

  // Core same-origin assets (CSS, JS, route.geojson): network-first with cache fallback
  // so updated routes/builds take effect immediately when online while remaining available offline.
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        try {
          const res = await fetch(request);
          if (res.status === 200) {
            cache.put(request, res.clone());
          }
          return res;
        } catch {
          const cached = await cache.match(request, { ignoreSearch: true });
          if (cached) return cached;
          throw new Error("Offline and asset not cached");
        }
      })
    );
  }
});
