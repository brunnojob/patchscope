// Cache only Workbench assets. Patches and generated reports stay in page memory.
const cacheName = "patchscope-workbench-v1";
const assets = [
  "./", "./src/style.css", "./docs/icon.svg", "./src/app.js", "./src/examples.js",
  "./src/engine.js", "./src/config.js", "./src/change-risk.js", "./src/dependencies.js",
  "./src/cloud-exposure.js", "./src/unpinned-dependencies.js", "./src/regex-backtracking.js", "./src/route-guards.js", "./src/ci-checks.js",
  "./src/markdown.js", "./src/review-context.js", "./src/sarif.js", "./src/share.js",
  "./src/findings-filter.js", "./src/html-report.js",
].map((path) => new URL(path, self.registration.scope).href);
const home = assets[0];
const homePaths = new Set([new URL(home).pathname, new URL("index.html", home).pathname]);

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(assets)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const key = request.mode === "navigate" && homePaths.has(url.pathname) ? home : url.href;
  if (!assets.includes(key)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    try {
      const response = await fetch(request);
      if (response.ok) {
        await cache.put(key, response.clone());
        return response;
      }
      return await cache.match(key) ?? response;
    } catch (error) {
      const cached = await cache.match(key);
      if (cached) return cached;
      throw error;
    }
  })());
});
