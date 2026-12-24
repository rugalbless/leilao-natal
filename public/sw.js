// Guarda o site no celular: abre na hora mesmo com internet ruim ou sem internet, e se atualiza por trás.
const CACHE = "leilao-v1";
const SHELL = ["/", "/app.js", "/core.js", "/art.js", "/style.css", "/icon.svg"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  const key = e.request.mode === "navigate" ? "/" : url.pathname;
  if (!SHELL.includes(key) && !key.startsWith("/api/qr/")) return;
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const saved = await cache.match(key);
      const fresh = fetch(key, { cache: "no-cache" }).then((r) => {
        if (r.ok) return cache.put(key, r.clone()).then(() => r);
        return r;
      });
      if (!saved) return fresh;
      e.waitUntil(fresh.catch(() => {}));
      return saved;
    }),
  );
});
