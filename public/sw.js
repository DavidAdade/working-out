// WorkoutFlex service worker: opens the home-screen app with no signal.
//
// - Pages: network first. If the network fails (or hangs, or the server is down), the cached /offline page
//   opens instead, and it draws the app from the copy saved on this phone (lib/offline.ts).
//   No page with someone's data in it is ever cached here.
// - /_next/static (hashed, never changes) and fonts: cache first.
// - Server actions (POST), RSC fetches, /api, /auth, /cal, /login, /signup and /join: never touched.
// Registered as /sw.js?v=<build> by components/ServiceWorker.tsx, so every deploy installs a new one,
// takes over at once, and deletes the old caches.

const VERSION = new URL(self.location.href).searchParams.get("v") || "dev";
const SHELL = `wf-shell-${VERSION}`;
const STATIC = "wf-static-v1";
const FONTS = "wf-fonts-v1";
const KEEP = [SHELL, STATIC, FONTS];
const OFFLINE = "/offline";
/** How long a page may hang on bad signal before the saved copy opens: nothing can be drawn while it waits */
const NAV_TIMEOUT_MS = 4000;
const MAX_STATIC = 400;

// Push notifications live in their own file (written separately); fine if it isn't there yet
try {
  importScripts("/sw-push.js");
} catch (e) {}

/** Caches the offline page and every script and stylesheet it needs */
async function cacheShell() {
  const cache = await caches.open(SHELL);
  const res = await fetch(OFFLINE, { cache: "no-store", credentials: "omit" });
  if (!res.ok) throw new Error(`offline page: ${res.status}`);
  const html = await res.clone().text();
  await cache.put(OFFLINE, res);
  const assets = new Set(["/manifest.webmanifest", "/icon", "/apple-icon"]);
  for (const m of html.matchAll(/\/_next\/static\/[^"'\\\s)]+/g)) assets.add(m[0]);
  const stat = await caches.open(STATIC);
  await Promise.all(
    [...assets].map(async (url) => {
      try {
        const r = await fetch(url, { credentials: "omit" });
        if (r.ok) await (url.startsWith("/_next/static/") ? stat : cache).put(url, r);
      } catch (e) {}
    }),
  );
}

self.addEventListener("install", (event) => {
  // A failed shell download doesn't block the update; it's retried on the next page load
  event.waitUntil(cacheShell().catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      // If this build's offline page didn't download (installed on bad signal), an older build's copy is the
      // only one there is: keep it until this one is cached
      const fresh = await caches.open(SHELL).then((c) => c.match(OFFLINE));
      const keep = (n) => KEEP.includes(n) || (!fresh && n.startsWith("wf-shell-"));
      await Promise.all(names.filter((n) => n.startsWith("wf-") && !keep(n)).map((n) => caches.delete(n)));
      await self.clients.claim();
    })(),
  );
});

async function trim(cacheName, max) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - max))) await cache.delete(k);
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok || res.type === "opaque") {
    await cache.put(request, res.clone());
    if (cacheName === STATIC) trim(STATIC, MAX_STATIC);
  }
  return res;
}

async function offlinePage() {
  const cache = await caches.open(SHELL);
  let hit = await cache.match(OFFLINE);
  if (!hit) {
    // Not cached yet (e.g. the install download failed): any older version's copy will do
    hit = await caches.match(OFFLINE);
  }
  return hit || new Response(NO_NETWORK, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

/** The last resort, when no offline page was ever saved on this phone: needs nothing but itself */
const NO_NETWORK = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><title>WorkoutFlex</title><style>
html,body{margin:0;background:#eef1f4;color:#16202b}
body{font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;padding:max(32px,env(safe-area-inset-top,0px)) 20px 32px}
main{max-width:480px;margin:0 auto;background:#fff;border:1px solid #d3dae3;border-radius:10px;padding:16px}
h1{font-size:1.5rem;line-height:1.2;margin:0 0 8px}p{margin:0 0 16px;color:#5a6878}
button{min-height:44px;padding:0 18px;border:0;border-radius:8px;background:#f2541b;color:#fff;font:inherit;font-weight:700}
button:disabled{opacity:.6}
@media (prefers-color-scheme:dark){html,body{background:#0d1319;color:#e7ecf1}main{background:#151e27;border-color:#283543}p{color:#93a2b1}button{background:#ff6528;color:#140802}}
</style></head><body><main><h1>No network connection</h1><p>WorkoutFlex can't reach the server. Try again when you have signal.</p><button type="button" onclick="this.disabled=true;this.textContent='Trying…';location.replace('/')">Try again</button></main></body></html>`;

async function navigate(event) {
  // The phone knows it has no connection: don't wait for a request that can't answer
  if (self.navigator && self.navigator.onLine === false) return offlinePage();
  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), NAV_TIMEOUT_MS));
  try {
    const res = await Promise.race([fetch(event.request), timeout]);
    // Vercel's own "server down" pages; the app's own errors render its error screen instead
    if (res && ![502, 503, 504].includes(res.status)) {
      // Keep the offline page fresh with this build when there's signal anyway
      if (!(await caches.open(SHELL).then((c) => c.match(OFFLINE)))) {
        event.waitUntil(
          cacheShell()
            // Now that this build's copy is saved, older builds' can go
            .then(() => caches.keys())
            .then((names) => Promise.all(names.filter((n) => n.startsWith("wf-shell-") && n !== SHELL).map((n) => caches.delete(n))))
            .catch(() => {}),
        );
      }
      return res;
    }
  } catch (e) {}
  return offlinePage();
}

/** Pages that must always come from the server: sign-in and token routes */
const LIVE_ONLY = /^\/(api|auth|cal|login|signup|join)(\/|$)/;

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return; // server actions and every other write
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    if (url.pathname.startsWith("/_next/static/")) return event.respondWith(cacheFirst(req, STATIC));
    if (req.mode === "navigate" && !LIVE_ONLY.test(url.pathname)) return event.respondWith(navigate(event));
    if (url.pathname === "/manifest.webmanifest" || url.pathname === "/icon" || url.pathname === "/apple-icon") {
      return event.respondWith(fetch(req).catch(() => caches.match(url.pathname).then((r) => r || Response.error())));
    }
    return; // RSC fetches, prefetches, /api: straight to the network
  }

  if (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com") return event.respondWith(cacheFirst(req, FONTS));
});
