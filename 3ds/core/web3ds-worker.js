// Web3DS worker: adapted from gaemboy-3ds-web (GPL-3.0, see ../LICENSE, ../CREDITS.md,
// ../SOURCE.txt). Changes for Web3DS: GL null-guards + shader-failure reporting (AMD link-failure crash fix), shader diagnostics + targeted GLSL rewrites (../js/glsl-fix.js; some Azahar shaders still fail to compile on AMD/ANGLE and draws go missing), 'clear-shader-cache', 'export-state' / 'import-state' commands so the
// page can bridge core save states into Jaspy's localStorage slots (IndexedDB overflow
// for states too large for localStorage), plus English messages for those paths.
// Original header follows.
// Hosts the Emscripten module in a dedicated worker so the user's game file can be mounted with
// WORKERFS: the core reads it lazily (FileReaderSync on slices), nothing is copied into memory or
// uploaded anywhere. Saves live in IDBFS (IndexedDB) and are flushed periodically.
// v47 bootstrap: NO static import of the 1.5 MB core glue. v46 died
// messageless at stage boot-posted-gpu on every ladder rung — the worker
// never even said hello, so it died evaluating top-level imports (or the
// script fetch) before onmessage existed, and no rung config could help.
// Now the script posts hello immediately, and the heavy modules load via
// dynamic import inside boot, where a failure posts a real error message.
const ASSET_VERSION = '47';
self.postMessage({ type: 'hello', version: ASSET_VERSION });
self.postMessage({ type: 'stage', version: ASSET_VERSION, stage: 'worker-script-loaded' });
let createGaemboy3DS = null;
let createSaveArchive = null;
let parseSaveArchive = null;
async function loadCoreModules() {
  if (createGaemboy3DS) return;
  const core = await import('./gaemboy3ds.js?v=47');
  createGaemboy3DS = core.default;
  const arch = await import('./gaemboy3ds-archive.js?v=47');
  createSaveArchive = arch.createSaveArchive;
  parseSaveArchive = arch.parseSaveArchive;
}
import { summarizeShader, suspectLines, rewriteShader, hashSource, DEFAULT_GLSL_FIXES, PROBE_LADDER, PROBE_LADDER_SHORT, probeRungLabel }
  from '../js/glsl-fix.js?v=47';
// v46 stage markers: posted to the page BEFORE each risky boot step, so a
// messageless worker death still leaves the last stage in the page log.
function markStage(stage) {
  logLine('[stage] ' + stage);
  flushLogs();
  post('stage', { version: ASSET_VERSION, stage });
}

const SAVES = '/gaemboy/3ds/saves';
// libctru homebrew only start NDSP if sdmc:/3ds/dspfirm.cdc exists; Azahar's HLE DSP ignores
// its content, so an empty placeholder (no Nintendo code) is enough. Retail games don't need it.
const DSP_PLACEHOLDER = `${SAVES}/Azahar/sdmc/3ds/dspfirm.cdc`;
const SYNC_MS = 10000;
const MAX_BACKUP_BYTES = 512 * 1024 * 1024;
const SLOT_COUNT = 12; // Historical quick saves; legacy slots 1-3 remain compatible.

const post = (type, data = {}, transfer) => self.postMessage({ type, ...data }, transfer);
let mod = null;
let gameKey = '';
let storageError = null;
let syncQueue = Promise.resolve();
let commandQueue = Promise.resolve();

// Core logs are batched: a game spamming warnings must not flood the page's main thread.
const LOG_MAX_PER_FLUSH = 200;
let logBuffer = [];
let logDropped = 0;
let logTotal = 0;
const recentLogs = []; // ring buffer so load failures can surface real lines
const logLine = (line) => {
  logTotal++;
  recentLogs.push(String(line));
  if (recentLogs.length > 60) recentLogs.splice(0, recentLogs.length - 60);
  if (logBuffer.length < LOG_MAX_PER_FLUSH) logBuffer.push(line);
  else logDropped++;
};
const flushLogs = () => {
  if (!logBuffer.length && !logDropped) return;
  post('logs', { lines: logBuffer, dropped: logDropped, total: logTotal });
  logBuffer = []; logDropped = 0;
};
// Diag7 (2026-12-19): Jaspy's diag6 log showed the real load failure —
// "[gb3ds] Impossibile creare il contesto WebGL2 sull'OffscreenCanvas"
// (cannot create WebGL2 context on OffscreenCanvas) after many diag
// rounds/restarts in one Chrome session: WebGL context exhaustion
// (Chrome caps live contexts, ~16) or a wedged GPU process. Audit: the
// shader probe already reuses the core context (scratch shaders only,
// never new contexts); the leak risk is restart/change-game, where the
// old worker was terminated without explicitly losing its GL context.
// Track every context the core creates so 'shutdown' can lose them all
// before the page terminates this worker, and report creation failure
// immediately in English instead of a generic load error.
const glContexts = new Set();
let gpuContextFailed = false;
let gpuContextLost = false;
const GPU_CONTEXT_MSG = 'GPU context exhausted — Chrome could not create a WebGL2 context ' +
  '(too many live contexts after repeated restarts, or the GPU process is wedged). ' +
  'Close this tab and reopen it, or fully restart Chrome, then load the game again. ' +
  'Saves and states are untouched.';
const GPU_LOST_MSG = 'GPU context lost — the graphics driver/GPU process crashed ' +
  '(this also makes every shader compile fail with an empty log, including trivial ones). ' +
  'Press Restart game for a fresh worker; if it keeps happening, fully restart Chrome. ' +
  'Saves and states are untouched.';
// Diag8 context accounting: count every getContext call, distinct canvases,
// repeats and failures, so the report shows whether the core creates many
// contexts per load or just one. Same-canvas repeats return the cached
// context without touching the driver again.
const glStats = { calls: 0, webgl2Calls: 0, created: 0, repeats: 0, nulls: 0,
  distinctCanvases: 0, lostEvents: 0, restoredEvents: 0, probeCompiles: 0 };
const glCanvasCache = new WeakMap(); // canvas -> {type, ctx}
const probeCanvases = new WeakSet(); // diag11 throwaway probe canvases
const glStatsLine = () =>
  `[web3ds-gl] contexts: getContext calls=${glStats.calls} webgl2=${glStats.webgl2Calls} ` +
  `created=${glStats.created} distinctCanvases=${glStats.distinctCanvases} repeats=${glStats.repeats} ` +
  `nulls=${glStats.nulls} lostEvents=${glStats.lostEvents} restored=${glStats.restoredEvents} ` +
  `probeCompiles=${glStats.probeCompiles} liveTracked=${glContexts.size} contextLost=${gpuContextLost}`;
function noteContextLost(source) {
  // Diag9: ONLY a confirmed loss may show the context-lost bar — a real
  // webglcontextlost event or isContextLost()===true. Shader failures with
  // empty logs alone are NOT proof (diag8 report: lostEvents=0,
  // contextLost=false, yet trivial noubo failed). lostEvents counts only
  // confirmed losses and is included in the message shown to Jaspy.
  if (gpuContextLost) return;
  gpuContextLost = true;
  glStats.lostEvents++;
  const msg = GPU_LOST_MSG + ` (confirmed: ${source}, lostEvents=${glStats.lostEvents})`;
  logLine('[web3ds] ' + msg);
  logLine(glStatsLine());
  flushLogs();
  post('gpu-context-lost', { version: ASSET_VERSION, message: msg,
    lostEvents: glStats.lostEvents, source,
    stats: { ...glStats }, lastLogs: recentLogs.slice(-25) });
}
function trackGLContexts() {
  const P = self.OffscreenCanvas && OffscreenCanvas.prototype;
  if (!P || P.__web3dsTracked) return;
  P.__web3dsTracked = true;
  const origGetContext = P.getContext;
  P.getContext = function (type, attrs) {
    glStats.calls++;
    const isGL = type === 'webgl2' || type === 'webgl';
    if (type === 'webgl2') glStats.webgl2Calls++;
    const cached = glCanvasCache.get(this);
    if (isGL && cached && cached.type === type && cached.ctx) {
      glStats.repeats++;
      if (glStats.repeats <= 5 || glStats.repeats % 50 === 0)
        logLine(`[web3ds-gl] getContext #${glStats.calls} ${type} canvas=${this.width}x${this.height} ` +
          `-> cached repeat (no new context; repeats=${glStats.repeats})`);
      return cached.ctx;
    }
    // v42 opaque present: PICA framebuffer alpha is often 0 in 3D areas;
    // with an alpha:true canvas those pixels composite as transparent
    // (page background shows through / flashing as alpha varies frame to
    // frame, 3D background looks missing/blue). Force alpha:false on the
    // display canvas so presented RGB is always opaque. ?opaque=0 opts out
    // (presentDiag.opaque set from boot message; default on).
    let useAttrs = attrs;
    if (isGL && this.width > 1 && presentDiag.opaque !== false) {
      useAttrs = { ...(attrs || {}), alpha: false };
      if (!presentDiag.opaqueLogged) { presentDiag.opaqueLogged = true;
        logLine('[web3ds-present] opaque canvas forced (alpha:false) so 3D alpha=0 areas cannot flash/show through'); }
    }
    const ctx = origGetContext.call(this, type, useAttrs);
    if (isGL) {
      if (ctx) {
        if (!cached) glStats.distinctCanvases++;
        glStats.created++;
        glContexts.add(ctx);
        glCanvasCache.set(this, { type, ctx });
        try {
          if (probeCanvases.has(this)) throw new Error('probe canvas: no lost-bar listener');
          this.addEventListener('webglcontextlost', (e) => {
            try { e.preventDefault(); } catch { /* allow restore attempt */ }
            noteContextLost('webglcontextlost event');
          });
          this.addEventListener('webglcontextrestored', () => {
            gpuContextLost = false;
            glStats.restoredEvents++;
            logLine('[web3ds] WebGL context restored');
            flushLogs();
            post('gpu-context-restored', { version: ASSET_VERSION, stats: { ...glStats } });
          });
        } catch { /* listeners best-effort */ }
        logLine(`[web3ds-gl] getContext #${glStats.calls} ${type} canvas=${this.width}x${this.height} ` +
          `-> ok (created=${glStats.created} distinctCanvases=${glStats.distinctCanvases})`);
        // Diag12: status-query interception lives on the prototype; an
        // own property on the instance would shadow it (Emscripten calls
        // GLctx.getShaderParameter on the instance).
        if (!probeCanvases.has(this)) {
          const own = ['getShaderParameter', 'getProgramParameter']
            .filter((n) => Object.prototype.hasOwnProperty.call(ctx, n));
          logLine(own.length
            ? `[web3ds-gl] WARNING: context has own ${own.join('/')} shadowing prototype instrumentation`
            : '[web3ds-gl] status methods resolve via prototype (no own-property shadow; interception applies)');
        }
        // Diag9 boot self-test on the fresh core context (trivial +
        // noubo-shaped shaders) before the game submits anything.
        try { if (type === 'webgl2' && !probeCanvases.has(this) && self.__web3dsSelfTest) self.__web3dsSelfTest(ctx, 'boot'); } catch { /* never break boot */ }
        if (glStats.distinctCanvases > 3)
          logLine('[web3ds-gl] WARNING: core created contexts on >2 distinct canvases in one worker session');
      } else {
        glStats.nulls++;
        logLine(`[web3ds-gl] getContext #${glStats.calls} ${type} canvas=${this.width}x${this.height} -> NULL`);
        logLine(glStatsLine());
      }
    }
    if (!ctx && type === 'webgl2' && !gpuContextFailed) {
      gpuContextFailed = true;
      logLine('[web3ds] ' + GPU_CONTEXT_MSG);
      flushLogs();
      post('gpu-context-failed', { version: ASSET_VERSION, message: GPU_CONTEXT_MSG,
        stats: { ...glStats }, lastLogs: recentLogs.slice(-25) });
    }
    return ctx;
  };
}
trackGLContexts();
function releaseGLContexts() {
  let lost = 0;
  for (const ctx of glContexts) {
    try {
      const ext = ctx.getExtension && ctx.getExtension('WEBGL_lose_context');
      if (ext) { ext.loseContext(); lost++; }
    } catch { /* context already gone */ }
  }
  glContexts.clear();
  return lost;
}
// v43: a bare ErrorEvent reaching the page often has empty message/filename
// (wasm traps, pthread deaths, OOM) and rendered as "unknown error (?:?)".
// Capture the real reason HERE, where e.error/stack exist, post it to the
// page as a structured 'worker-error', and preventDefault so the empty
// event does not also bubble up and overwrite it.
function describeWorkerError(err, extra = {}) {
  const e = err && typeof err === 'object' ? err : null;
  return {
    name: e?.name || extra.name || 'Error',
    message: String(e?.message || (typeof err === 'string' ? err : '') || extra.message || ''),
    stack: String(e?.stack || extra.stack || ''),
    filename: extra.filename || '', lineno: extra.lineno || 0, colno: extra.colno || 0,
  };
}
let workerErrorReported = 0;
function reportWorkerError(kind, err, extra = {}) {
  const d = describeWorkerError(err, extra);
  const reason = (d.name + (d.message ? ': ' + d.message : '')).trim();
  logLine(`[worker-error] ${kind}: ${reason}` +
    (d.filename ? ` (${d.filename}:${d.lineno}:${d.colno})` : ''));
  if (d.stack) for (const l of d.stack.split('\n').slice(0, 12)) logLine('[worker-error]   ' + l);
  logLine(glStatsLine());
  flushLogs();
  if (++workerErrorReported > 5) return; // crash loop: log only, don't spam page
  post('worker-error', { version: ASSET_VERSION, kind, ...d, reason,
    stats: { ...glStats }, lastLogs: recentLogs.slice(-25) });
}
self.addEventListener('error', (e) => {
  e.preventDefault();
  reportWorkerError('error', e.error || e.message,
    { message: e.message, filename: e.filename, lineno: e.lineno, colno: e.colno });
});
self.addEventListener('unhandledrejection', (e) => {
  e.preventDefault();
  reportWorkerError('unhandledrejection', e.reason);
});
setInterval(flushLogs, 250);

