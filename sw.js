const CACHE_NAME = "qgk-tatico-v4.7.0-firebase-firestore-sync";
const SHELL_URLS = [
  "./index.html",
  "./styles.css?v=4.6.0",
  "./data-core.js?v=4.6.0",
  "./firebase-config.js?v=4.7.0",
  "./app.js?v=4.7.0",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png"
];
const PACK_URLS = [
  "./questoes-pack-1.json?v=4.6.0",
  "./questoes-pack-2.json?v=4.6.0",
  "./questoes-pack-3.json?v=4.6.0",
  "./questoes-pack-4.json?v=4.6.0"
];

function precacheList(urls, mode) {
  return caches.open(CACHE_NAME).then((cache) =>
    Promise.allSettled(
      urls.map((url) =>
        fetch(new Request(url, { cache: mode || "reload" }))
          .then((resp) => {
            if (resp && resp.ok && resp.type === "basic") {
              return cache.put(url, resp);
            }
          })
          .catch(() => {})
      )
    )
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    precacheList(SHELL_URLS, "reload").then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data) return;
  if (data.type === "SKIP_WAITING") {
    self.skipWaiting();
  } else if (data.type === "CACHE_PACKS") {
    event.waitUntil(
      caches.open(CACHE_NAME).then((cache) =>
        Promise.allSettled(
          PACK_URLS.map((url) =>
            cache.match(url).then((hit) => {
              if (hit) return;
              return fetch(new Request(url, { cache: "default" }))
                .then((resp) => {
                  if (resp && resp.ok && resp.type === "basic") return cache.put(url, resp);
                })
                .catch(() => {});
            })
          )
        )
      )
    );
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith("/sw.js")) return;

  // Navegação: Network-First para sempre pegar o deploy mais recente do Netlify, sem cachear erro.
  if (req.mode === "navigate") {
    event.respondWith(
      fetch("./index.html", { cache: "no-cache" })
        .then((resp) => {
          if (resp && resp.ok && resp.type === "basic") {
            const copy = resp.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((c) => c.put("./index.html", copy)).catch(() => {}));
            return resp;
          }
          return caches.match("./index.html").then((cached) => cached || caches.match("./") || resp);
        })
        .catch(() =>
          caches.match("./index.html").then(
            (cached) =>
              cached ||
              caches.match("./") ||
              new Response("Sem conexão e sem cópia offline em cache.", {
                status: 503,
                headers: { "Content-Type": "text/plain; charset=utf-8" }
              })
          )
        )
    );
    return;
  }

  // Manifest: Network-First com fallback offline.
  if (url.pathname.endsWith("/manifest.webmanifest")) {
    event.respondWith(
      fetch(req, { cache: "no-cache" })
        .then((resp) => {
          if (resp && resp.ok && resp.type === "basic") {
            const copy = resp.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {}));
            return resp;
          }
          return caches.match(req).then((cached) => cached || resp);
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  // Ativos versionados (CSS, JS, JSON packs) e ícones: Cache-First com preenchimento seguro.
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((resp) => {
        if (resp && resp.ok && resp.type === "basic") {
          const copy = resp.clone();
          event.waitUntil(caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {}));
        }
        return resp;
      });
    })
  );
});
