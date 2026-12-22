/* 인터넷이 없어도 열리도록 앱 파일과 글자 인식 실행기를 이 폰에 보관한다. */
const VERSION = "v4";
const SHELL = `shell-${VERSION}`, CDN = `cdn-${VERSION}`;
const FILES = ["./", "./index.html", "./app.js", "./parse.js", "./manifest.webmanifest",
  "./icons/icon-192.png", "./icons/icon-512.png", "./icons/apple-touch-icon.png",
  "./ocr/ort.wasm.min.js", "./ocr/ort-wasm-simd-threaded.mjs"];
const CDN_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com"];
// Large model files: app.js checks them and keeps them in its own cache ("ppocrv5-1").
const OWN_CACHE = /\/ocr\/[^/]+\.(wasm|txt)$/;

self.addEventListener("install", e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => /^(shell|cdn)-v\d+$/.test(k) && k !== SHELL && k !== CDN).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin && OWN_CACHE.test(url.pathname)) return;
  if (url.origin === self.location.origin) {
    // App files: try the network first so updates show up, fall back to the saved copy offline.
    e.respondWith(fetch(req)
      .then(res => { if (res.ok) { const copy = res.clone(); caches.open(SHELL).then(c => c.put(req, copy)); } return res; })
      .catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match("./index.html"))));
  } else if (CDN_HOSTS.includes(url.hostname)) {
    // Font files: keep the first copy.
    e.respondWith(caches.open(CDN).then(async c => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok || res.type === "opaque") c.put(req, res.clone());
      return res;
    }));
  }
});