// ---------------------------------------------------------------- perf breakdown
// Lightweight per-second breakdown of where the emulator thread spends time: WebGL calls by
// category (shader compile/link stalls surface in the blocking calls or the first draw with a new
// program), lazy reads of the game file and the duration of each frame tick. Single calls over
// LONG_CALL_MS are reported by name so freezes can be attributed.
const LONG_CALL_MS = 25;
const PNAME = { 0x91B1: 'COMPLETION_STATUS', 0x8B82: 'LINK_STATUS', 0x8B81: 'COMPILE_STATUS', 0x8B84: 'INFO_LOG_LENGTH',
  0x8B86: 'ACTIVE_UNIFORMS', 0x8B89: 'ACTIVE_ATTRIBUTES', 0x8A36: 'ACTIVE_UNIFORM_BLOCKS' };
const GL_CATEGORY = {
  shader: ['createShader', 'shaderSource', 'compileShader', 'attachShader', 'createProgram', 'linkProgram',
    'getProgramParameter', 'getShaderParameter', 'getProgramInfoLog', 'getShaderInfoLog', 'deleteShader',
    'deleteProgram', 'detachShader', 'bindAttribLocation', 'getUniformLocation', 'getUniformBlockIndex',
    'uniformBlockBinding', 'getAttribLocation', 'useProgram', 'getActiveUniform', 'getActiveAttrib'],
  draw: ['drawArrays', 'drawElements', 'drawRangeElements', 'drawArraysInstanced', 'drawElementsInstanced', 'clear',
    'clearBufferfv', 'clearBufferiv', 'clearBufferuiv', 'clearBufferfi'],
  upload: ['bufferData', 'bufferSubData', 'texImage2D', 'texSubImage2D', 'texStorage2D', 'texImage3D',
    'texSubImage3D', 'compressedTexImage2D', 'copyTexSubImage2D', 'copyBufferSubData', 'generateMipmap'],
  sync: ['readPixels', 'getError', 'finish', 'flush', 'fenceSync', 'clientWaitSync', 'getSyncParameter',
    'getBufferSubData', 'checkFramebufferStatus', 'getParameter'],
  fbo: ['blitFramebuffer', 'framebufferTexture2D', 'framebufferRenderbuffer', 'bindFramebuffer',
    'invalidateFramebuffer', 'createFramebuffer', 'createTexture', 'deleteTexture', 'renderbufferStorage'],
};
const perf = { gl: {}, glCount: {}, file: 0, fileBytes: 0, fileCalls: 0, fileHits: 0, mirrorHits: 0, ticks: 0, tickMs: 0, tickMax: 0, long: [] };
const resetPerf = () => {
  perf.gl = {}; perf.glCount = {};
  perf.file = perf.fileBytes = perf.fileCalls = perf.fileHits = perf.mirrorHits = perf.ticks = perf.tickMs = perf.tickMax = 0;
  perf.long = [];
};
const noteLong = (name, dt) => { if (perf.long.length < 20) perf.long.push(`${name} ${dt.toFixed(0)}ms`); };
// Web3DS crash fix (2026-12-19, Mario Party: Island Tour on AMD Radeon):
// when a shader program fails to link on a real GPU driver, several WebGL
// introspection calls return null, and the Emscripten GL glue then dies with
// "Cannot read properties of null (reading 'length')" (e.g. glGetProgramiv
// ACTIVE_UNIFORM_MAX_LENGTH -> getActiveUniform(i).name.length on an unlinked
// program). Guard those calls here, in our worker, so a failed shader can
// never kill the emulator worker; the game keeps running (that draw may be
// missing) and the page is told so it can offer sync-compile / SW renderer.
const GL_NULL_SAFE = {
  getActiveUniform: () => ({ name: '', size: 1, type: 0x1406 }), // FLOAT
  getActiveAttrib: () => ({ name: '', size: 1, type: 0x1406 }),
  getActiveUniformBlockName: () => '',
  getAttachedShaders: () => [],
  getProgramInfoLog: () => '',
  getShaderInfoLog: () => '',
  getShaderSource: () => '',
  getActiveUniforms: () => [],
  getSupportedExtensions: () => [],
};
let glNullGuardHits = 0;
let shaderFailures = 0;
// Shader diagnostics (2026-12-19 follow-up): the crash fix kept the game
// running on Jaspy's AMD Radeon, but some shaders still fail to compile/link
// there and graphics go missing. Track every shader source the core submits
// (stage, features, rewrites applied) so a failure produces a paste-able
// report naming the exact GLSL involved, and apply the small ANGLE/AMD
// rewrites from js/glsl-fix.js on the way in. Config arrives with 'boot'.
const shaderDiag = {
  fixes: [...DEFAULT_GLSL_FIXES],
  dump: false, // ?shaderdump=1: log a feature summary for every shader
  shaders: new WeakMap(), // WebGLShader -> {stage, source, applied}
  programs: new WeakMap(), // WebGLProgram -> Set<WebGLShader>
  reported: new Set(), // dedupe full reports by kind+source hashes
  dumped: new Set(),
  glInfo: null,
  // Self-healing compile probe: original-source hash -> {source, fixes} that
  // compiled on this driver, or null when no ladder variant worked. Applied
  // proactively to later identical shaders; failures aren't re-probed.
  probeCache: new Map(),
  probeLinkTried: new Set(),
  probeLog: [], // probe outcomes, included in Copy-shader-report (round 3:
  // diag2's report had no probe lines, so we couldn't tell it had run)
};
// Diag10 presentation diagnostics (black screen after Mario Party title,
// shader errors fixed in diag9): is the core still ticking/drawing/blitting
// to the default framebuffer, and are the presented pixels actually black?
// ?present=probe|magenta|flush|finish from the page (boot message).
const presentDiag = {
  mode: '', opaque: true, opaqueLogged: false, ctx: null, curDrawFBO: undefined, viewport: '',
  ticksTotal: 0, draws: 0, drawsDefault: 0, blits: 0, blitsDefault: 0,
  clearsDefault: 0, bindsDefault: 0, fbBad: 0, fbBadSeen: new Set(),
  lastPresentAt: 0, compileWaitMs: 0, compileWaitMax: 0, heartbeats: 0,
  snap: null,
};
function presentHeartbeat() {
  const d = presentDiag;
  if (!d.ctx || d.ticksTotal === 0) return;
  const snap = { ticks: d.ticksTotal, draws: d.draws, drawsDefault: d.drawsDefault,
    blits: d.blits, blitsDefault: d.blitsDefault, clearsDefault: d.clearsDefault,
    bindsDefault: d.bindsDefault };
  const prev = d.snap || { ticks:0, draws:0, drawsDefault:0, blits:0, blitsDefault:0, clearsDefault:0, bindsDefault:0 };
  d.snap = snap; d.heartbeats++;
  const ago = d.lastPresentAt ? Math.round(performance.now() - d.lastPresentAt) : -1;
  let line = `[web3ds-present] heartbeat #${d.heartbeats} ticks+${snap.ticks-prev.ticks} ` +
    `draws+${snap.draws-prev.draws} drawsDefault+${snap.drawsDefault-prev.drawsDefault} ` +
    `blits+${snap.blits-prev.blits} blitsDefault+${snap.blitsDefault-prev.blitsDefault} ` +
    `clearsDefault+${snap.clearsDefault-prev.clearsDefault} bindsDefault+${snap.bindsDefault-prev.bindsDefault} ` +
    `viewport=${d.viewport || '?'} canvas=${d.ctx.canvas?.width}x${d.ctx.canvas?.height} ` +
    `lastPresentAgoMs=${ago} fbBad=${d.fbBad} compileWaitMaxMs=${Math.round(d.compileWaitMax)} ` +
    `contextLost=${gpuContextLost}`;
  if (d.mode === 'probe') {
    // Read the default framebuffer back (diag only; can stall). Distinguishes
    // "core presents black pixels" from "canvas not compositing".
    try {
      const gl = d.ctx, w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
      const px = new Uint8Array(w * h * 4);
      const prevFBO = d.curDrawFBO;
      gl.bindFramebuffer(0x8D40, null); // FRAMEBUFFER -> default (read+draw)
      gl.readPixels(0, 0, w, h, 0x1908, 0x1401, px); // RGBA/UNSIGNED_BYTE
      if (prevFBO) gl.bindFramebuffer(0x8CA9, prevFBO);
      let topNonBlack = 0, botNonBlack = 0, topN = 0, botN = 0, alphaZero = 0, sampled = 0;
      for (let y = 0; y < h; y += 4) for (let x = 0; x < w; x += 4) {
        const i = (y * w + x) * 4;
        const nonBlack = px[i] > 8 || px[i+1] > 8 || px[i+2] > 8; sampled++; if (px[i+3] < 8) alphaZero++;
        if (y >= h / 2) { topN++; if (nonBlack) topNonBlack++; }
        else { botN++; if (nonBlack) botNonBlack++; }
      }
      line += ` probe topNonBlack=${Math.round(100*topNonBlack/Math.max(1,topN))}% ` +
        `bottomNonBlack=${Math.round(100*botNonBlack/Math.max(1,botN))}% alphaZero=${Math.round(100*alphaZero/Math.max(1,sampled))}% glError=0x${gl.getError().toString(16)}`;
    } catch (err) { line += ` probeFailed=${err?.message || err}`; }
  }
  logLine(line);
}
function glRendererInfo(ctx, orig) {
  if (shaderDiag.glInfo) return shaderDiag.glInfo;
  const parts = [];
  try {
    const gp = (p) => orig.getParameter.call(ctx, p);
    parts.push(`GL ${gp(0x1F02)} | GLSL ${gp(0x8B8C)} | ${gp(0x1F00)} / ${gp(0x1F01)}`);
    const ext = orig.getExtension?.call(ctx, 'WEBGL_debug_renderer_info');
    if (ext) parts.push(`unmasked: ${gp(ext.UNMASKED_VENDOR_WEBGL)} / ${gp(ext.UNMASKED_RENDERER_WEBGL)}`);
  } catch { /* info is best-effort */ }
  shaderDiag.glInfo = parts.join(' | ') || '(renderer info unavailable)';
  return shaderDiag.glInfo;
}
function instrumentGL() {
  const P = self.WebGL2RenderingContext && WebGL2RenderingContext.prototype;
  if (!P) return;
  const cat = {};
  for (const [c, names] of Object.entries(GL_CATEGORY)) for (const n of names) cat[n] = c;
  const orig = {};
  for (const name of Object.getOwnPropertyNames(P)) {
    const d = Object.getOwnPropertyDescriptor(P, name);
    if (d && typeof d.value === 'function') orig[name] = d.value;
  }
  const reportShaderFailure = (ctx, kind, obj) => {
    shaderFailures++;
    let info = '';
    try {
      info = (kind === 'link' ? orig.getProgramInfoLog : orig.getShaderInfoLog)?.call(ctx, obj) || '';
    } catch { /* driver gave us nothing */ }
    logLine(`[web3ds] shader ${kind} failed (#${shaderFailures})${info ? ': ' + info.slice(0, 300) : ' (empty driver log)'}`);
    // Compact diagnostics: which stage, which GLSL features, which suspect
    // lines. Full sources go to the page for the Copy-shader-report button.
    try {
      const involved = kind === 'link'
        ? [...(shaderDiag.programs.get(obj) || [])]
        : [obj];
      const metas = involved.map((s) => shaderDiag.shaders.get(s)).filter(Boolean);
      const key = kind + ':' + metas.map((m) => hashSource(m.source)).join('+');
      if (metas.length && !shaderDiag.reported.has(key) && shaderDiag.reported.size < 8) {
        shaderDiag.reported.add(key);
        const head = [
          `[web3ds-shader] === ${kind} failure #${shaderFailures} ===`,
          `[web3ds-shader] ${glRendererInfo(ctx, orig)}`,
          `[web3ds-shader] glsl fixes active: ${shaderDiag.fixes.join(', ') || 'none'}`,
          `[web3ds-shader] driver log: ${info ? info.slice(0, 500) : '(empty)'}`,
          glStatsLine(),
          `[web3ds-gl] KHR_parallel_shader_compile: ${parallelExt(ctx) ? 'present' : 'absent'} selfTests=${selfTestCount}`,
          `[web3ds-gl] core status queries intercepted: COMPILE_STATUS=${coreStatusQueries.COMPILE_STATUS} LINK_STATUS=${coreStatusQueries.LINK_STATUS}`,
          lastSelfTestLine || '[web3ds-gl] self-test: none yet',
          ...shaderDiag.probeLog.slice(-20),
        ];
        const sourceBlocks = [];
        for (const m of metas) {
          head.push(`[web3ds-shader] ${summarizeShader(m.source, m.stage)}` +
            (m.applied.length ? ` rewrites=[${m.applied.join(', ')}]` : ' rewrites=[none]'));
          for (const line of suspectLines(m.source)) head.push(`[web3ds-shader]   ${line}`);
          sourceBlocks.push(`--- ${m.stage} shader source (${m.source.length} chars) ---`);
          sourceBlocks.push(m.source.length > 60000
            ? m.source.slice(0, 30000) + '\n/* …truncated… */\n' + m.source.slice(-30000)
            : m.source);
        }
        head.push('[web3ds-shader] === end report (Copy shader report button copies full sources) ===');
        for (const line of head) logLine(line);
        post('shader-report', { kind, count: shaderFailures, report: [...head, ...sourceBlocks].join('\n') });
      } else if (metas.length) {
        logLine(`[web3ds-shader] same failing shader(s) as before: ` +
          metas.map((m) => `${m.stage} #${hashSource(m.source)}`).join(' + '));
      }
    } catch { /* diagnostics must never break emulation */ }
    // Diag9: shader failure != context lost. Only surface the lost bar if
    // the context is confirmed lost (event fired / isContextLost()).
    let confirmedLost = gpuContextLost;
    try { if (!confirmedLost && ctx.isContextLost && ctx.isContextLost()) { noteContextLost('isContextLost() after shader failure'); confirmedLost = true; } } catch { /* ignore */ }
    if (!confirmedLost && (shaderFailures === 1 || shaderFailures % 10 === 0))
      post('shader-error', { kind, count: shaderFailures, info: String(info).slice(0, 300) });
    // Diag9: after the first failure, prove whether trivial shaders still
    // compile on this context (driver wedged vs game-shader-specific).
    if (shaderFailures === 1) { try { glSelfTest(ctx, 'after first shader failure'); } catch { /* ignore */ } }
  };
  // Self-healing compile probe (round 2, 2026-12-19): the diag build proved
  // precise/texoffset rewrites alone don't fix Mario Party's fragment shader
  // on the Radeon 840M, so instead of making Jaspy A/B test URL switches, a
  // failed compile/link automatically test-compiles progressively stronger
  // rewrite sets (PROBE_LADDER) on scratch shaders and swaps the first
  // working variant into the real shader/program before the core sees the
  // failure. Only runs on failure; results cached by original-source hash.
  const probeEnabled = () => shaderDiag.fixes.includes('probe');
  // Diag12: verify core-status interception really fires for Emscripten
  // calls. Emscripten calls GLctx.getShaderParameter(...) on the instance,
  // which resolves through WebGL2RenderingContext.prototype - where this
  // instrumentation lives - unless the instance shadows it with an own
  // property (checked at context creation in trackGLContexts). Count +
  // log the first queries with wait evidence and result.
  const coreStatusQueries = { COMPILE_STATUS: 0, LINK_STATUS: 0 };
  // Diag8: short ladder by default (?glslfix=full for the cumulative one),
  // hard cap on scratch compiles per worker session, and never probe a
  // lost context (every variant fails empty and only hammers the driver).
  // Diag12: pre-probe EVERY fragment (below), so budget must cover a
  // whole game's unique fragments; probe ctx is isolated, wedge risk low.
  const PROBE_COMPILE_BUDGET = 1000;
  let probeBudgetLogged = false;
  const probeLadder = () => shaderDiag.fixes.includes('fullprobe') ? PROBE_LADDER : PROBE_LADDER_SHORT;
  const contextLostNow = (ctx) => {
    try { if (ctx && ctx.isContextLost && ctx.isContextLost()) { noteContextLost('isContextLost()'); return true; } }
    catch { /* query failed; treat as not lost */ }
    return gpuContextLost;
  };
  const probeBudgetOk = () => {
    if (glStats.probeCompiles < PROBE_COMPILE_BUDGET) return true;
    if (!probeBudgetLogged) {
      probeBudgetLogged = true;
      probeLogLine(`[web3ds-shader] probe budget exhausted (${PROBE_COMPILE_BUDGET} scratch compiles); ` +
        'no more probing this session (use ?glslfix=full only for diagnosis)');
    }
    return false;
  };
  const probeLogLine = (line) => {
    shaderDiag.probeLog.push(line);
    if (shaderDiag.probeLog.length > 60) shaderDiag.probeLog.shift();
    logLine(line);
  };
  // Diag9 async-compile audit: with KHR_parallel_shader_compile, ANGLE may
  // compile/link in the background. COMPILE_STATUS/LINK_STATUS queries are
  // supposed to block, but if anything reads status early it can see
  // false + empty info log — exactly Jaspy's symptom on every shader,
  // including the trivial noubo fallback, with the context still alive
  // (lostEvents=0). So: detect the extension, poll COMPLETION_STATUS_KHR
  // (0x91B1) with a bounded wait before judging any compile/link, and do
  // the same when the CORE queries COMPILE_STATUS/LINK_STATUS (below).
  const parallelExtCache = new WeakMap();
  const parallelExt = (ctx) => {
    if (!parallelExtCache.has(ctx)) {
      let ext = null;
      try { ext = orig.getExtension?.call(ctx, 'KHR_parallel_shader_compile') || null; } catch { /* none */ }
      parallelExtCache.set(ctx, ext);
      logLine(`[web3ds-gl] KHR_parallel_shader_compile: ${ext ? 'present (polling COMPLETION_STATUS_KHR before judging compile/link)' : 'absent'}`);
      try { const at = orig.getContextAttributes?.call(ctx);
        if (at) logLine(`[web3ds-present] contextAttributes alpha=${at.alpha} depth=${at.depth} stencil=${at.stencil} antialias=${at.antialias} preserveDrawingBuffer=${at.preserveDrawingBuffer} powerPreference=${at.powerPreference} failIfMajorPerformanceCaveat=${at.failIfMajorPerformanceCaveat}`);
      } catch { /* diag only */ }
    }
    return parallelExtCache.get(ctx);
  };
  const waitSleeper = (typeof SharedArrayBuffer !== 'undefined')
    ? new Int32Array(new SharedArrayBuffer(4)) : null;
  // Diag11: returns evidence {done, waitedMs, timedOut, error} — diag9's
  // rung log could not distinguish timeout/throw/inverted semantics.
  // Diag13: default wait cap 5s -> 2s. Diag12's vertex hang burned 5s per
  // wait (probe + trivial + self-test + core status = 20s+ of frozen
  // worker, reads as a crash). 2s is still far beyond a healthy compile
  // of these shaders on Jaspy's GPU (self-test fragment: 3-15ms).
  const WAIT_COMPLETE_MS = 2000;
  const waitComplete = (ctx, obj, isProgram, timeoutMs = WAIT_COMPLETE_MS) => {
    if (!parallelExt(ctx)) return { done: null, waitedMs: 0, timedOut: false, error: '' };
    const t0 = performance.now();
    try {
      while (performance.now() - t0 < timeoutMs) {
        const done = isProgram
          ? orig.getProgramParameter.call(ctx, obj, 0x91B1)
          : orig.getShaderParameter.call(ctx, obj, 0x91B1);
        if (done) { const wms = performance.now() - t0;
          presentDiag.compileWaitMs += wms;
          if (wms > presentDiag.compileWaitMax) presentDiag.compileWaitMax = wms;
          return { done: true, waitedMs: Math.round(wms), timedOut: false, error: '' }; }
        if (waitSleeper) Atomics.wait(waitSleeper, 0, 0, 2);
      }
      logLine(`[web3ds-gl] WARNING: shader/program completion still pending after ${timeoutMs}ms; judging status anyway`);
      return { done: false, waitedMs: Math.round(performance.now() - t0), timedOut: true, error: '' };
    } catch (e) { return { done: null, waitedMs: Math.round(performance.now() - t0),
      timedOut: false, error: String(e?.message || e) }; }
  };
  // Diag9 self-test: compile+link trivial shaders (and a noubo-shaped
  // texture-sampling fragment) on the core context. Run at first context
  // creation and again after the first shader failure: boot-pass +
  // after-failure-fail = driver wedged by the game shader; boot-fail =
  // driver/context broken before any game shader. Proves driver vs shader.
  // Diag11 unified scratch compile — self-test and probe use THIS exact
  // path (diag9 diff audit: paths were identical except timing/state, and
  // noubo source == self-test fragment semantically; boot passed, probe
  // after the raw game shader failed empty => translator wedge suspected).
  // Evidence always returned, exceptions never swallowed into log=''.
  const scratchCompiles = (ctx, type, source, timeoutMs = WAIT_COMPLETE_MS) => {
    glStats.probeCompiles++;
    let scratch = null;
    const ev = { type: '0x' + Number(type).toString(16), srcBytes: source.length,
      completion: null, waitMs: 0, timedOut: false, status: null,
      logLen: 0, glError: null, exception: '' };
    try {
      try { orig.getError.call(ctx); } catch { /* drain stale error */ }
      scratch = orig.createShader.call(ctx, type);
      if (!scratch) { ev.exception = 'createShader returned null';
        return { ok: false, log: '', evidence: ev }; }
      orig.shaderSource.call(ctx, scratch, source);
      orig.compileShader.call(ctx, scratch);
      const w = waitComplete(ctx, scratch, false, timeoutMs);
      ev.completion = w.done; ev.waitMs = w.waitedMs; ev.timedOut = w.timedOut;
      if (w.error) ev.exception = 'waitComplete: ' + w.error;
      ev.status = !!orig.getShaderParameter.call(ctx, scratch, 0x8B81);
      let log = '';
      try { log = orig.getShaderInfoLog.call(ctx, scratch) || ''; } catch (e) {
        ev.exception = (ev.exception + ' infoLog: ' + (e?.message || e)).trim(); }
      ev.logLen = log.length;
      try { ev.glError = '0x' + orig.getError.call(ctx).toString(16); } catch { /* ignore */ }
      try { const up = orig.getShaderSource.call(ctx, scratch);
        if (typeof up === 'string' && up.length !== source.length)
          ev.exception = (ev.exception + ` sourceUpload=${up.length}/${source.length}B`).trim();
      } catch { /* ignore */ }
      return { ok: ev.status, log, evidence: ev };
    } catch (e) { ev.exception = String(e?.message || e);
      return { ok: false, log: '', evidence: ev }; }
    finally { try { if (scratch) orig.deleteShader.call(ctx, scratch); } catch { /* ignore */ } }
  };
  const evidenceStr = (ev) => ev ? `[status=${ev.status} completion=${ev.completion} ` +
    `waitMs=${ev.waitMs}${ev.timedOut ? ' TIMEOUT' : ''} logLen=${ev.logLen} ` +
    `glError=${ev.glError} type=${ev.type} src=${ev.srcBytes}B` +
    (ev.exception ? ` exc="${ev.exception.slice(0, 80)}"` : '') + ']' : '';
  // Diag11: probe on a THROWAWAY context, never the core context. If a
  // suspect shader wedges ANGLE's translator, it wedges only the probe
  // context; the core context only ever receives a variant already proven
  // to compile. Recreated if lost/wedged (self-test trivial fails there).
  let probeCtx = null, probeCtxCount = 0;
  const getProbeCtx = () => {
    try {
      if (probeCtx && !(probeCtx.isContextLost && probeCtx.isContextLost())) return probeCtx;
      const canvas = new OffscreenCanvas(1, 1);
      probeCanvases.add(canvas);
      probeCtx = canvas.getContext('webgl2');
      probeCtxCount++;
      logLine(`[web3ds-gl] probe context #${probeCtxCount} created (throwaway; core context untouched by probing)`);
      return probeCtx;
    } catch (e) { logLine('[web3ds-gl] probe context creation failed: ' + (e?.message || e)); return null; }
  };
  // Diag13: a FRESH throwaway context per unique vertex shader. Diag12:
  // vertex #9fb57a1e (36 KB decompiled PICA) hung ANGLE's translator —
  // probe TIMEOUT, then trivial compiles timed out on probe AND core
  // contexts (wedge is process-wide once triggered, so the only safe
  // move is to never let an unproven vertex reach the core, and to
  // sacrifice a disposable context finding out). Context is explicitly
  // lost after each vertex probe so they don't pile up against the cap.
  let vertexProbeCtxCount = 0;
  const freshVertexProbeCtx = () => {
    try {
      const canvas = new OffscreenCanvas(1, 1);
      probeCanvases.add(canvas);
      const ctx = canvas.getContext('webgl2');
      vertexProbeCtxCount++;
      return ctx;
    } catch (e) {
      logLine('[web3ds-gl] vertex probe context creation failed: ' + (e?.message || e));
      return null;
    }
  };
  const dropVertexProbeCtx = (ctx) => {
    if (!ctx) return;
    try { ctx.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* ignore */ }
    glContexts.delete(ctx);
  };
  const dropProbeCtx = (why) => {
    if (!probeCtx) return;
    try { probeCtx.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* ignore */ }
    glContexts.delete(probeCtx);
    probeCtx = null;
    logLine(`[web3ds-gl] probe context dropped (${why}); next probe recreates it`);
  };
  let selfTestCount = 0;
  let lastSelfTestLine = '';
  const glSelfTest = (ctx, when) => {
    selfTestCount++;
    const vsSrc = '#version 300 es\nlayout(location=0) in vec4 p; out vec4 c; out vec2 t;' +
      ' void main(){ c=vec4(1.0); t=vec2(0.0); gl_Position=p; }';
    const fsSrc = '#version 300 es\nprecision highp float; precision highp int;' +
      ' in vec4 primary_color; in vec2 texcoord0; uniform sampler2D tex0;' +
      ' layout (location = 0) out vec4 color;' +
      ' void main() { color = texture(tex0, texcoord0) * primary_color; }';
    // fs varyings intentionally match noubo names; link vs below uses its
    // own matching fragment so link result is meaningful.
    const fsLinkSrc = '#version 300 es\nprecision highp float; in vec4 c; in vec2 t;' +
      ' layout (location = 0) out vec4 color; void main(){ color=c; }';
    // Diag11: same scratchCompiles path as probe (evidence included);
    // link shaders compiled separately so they can be attached.
    const compile = (type, src) => {
      const r = scratchCompiles(ctx, type, src);
      const sh = orig.createShader.call(ctx, type);
      if (sh) { orig.shaderSource.call(ctx, sh, src); orig.compileShader.call(ctx, sh);
        waitComplete(ctx, sh, false); }
      return { sh, ok: r.ok, log: r.log, evidence: r.evidence };
    };
    let vs = null, fs = null, fsLink = null, prog = null, linkOk = false, linkLog = '', glErr = 0;
    try {
      vs = compile(0x8B31, vsSrc);
      fs = compile(0x8B30, fsSrc);
      fsLink = compile(0x8B30, fsLinkSrc);
      prog = orig.createProgram.call(ctx);
      if (prog && vs.sh && fsLink.sh) {
        orig.attachShader.call(ctx, prog, vs.sh);
        orig.attachShader.call(ctx, prog, fsLink.sh);
        orig.linkProgram.call(ctx, prog);
        waitComplete(ctx, prog, true);
        linkOk = !!orig.getProgramParameter.call(ctx, prog, 0x8B82);
        if (!linkOk) { try { linkLog = orig.getProgramInfoLog.call(ctx, prog) || ''; } catch { /* ignore */ } }
      }
      try { glErr = orig.getError.call(ctx); } catch { /* ignore */ }
    } catch (e) { linkLog = String(e); }
    finally {
      try { if (prog) orig.deleteProgram.call(ctx, prog); } catch { /* ignore */ }
      for (const r of [vs, fs, fsLink]) try { if (r?.sh) orig.deleteShader.call(ctx, r.sh); } catch { /* ignore */ }
    }
    const lost = (() => { try { return !!(ctx.isContextLost && ctx.isContextLost()); } catch { return false; } })();
    lastSelfTestLine = `[web3ds-gl] self-test #${selfTestCount} (${when}): vertex=${vs?.ok ? 'ok' : 'FAIL'} ` +
      `fragment(noubo-shaped)=${fs?.ok ? 'ok' : 'FAIL'} link=${linkOk ? 'ok' : 'FAIL'} ` +
      `glError=0x${glErr.toString(16)} contextLost=${lost} lostEvents=${glStats.lostEvents}` +
      ((vs && !vs.ok && vs.log) ? ` vsLog="${vs.log.slice(0, 120)}"` : '') +
      ((fs && !fs.ok && fs.log) ? ` fsLog="${fs.log.slice(0, 120)}"` : '') +
      ((!linkOk && linkLog) ? ` linkLog="${linkLog.slice(0, 120)}"` : '') +
      ` fsEvidence=${evidenceStr(fs?.evidence)}`;
    logLine(lastSelfTestLine);
    flushLogs();
    return !!(vs?.ok && fs?.ok && linkOk);
  };
  self.__web3dsSelfTest = glSelfTest;
  // Per-rung probe summary (round 5): one compact line naming every rung
  // tried and its driver-log length, so a report shows exactly where the
  // ladder breaks instead of just "exhausted". Non-empty logs get a snippet.
  const rungSummary = (attempts) => attempts.map((a) =>
    `${a.label}:${a.ok ? 'ok' : 'fail'}(${a.log.length})${a.ok ? '' : evidenceStr(a.evidence)}` +
    (a.log ? ` "${a.log.replace(/\s+/g, ' ').slice(0, 100)}"` : '')).join(' ');
  const fallbackNote = (fixes) =>
    (fixes.includes('minimalmain') || fixes.includes('noubo') || fixes.includes('vertexminimal'))
      ? ' (fallback graphics: simplified shading, no warning bar)' : '';
  const applyVariant = (ctx, shaderObj, meta, variant, tag) => {
    orig.shaderSource.call(ctx, shaderObj, variant.source);
    orig.compileShader.call(ctx, shaderObj);
    // Diag12: judge the CORE-context compile of the probe-proven variant
    // immediately, with evidence. Diag11 report: variant proven on the
    // throwaway context still reported compile failure #1 on core - this
    // distinguishes "core compile genuinely failed (wedged core ctx)" from
    // "status read too early" and lets the wrapper skip a redundant
    // second compileShader of the identical source.
    const w = waitComplete(ctx, shaderObj, false);
    let ok = null, logLen = 0, glError = null;
    try {
      ok = !!orig.getShaderParameter.call(ctx, shaderObj, 0x8B81);
      logLen = (orig.getShaderInfoLog.call(ctx, shaderObj) || '').length;
      glError = '0x' + orig.getError.call(ctx).toString(16);
    } catch { /* evidence best-effort */ }
    meta.submitted = variant.source;
    meta.applied = [...variant.applied, tag];
    meta.coreCompiled = { source: variant.source, ok, completion: w.done,
      waitMs: w.waitedMs, timedOut: w.timedOut, logLen, glError };
  };
  const probeShader = (ctx, shaderObj) => {
    if (contextLostNow(ctx)) return false;
    const meta = shaderDiag.shaders.get(shaderObj);
    if (!meta?.source || !meta.type) return false;
    const hash = hashSource(meta.source);
    if (shaderDiag.probeCache.has(hash)) {
      const hit = shaderDiag.probeCache.get(hash);
      if (!hit) return false;
      if (hit.source !== meta.submitted) applyVariant(ctx, shaderObj, meta, hit, 'probe-cache');
      return !!orig.getShaderParameter.call(ctx, shaderObj, 0x8B81);
    }
    if (!probeBudgetOk()) { shaderDiag.probeCache.set(hash, null); return false; }
    const attempts = [];
    const pctx = getProbeCtx() || ctx; // diag11: isolate wedge from core
    for (const fixes of probeLadder()) {
      if (contextLostNow(ctx) || !probeBudgetOk()) break;
      const variant = rewriteShader(meta.source, fixes);
      // Pre-probe (diag11): raw rung == submitted, but raw was never
      // compiled on core yet — still test it on probe ctx, skip only
      // when this probe runs after a core compile failure.
      if (meta.preProbe && !fixes.length) continue; // raw suspect may wedge even probe ctx; defaults first
      if (!meta.preProbe && hashSource(variant.source) === hashSource(meta.submitted || '')) continue;
      const r = scratchCompiles(pctx, meta.type, variant.source);
      attempts.push({ label: probeRungLabel(fixes), ok: r.ok, log: r.log, evidence: r.evidence });
      if (!r.ok) continue;
      shaderDiag.probeCache.set(hash, variant);
      applyVariant(ctx, shaderObj, meta, variant, 'probe');
      probeLogLine(`[web3ds-shader] probe succeeded for ${meta.stage} #${hash}: ` +
        `fixes=[${fixes.join(', ') || 'none'}] rewrites=[${variant.applied.join(', ') || 'none'}]` +
        fallbackNote(fixes));
      if (attempts.length > 1)
        probeLogLine(`[web3ds-shader] probe rungs #${hash}: ${rungSummary(attempts)}`);
      return true;
    }
    shaderDiag.probeCache.set(hash, null);
    // Wedge check: trivial shader on probe ctx now — if it fails too, the
    // suspect shader wedged that context's translator (core untouched).
    try { const t = scratchCompiles(pctx, 0x8B30,
      '#version 300 es\nprecision highp float; layout(location=0) out vec4 c; void main(){ c=vec4(1.0); }');
      probeLogLine(`[web3ds-shader] probe-context trivial after exhaustion: ${t.ok ? 'ok' : 'FAIL'} ${evidenceStr(t.evidence)}`);
      if (!t.ok) dropProbeCtx('translator wedged by suspect shader');
    } catch { /* diag only */ }
    probeLogLine(`[web3ds-shader] probe exhausted for ${meta.stage} #${hash}: no rewrite variant compiled`);
    probeLogLine(`[web3ds-shader] probe rungs #${hash}: ${rungSummary(attempts)}`);
    return false;
  };
  // Diag13 vertex pre-probe: raw vertex tested ONLY on a fresh throwaway
  // context (short 2s cap). Proven -> core gets it. Timeout/fail -> that
  // context is dropped and the vertexminimal passthrough is probed on
  // another fresh context and applied instead (simplified vertex
  // transform, but no translator hang / crash). The raw unproven vertex
  // NEVER compiles on the core context. Result cached by hash, so each
  // unique vertex pays this once. With hw_shader off (diag13 default)
  // vertex shaders are small fixed passthroughs and should prove fast;
  // this guards ?hwshader=1 and any other decompiled-vertex path.
  const probeVertexShader = (ctx, shaderObj) => {
    if (contextLostNow(ctx)) return false;
    const meta = shaderDiag.shaders.get(shaderObj);
    if (!meta?.source || !meta.type) return false;
    const hash = hashSource(meta.source);
    if (shaderDiag.probeCache.has(hash)) {
      const hit = shaderDiag.probeCache.get(hash);
      if (!hit) return false;
      if (hit.source !== meta.submitted) applyVariant(ctx, shaderObj, meta, hit, 'probe-cache');
      return true;
    }
    if (!probeBudgetOk()) { shaderDiag.probeCache.set(hash, null); return false; }
    const attempts = [];
    const variants = [
      { label: 'raw', variant: { source: meta.source, applied: [] } },
      { label: 'vertexminimal',
        variant: rewriteShader(meta.source,
          ['precise', 'texoffset', 'samplerparam', 'vecindex', 'vertexminimal']) },
    ];
    for (const { label, variant } of variants) {
      if (!probeBudgetOk()) break;
      const vctx = freshVertexProbeCtx();
      if (!vctx) break;
      const r = scratchCompiles(vctx, meta.type, variant.source, WAIT_COMPLETE_MS);
      attempts.push({ label, ok: r.ok, log: r.log, evidence: r.evidence });
      dropVertexProbeCtx(vctx);
      if (!r.ok) continue;
      shaderDiag.probeCache.set(hash, variant);
      applyVariant(ctx, shaderObj, meta, variant, 'vertex-probe');
      probeLogLine(`[web3ds-shader] vertex probe succeeded for vertex #${hash} ` +
        `(${meta.source.length}B) via ${label} on fresh throwaway context` +
        (label === 'vertexminimal'
          ? ' (fallback graphics: passthrough vertex, raw vertex timed out/failed probe)' : ''));
      if (attempts.length > 1)
        probeLogLine(`[web3ds-shader] vertex probe rungs #${hash}: ${rungSummary(attempts)}`);
      return true;
    }
    // Even vertexminimal failed/timed out on a fresh context: apply it
    // anyway rather than letting the raw vertex reach the core — a
    // passthrough that may not link beats a translator hang that wedges
    // every context. Cached so it is not re-probed.
    const fallback = variants[1].variant;
    shaderDiag.probeCache.set(hash, fallback);
    applyVariant(ctx, shaderObj, meta, fallback, 'vertex-probe-fallback');
    probeLogLine(`[web3ds-shader] vertex probe exhausted for vertex #${hash} ` +
      `(${meta.source.length}B); applying vertexminimal fallback unproven ` +
      '(raw vertex never compiled on core)');
    probeLogLine(`[web3ds-shader] vertex probe rungs #${hash}: ${rungSummary(attempts)}`);
    return true;
  };
  const probeLink = (ctx, program) => {
    if (contextLostNow(ctx)) return false;
    const attached = [...(shaderDiag.programs.get(program) || [])];
    const metas = attached.map((s) => shaderDiag.shaders.get(s));
    if (!attached.length || metas.some((m) => !m?.source || !m.type)) return false;
    const combo = metas.map((m) => hashSource(m.source)).join('+');
    if (shaderDiag.probeLinkTried.has(combo)) return false;
    shaderDiag.probeLinkTried.add(combo);
    // A shader whose compile probe already exhausted (incl. tiny noubo)
    // will not link under any rung either — don't re-hammer the driver.
    if (metas.some((m) => shaderDiag.probeCache.get(hashSource(m.source)) === null)) {
      probeLogLine(`[web3ds-shader] probe link skipped for ${combo}: a shader already exhausted compile probe`);
      return false;
    }
    if (!probeBudgetOk()) return false;
    const originalSubmitted = metas.map((m) => m.submitted);
    const attempts = [];
    for (const fixes of probeLadder()) {
      if (contextLostNow(ctx) || !probeBudgetOk()) break;
      const variants = metas.map((m) => rewriteShader(m.source, fixes));
      if (variants.every((v, i) => hashSource(v.source) === hashSource(originalSubmitted[i] || ''))) continue;
      const pctx = getProbeCtx() || ctx;
      const compiled = variants.map((v, i) => scratchCompiles(pctx, metas[i].type, v.source));
      if (!compiled.every((r) => r.ok)) {
        const bad = compiled.find((r) => !r.ok);
        attempts.push({ label: probeRungLabel(fixes), ok: false, log: bad?.log || '', evidence: bad?.evidence });
        continue;
      }
      variants.forEach((v, i) => applyVariant(ctx, attached[i], metas[i], v, 'probe-link'));
      orig.linkProgram.call(ctx, program);
      waitComplete(ctx, program, true);
      if (orig.getProgramParameter.call(ctx, program, 0x8B82)) { // LINK_STATUS
        metas.forEach((m, i) => shaderDiag.probeCache.set(hashSource(m.source), variants[i]));
        probeLogLine(`[web3ds-shader] probe succeeded for link ${combo}: fixes=[${fixes.join(', ') || 'none'}]` +
          fallbackNote(fixes));
        return true;
      }
      let log = '';
      try { log = orig.getProgramInfoLog.call(ctx, program) || ''; } catch { /* ignore */ }
      attempts.push({ label: probeRungLabel(fixes), ok: false, log });
    }
    // Restore the originally submitted sources so reporting/state match what
    // the core asked for, then let the normal failure path run.
    metas.forEach((m, i) => {
      try {
        orig.shaderSource.call(ctx, attached[i], originalSubmitted[i] || m.source);
        orig.compileShader.call(ctx, attached[i]);
        m.submitted = originalSubmitted[i];
      } catch { /* best effort */ }
    });
    try { orig.linkProgram.call(ctx, program); } catch { /* best effort */ }
    probeLogLine(`[web3ds-shader] probe exhausted for link ${combo}: no rewrite variant linked`);
    probeLogLine(`[web3ds-shader] probe rungs link ${combo}: ${rungSummary(attempts)}`);
    return false;
  };
  for (const name of Object.getOwnPropertyNames(P)) {
    const d = Object.getOwnPropertyDescriptor(P, name);
    if (!d || typeof d.value !== 'function' || name === 'constructor') continue;
    const fn = d.value;
    const c = cat[name] || 'other';
    P[name] = function (...args) {
      const t0 = performance.now();
      // Shader diagnostics/rewrites: capture the source, apply the small
      // ANGLE/AMD fixes, remember stage+features for failure reports.
      if (name === 'shaderSource' && args[0] && typeof args[1] === 'string') {
        try {
          // Round 5: with the default fix set, submit the RAW source first
          // and only rewrite on compile failure (the probe ladder's second
          // rung is the old default set). diag4 showed raw compiling where
          // our defaults failed; a raw shader that compiles is exact, and
          // there's no cost when it works. Explicit ?glslfix= sets (all,
          // gather, …) still apply up front as requested.
          const isDefaultFixes = shaderDiag.fixes.length === DEFAULT_GLSL_FIXES.length &&
            shaderDiag.fixes.every((f, i) => f === DEFAULT_GLSL_FIXES[i]);
          let { source, applied } = isDefaultFixes
            ? { source: args[1], applied: [] }
            : rewriteShader(args[1], shaderDiag.fixes);
          const prev = shaderDiag.shaders.get(args[0]) || {};
          // A variant the probe already proved compiles on this driver wins
          // over the default rewrite set for identical later shaders.
          const cached = probeEnabled() ? shaderDiag.probeCache.get(hashSource(args[1])) : null;
          if (cached && cached.source !== source) {
            source = cached.source;
            applied = [...cached.applied, 'probe-cache'];
          }
          shaderDiag.shaders.set(args[0], {
            stage: prev.stage || 'unknown', type: prev.type || 0,
            source: args[1], submitted: source, applied,
          });
          if (applied.length)
            logLine(`[web3ds-shader] rewrote ${prev.stage || ''} shader #${hashSource(args[1])}: ${applied.join(', ')}`);
          if (shaderDiag.dump && !shaderDiag.dumped.has(hashSource(args[1]))) {
            shaderDiag.dumped.add(hashSource(args[1]));
            logLine(`[web3ds-shader] dump ${summarizeShader(args[1], prev.stage || 'unknown')}`);
            for (const line of suspectLines(args[1], 6)) logLine(`[web3ds-shader]   ${line}`);
          }
          args[1] = source;
        } catch { /* never let diagnostics break a shader upload */ }
      }
      // Diag9: if the core itself queries COMPILE_STATUS/LINK_STATUS while
      // an async compile/link is still pending, it may read false + empty
      // log and treat a good shader as failed. Wait for completion first.
      let coreQueryEv = null;
      if (name === 'getShaderParameter' && args[1] === 0x8B81 && args[0])
        coreQueryEv = { kind: 'COMPILE_STATUS', ...waitComplete(this, args[0], false) };
      else if (name === 'getProgramParameter' && args[1] === 0x8B82 && args[0])
        coreQueryEv = { kind: 'LINK_STATUS', ...waitComplete(this, args[0], true) };
      // Diag10 present-path tracking + toggles.
      const pd = presentDiag;
      if (!pd.ctx) pd.ctx = this;
      if (name === 'bindFramebuffer' && (args[0] === 0x8CA9 || args[0] === 0x8D40)) {
        pd.curDrawFBO = args[1] || null;
        if (!args[1]) pd.bindsDefault++;
      } else if (name === 'viewport') pd.viewport = args.join(',');
      if (name === 'clear' && pd.curDrawFBO == null) {
        pd.clearsDefault++; pd.lastPresentAt = performance.now();
        if (pd.mode === 'magenta') { try { orig.clearColor.call(this, 1, 0, 1, 1); } catch { /* diag only */ } }
      }
      // Diag11 pre-probe: suspect fragments ladder-tested on the
      // throwaway probe context BEFORE the core context compiles raw.
      // Diag12: EVERY fragment, not only suspect-classified. Diag11
      // report: probe succeeded for all 18 fragments incl. #a15f9b68 on
      // the throwaway context, yet compile failure #1 for #a15f9b68 on
      // core - a non-suspect shader compiled raw on core earlier may
      // have wedged the core translator before #a15f9b68 arrived. Now
      // the core only ever receives a probe-proven variant of any
      // fragment.
      // Diag13: vertex shaders too — they WERE the next suspect. Diag12
      // got past the title, then vertex #9fb57a1e (36 KB decompiled
      // PICA) hung the translator (probe TIMEOUT, trivial compiles then
      // timed out everywhere). Each unique vertex is pre-probed on a
      // FRESH throwaway context; raw unproven vertex never reaches core,
      // timeout -> vertexminimal fallback. (hw_shader also defaults off
      // in app.js, so decompiled vertex shaders normally never exist.)
      let skipCoreCompile = false;
      if (name === 'compileShader' && args[0] && probeEnabled()) {
        try {
          const meta = shaderDiag.shaders.get(args[0]);
          if (meta?.source && meta.stage === 'fragment' &&
              !shaderDiag.probeCache.has(hashSource(meta.source))) {
            meta.preProbe = true;
            probeShader(this, args[0]);
            meta.preProbe = false;
          } else if (meta?.source && meta.stage === 'vertex' &&
              !shaderDiag.probeCache.has(hashSource(meta.source))) {
            probeVertexShader(this, args[0]);
          }
          // applyVariant already compiled the proven variant on the core
          // context; a second compileShader of the identical source is
          // redundant (and a possible double-compile wedge trigger).
          if (meta?.coreCompiled && meta.coreCompiled.source === meta.submitted) {
            skipCoreCompile = true;
            if (!shaderDiag.skippedRecompiles) logLine(
              '[web3ds-gl] diag12: proven variant already compiled on core context; ' +
              'skipping redundant core compileShader (double-compile avoided)');
            shaderDiag.skippedRecompiles = (shaderDiag.skippedRecompiles || 0) + 1;
          }
        } catch { /* never break compile */ }
      }
      let r = skipCoreCompile ? undefined : fn.apply(this, args);
      if (coreQueryEv) {
        const n = ++coreStatusQueries[coreQueryEv.kind];
        if (n <= 3) logLine(`[web3ds-gl] core status query intercepted #${n}: ` +
          `${coreQueryEv.kind} completion=${coreQueryEv.done} waitMs=${coreQueryEv.waitedMs}` +
          `${coreQueryEv.timedOut ? ' TIMEOUT' : ''} result=${r}`);
      }
      if (name === 'createShader' && r) {
        shaderDiag.shaders.set(r, {
          stage: args[0] === 0x8B31 ? 'vertex' : args[0] === 0x8B30 ? 'fragment' : 'unknown',
          type: args[0], source: '', submitted: '', applied: [],
        });
      } else if (name === 'attachShader' && args[0] && args[1]) {
        let set = shaderDiag.programs.get(args[0]);
        if (!set) shaderDiag.programs.set(args[0], (set = new Set()));
        set.add(args[1]);
      } else if (name === 'detachShader' && args[0] && args[1]) {
        shaderDiag.programs.get(args[0])?.delete(args[1]);
      }
      if (name.startsWith('draw')) {
        pd.draws++;
        if (pd.curDrawFBO == null) { pd.drawsDefault++; pd.lastPresentAt = performance.now(); }
      } else if (name === 'blitFramebuffer') {
        pd.blits++;
        if (pd.curDrawFBO == null) {
          pd.blitsDefault++; pd.lastPresentAt = performance.now();
          if (pd.mode === 'flush') { try { orig.flush.call(this); } catch { /* diag only */ } }
          else if (pd.mode === 'finish') { try { orig.finish.call(this); } catch { /* diag only */ } }
        }
      } else if (name === 'checkFramebufferStatus' && r !== 0x8CD5) {
        pd.fbBad++;
        const k = '0x' + Number(r).toString(16);
        if (!pd.fbBadSeen.has(k)) { pd.fbBadSeen.add(k);
          logLine(`[web3ds-present] framebuffer INCOMPLETE status=${k} (draws to it are dropped -> black)`); }
      }
      if (r === null && GL_NULL_SAFE[name]) {
        r = GL_NULL_SAFE[name]();
        if (++glNullGuardHits <= 5)
          logLine(`[web3ds] GL null-guard: ${name}() returned null (unlinked program?), substituted safe value`);
      }
      if (name === 'linkProgram' && args[0]) {
        try {
          waitComplete(this, args[0], true);
          if (!orig.getProgramParameter.call(this, args[0], 0x8B82) && // LINK_STATUS
              !(probeEnabled() && probeLink(this, args[0])))
            reportShaderFailure(this, 'link', args[0]);
        } catch { /* status query itself failed; null-guards still protect us */ }
      } else if (name === 'compileShader' && args[0]) {
        try {
          const w = waitComplete(this, args[0], false);
          if (!orig.getShaderParameter.call(this, args[0], 0x8B81) && // COMPILE_STATUS
              !(probeEnabled() && probeShader(this, args[0]))) {
            // Diag12: core compile of a probe-PROVEN variant failed.
            // Immediately (before the report, so its head carries this)
            // self-test trivial shaders on the CORE context and re-check
            // the proven variant on the probe context: core self-test
            // FAIL = wedged core context; core self-test ok + probe
            // re-check ok = status-timing / double-compile artifact.
            try {
              const meta = shaderDiag.shaders.get(args[0]);
              const proven = meta?.source
                ? shaderDiag.probeCache.get(hashSource(meta.source)) : null;
              if (proven && meta) {
                const cc = meta.coreCompiled;
                probeLogLine(`[web3ds-shader] diag12 core compile of probe-proven ` +
                  `${meta.stage} #${hashSource(meta.source)} FAILED: ` +
                  `coreCompiled=[ok=${cc?.ok} completion=${cc?.completion} waitMs=${cc?.waitMs}` +
                  `${cc?.timedOut ? ' TIMEOUT' : ''} logLen=${cc?.logLen} glError=${cc?.glError}] ` +
                  `statusWait=[completion=${w.done} waitMs=${w.waitedMs}${w.timedOut ? ' TIMEOUT' : ''}]`);
                glSelfTest(this, 'core compile of probe-proven variant failed');
                const pctx = getProbeCtx();
                if (pctx) {
                  const t = scratchCompiles(pctx, meta.type, proven.source);
                  probeLogLine(`[web3ds-shader] diag12 proven variant re-check on probe context: ` +
                    `${t.ok ? 'ok' : 'FAIL'} ${evidenceStr(t.evidence)}`);
                }
              }
            } catch { /* diag only */ }
            reportShaderFailure(this, 'compile', args[0]);
          }
        } catch { /* as above */ }
      }
      const dt = performance.now() - t0;
      perf.gl[c] = (perf.gl[c] || 0) + dt;
      if (c === 'shader' && (name === 'linkProgram' || name === 'compileShader')) {
        perf.glCount[name] = (perf.glCount[name] || 0) + 1;
      }
      const pname = (name === 'getProgramParameter' || name === 'getShaderParameter') ? args[1] : 0;
      if (pname === 0x91B1) {
        // COMPLETION_STATUS_KHR: shows whether the browser really links in the background.
        const k = r ? 'completionDone' : 'completionPending';
        perf.glCount[k] = (perf.glCount[k] || 0) + 1;
      }
      if (dt > LONG_CALL_MS) noteLong(pname ? `${name}(${PNAME[pname] || '0x' + pname.toString(16)})` : name, dt);
      return r;
    };
  }
  logLine('[web3ds-gl] GL instrumentation installed on WebGL2RenderingContext.prototype ' +
    '(instance calls resolve through prototype)');
}
function instrumentFileReads() {
  if (!self.FileReaderSync) return;
  const P = FileReaderSync.prototype;
  const fn = P.readAsArrayBuffer;
  // iOS Safari occasionally fails a read of a large picked file with NotReadableError (the file
  // provider is momentarily busy); a failed read would abort the core, so retry with a short
  // blocking backoff before giving up with an actionable message.
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  const RETRY_MS = [20, 50, 100, 200, 400, 800];
  P.readAsArrayBuffer = function (blob) {
    const t0 = performance.now();
    let r;
    for (let attempt = 0; ; attempt++) {
      try {
        r = fn.call(this, blob);
        if (attempt) noteLong(`fileRead riuscita dopo ${attempt} tentativi`, performance.now() - t0);
        break;
      } catch (err) {
        if (err?.name !== 'NotReadableError' || attempt >= RETRY_MS.length) {
          if (err?.name === 'NotReadableError') {
            throw new Error('Safari non riesce più a leggere il file del gioco (NotReadableError). ' +
              'Ricarica la pagina e riapri il gioco; se succede spesso copia la ROM in «Sul mio iPhone».');
          }
          throw err;
        }
        Atomics.wait(sleeper, 0, 0, RETRY_MS[attempt]);
      }
    }
    const dt = performance.now() - t0;
    perf.file += dt;
    perf.fileCalls++;
    perf.fileBytes += blob.size || 0;
    if (dt > LONG_CALL_MS) noteLong(`fileRead ${((blob.size || 0) / 1024).toFixed(0)}KB`, dt);
    return r;
  };
}
// Picked files on Android (and sometimes iOS) cost ~80 ms per FileReaderSync call regardless of
// size, so the core's many small reads stalled whole frames. Read the ROM in aligned 1 MB blocks
// and keep the most recent ones (LRU) so nearby reads are served from memory.
const ROM_BLOCK = 1 << 20;
let romCacheBlocks = 64; // v44: software/low-memory boot lowers this to 16 (16 MB)
// Large ROMs are also mirrored into the origin private file system (OPFS), whose synchronous
// reads take ~1 ms: a helper worker copies the picked file in the background and the copy is kept
// for the next sessions. Needs concurrent sync handles (Chrome 121+); elsewhere a mirror is only
// used once it is complete, otherwise reads keep going to the picked file.
const MIRROR_DIR = 'gaemboy-rom-mirror';
const MIRROR_MIN_SIZE = 32 << 20;
let romMirror = null;
async function openRomMirror(file, key) {
  if (file.size < MIRROR_MIN_SIZE || !navigator.storage?.getDirectory || !self.FileSystemSyncAccessHandle) return null;
  const concurrent = 'mode' in FileSystemSyncAccessHandle.prototype;
  const total = Math.ceil(file.size / ROM_BLOCK);
  const control = new SharedArrayBuffer(16 + 4 * Math.ceil(total / 32));
  const ctl = new Int32Array(control);
  const bits = ctl.subarray(4);
  ctl[3] = total;
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(MIRROR_DIR, { create: true });
  try {
    const saved = await (await (await dir.getFileHandle(`${key}.map`)).getFile()).arrayBuffer();
    if (saved.byteLength === 8 + bits.byteLength && new Float64Array(saved, 0, 1)[0] === file.size) {
      bits.set(new Int32Array(saved, 8));
    }
  } catch { /* no saved progress */ }
  for (let i = 0; i < total; i++) if ((bits[i >> 5] >>> (i & 31)) & 1) ctl[1]++;
  const complete = ctl[1] === total;
  if (!complete && !concurrent) return null;
  if (!complete && !(await makeRoomForMirror(dir, key, file.size))) {
    logLine('[gaemboy] spazio insufficiente per la copia locale della ROM');
    return null;
  }
  const handle = await (await dir.getFileHandle(`${key}.bin`, { create: true }))
    .createSyncAccessHandle(concurrent ? { mode: 'readwrite-unsafe' } : undefined);
  if (handle.getSize() !== file.size) handle.truncate(file.size);
  const mirror = {
    file, handle, ctl, bits, total, writable: concurrent,
    has: (i) => (Atomics.load(bits, i >> 5) >>> (i & 31)) & 1,
    mark(i) {
      if (!(Atomics.or(bits, i >> 5, 1 << (i & 31)) & (1 << (i & 31)))) Atomics.add(ctl, 1, 1);
    },
  };
  if (complete) {
    ctl[2] = 1;
    logLine('[gaemboy] ROM letta dalla copia locale (nessuna lettura lenta dal file)');
  } else {
    logLine(`[gaemboy] avvio copia locale della ROM (${ctl[1]}/${total} MB già copiati)`);
    const copier = new Worker(new URL(`gaemboy3ds-rommirror.js?v=${ASSET_VERSION}`, self.location));
    copier.onmessage = ({ data }) => { logLine(data.line); copier.terminate(); };
    copier.onerror = (e) => { logLine(`[gaemboy] copia locale della ROM fallita: ${e.message}`); Atomics.store(ctl, 2, 2); };
    copier.postMessage({ file, dir: MIRROR_DIR, key, control, block: ROM_BLOCK });
  }
  return mirror;
}
// Keeps the mirror directory within quota by deleting the least recently used other mirrors.
// Application-level cap for disposable ROM mirrors. Save states are in IDBFS and are never touched.
const ROM_MIRROR_LIMIT = 3 * 1024 * 1024 * 1024;
const ROM_MIRROR_RESERVE = 64 * 1024 * 1024;
async function makeRoomForMirror(dir, key, size) {
  // An oversized ROM can still be played from the user-selected File without caching it.
  if (size > ROM_MIRROR_LIMIT) {
    logLine('[gaemboy] ROM oltre il limite cache: avvio senza copia locale');
    return false;
  }
  const groups = new Map();
  for await (const [name, entry] of dir.entries()) {
    if (entry.kind !== 'file' || !/\.(bin|map)$/.test(name)) continue;
    const k = name.replace(/\.(bin|map)$/, '');
    const f = await entry.getFile();
    if (!groups.has(k)) groups.set(k, { key: k, bytes: 0, used: 0 });
    const g = groups.get(k);
    g.bytes += f.size;
    g.used = Math.max(g.used, f.lastModified);
  }
  const current = groups.get(key)?.bytes || 0;
  let used = [...groups.values()].reduce((sum, g) => sum + g.bytes, 0);
  // Existing incomplete mirror files are preallocated to full size. Do not double-count them.
  const projected = Math.max(size, current) + 4096;
  const { usage = 0, quota = 0 } = await navigator.storage.estimate();
  let free = Math.max(0, quota - usage);
  const neededFree = Math.max(0, projected - current) + ROM_MIRROR_RESERVE;
  const others = [...groups.values()].filter(g => g.key !== key).sort((a, b) => a.used - b.used);
  while ((used - current + projected > ROM_MIRROR_LIMIT || free < neededFree) && others.length) {
    const old = others.shift();
    for (const ext of ['bin', 'map']) {
      await dir.removeEntry(`${old.key}.${ext}`).catch(err => {
        if (err?.name !== 'NotFoundError') throw err;
      });
    }
    used -= old.bytes;
    free += old.bytes;
    logLine(`[gaemboy] cache ROM: rimossa copia meno recente (${(old.bytes / 1048576).toFixed(0)} MB); salvataggi conservati`);
  }
  return used - current + projected <= ROM_MIRROR_LIMIT && free >= neededFree;
}

