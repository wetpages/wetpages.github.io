// WebWii service worker.
// Offline cache + cross-origin isolation for static hosts (GitHub Pages).
// Precaches every page asset (incl. base64 wasm chunks) into Cache Storage
// on first visit, so the page loads and plays fully offline afterwards.
// Cache name carries the build version: a new build installs a fresh cache
// and activation deletes the old one. COOP/COEP headers are added to every
// same-origin response so threaded WASM gets SharedArrayBuffer.
const CACHE = 'wetpages-wii-gpu58-offline1';
const PREFIX = 'wetpages-wii-';
const PRECACHE = [
 "CREDITS.md",
 "LICENSE",
 "README.md",
 "README.upstream.md",
 "SOURCE.txt",
 "backend-runtime.json",
 "coi-sw.js",
 "cores/dolphin/README.md",
 "cores/dolphin/dolphin-core-upstream.build.json",
 "cores/dolphin/dolphin-core-upstream.js",
 "cores/dolphin/dolphin-core-upstream.wasm.b64.0",
 "cores/dolphin/dolphin-core-upstream.wasm.b64.1",
 "cores/dolphin/dolphin-core-upstream.wasm.b64.2",
 "cores/dolphin/dolphin-core-upstream.wasm.b64.3",
 "index.html",
 "js/app.js",
 "js/disc.js",
 "js/log-panel.js",
 "play.html",
 "src/app.js",
 "src/audio-pcm-producer.js",
 "src/audio-pcm-ring.js",
 "src/audio-worklet-processor.js",
 "src/audio.js",
 "src/black-screen.js",
 "src/boot-progress.js",
 "src/bootstrap.js",
 "src/build-info.js",
 "src/causal-telemetry.js",
 "src/controller-panel.js",
 "src/controller.js",
 "src/core-host.js",
 "src/diag-modes.js",
 "src/diagnostic-log-filter.js",
 "src/dol.js",
 "src/dolphin-adapter.js",
 "src/dolphin-state-file.js",
 "src/dynamic-resolution.js",
 "src/frame-reuse-telemetry.js",
 "src/framebuffer-regression.js",
 "src/game-compatibility.js",
 "src/game-profiles.js",
 "src/game-settings-ini.js",
 "src/gpu-completion-telemetry.js",
 "src/incremental-sha256.js",
 "src/input-latency-telemetry.js",
 "src/input-transport.js",
 "src/input-visual-marker.js",
 "src/input.js",
 "src/jit-cache-identity.js",
 "src/main-profiler.js",
 "src/nand-store.js",
 "src/opfs-writer-worker.js",
 "src/opfs-writer.js",
 "src/pages-bootstrap.js",
 "src/pointer-map.js",
 "src/prebuilt-jit-cache-format.js",
 "src/preferences.js",
 "src/presentation-pacing.js",
 "src/save-slots.js",
 "src/save-states.js",
 "src/settings.js",
 "src/smooth-motion.js",
 "src/steady-timer-worker.js",
 "src/styles.css",
 "src/upstream-discio-worker.js",
 "src/upstream-main-thread-adapter.js",
 "src/upstream-worker-adapter.js",
 "src/upstream-worker-protocol.js",
 "src/video-backend.js",
 "src/wasm/demo-core.js",
 "src/wgpu-consumer-reset-attestation.js",
 "src/wgpu-device-lifecycle.js",
 "src/wgpu-dirty-range-projection.js",
 "src/wgpu-fragment-depth.js",
 "src/wgpu-frame-interpolator.js",
 "src/wgpu-geometry-packet.js",
 "src/wgpu-leaf-replay-executor.js",
 "src/wgpu-legacy-semantic-decoder.js",
 "src/wgpu-mapped-drain-coalescer.js",
 "src/wgpu-mapped-staging-pool.js",
 "src/wgpu-ownership-command-correlator.js",
 "src/wgpu-ownership-trace.js",
 "src/wgpu-pass-package-projection.js",
 "src/wgpu-pass-state-cache.js",
 "src/wgpu-present-hold.js",
 "src/wgpu-renderer-runtime.js",
 "src/wgpu-renderer-worker-control.js",
 "src/wgpu-renderer-worker-probe.js",
 "src/wgpu-replay-diagnostics.js",
 "src/wgpu-replay-quiescence.js",
 "src/wgpu-resource-generation-tracker.js",
 "src/wgpu-ring-backpressure.js",
 "src/wgpu-sampler-state.js",
 "src/wgpu-semantic-digest.js",
 "src/wgpu-semantic-parity-sink.js",
 "src/wgpu-semantic-runtime.js",
 "src/wgpu-semantic-v2-decoder.js",
 "src/wgpu-sparse-ubo-copy-forward.js",
 "src/wgpu-synthetic-diagnostics.js",
 "src/wgpu-ubo-compute-codec.js",
 "src/wgpu-ubo-compute-projection.js",
 "src/wgpu-ubo-compute-reconstruction.js",
 "src/wgpu-ubo-packet.js",
 "src/wgpu-upload-attribution.js",
 "src/wgpu-upload-probe-executor.js",
 "src/wgpu-upload-run-projection.js",
 "src/wgpu-upload-watermark.js",
 "src/wgpu-visual-cadence.js",
 "webwii.css"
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
        const url = new URL(`cores/dolphin/dolphin-core-upstream.wasm.b64.${i}`, self.registration.scope).href;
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
  if (url.pathname.endsWith('/cores/dolphin/dolphin-core-upstream.wasm')) {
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
