const prefix = `daily-tracker:${self.registration.scope}:`;
const cacheName = `${prefix}v1`;
const assets = new Set([
  "index.html", "style.css", "app.js", "backend.js", "tracker.js", "charts.js",
  "manifest.webmanifest", "icon-192.png", "icon-512.png", "mark.svg", "icons.svg", "lake.svg",
  "vendor/chart.js/chart.umd.js", "vendor/dm-sans/dm-sans-latin-wght-normal.woff2",
].map(path => new URL(path, self.registration.scope).href));

self.addEventListener("install", event => {
  event.waitUntil(caches.open(cacheName).then(cache =>
    cache.addAll([...assets].map(url => new Request(url, { cache: "reload" })))));
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  url.search = "";
  url.hash = "";
  const key = url.href === self.registration.scope ? `${url.href}index.html` : url.href;
  if (!assets.has(key)) return;
  event.respondWith(caches.open(cacheName).then(cache => cache.match(key)).then(file => file ?? fetch(event.request)));
});