function cacheWorkerfsReads(WORKERFS) {
  const ops = WORKERFS.stream_ops;
  if (ops.__gbCached) return;
  ops.__gbCached = true;
  const caches = new WeakMap();
  const block = (blob, index) => {
    let cache = caches.get(blob);
    if (!cache) caches.set(blob, (cache = new Map()));
    let data = cache.get(index);
    if (data) {
      cache.delete(index);
      perf.fileHits++;
    } else {
      const start = index * ROM_BLOCK;
      const end = Math.min(blob.size, start + ROM_BLOCK);
      const mirror = romMirror?.file === blob ? romMirror : null;
      if (mirror?.has(index)) {
        data = new Uint8Array(end - start);
        mirror.handle.read(data, { at: start });
        perf.mirrorHits++;
      } else {
        if (mirror) Atomics.store(mirror.ctl, 0, index + 1);
        data = new Uint8Array(WORKERFS.reader.readAsArrayBuffer(blob.slice(start, end)));
        if (mirror?.writable) {
          try {
            mirror.handle.write(data, { at: start });
            mirror.mark(index);
          } catch { /* the background copy will fill it */ }
        }
      }
      if (cache.size >= romCacheBlocks) cache.delete(cache.keys().next().value);
    }
    cache.set(index, data);
    return data;
  };
  ops.read = (stream, buffer, offset, length, position) => {
    const blob = stream.node.contents;
    if (position >= blob.size) return 0;
    const end = Math.min(blob.size, position + length);
    let pos = position;
    while (pos < end) {
      const index = Math.floor(pos / ROM_BLOCK);
      const data = block(blob, index);
      const from = pos - index * ROM_BLOCK;
      const n = Math.min(data.length - from, end - pos);
      buffer.set(data.subarray(from, from + n), offset + (pos - position));
      pos += n;
    }
    return end - position;
  };
}
// The frontend schedules each frame through self.__gb3ds_mc (MessageChannel); wrap its handler
// once it exists to time whole ticks (emulation + GL submission + throttle wait).
// UX15: cap the requested emulation rate without rebuilding Azahar. This does not
// guarantee that heavy games can reach 8x; it only prevents exceeding the target.
let gb15SpeedTarget = 1;
let gb15LastFrameStart = 0;
// UX23: pause the actual emulation tick, not just user inputs or rendering.
let gb23MenuPaused = false;
let gb23TickEpoch = 0;
let gb23ScheduledTimer = null;
function gb23SetMenuPause(value) {
  const next = !!value;
  if (gb23MenuPaused === next) return;
  gb23MenuPaused = next;
  ++gb23TickEpoch;
  if (gb23ScheduledTimer !== null) {
    clearTimeout(gb23ScheduledTimer);
    gb23ScheduledTimer = null;
  }
  if (!next) {
    gb15LastFrameStart = 0; // skip any catch-up delay after a long pause
    // The last scheduled frame was deliberately dropped during pause.
    // Schedule exactly one new frame to restart the core-owned tick chain.
    self.__gb3ds_mc?.port2?.postMessage(0);
  }
}
function gb15SetSpeed(value) {
  const n=Number(value);
  gb15SpeedTarget=Number.isFinite(n) ? Math.min(8,Math.max(.5,Math.round(n*2)/2)) : 1;
  gb15LastFrameStart=0;
}
function instrumentTicks() {
  const mc = self.__gb3ds_mc;
  if (!mc || mc.__gbWrapped) return;
  const handler = mc.port1.onmessage;
  if (!handler) return;
  mc.__gbWrapped = true;
  mc.port1.onmessage = (e) => {
    // Preserve the queued message while paused by dropping its emulation tick.
    if (gb23MenuPaused) return;
    const epoch = gb23TickEpoch;
    // One queued tick at a time: the frontend schedules the NEXT tick itself.
    // For <=1x C++ retains its normal 60fps limiter; for >1x it is disabled.
    const now=performance.now();
    const interval=1000/(59.83*gb15SpeedTarget);
    const wait=gb15LastFrameStart ? Math.max(0,gb15LastFrameStart+interval-now) : 0;
    const tick=() => {
      if (gb23MenuPaused || epoch !== gb23TickEpoch) return;
      const t0 = performance.now();
      handler.call(mc.port1,e);
      const dt = performance.now() - t0;
      gb15LastFrameStart=t0;
      perf.ticks++; presentDiag.ticksTotal++;
      perf.tickMs += dt;
      if (dt > perf.tickMax) perf.tickMax = dt;
      if (performance.now() - lastPerfFlush >= 1000) flushPerf();
    };
    // Unthrottled event-loop scheduling avoids an extra timer on the hot path.
    // At normal speed let Azahar handle timing: no second JS timer on the audio-critical path.
    if (gb15SpeedTarget === 1) { tick(); return; }
    if (wait > 1) gb23ScheduledTimer = setTimeout(() => {
      gb23ScheduledTimer = null;
      tick();
    }, Math.ceil(wait));
    else tick();
  };
}
instrumentGL();
instrumentFileReads();
let lastPerfFlush = performance.now();
function flushPerf() {
  lastPerfFlush = performance.now();
  const gl = {};
  for (const [k, v] of Object.entries(perf.gl)) gl[k] = Math.round(v * 10) / 10;
  post('perf', {
    ticks: perf.ticks,
    tickMs: Math.round(perf.tickMs),
    tickMax: Math.round(perf.tickMax),
    gl,
    compiles: perf.glCount,
    fileMs: Math.round(perf.file),
    fileKB: Math.round(perf.fileBytes / 1024),
    fileCalls: perf.fileCalls,
    fileHits: perf.fileHits,
    mirrorHits: perf.mirrorHits,
    romCopy: romMirror ? Math.floor((100 * Atomics.load(romMirror.ctl, 1)) / romMirror.total) : null,
    long: perf.long,
  });
  resetPerf();
}
// Safari can starve worker timers while the frame loop saturates the MessageChannel, so the
// tick wrapper also flushes; the interval covers idle periods and installs the tick wrapper.
let lastPresentHeartbeat = performance.now();
setInterval(() => {
  instrumentTicks();
  if (performance.now() - lastPerfFlush >= 1000) flushPerf();
  if (performance.now() - lastPresentHeartbeat >= 5000) {
    lastPresentHeartbeat = performance.now();
    try { presentHeartbeat(); } catch { /* diagnostics only */ }
  }
}, 1000);

