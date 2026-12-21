// Cross-origin isolation for static hosts that cannot set response headers (e.g. GitHub Pages).
// WASM threads need SharedArrayBuffer, which browsers only enable when the page is served with
// COOP: same-origin + COEP: require-corp. This worker re-serves every same-origin response with
// those headers. Hosts that already send them never register it (see index.html).
//
// It also synthesizes core/gaemboy3ds.wasm: on text-only static hosting the core binary ships
// base64-chunked (gaemboy3ds.wasm.b64.0-3) and the main worker passes decoded wasmBinary to
// Emscripten, but pthread workers / locateFile still fetch gaemboy3ds.wasm directly, which
// would 404 as HTML (magic 3c 21 44 4f = "<!DO"). Intercept that path, decode the chunks once
// (cached in memory), and serve real wasm bytes.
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
        const url = new URL(`core/gaemboy3ds.wasm.b64.${i}`, self.registration.scope);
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
  if (url.pathname.endsWith('/core/gaemboy3ds.wasm')) {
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
