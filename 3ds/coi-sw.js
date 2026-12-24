// Web3DS service worker.
// Offline cache + cross-origin isolation for static hosts (GitHub Pages).
// Precaches every page asset (incl. base64 wasm chunks) into Cache Storage
// on first visit, so the page loads and plays fully offline afterwards.
// Cache name carries the build version: a new build installs a fresh cache
// and activation deletes the old one. COOP/COEP headers are added to every
// same-origin response so threaded WASM gets SharedArrayBuffer.
const CACHE = 'wetpages-3ds-v46-offline1';
const PREFIX = 'wetpages-3ds-';
const PRECACHE = [
 "CREDITS.md",
 "LICENSE",
 "SOURCE.txt",
 "coi-sw.js",
 "core/gaemboy3ds-archive.js",
 "core/gaemboy3ds-audio.js",
 "core/gaemboy3ds-rommirror.js",
 "core/gaemboy3ds.js",
 "core/gaemboy3ds.wasm.b64.0",
 "core/gaemboy3ds.wasm.b64.1",
 "core/gaemboy3ds.wasm.b64.2",
 "core/gaemboy3ds.wasm.b64.3",
 "core/web3ds-worker.js",
 "homebrew/README.md",
 "homebrew/craftus_reloaded.3dsx.b64",
 "index.html",
 "js/app.js",
 "js/cci.js",
 "js/glsl-fix.js",
 "js/state-store.js"
];
const COI_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
};
function withCoi(res) {
  if (!res || res.status === 0) return res;
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(COI_HEADERS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
async function precache() {
  const cache = await caches.open(CACHE);
  let done = 0;
  await Promise.all(PRECACHE.map(async (path) => {
    const url = new URL(path, self.registration.scope).href;
    if (await cache.match(url, { ignoreSearch: true })) { done++; return; }
    try {
      const res = await fetch(url, { cache: 'reload' });
      if (res.ok) await cache.put(url, res.clone());
    } catch (e) { /* offline mid-precache: runtime caching fills gaps later */ }
    done++;
  }));
  const clients = await self.clients.matchAll({ includeUncontrolled: true });
  for (const c of clients) c.postMessage({ type: 'offline-ready', cache: CACHE, files: done });
}
self.addEventListener('install', (e) => {
  // Activate fast (isolation reload must not wait on ~20 MB of chunks);
  // precache runs in the background during activation.
  e.waitUntil(self.skipWaiting());
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n.startsWith(PREFIX) && n !== CACHE).map((n) => caches.delete(n)));
    await self.clients.claim();
    await precache();
  })());
});

let wasmBytesPromise = null;
function decodeBase64(text) {
  const clean = text.replace(/\s+/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
function loadWasmBytes() {
  if (!wasmBytesPromise) {
    wasmBytesPromise = (async () => {
      const cache = await caches.open(CACHE);
      const parts = await Promise.all([0, 1, 2, 3].map(async (i) => {
        const url = new URL(`core/gaemboy3ds.wasm.b64.${i}`, self.registration.scope).href;
        const hit = await cache.match(url, { ignoreSearch: true });
        if (hit) return hit.text();
        const res = await fetch(url);
        if (!res.ok) throw new Error('wasm chunk ' + i + ' HTTP ' + res.status);
        try { await cache.put(url, res.clone()); } catch (e) {}
        return res.text();
      }));
      const bytes = decodeBase64(parts.join(''));
      if (!(bytes[0] === 0x00 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d)) {
        throw new Error('decoded wasm has bad magic');
      }
      return bytes;
    })().catch((err) => { wasmBytesPromise = null; throw err; });
  }
  return wasmBytesPromise;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('/core/gaemboy3ds.wasm')) {
    e.respondWith(loadWasmBytes().then((bytes) => new Response(bytes, {
      status: 200, headers: { 'Content-Type': 'application/wasm', ...COI_HEADERS },
    })));
    return;
  }
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req, { ignoreSearch: true });
    const network = fetch(req).then(async (res) => {
      if (res.ok) { try { await cache.put(req, res.clone()); } catch (err) {} }
      return res;
    }).catch(() => null);
    // Big immutable chunks: cache-first. Everything else network-first so
    // new builds show up immediately, cache as the offline fallback.
    if (hit && /\.b64(\.|$)/.test(url.pathname)) { e.waitUntil(network.catch(() => {})); return withCoi(hit); }
    const fresh = await network;
    if (fresh) return withCoi(fresh);
    if (hit) return withCoi(hit);
    if (req.mode === 'navigate') {
      const index = await cache.match(new URL('index.html', self.registration.scope).href, { ignoreSearch: true });
      if (index) return withCoi(index);
    }
    return new Response('Offline and not cached yet — open this page once while online.', { status: 503, headers: { 'Content-Type': 'text/plain', ...COI_HEADERS } });
  })());
});