function syncSaves(reason) {
  const run = async () => {
    try {
      if (!mod || storageError) throw new Error(storageError || 'Emulatore non disponibile.');
      await new Promise((resolve, reject) => {
        mod.FS.syncfs(false, (err) => err ? reject(err) : resolve());
      });
      post('saved', { ok: true, reason });
    } catch (err) {
      post('saved', { ok: false, reason, error: String(err) });
      throw err;
    }
  };
  syncQueue = syncQueue.then(run, run);
  return syncQueue;
}

function ensurePath(FS, dir) {
  let cur = '';
  for (const part of dir.split('/').filter(Boolean)) {
    cur += `/${part}`;
    if (!FS.analyzePath(cur).exists) FS.mkdir(cur);
    if (!FS.isDir(FS.stat(cur).mode)) throw new Error(`Non è una cartella: ${cur}`);
  }
}

async function fingerprint(file) {
  const sampleSize = Math.min(file.size, 128 * 1024);
  const positions = file.size <= sampleSize
    ? [0]
    : Array.from({ length: 9 }, (_, i) => Math.floor((file.size - sampleSize) * i / 8));
  const samples = await Promise.all(positions.map((start) => file.slice(start, start + sampleSize).arrayBuffer()));
  const bytes = new Uint8Array(8 + samples.reduce((size, sample) => size + sample.byteLength, 0));
  new DataView(bytes.buffer).setBigUint64(0, BigInt(file.size), true);
  let offset = 8;
  for (const sample of samples) {
    bytes.set(new Uint8Array(sample), offset);
    offset += sample.byteLength;
  }
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function callWithStrings(strings, callback) {
  const pointers = [];
  try {
    for (const text of strings) {
      const bytes = new TextEncoder().encode(text);
      const pointer = mod._malloc(bytes.length + 1);
      if (!pointer) throw new Error('Memoria insufficiente.');
      pointers.push(pointer);
      const heap = new Uint8Array(mod.wasmMemory.buffer);
      heap.set(bytes, pointer);
      heap[pointer + bytes.length] = 0;
    }
    return callback(...pointers);
  } finally {
    for (const pointer of pointers) mod._free(pointer);
  }
}

const stateDir = () => `${SAVES}/web-states/${gameKey}`;
const cheatPath = () => `${SAVES}/web-cheats/${gameKey}.json`;
function slotPath(slot) {
  if (!Number.isInteger(slot) || slot < 1 || slot > SLOT_COUNT) throw new Error('Invalid slot.');
  return `${stateDir()}/slot-${slot}.gb3dsstate`;
}

const previewPath = (slot) => `${stateDir()}/slot-${slot}.preview.webp`;
function listSlots() {
  return Array.from({ length: SLOT_COUNT }, (_, index) => {
    const slot = index + 1;
    const path = slotPath(slot);
    if (!mod.FS.analyzePath(path).exists) return { slot, exists: false };
    const stat = mod.FS.stat(path);
    return { slot, exists: true, size: stat.size, modified: stat.mtime.getTime(), hasPreview: mod.FS.analyzePath(previewPath(slot)).exists };
  });
}

function listCheats() {
  const count = mod._gb3ds_cheat_count();
  if (count < 0) throw new Error('Gioco non in esecuzione.');
  return Array.from({ length: count }, (_, index) => ({
    name: mod.UTF8ToString(mod._gb3ds_cheat_name(index)),
    code: mod.UTF8ToString(mod._gb3ds_cheat_code(index)),
    enabled: !!mod._gb3ds_cheat_enabled(index),
  }));
}

function addCheat(cheat, validateOnly = false) {
  if (!cheat || typeof cheat.name !== 'string' || typeof cheat.code !== 'string' ||
      typeof cheat.enabled !== 'boolean' || cheat.name.length > 128 ||
      cheat.code.length > 65536 || !cheat.name.trim()) {
    throw new Error('Nome o codice cheat non valido.');
  }
  const ok = callWithStrings([cheat.name, cheat.code], (name, code) =>
    mod._gb3ds_cheat_add(name, code, validateOnly ? -1 : Number(cheat.enabled)));
  if (!ok) throw new Error(`Codice Gateway non valido: ${cheat.name}.`);
}

function restoreCheats() {
  const path = cheatPath();
  if (!mod.FS.analyzePath(path).exists) return;
  const data = JSON.parse(mod.FS.readFile(path, { encoding: 'utf8' }));
  if (data.version !== 1 || data.gameKey !== gameKey || !Array.isArray(data.cheats) ||
      data.cheats.length > 256) throw new Error('Il file dei cheat non è valido.');
  for (const cheat of data.cheats) addCheat(cheat, true);
  mod._gb3ds_cheat_clear();
  for (const cheat of data.cheats) addCheat(cheat);
}

async function persistCheats() {
  const path = cheatPath();
  try {
    ensurePath(mod.FS, path.slice(0, path.lastIndexOf('/')));
    const temporary = `${path}.tmp`;
    mod.FS.writeFile(temporary, JSON.stringify({ version: 1, gameKey, cheats: listCheats() }, null, 2));
    mod.FS.rename(temporary, path);
    await syncSaves('cheat');
  } catch (err) {
    throw new Error(`Cheat applicati, ma non salvati nel browser: ${err}`);
  }
}

function collectBackupEntries() {
  const entries = [];
  let bytes = 0;
  const excluded = new Set([
    'web-shader-cache-v1.bin', 'web-shader-cache-v1.bin.tmp',
    'Azahar/shaders', 'Azahar/cache', 'Azahar/log',
  ]);
  function visit(relative) {
    if (excluded.has(relative)) return;
    const absolute = relative ? `${SAVES}/${relative}` : SAVES;
    const stat = mod.FS.lstat(absolute);
    if (mod.FS.isLink(stat.mode)) throw new Error(`Link simbolico non esportabile: ${relative}`);
    if (mod.FS.isDir(stat.mode)) {
      for (const name of mod.FS.readdir(absolute)) {
        if (name !== '.' && name !== '..') visit(relative ? `${relative}/${name}` : name);
      }
    } else if (mod.FS.isFile(stat.mode)) {
      if (relative.endsWith('.tmp')) return;
      bytes += stat.size;
      if (bytes > MAX_BACKUP_BYTES) throw new Error('Backup oltre il limite di 512 MB.');
      if (entries.length >= 65535) throw new Error('Troppi file nel backup.');
      entries.push({ name: relative, data: mod.FS.readFile(absolute), modified: stat.mtime });
    } else {
      throw new Error(`Tipo di file non esportabile: ${relative}`);
    }
  }
  visit('');
  return entries;
}

async function command(action, data) {
  if (!mod) throw new Error('Emulator is not ready yet.');
  if (storageError) throw new Error(`Salvataggi non disponibili: ${storageError}`);
  switch (action) {
    case 'sync-saves':
      await syncSaves('cambio gioco');
      return {};
    case 'slots':
      return { slots: listSlots() };
    case 'save-state': {
      const path = slotPath(data.slot);
      ensurePath(mod.FS, stateDir());
      const temporary = `${path}.tmp`;
      const ok = callWithStrings([temporary], (name) => mod._gb3ds_save_state_file(name));
      if (!ok) {
        if (mod.FS.analyzePath(temporary).exists) mod.FS.unlink(temporary);
        throw new Error('The core could not create the save state. Check the log.');
      }
      mod.FS.rename(temporary, path);
      // Screenshots are optional; state persistence always takes priority.
      const imagePath = previewPath(data.slot);
      if (mod.FS.analyzePath(imagePath).exists) mod.FS.unlink(imagePath);
      if (data.preview && data.preview.byteLength > 0 && data.preview.byteLength <= 2 * 1024 * 1024) {
        try {
          const bytes = data.preview instanceof Uint8Array ? data.preview : new Uint8Array(data.preview);
          mod.FS.writeFile(imagePath, bytes);
        } catch (err) { logLine(`[gaemboy] anteprima non salvata: ${err.message || err}`); }
      }
      try {
        await syncSaves('save state');
      } catch (err) {
        throw new Error(`State created, but not saved in the browser: ${err}`);
      }
      return { slots: listSlots() };
    }
    case 'capture-preview': {
      // GPU path: OffscreenCanvas is owned by this worker. May fail in certain
      // browsers/WebGL contexts, so the page also has a CPU fallback.
      try {
        const surface = mod.canvas;
        if (!surface || typeof surface.convertToBlob !== 'function') return { preview: null };
        const blob = await surface.convertToBlob({ type: 'image/webp', quality: 0.78 });
        return { preview: blob && blob.size < 2 * 1024 * 1024 ? blob : null };
      } catch (err) {
        logLine(`[gaemboy] snapshot GPU non disponibile: ${err.message || err}`);
        return { preview: null };
      }
    }
    case 'slot-preview': {
      const path = previewPath(data.slot);
      if (!mod.FS.analyzePath(path).exists) return { preview: null };
      return { preview: mod.FS.readFile(path) };
    }
    case 'export-state': {
      // Web3DS: hand the raw core state bytes to the page (localStorage bridge).
      const path = slotPath(data.slot);
      if (!mod.FS.analyzePath(path).exists) throw new Error('That slot is empty.');
      return { state: mod.FS.readFile(path) };
    }
    case 'import-state': {
      // Web3DS: write state bytes from the page into a core slot, then sync.
      const path = slotPath(data.slot);
      ensurePath(mod.FS, stateDir());
      if (!data.state) throw new Error('Empty save state.');
      const bytes = data.state instanceof Uint8Array ? data.state : new Uint8Array(data.state);
      if (!bytes.byteLength) throw new Error('Empty save state.');
      const temporary = `${path}.tmp`;
      mod.FS.writeFile(temporary, bytes);
      mod.FS.rename(temporary, path);
      await syncSaves('import state');
      return { slots: listSlots() };
    }
    case 'load-state': {
      const path = slotPath(data.slot);
      if (!mod.FS.analyzePath(path).exists) throw new Error('That slot is empty.');
      const ok = callWithStrings([path], (name) => mod._gb3ds_load_state_file(name));
      if (!ok) throw new Error('Save state is incompatible or damaged. Check the log.');
      return { slots: listSlots() };
    }
    case 'delete-state': {
      const path = slotPath(data.slot);
      if (!mod.FS.analyzePath(path).exists) throw new Error('That slot is empty.');
      mod.FS.unlink(path);
      const imagePath = previewPath(data.slot);
      if (mod.FS.analyzePath(imagePath).exists) mod.FS.unlink(imagePath);
      try {
        await syncSaves('eliminazione stato');
      } catch (err) {
        throw new Error(`State deleted for this session, but not in the browser: ${err}`);
      }
      return { slots: listSlots() };
    }
    case 'cheats':
      return { cheats: listCheats() };
    case 'validate-cheat':
      // Dry-run native Gateway parser. Does not modify or persist the cheat list.
      addCheat({ name: String(data.name || '').trim(), code: String(data.code || ''), enabled: false }, true);
      return { valid: true };
    case 'add-cheat':
      if (mod._gb3ds_cheat_count() >= 256) throw new Error('Limite di 256 cheat raggiunto.');
      addCheat({ name: data.name.trim(), code: data.code, enabled: !!data.enabled });
      await persistCheats();
      return { cheats: listCheats() };
    case 'toggle-cheat':
      if (!mod._gb3ds_cheat_set_enabled(data.index, Number(!!data.enabled))) {
        throw new Error('Cheat non trovato.');
      }
      await persistCheats();
      return { cheats: listCheats() };
    case 'delete-cheat':
      if (!mod._gb3ds_cheat_remove(data.index)) throw new Error('Cheat non trovato.');
      await persistCheats();
      return { cheats: listCheats() };
    case 'clear-shader-cache': {
      // Web3DS: drop the on-disk shader caches (a poisoned entry can make
      // every later link fail). In-game saves and states are NOT touched.
      const cleared = [];
      const removeTree = (path) => {
        if (!mod.FS.analyzePath(path).exists) return;
        const stat = mod.FS.stat(path);
        if (mod.FS.isDir(stat.mode)) {
          for (const name of mod.FS.readdir(path))
            if (name !== '.' && name !== '..') removeTree(`${path}/${name}`);
          mod.FS.rmdir(path);
        } else {
          mod.FS.unlink(path);
        }
        cleared.push(path);
      };
      removeTree(`${SAVES}/web-shader-cache-v1.bin`);
      removeTree(`${SAVES}/web-shader-cache-v1.tmp`);
      removeTree(`${SAVES}/Azahar/shaders`);
      await syncSaves('clear shader cache');
      return { cleared };
    }
    case 'export-saves': {
      await syncSaves('backup');
      const entries = collectBackupEntries();
      return { archive: createSaveArchive(entries), files: entries.length };
    }
    case 'import-saves': {
      const entries = parseSaveArchive(data.archive);
      let total = 0;
      for (const e of entries) { total += e.data.length; if (total > MAX_BACKUP_BYTES) throw new Error('Save archive over the 512 MB limit.'); }
      for (const e of entries) {
        const abs = `${SAVES}/${e.name}`;
        ensurePath(mod.FS, abs.slice(0, abs.lastIndexOf('/')));
        mod.FS.writeFile(abs, e.data);
      }
      await syncSaves('import');
      return { files: entries.length };
    }
    default:
      throw new Error(`Operazione sconosciuta: ${action}`);
  }
}


// iOS Safari sometimes cannot reserve the 1 GB shared WebAssembly memory right away (memory
// pressure from other tabs or a just-closed session); the allocation fails before any module
// side effect, so wait and retry before reporting a clear error.
const MEMORY_RETRY_MS = [300, 700, 1500, 3000];
// GitHub Pages build: the core wasm ships base64-encoded as text because
// this repo is pushed as text only, split into gaemboy3ds.wasm.b64.0-.3
// chunks (a single 14.5 MB file exceeds the push size limit). Fetch and
// concat the chunks in order; fall back to a single .b64, then plain .wasm.
function decodeBase64(text) {
  const bin = atob(text.replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
function checkWasmMagic(bytes, source) {
  if (!(bytes[0] === 0x00 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d)) {
    const got = [...bytes.slice(0, 4)].map((b) => b.toString(16).padStart(2, '0')).join(' ');
    throw new Error(`core wasm from ${source} has bad magic (${got || 'empty'})`);
  }
  logLine(`[web3ds] core wasm loaded from ${source} (${bytes.length} bytes, magic ok)`);
  return bytes;
}
async function loadWasmBinary() {
  try {
    const parts = await Promise.all([0, 1, 2, 3].map(async (i) => {
      const res = await fetch(`./gaemboy3ds.wasm.b64.${i}?v=${ASSET_VERSION}`);
      if (!res.ok) throw new Error('chunk ' + i + ' HTTP ' + res.status);
      return res.text();
    }));
    return checkWasmMagic(decodeBase64(parts.join('')), 'b64 chunks .0-.3');
  } catch (err) { logLine(`[web3ds] b64 chunk wasm failed: ${err.message || err}`); }
  try {
    const res = await fetch(`./gaemboy3ds.wasm.b64?v=${ASSET_VERSION}`);
    if (res.ok) return checkWasmMagic(decodeBase64(await res.text()), 'single .b64');
  } catch (err) { logLine(`[web3ds] single .b64 wasm failed: ${err.message || err}`); }
  const res = await fetch(`./gaemboy3ds.wasm?v=${ASSET_VERSION}`);
  if (!res.ok) throw new Error('Could not load core wasm (HTTP ' + res.status + ')');
  return checkWasmMagic(new Uint8Array(await res.arrayBuffer()), 'plain .wasm fetch');
}

async function createWithMemoryRetry(options) {
  for (let attempt = 0; ; attempt++) {
    try {
      const m = await createGaemboy3DS(options);
      if (attempt) logLine(`[web3ds] core memory allocated on attempt ${attempt + 1}` +
        (options.INITIAL_MEMORY ? ` (INITIAL_MEMORY=${Math.round(options.INITIAL_MEMORY / 1048576)} MB)` : ''));
      return m;
    } catch (err) {
      const isMemory = err instanceof RangeError || /\bMemory\b|out of memory/i.test(String(err?.stack || err));
      if (!isMemory) throw err;
      if (attempt >= MEMORY_RETRY_MS.length) {
        throw new Error('The browser would not allocate the core memory. Close other tabs, ' +
          'reload this tab to free the old core, then load the game again.');
      }
      // v44: shrink the initial reservation on each retry (memory is
      // growable to 4 GB, so a smaller start still works, it just grows
      // on demand) instead of re-asking for the same 1 GB and dying.
      const cur = options.INITIAL_MEMORY || 1073741824;
      options.INITIAL_MEMORY = Math.max(384 * 1048576, Math.floor(cur / 2));
      logLine(`[web3ds] memory allocation failed; retrying in ${MEMORY_RETRY_MS[attempt]} ms ` +
        `with INITIAL_MEMORY=${Math.round(options.INITIAL_MEMORY / 1048576)} MB`);
      flushLogs();
      await new Promise((r) => setTimeout(r, MEMORY_RETRY_MS[attempt]));
    }
  }
}


self.onmessage = async ({ data }) => {
  if (data.type === 'shutdown') {
    // Page is restarting/changing game: explicitly lose GL contexts so
    // Chrome frees them now instead of whenever the terminated worker is
    // collected (diag7 context-exhaustion prevention).
    const lost = releaseGLContexts();
    logLine(`[web3ds] shutdown: released ${lost} WebGL context(s)`);
    logLine(glStatsLine());
    flushLogs();
    post('shutdown-done', { version: ASSET_VERSION, released: lost, stats: { ...glStats } });
    return;
  }
  if (data.type === 'menu-pause') { gb23SetMenuPause(data.paused); instrumentTicks(); return; }
  if (data.type === 'set-speed') { gb15SetSpeed(data.value); instrumentTicks(); return; }
  if (data.type === 'sync') {
    syncSaves('richiesta').catch((err) => logLine(`[gaemboy] sincronizzazione fallita: ${err}`));
    return;
  }
  if (data.type === 'microphone-buffer') {
    self.__gb3dsMic = data.buffer ? {
      control: new Int32Array(data.buffer, 0, 3),
      samples: new Int16Array(data.buffer, 12),
    } : null;
    if (self.__gb3dsMic && mod) {
      Atomics.store(self.__gb3dsMic.control, 2, mod._gb3ds_microphone_active());
    }
    return;
  }
  if (data.type === 'command') {
    const run = async () => {
      try {
        const result = await command(data.action, data);
        post('response', { id: data.id, ok: true, result });
      } catch (err) {
        post('response', { id: data.id, ok: false, error: String(err.message || err) });
      }
    };
    commandQueue = commandQueue.then(run, run);
    return;
  }
  if (data.type !== 'boot' || mod) return;
  markStage('worker-boot-received');
  if (Array.isArray(data.glslFixes)) shaderDiag.fixes = data.glslFixes;
  shaderDiag.dump = !!data.shaderDump;
  presentDiag.mode = typeof data.present === 'string' ? data.present : '';
  presentDiag.opaque = data.opaque !== false;
  if (presentDiag.mode) logLine(`[web3ds-present] mode=${presentDiag.mode}`);
  logLine(`[web3ds-shader] diagnostics on; glsl fixes: ${shaderDiag.fixes.join(', ') || 'none'}` +
    (shaderDiag.dump ? '; shader dump ON' : ''));
  const file = data.file;
  const romName = file.name.replace(/[^\w.\- ]/g, '_');
  const lowMemory = !!data.lowMemory;
  const initialMemoryMB = (data.initialMemoryMB >= 256 && data.initialMemoryMB <= 1024)
    ? data.initialMemoryMB : lowMemory ? 512 : 1024;
  if (initialMemoryMB <= 512) romCacheBlocks = 16;
  logLine(`[web3ds] boot received: ${romName} lowMemory=${lowMemory} INITIAL_MEMORY=${initialMemoryMB} MB rung=${data.rung ?? 0} romCacheBlocks=${romCacheBlocks}`);
  try {
    markStage('importing-core');
    await loadCoreModules();
    markStage('core-imported');
    markStage('fingerprint');
    gameKey = await fingerprint(file);
    markStage('fingerprint-done');
    try {
      romMirror = data.managedCache ? null : await openRomMirror(file, gameKey);
    } catch (err) {
      logLine(`[gaemboy] copia locale della ROM non disponibile: ${err?.name || ''} ${err?.message || err}`);
    }
    // v44: software renderer starts with a 512 MB reservation instead of
    // 1 GB (growable on demand). Halves the boot-time commit that was
    // OOM-trapping Mario Party in SW mode, especially right after a
    // renderer switch when the old worker's memory may not be freed yet.
    logLine(`[web3ds] creating core (INITIAL_MEMORY=${initialMemoryMB} MB, growable)…`);
    markStage('creating-core');
    mod = await createWithMemoryRetry({
      INITIAL_MEMORY: initialMemoryMB * 1048576,
      wasmBinary: await loadWasmBinary(),
      canvas: data.canvas || undefined,
      locateFile: (path, prefix) =>
        path.endsWith('.wasm') ? `${prefix}${path}?v=${ASSET_VERSION}` : `${prefix}${path}`,
      arguments: [`/rom/${romName}`, ...(data.extraArgs || [])],
      print: logLine,
      printErr: logLine,
      preRun: [(m) => {
        const { FS } = m;
        FS.mkdir('/rom');
        FS.mount(FS.filesystems.WORKERFS, { blobs: [{ name: romName, data: file }] }, '/rom');
        cacheWorkerfsReads(FS.filesystems.WORKERFS);
        ensurePath(FS, SAVES);
        FS.mount(FS.filesystems.IDBFS, {}, SAVES);
        m.addRunDependency('gb3ds-idbfs');
        FS.syncfs(true, (err) => {
          if (err) {
            storageError = String(err);
            logLine(`[gaemboy] IDBFS non disponibile: ${err}`);
          }
          if (data.dspPlaceholder !== false) {
            try {
              FS.stat(DSP_PLACEHOLDER);
            } catch {
              ensurePath(FS, DSP_PLACEHOLDER.slice(0, DSP_PLACEHOLDER.lastIndexOf('/')));
              FS.writeFile(DSP_PLACEHOLDER, new Uint8Array(0x400));
            }
          }
          m.removeRunDependency('gb3ds-idbfs');
        });
      }],
    });
    markStage('core-created');
    flushLogs();
    post('ready', {
      version: ASSET_VERSION,
      memory: mod.wasmMemory,
      state: mod._gb3ds_state(),
      stateSize: mod._gb3ds_state_size(),
      cameraBuffer: mod._gb3ds_camera_buffer(),
      storageError,
      romName,
      romSize: file.size,
    });
    if (!storageError && Atomics.load(new Int32Array(mod.wasmMemory.buffer), mod._gb3ds_state() >> 2) === 2) {
      try {
        restoreCheats();
      } catch (err) {
        post('warning', { message: `Impossibile ripristinare i cheat: ${err.message || err}` });
      }
    }
    // Surface load failure (core status 3) with the actual recent log lines:
    // diag5 showed Jaspy a bare "could not load" with no visible reason.
    let loadFailReported = false;
    const statusPoll = setInterval(() => {
      try {
        const st = Atomics.load(new Int32Array(mod.wasmMemory.buffer), mod._gb3ds_state() >> 2);
        if (st === 3 && !loadFailReported) {
          loadFailReported = true;
          logLine('[web3ds] core reported load failure (status 3)');
          flushLogs();
          post('load-failed', { version: ASSET_VERSION, gpuContextFailed, gpuContextLost, stats: { ...glStats }, message: gpuContextFailed ? GPU_CONTEXT_MSG : '', lastLogs: recentLogs.slice(-25) });
        }
        if (st === 2) clearInterval(statusPoll);
      } catch { clearInterval(statusPoll); }
    }, 400);
    setInterval(() => {
      syncSaves('periodico').catch((err) => logLine(`[gaemboy] sincronizzazione fallita: ${err}`));
    }, SYNC_MS);
  } catch (err) {
    flushLogs();
    post('error', { version: ASSET_VERSION, lastLogs: recentLogs.slice(-25), message: err?.message ? `${err.name}: ${err.message}\n${err.stack || ''}`.trim() : String(err) });
  }
};
