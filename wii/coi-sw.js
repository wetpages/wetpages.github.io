// Cross-origin isolation for static hosts that cannot set COOP/COEP headers
// (e.g. GitHub Pages). Re-serves same-origin responses with isolation headers
// so SharedArrayBuffer / threaded WASM can start. Same pattern as Web3DS.
//
// It also synthesizes cores/dolphin/dolphin-core-upstream.wasm: on text-only
// static hosting the core binary ships base64-chunked (.wasm.b64.0-3), and
// the core worker + pthread workers fetch the .wasm path directly, which
// would 404 as HTML. Intercept that path, decode the chunks once (cached),
// and serve real wasm bytes.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

const COI_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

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
      const parts = await Promise.all([0, 1, 2, 3].map(async (i) => {
        const url = new URL(`cores/dolphin/dolphin-core-upstream.wasm.b64.${i}`, self.registration.scope);
        const res = await fetch(url);
        if (!res.ok) throw new Error('wasm chunk ' + i + ' HTTP ' + res.status);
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
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('/cores/dolphin/dolphin-core-upstream.wasm')) {
    e.respondWith(loadWasmBytes().then((bytes) => new Response(bytes, {
      status: 200,
      headers: { 'Content-Type': 'application/wasm', ...COI_HEADERS },
    })));
    return;
  }
  e.respondWith(fetch(req).then((res) => {
    if (res.status === 0) return res;
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(COI_HEADERS)) headers.set(k, v);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }));
});
