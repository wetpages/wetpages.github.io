// Wetpages homepage service worker.
// Offline cache + cross-origin isolation for static hosts (GitHub Pages).
// Precaches every page asset (incl. base64 wasm chunks) into Cache Storage
// on first visit, so the page loads and plays fully offline afterwards.
// Cache name carries the build version: a new build installs a fresh cache
// and activation deletes the old one. COOP/COEP headers are added to every
// same-origin response so threaded WASM gets SharedArrayBuffer.
const CACHE = 'wetpages-home-offline3';
const PREFIX = 'wetpages-home-';
const PRECACHE = [
 "index.html",
 "3ds/CREDITS.md",
 "3ds/LICENSE",
 "3ds/SOURCE.txt",
 "3ds/coi-sw.js",
 "3ds/core/gaemboy3ds-archive.js",
 "3ds/core/gaemboy3ds-audio.js",
 "3ds/core/gaemboy3ds-rommirror.js",
 "3ds/core/gaemboy3ds.js",
 "3ds/core/gaemboy3ds.wasm.b64.0",
 "3ds/core/gaemboy3ds.wasm.b64.1",
 "3ds/core/gaemboy3ds.wasm.b64.2",
 "3ds/core/gaemboy3ds.wasm.b64.3",
 "3ds/core/web3ds-worker.js",
 "3ds/homebrew/README.md",
 "3ds/homebrew/craftus_reloaded.3dsx.b64",
 "3ds/index.html",
 "3ds/js/app.js",
 "3ds/js/cci.js",
 "3ds/js/glsl-fix.js",
 "3ds/js/state-store.js",
 "wii/CREDITS.md",
 "wii/LICENSE",
 "wii/README.md",
 "wii/README.upstream.md",
 "wii/SOURCE.txt",
 "wii/backend-runtime.json",
 "wii/coi-sw.js",
 "wii/cores/dolphin/README.md",
 "wii/cores/dolphin/dolphin-core-upstream.build.json",
 "wii/cores/dolphin/dolphin-core-upstream.js",
 "wii/cores/dolphin/dolphin-core-upstream.wasm.b64.0",
 "wii/cores/dolphin/dolphin-core-upstream.wasm.b64.1",
 "wii/cores/dolphin/dolphin-core-upstream.wasm.b64.2",
 "wii/cores/dolphin/dolphin-core-upstream.wasm.b64.3",
 "wii/index.html",
 "wii/js/app.js",
 "wii/js/disc.js",
 "wii/js/log-panel.js",
 "wii/play.html",
 "wii/src/app.js",
 "wii/src/audio-pcm-producer.js",
 "wii/src/audio-pcm-ring.js",
 "wii/src/audio-worklet-processor.js",
 "wii/src/audio.js",
 "wii/src/black-screen.js",
 "wii/src/boot-progress.js",
 "wii/src/bootstrap.js",
 "wii/src/build-info.js",
 "wii/src/causal-telemetry.js",
 "wii/src/controller-panel.js",
 "wii/src/controller.js",
 "wii/src/core-host.js",
 "wii/src/diag-modes.js",
 "wii/src/diagnostic-log-filter.js",
 "wii/src/dol.js",
 "wii/src/dolphin-adapter.js",
 "wii/src/dolphin-state-file.js",
 "wii/src/dynamic-resolution.js",
 "wii/src/frame-reuse-telemetry.js",
 "wii/src/framebuffer-regression.js",
 "wii/src/game-compatibility.js",
 "wii/src/game-profiles.js",
 "wii/src/game-settings-ini.js",
 "wii/src/gpu-completion-telemetry.js",
 "wii/src/incremental-sha256.js",
 "wii/src/input-latency-telemetry.js",
 "wii/src/input-transport.js",
 "wii/src/input-visual-marker.js",
 "wii/src/input.js",
 "wii/src/jit-cache-identity.js",
 "wii/src/main-profiler.js",
 "wii/src/nand-store.js",
 "wii/src/opfs-writer-worker.js",
 "wii/src/opfs-writer.js",
 "wii/src/pages-bootstrap.js",
 "wii/src/pointer-map.js",
 "wii/src/prebuilt-jit-cache-format.js",
 "wii/src/preferences.js",
 "wii/src/presentation-pacing.js",
 "wii/src/save-slots.js",
 "wii/src/save-states.js",
 "wii/src/settings.js",
 "wii/src/smooth-motion.js",
 "wii/src/steady-timer-worker.js",
 "wii/src/styles.css",
 "wii/src/upstream-discio-worker.js",
 "wii/src/upstream-main-thread-adapter.js",
 "wii/src/upstream-worker-adapter.js",
 "wii/src/upstream-worker-protocol.js",
 "wii/src/video-backend.js",
 "wii/src/wasm/demo-core.js",
 "wii/src/wgpu-consumer-reset-attestation.js",
 "wii/src/wgpu-device-lifecycle.js",
 "wii/src/wgpu-dirty-range-projection.js",
 "wii/src/wgpu-fragment-depth.js",
 "wii/src/wgpu-frame-interpolator.js",
 "wii/src/wgpu-geometry-packet.js",
 "wii/src/wgpu-leaf-replay-executor.js",
 "wii/src/wgpu-legacy-semantic-decoder.js",
 "wii/src/wgpu-mapped-drain-coalescer.js",
 "wii/src/wgpu-mapped-staging-pool.js",
 "wii/src/wgpu-ownership-command-correlator.js",
 "wii/src/wgpu-ownership-trace.js",
 "wii/src/wgpu-pass-package-projection.js",
 "wii/src/wgpu-pass-state-cache.js",
 "wii/src/wgpu-present-hold.js",
 "wii/src/wgpu-renderer-runtime.js",
 "wii/src/wgpu-renderer-worker-control.js",
 "wii/src/wgpu-renderer-worker-probe.js",
 "wii/src/wgpu-replay-diagnostics.js",
 "wii/src/wgpu-replay-quiescence.js",
 "wii/src/wgpu-resource-generation-tracker.js",
 "wii/src/wgpu-ring-backpressure.js",
 "wii/src/wgpu-sampler-state.js",
 "wii/src/wgpu-semantic-digest.js",
 "wii/src/wgpu-semantic-parity-sink.js",
 "wii/src/wgpu-semantic-runtime.js",
 "wii/src/wgpu-semantic-v2-decoder.js",
 "wii/src/wgpu-sparse-ubo-copy-forward.js",
 "wii/src/wgpu-synthetic-diagnostics.js",
 "wii/src/wgpu-ubo-compute-codec.js",
 "wii/src/wgpu-ubo-compute-projection.js",
 "wii/src/wgpu-ubo-compute-reconstruction.js",
 "wii/src/wgpu-ubo-packet.js",
 "wii/src/wgpu-upload-attribution.js",
 "wii/src/wgpu-upload-probe-executor.js",
 "wii/src/wgpu-upload-run-projection.js",
 "wii/src/wgpu-upload-watermark.js",
 "wii/src/wgpu-visual-cadence.js",
 "wii/webwii.css"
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
const CACHE_FOR = (path) => path.startsWith('3ds/') ? 'wetpages-3ds-v48-offline1'
  : path.startsWith('wii/') ? 'wetpages-wii-gpu63-offline1' : CACHE;
async function precache() {
  let done = 0;
  await Promise.all(PRECACHE.map(async (path) => {
    const url = new URL(path, self.registration.scope).href;
    const cache = await caches.open(CACHE_FOR(path));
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

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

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
