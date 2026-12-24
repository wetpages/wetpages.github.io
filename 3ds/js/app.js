// Web3DS Phase 2 app: our frontend (CCI inspection + localStorage save-state
// slots) driving the Azahar WebAssembly core in core/web3ds-worker.js.
// The core renders BOTH screens stacked in one 400x480 canvas
// (top 400x240, bottom 320x240 touch) and takes input through a shared-memory
// struct; offsets below must match the core (same as upstream page).
import { parseCartridgeFile, fmtBytes } from './cci.js?v=47';
import { HybridStateStore } from './state-store.js?v=47';
import { parseGlslFixes } from './glsl-fix.js?v=47';

const OFF = {
  status: 0, frameSeq: 4, fbWidth: 8, fbHeight: 12, fbPtr: 16, throttle: 20, buttons: 24,
  pointerX: 28, pointerY: 32, pointerDown: 36, analogLX: 40, analogLY: 44, framesTotal: 48,
  audioFrames: 52, lastFrameMs: 56, avgFrameMs: 60, emuFps: 64, loadMs: 68, messageSeq: 72,
  message: 76, analogRX: 332, analogRY: 336, audioRingPtr: 340, audioRingFrames: 344,
  audioWrite: 348, audioRead: 352, audioDropped: 356,
};
const STATE_SIZE = 360;
const STATUS = ['starting', 'loading…', 'running', 'error'];
const EXPECTED_VERSION = '47'; // must match worker ASSET_VERSION + ?v= tags
let lastCoreMsg = '';
let loadFailShown = false;
// Diag7: core log (Italian upstream) when WebGL2 context creation fails —
// context exhaustion after many restarts in one Chrome session, or a
// wedged GPU process. Show the fix, not a generic load error.
const GPU_CONTEXT_MSG = 'GPU context exhausted — Chrome could not create a WebGL2 context ' +
  '(too many live contexts after repeated restarts, or the GPU process is wedged). ' +
  'Close this tab and reopen it, or fully restart Chrome, then load the game again. ' +
  'Saves and states are untouched.';
const isGpuContextFailure = (s) =>
  /Impossibile creare il contesto WebGL2|GPU context exhausted|could not create a WebGL2 context/i.test(String(s || ''));
let gpuFailShown = false;
let gpuLostShown = false;
const GPU_LOST_MSG = 'GPU context lost — the graphics driver/GPU process crashed ' +
  '(this also makes every shader compile fail with an empty log, including trivial ones). ' +
  'Press Restart game for a fresh worker; if it keeps happening, fully restart Chrome. ' +
  'Saves and states are untouched.';
function showGpuContextLost(data = {}) {
  // Diag9: only called on a CONFIRMED loss from the worker (real
  // webglcontextlost event or isContextLost()===true) — never inferred
  // from shader failures. Show the confirmed lostEvents count.
  if (gpuLostShown) return;
  gpuLostShown = true;
  shaderErrorShown = true; // one clear bar, no shader-warning spam
  $('coreBadge').textContent = 'Core: GPU context lost';
  const msg = data.message || (GPU_LOST_MSG +
    (data.lostEvents != null ? ` (confirmed lostEvents=${data.lostEvents})` : ''));
  status(msg, 'warn');
  showCrashBar(msg);
  renderLog();
}
function showGpuContextFailed() {
  if (gpuFailShown) return;
  gpuFailShown = true;
  loadFailShown = true;
  $('coreBadge').textContent = 'Core: GPU context exhausted';
  status(GPU_CONTEXT_MSG, 'warn');
  showCrashBar(GPU_CONTEXT_MSG +
    ' (Restarting in this tab may keep failing until Chrome frees the old contexts; ' +
    'the software renderer button still works, just slow.)');
  renderLog();
}
function checkVersion(v) {
  if (!v || v === EXPECTED_VERSION) return;
  log('[web3ds] version mismatch: page v' + EXPECTED_VERSION + ' vs worker v' + v + ' (stale browser cache)');
  if (!sessionStorage.getItem('web3ds:vreload')) {
    sessionStorage.setItem('web3ds:vreload', '1');
    status('Old cached files detected — reloading once to get matching versions…', 'warn');
    const u = new URL(location.href); u.searchParams.set('cb', Date.now());
    setTimeout(() => location.replace(u), 600);
  } else status('Version mismatch page v' + EXPECTED_VERSION + ' / worker v' + v + ' — hard-refresh with Ctrl+Shift+R.', 'warn');
}
const AUDIO_HZ = 32728;
// libretro joypad ids: B0 Y1 Select2 Start3 Up4 Down5 Left6 Right7 A8 X9 L10 R11 ZL12 ZR13
// Keybinds: every keyboard input is remappable in the Controls panel.
// `bit` = libretro joypad id, `axis`/`dir` = analog stick direction,
// `action` = frontend hotkey. Defaults are the original layout.
const BINDINGS = [
  { id: 'cpUp',    label: 'Circle Pad ↑', group: 'Circle Pad', axis: 'analogLY', dir: -1, def: 'KeyW' },
  { id: 'cpLeft',  label: 'Circle Pad ←', group: 'Circle Pad', axis: 'analogLX', dir: -1, def: 'KeyA' },
  { id: 'cpDown',  label: 'Circle Pad ↓', group: 'Circle Pad', axis: 'analogLY', dir: 1,  def: 'KeyS' },
  { id: 'cpRight', label: 'Circle Pad →', group: 'Circle Pad', axis: 'analogLX', dir: 1,  def: 'KeyD' },
  { id: 'csUp',    label: 'C-Stick ↑',    group: 'C-Stick',    axis: 'analogRY', dir: -1, def: 'KeyT' },
  { id: 'csLeft',  label: 'C-Stick ←',    group: 'C-Stick',    axis: 'analogRX', dir: -1, def: 'KeyF' },
  { id: 'csDown',  label: 'C-Stick ↓',    group: 'C-Stick',    axis: 'analogRY', dir: 1,  def: 'KeyG' },
  { id: 'csRight', label: 'C-Stick →',    group: 'C-Stick',    axis: 'analogRX', dir: 1,  def: 'KeyH' },
  { id: 'dpUp',    label: 'D-Pad ↑',      group: 'D-Pad',      bit: 4,  def: 'ArrowUp' },
  { id: 'dpDown',  label: 'D-Pad ↓',      group: 'D-Pad',      bit: 5,  def: 'ArrowDown' },
  { id: 'dpLeft',  label: 'D-Pad ←',      group: 'D-Pad',      bit: 6,  def: 'ArrowLeft' },
  { id: 'dpRight', label: 'D-Pad →',      group: 'D-Pad',      bit: 7,  def: 'ArrowRight' },
  { id: 'btnA',    label: 'A',            group: 'Buttons',    bit: 8,  def: 'KeyK' },
  { id: 'btnB',    label: 'B',            group: 'Buttons',    bit: 0,  def: 'KeyJ' },
  { id: 'btnX',    label: 'X',            group: 'Buttons',    bit: 9,  def: 'KeyI' },
  { id: 'btnY',    label: 'Y',            group: 'Buttons',    bit: 1,  def: 'KeyU' },
  { id: 'btnL',    label: 'L',            group: 'Buttons',    bit: 10, def: 'KeyQ' },
  { id: 'btnR',    label: 'R',            group: 'Buttons',    bit: 11, def: 'KeyE' },
  { id: 'btnZL',   label: 'ZL',           group: 'Buttons',    bit: 12, def: 'Digit1' },
  { id: 'btnZR',   label: 'ZR',           group: 'Buttons',    bit: 13, def: 'Digit2' },
  { id: 'start',   label: 'Start',        group: 'System',     bit: 3,  def: 'Enter' },
  { id: 'select',  label: 'Select',       group: 'System',     bit: 2,  def: 'ShiftLeft' },
  { id: 'saveState', label: 'Save state', group: 'Hotkeys',    action: 'save', def: 'F2' },
  { id: 'loadState', label: 'Load state', group: 'Hotkeys',    action: 'load', def: 'F4' },
];
const KEYBINDS_KEY = 'web3ds:v1:keybinds';
let keybinds = {};       // binding id -> e.code
let codeToBinding = {};  // e.code -> binding
let capturingBind = null; // binding id waiting for a key press
function rebuildCodeMap() {
  codeToBinding = {};
  for (const b of BINDINGS) if (keybinds[b.id]) codeToBinding[keybinds[b.id]] = b;
}
function loadKeybinds() {
  keybinds = Object.fromEntries(BINDINGS.map((b) => [b.id, b.def]));
  try {
    const saved = JSON.parse(localStorage.getItem(KEYBINDS_KEY) || '{}');
    for (const b of BINDINGS)
      if (typeof saved[b.id] === 'string' && saved[b.id]) keybinds[b.id] = saved[b.id];
  } catch { /* corrupt storage: keep defaults */ }
  rebuildCodeMap();
}
function saveKeybinds() {
  try { localStorage.setItem(KEYBINDS_KEY, JSON.stringify(keybinds)); } catch { /* storage full/blocked */ }
  rebuildCodeMap();
}
function prettyCode(code) {
  if (!code) return '—';
  return code.replace(/^Key/, '').replace(/^Digit/, '').replace(/^Numpad/, 'Num ')
    .replace('ArrowUp', '↑').replace('ArrowDown', '↓').replace('ArrowLeft', '←').replace('ArrowRight', '→')
    .replace('ShiftLeft', 'L Shift').replace('ShiftRight', 'R Shift')
    .replace('ControlLeft', 'L Ctrl').replace('ControlRight', 'R Ctrl')
    .replace('AltLeft', 'L Alt').replace('AltRight', 'R Alt')
    .replace('Space', 'Space').replace('Escape', 'Esc');
}
// Shift/Enter: either side counts when bound to one of the pair (original behaviour).
function bindingForCode(code) {
  if (codeToBinding[code]) return codeToBinding[code];
  const alias = { ShiftRight: 'ShiftLeft', ShiftLeft: 'ShiftRight', NumpadEnter: 'Enter', Enter: 'NumpadEnter' }[code];
  return alias ? codeToBinding[alias] : undefined;
}
function setKeybind(id, code) {
  // Conflict: swap keys with whoever currently owns this code.
  const other = BINDINGS.find((b) => b.id !== id && keybinds[b.id] === code);
  if (other) keybinds[other.id] = keybinds[id];
  keybinds[id] = code;
  saveKeybinds();
  resetInput();
  renderKeybinds();
}
function renderKeybinds() {
  const host = document.getElementById('keybinds');
  if (!host) return;
  host.innerHTML = '';
  let lastGroup = '';
  for (const b of BINDINGS) {
    if (b.group !== lastGroup) {
      lastGroup = b.group;
      const h = document.createElement('div');
      h.className = 'bindgroup'; h.textContent = b.group;
      host.appendChild(h);
    }
    const row = document.createElement('div');
    row.className = 'bindrow';
    const name = document.createElement('span');
    name.textContent = b.label;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'bindkey' + (capturingBind === b.id ? ' capturing' : '');
    btn.textContent = capturingBind === b.id ? 'press a key… (Esc cancels)' : prettyCode(keybinds[b.id]);
    btn.title = 'Click, then press a key to rebind ' + b.label;
    btn.addEventListener('click', () => {
      capturingBind = capturingBind === b.id ? null : b.id;
      renderKeybinds();
      if (capturingBind) btn.blur();
    });
    row.append(name, btn);
    host.appendChild(row);
  }
}
loadKeybinds();
const PAD_BUTTONS = { 0: 0, 1: 8, 2: 1, 3: 9, 4: 10, 5: 11, 6: 12, 7: 13, 8: 2, 9: 3, 12: 4, 13: 5, 14: 6, 15: 7 };

const $ = (id) => document.getElementById(id);
const store = new HybridStateStore();
let canvas = $('screen');
const urlParams = new URLSearchParams(location.search);
// Renderer: ?sw forces software, ?gl forces GPU, else the saved preference.
let useSw = urlParams.has('sw') ? true
  : urlParams.has('gl') ? false
  : localStorage.getItem('web3ds:v1:renderer') === 'sw';
let swCtx = null; // software-renderer 2d context (only when no OffscreenCanvas)

let worker = null;
let memory = null;
let base = 0;
let cartridge = null;      // parsed CCI metadata (null for homebrew)
let currentFile = null;
let selectedSlot = 0;
let paused = false;
let muted = false;
let nextRequestId = 1;
const pendingRequests = new Map();
let frameLoopStarted = false;
let statsTimer = null;
let shaderErrorShown = false;
// v43 crash capture + auto-restart: never show "unknown error (?:?)".
// The worker posts the real reason ('worker-error'); a bare page-side
// ErrorEvent (empty message = wasm trap / pthread death / OOM / GPU
// process died) is explained as such with the last core log lines.
// Auto-restart is opt-in (crash-bar checkbox, persisted) and fires at
// most once per boot; a second crash shows the bar instead of looping.
let autoRestartUsed = false;
let workerCrashShown = false;
let restartInProgress = false; // v45: never run two restarts at once
let crashRestartLowMemory = false; // v45: next boot after a crash uses 512 MB
// v46 auto-retry ladder: v45 still died messageless on a fresh GPU Mario
// Party boot (pre-flight ok, then worker gone). A boot crash (before the
// core is stable 30 s) now retries automatically, one rung safer each
// time, instead of stopping at the crash bar:
//   rung 1: INITIAL_MEMORY 512 -> 384 MB
//   rung 2: + opaque canvas OFF (rules out the v42 alpha:false change)
//   rung 3: + shader JIT OFF
//   rung 4: + disk shader cache OFF
// Explicit URL params (?memory=, ?opaque=, ?shaderjit=, ?diskcache=)
// still win over the ladder. Stable 30 s resets to rung 0.
const LADDER_MAX = 4;
let bootRung = 0;
let bootStable = false;
let lastBootStage = 'none';
function markStage(stage) {
  lastBootStage = stage;
  log('[stage] ' + stage + ' (rung ' + bootRung + '/' + LADDER_MAX + ')');
}
function ladderLabel(rung) {
  return ['normal (512 MB, opaque on, shaderjit on, diskcache on)',
    'memory 384 MB', '+ opaque off', '+ shaderjit off',
    '+ diskcache off'][rung] || ('rung ' + rung);
}
function describeCrash(data = {}) {
  const reason = String(data.reason || '').trim() ||
    [data.name, data.message].filter(Boolean).join(': ').trim();
  if (reason && reason !== 'Error') return reason;
  return 'the browser reported no message — this usually means a WASM trap, ' +
    'out of memory, or the GPU process died';
}
function handleWorkerCrash(data = {}) {
  if (workerCrashShown) { log('[worker] (further crash report suppressed) ' + describeCrash(data)); return; }
  workerCrashShown = true;
  const reason = describeCrash(data);
  const where = data.filename ? ` (${data.filename}:${data.lineno || '?'}:${data.colno || '?'})` : '';
  const tail = (data.lastLogs && data.lastLogs.length ? data.lastLogs : logLines).slice(-6).join(' | ');
  log('[worker] crashed: ' + reason + where);
  if (data.stack) for (const l of String(data.stack).split('\n').slice(0, 12)) log('[worker]   ' + l);
  $('coreBadge').textContent = 'Core: worker crashed';
  log('[stage] worker crashed at stage=' + lastBootStage + ' rung=' + bootRung + '/' + LADDER_MAX);
  failRequests('Worker crashed: ' + reason);
  // v46 ladder: boot crash on GPU before stable -> next rung automatically
  // (no checkbox needed; this is the messageless-boot fix). Crashes after
  // 30 s stable, in software mode, or past rung 4 fall through to the bar.
  if (!useSw && !bootStable && currentFile && bootRung < LADDER_MAX) {
    bootRung++;
    status('Worker stopped at stage "' + lastBootStage + '" — auto-retry rung ' +
      bootRung + '/' + LADDER_MAX + ' (' + ladderLabel(bootRung) + ')…', 'warn');
    log('[ladder] boot crash (' + reason + ') at stage=' + lastBootStage +
        ' -> auto-retry rung ' + bootRung + '/' + LADDER_MAX + ': ' + ladderLabel(bootRung));
    renderLog();
    const messagelessLadder = reason.startsWith('the browser reported no message');
    setTimeout(() => restartGame().catch((e) => status('Ladder retry failed: ' + e.message, 'warn')),
      messagelessLadder ? 2500 : 600);
    return;
  }
  if (!useSw && !bootStable && bootRung >= LADDER_MAX)
    log('[ladder] all ' + LADDER_MAX + ' rungs tried, last stage=' + lastBootStage + ' — giving up, Copy log please');
  const auto = localStorage.getItem('web3ds:v1:auto-restart') === '1';
  if (auto && !autoRestartUsed && currentFile) {
    autoRestartUsed = true;
    status('Worker crashed (' + reason + ') — auto-restarting the same game once…', 'warn');
    log('[web3ds] auto-restart after crash (once per boot): ' + reason);
    renderLog();
    // v45: a messageless stop (OOM/GPU death) leaves the old worker's
    // contexts + 1 GB shared memory lingering; restarting 600 ms later
    // booted a second 1 GB core on top and died the same way. Wait longer;
    // restartGame also skips dead-worker shutdown and boots low-memory.
    const messageless = reason.startsWith('the browser reported no message');
    setTimeout(() => restartGame().catch((e) => status('Auto-restart failed: ' + e.message, 'warn')),
      messageless ? 2500 : 600);
    return;
  }
  const advice = useSw
    ? ' — This was already the software renderer (low-memory profile). Restart game, ' +
      'or reload the tab first to fully free the old core memory, then load again. ' +
      'Copy log below and paste it when reporting.'
    : ' — Restart game, try the software renderer (slower, bypasses GPU shader issues), ' +
      'or Copy log below and paste it when reporting.';
  const msg = 'The emulator worker stopped: ' + reason + where +
    (tail ? ' Last core lines: ' + tail : '') + advice;
  status(msg, 'warn');
  showCrashBar(msg);
  renderLog();
}
let shaderReport = ''; // full failing-shader sources from the worker (copy/paste diagnostics)
let keyButtons = 0;
const keySticks = new Set();
let screenPointer = null;

const i32 = () => new Int32Array(memory.buffer);
const f32 = () => new Float32Array(memory.buffer);
const u8 = () => new Uint8Array(memory.buffer);
const readI = (k) => Atomics.load(i32(), (base + OFF[k]) >> 2);
const writeI = (k, v) => Atomics.store(i32(), (base + OFF[k]) >> 2, v);
const readF = (k) => f32()[(base + OFF[k]) >> 2];
const running = () => !!memory && readI('status') === 2;

function status(msg, cls) { const el = $('status'); el.textContent = msg; el.className = cls || 'muted'; }
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const logLines = [];
let logDirty = false;
function log(line) {
  logLines.push(String(line));
  if (logLines.length > 400) logLines.splice(0, logLines.length - 400);
  logDirty = true;
  if (isGpuContextFailure(line)) showGpuContextFailed();
  else if (/error|fail|could not/i.test(line)) renderLog();
}
function renderLog() {
  logDirty = false;
  const el = $('log');
  el.textContent = logLines.join('\n');
  el.scrollTop = el.scrollHeight;
}
setInterval(() => { if (logDirty) renderLog(); }, 400);

function gameId() {
  if (cartridge) return cartridge.gameId;
  if (currentFile) return 'file-' + currentFile.name.replace(/[^\w.-]+/g, '_') + '-' + currentFile.size;
  return 'no-cartridge';
}
function gameName() {
  if (cartridge) return (cartridge.main && cartridge.main.productCode) || cartridge.fileName;
  return currentFile ? currentFile.name : 'No game';
}

/* ---------------- cartridge inspection (Phase 1 parser) ---------------- */
async function inspect(file) {
  cartridge = null;
  try {
    cartridge = await parseCartridgeFile(file);
  } catch (e) {
    $('cartInfo').innerHTML =
      '<b>' + escapeHtml(file.name) + '</b> (' + fmtBytes(file.size) + ')<br>' +
      '<span class="muted">Not a CCI/CXI cartridge image (' + escapeHtml(e.message) +
      ') — treating it as homebrew (.3dsx/.elf), which the core loads directly.</span>';
    $('cartInfo').className = '';
    return;
  }
  const m = cartridge.main;
  let html = '<table>' +
    '<tr><th>File</th><td>' + escapeHtml(cartridge.fileName) + ' (' + fmtBytes(cartridge.fileSize) + ')</td></tr>' +
    '<tr><th>Format</th><td>' + cartridge.format + (cartridge.cardType ? ' · ' + cartridge.cardType : '') + '</td></tr>' +
    '<tr><th>Image size</th><td>' + fmtBytes(cartridge.imageSize) + '</td></tr>' +
    (cartridge.mediaId ? '<tr><th>Media ID</th><td class="mono">' + cartridge.mediaId + '</td></tr>' : '') +
    (m ? '<tr><th>Product code</th><td class="mono">' + escapeHtml(m.productCode || '—') + '</td></tr>' +
         '<tr><th>Program ID</th><td class="mono">' + m.programId + '</td></tr>' +
         '<tr><th>Maker / version</th><td class="mono">' + escapeHtml(m.makerCode || '—') + ' / ' + m.version + '</td></tr>' +
         '<tr><th>Encryption</th><td class="' + (m.decrypted ? 'good' : 'warn') + '">' + m.crypto + '</td></tr>' +
         '<tr><th>ExeFS / RomFS</th><td>' + fmtBytes(m.exefs.size) + ' / ' + fmtBytes(m.romfs.size) + '</td></tr>' : '') +
    '</table><h2 style="margin-top:14px">Partitions</h2><table><tr><th>#</th><th>Role</th><th>Offset</th><th>Size</th><th>Contents</th></tr>';
  for (const p of cartridge.partitions) {
    if (!p.length) continue;
    const contents = p.ncch
      ? escapeHtml(p.ncch.kinds.join(', ') || 'data') + ' · ' + escapeHtml(p.ncch.productCode || '') +
        ' · <span class="' + (p.ncch.decrypted ? 'good' : 'warn') + '">' + p.ncch.crypto + '</span>'
      : '<span class="warn">' + escapeHtml(p.ncchError || 'unreadable') + '</span>';
    html += '<tr><td>' + p.index + '</td><td>' + p.role + '</td><td class="mono">0x' + p.offset.toString(16) +
            '</td><td>' + fmtBytes(p.length) + '</td><td>' + contents + '</td></tr>';
  }
  $('cartInfo').innerHTML = html + '</table>';
  $('cartInfo').className = '';
}

/* ---------------- core boot ---------------- */
function requestCommand(action, data = {}, timeoutMs = 0) {
  return new Promise((resolve, reject) => {
    const id = nextRequestId++;
    let timer = null;
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        pendingRequests.delete(id);
        reject(new Error(action + ' timed out after ' + timeoutMs + ' ms'));
      }, timeoutMs);
    }
    pendingRequests.set(id, {
      resolve: (v) => { if (timer) clearTimeout(timer); resolve(v); },
      reject: (e) => { if (timer) clearTimeout(timer); reject(e); },
    });
    try {
      worker.postMessage({ type: 'command', id, action, ...data });
    } catch (err) {
      pendingRequests.delete(id);
      if (timer) clearTimeout(timer);
      reject(err);
    }
  });
}
function failRequests(message) {
  for (const { reject } of pendingRequests.values()) reject(new Error(message));
  pendingRequests.clear();
}

/* audio (AudioWorklet reading the core's shared ring buffer) */
let audioCtx = null;
let audioNode = null;
let audioStats = null; // last stats posted by the audio worklet (v40)
async function ensureAudio() {
  if (audioCtx) { if (!paused && !muted) audioCtx.resume().catch(() => {}); return; }
  try {
    audioCtx = new AudioContext({ latencyHint: 'interactive' });
    await audioCtx.audioWorklet.addModule('./core/gaemboy3ds-audio.js?v=47');
    audioNode = new AudioWorkletNode(audioCtx, 'gaemboy3ds-audio', { outputChannelCount: [2] });
    audioNode.connect(audioCtx.destination);
    audioNode.port.onmessage = ({ data }) => {
      if (data && data.type === 'audio-stats') audioStats = data;
    };
    audioNode.port.postMessage({ type: 'mute', muted });
    if (memory) initAudio();
  } catch (err) {
    log('[audio] unavailable: ' + err);
    audioCtx = null;
  }
}
function initAudio() {
  if (!audioNode || !memory) return;
  audioNode.port.postMessage({
    type: 'init', buffer: memory.buffer, state: base, srcRate: AUDIO_HZ,
    ringPtr: readI('audioRingPtr'), ringFrames: readI('audioRingFrames'),
    targetMs: Number(urlParams.get('audiobuf')) || 250,
  });
  log('[audio] ctx=' + audioCtx.sampleRate + 'Hz src=' + AUDIO_HZ + 'Hz target=' +
    (Number(urlParams.get('audiobuf')) || 250) + 'ms (WSOLA stretch, rate adapts to game speed)');
  if (!paused && !muted) audioCtx.resume().catch(() => {});
}

let preflightCount = 0;
let preflightPassed = false;
function gpuPreflightOk() {
  // Diag8: test ONCE per page load. Creating+losing a context on every
  // boot/restart may itself count against Chrome's live-context cap until
  // GC; the worker detects creation failure/loss directly anyway.
  if (preflightPassed) { log('[web3ds-gl] pre-flight skipped (already passed this page load)'); return true; }
  preflightCount++;
  try {
    const test = document.createElement('canvas');
    test.width = test.height = 1;
    const ctx = test.getContext('webgl2');
    log(`[web3ds-gl] pre-flight #${preflightCount} getContext webgl2 -> ${ctx ? 'ok' : 'NULL'}`);
    if (!ctx) return false;
    try { ctx.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* already gone */ }
    preflightPassed = true;
    return true;
  } catch { return false; }
}
// Ask the worker to lose its GL contexts before we terminate/reload, so
// Chrome frees them immediately instead of at some later GC (diag7).
// Best-effort with a short timeout: a wedged worker must not block restart.
async function shutdownWorker(timeoutMs = 1500) {
  if (!worker) return;
  const w = worker;
  const acked = await Promise.race([
    new Promise((resolve) => {
      const onMsg = ({ data }) => {
        if (data && data.type === 'shutdown-done') {
          w.removeEventListener('message', onMsg);
          log(`[web3ds] shutdown ack: released ${data.released} context(s)` +
            (data.stats ? ` (created=${data.stats.created} distinctCanvases=${data.stats.distinctCanvases} ` +
              `repeats=${data.stats.repeats} nulls=${data.stats.nulls} probeCompiles=${data.stats.probeCompiles})` : ''));
          resolve(true);
        }
      };
      w.addEventListener('message', onMsg);
      try { w.postMessage({ type: 'shutdown' }); } catch { resolve(false); }
    }),
    new Promise((resolve) => setTimeout(() => resolve(false), timeoutMs)),
  ]);
  if (!acked) log('[web3ds] shutdown ack TIMEOUT — terminating worker anyway (contexts may linger until GC)');
}

async function boot(file) {
  if (worker) {
    status('A game is already running — use "Change game" (reloads the page, saves are synced first).', 'warn');
    return;
  }
  currentFile = file;
  bootStable = false;
  markStage('boot-start');
  await inspect(file);
  renderSlots();
  if (cartridge && cartridge.main && !cartridge.main.decrypted) {
    if (!confirm('This cartridge image is encrypted (' + cartridge.main.crypto + ').\n\n' +
                 'The Azahar core needs a DECRYPTED dump of a cartridge you own — it will most likely refuse this file.\n\nTry booting anyway?'))
      return;
  }
  if (!crossOriginIsolated) {
    status('This page is not cross-origin isolated yet, so the threaded WASM core cannot start. ' +
           'It should reload itself in a moment — if it does not, hard-refresh with Ctrl+Shift+R.', 'warn');
    return;
  }
  // Diag7 pre-flight: can Chrome still create a WebGL2 context at all?
  // Test on a throwaway canvas and lose it immediately so the test itself
  // never counts against the live-context cap. If this fails, the core's
  // OffscreenCanvas context would fail too — say so before loading the ROM.
  if (!useSw && !gpuPreflightOk()) {
    log('[web3ds] pre-flight WebGL2 context test failed');
    gpuFailShown = false;
    showGpuContextFailed();
    return;
  }
  ensureAudio();
  hideCrashBar();
  shaderErrorShown = false;
  workerCrashShown = false;
  loadFailShown = false;
  gpuFailShown = false;
  gpuLostShown = false;
  lastCoreMsg = '';
  shaderReport = '';
  $('placeholder').style.display = 'none';
  $('demoBtn').disabled = true;
  $('changeBtn').disabled = false;
  $('restartBtn').disabled = false;
  updateRendererBtn();
  $('coreBadge').textContent = 'Core: loading ' + file.name + '…';
  status('Booting ' + file.name + ' (' + fmtBytes(file.size) + ') — read locally, never uploaded…');
  log('Booting ' + file.name + ' (' + fmtBytes(file.size) + ')…');
  log('[ladder] boot rung ' + bootRung + '/' + LADDER_MAX + ': ' + ladderLabel(bootRung));
  markStage('preflight-ok');
  const t0 = performance.now();
  // v47: worker URL cache-busts per rung so a stale SW/HTTP cache entry
  // for the worker script itself cannot poison every retry identically.
  worker = new Worker(new URL('../core/web3ds-worker.js?v=47&rung=' + bootRung, import.meta.url), { type: 'module' });
  let resolveHello;
  const helloPromise = new Promise((r) => { resolveHello = r; });
  worker.onerror = (e) => handleWorkerCrash({
    name: e.error?.name, message: e.message || e.error?.message,
    stack: e.error?.stack, filename: e.filename, lineno: e.lineno, colno: e.colno });
  worker.onmessageerror = () => handleWorkerCrash({
    message: 'a worker message could not be deserialized (messageerror)' });
  worker.onmessage = ({ data }) => {
    switch (data.type) {
      case 'hello': checkVersion(data.version); resolveHello(true); break;
      case 'stage': markStage(data.stage); break;
      case 'gpu-context-failed':
        checkVersion(data.version);
        showGpuContextFailed();
        break;
      case 'gpu-context-lost':
        checkVersion(data.version);
        showGpuContextLost(data);
        break;
      case 'gpu-context-restored':
        log('[web3ds] GPU context restored — restart the game for a clean worker.');
        break;
      case 'shutdown-done': break; // ack for restart/change-game context release
      case 'load-failed': {
        checkVersion(data.version);
        if (data.gpuContextLost) { showGpuContextLost(data); break; }
        if (data.gpuContextFailed || isGpuContextFailure((data.lastLogs || []).join(' ')) ||
            isGpuContextFailure(lastCoreMsg)) { showGpuContextFailed(); break; }
        if (!loadFailShown) {
          loadFailShown = true;
          const tail = (data.lastLogs || []).slice(-8).join(' | ');
          status('The core could not load this file.' + (lastCoreMsg ? ' Core said: ' + lastCoreMsg : '') +
            ' Last log lines are in the Core log below — use Copy log and paste them when reporting.', 'warn');
          showCrashBar('The core could not load this file. ' + (tail ? 'Last lines: ' + tail + ' ' : '') +
            'Try: Clear shader cache + restart, the homebrew demo (tests the core), or Ctrl+Shift+R hard refresh.');
          renderLog();
        }
        break;
      }
      case 'logs':
        for (const line of data.lines) log(line);
        if (data.dropped) log('… ' + data.dropped + ' log lines omitted');
        break;
      case 'worker-error':
        checkVersion(data.version);
        handleWorkerCrash(data);
        break;
      case 'error':
        $('coreBadge').textContent = 'Core: failed to load';
        status('Core failed to load: ' + data.message, 'warn');
        log('[error] ' + data.message);
        if (data.lastLogs?.length) log('[error] last core lines: ' + data.lastLogs.slice(-8).join(' | '));
        renderLog();
        failRequests(data.message);
        break;
      case 'shader-error':
        if (gpuLostShown) break;
        log('[web3ds] shader ' + data.kind + ' failure #' + data.count +
            (data.info ? ': ' + data.info : ' (empty driver log)'));
        if (!shaderErrorShown) {
          shaderErrorShown = true;
          showCrashBar('A GPU shader failed to ' + data.kind + ' on this graphics driver. ' +
            'The game keeps running (some graphics may be missing). If it looks wrong, ' +
            'try clearing the shader cache + restart, or the software renderer.');
        }
        break;
      case 'shader-report':
        // Full failing shader source(s) + renderer info from the worker.
        // The compact version is already in the log ([web3ds-shader] lines);
        // this is for the Copy shader report button.
        if (shaderReport.length < 400000)
          shaderReport += (shaderReport ? '\n\n' : '') + data.report;
        log('[web3ds] shader report captured — use "Copy shader report" and paste it when reporting graphics bugs.');
        break;
      case 'warning':
        status(data.message, 'warn');
        log('[warning] ' + data.message);
        break;
      case 'response': {
        const req = pendingRequests.get(data.id);
        if (!req) break;
        pendingRequests.delete(data.id);
        if (data.ok) req.resolve(data.result);
        else req.reject(new Error(data.error));
        break;
      }
      case 'saved':
        if (!data.ok) status('Browser storage could not keep saves: ' + data.error, 'warn');
        break;
      case 'ready': {
        checkVersion(data.version);
        memory = data.memory;
        base = data.state;
        if (data.stateSize !== STATE_SIZE) {
          status('Core shared-state mismatch (' + data.stateSize + ' B, expected ' + STATE_SIZE + ').', 'warn');
          return;
        }
        markStage('core-ready');
        setTimeout(() => { autoRestartUsed = false; bootStable = true;
          if (bootRung) log('[ladder] stable 30 s at rung ' + bootRung + ' — ladder reset to rung 0');
          bootRung = 0; markStage('stable-30s'); }, 30000); // stable 30s re-arms auto-restart + resets ladder
        log('WASM core ready in ' + (performance.now() - t0).toFixed(0) + ' ms');
        $('pauseBtn').disabled = false;
        $('muteBtn').disabled = false;
        if (data.storageError) status('Save storage unavailable: ' + data.storageError, 'warn');
        initAudio();
        if (!frameLoopStarted) { frameLoopStarted = true; requestAnimationFrame(frame); }
        if (!statsTimer) statsTimer = setInterval(updateStats, 300);
        break;
      }
      default:
        break;
    }
  };
  const extraArgs = [];
  if (useSw) extraArgs.push('--sw');
  // Shader compilation: synchronous by default. The async path
  // (KHR_parallel_shader_compile) is what produced empty-log link failures
  // + a null-length worker crash on Jaspy's AMD Radeon 840M at the Mario
  // Party title screen; sync compile can stutter on first use of a shader
  // but links correctly. ?shaders=async re-enables the async path.
  if (urlParams.get('shaders') !== 'async') extraArgs.push('--shaders=sync');
  // Libretro core-option defaults. Without these the core logs
  // "Fetching variable citra_* failed" for every option and falls back to
  // its own defaults (accurate multiplication ON, which changes shader
  // codegen and is a prime suspect in the AMD link failures, and is slower).
  // Values verified against the core: it logs "[gaemboy] opzione k=v".
  const cpuParam = parseInt(urlParams.get('cpu'), 10);
  const cpu = (cpuParam >= 25 && cpuParam <= 400) ? cpuParam : parseInt($('cpuSelect').value, 10) || 100;
  // A/B test switches for the AMD shader-compile failures (2026-12-19):
  // each changes shader codegen, so Jaspy can bisect what his driver chokes
  // on without a rebuild. Defaults = the known-good-ish configuration.
  //   ?accmul=1      accurate multiplication ON (different fragment codegen)
  //   ?hwshader=1    hardware shader emulation ON (decompiled PICA vertex
  //                  shaders; diag13 default OFF — see below)
  //   ?shaderjit=0   shader JIT OFF
  //   ?diskcache=0   disk shader cache OFF (always compile fresh)
  //   ?res=2         internal resolution factor 1-4
  //   ?texfilter=x   texture filter (none/anime4k/bicubic/scaleforce/xbrz/mmpx)
  //   ?texsampling=x texture sampling (auto/nearest/linear)
  //   ?render3d=x    3D mode (off/side-by-side/anaglyph/…)
  //   ?glslfix=none|gather|all   worker GLSL rewrites (default precise+
  //   texoffset+samplerparam+vecindex+probe self-healing retry)
  //   ?shaderdump=1  log a feature summary for every shader the core submits
  const onOff = (name, dflt) => {
    const v = urlParams.get(name);
    return v == null ? dflt : (v === '1' || v === 'on' || v === 'enabled') ? 'enabled' : 'disabled';
  };
  const word = (name, dflt) => {
    const v = (urlParams.get(name) || '').toLowerCase();
    return /^[a-z0-9][a-z0-9-]{0,24}$/.test(v) ? v : dflt;
  };
  const resParam = parseInt(urlParams.get('res'), 10);
  const glslFixes = parseGlslFixes(urlParams.get('glslfix'));
  const shaderDump = urlParams.has('shaderdump');
  // Diag10 black-screen A/B: ?present=probe|magenta|flush|finish,
  // ?layout=<citra_layout_option> ?swap=top|bottom|none
  const presentMode = ['probe','magenta','flush','finish'].includes(urlParams.get('present'))
    ? urlParams.get('present') : '';
  const coreOptions = {
    citra_cpu_clock_percentage: cpu,
    citra_is_new_3ds: 'enabled',
    citra_region_value: 'Auto',
    citra_language_value: 'English',
    citra_audio_emulation: 'hle',
    citra_input_type: 'auto',
    // Diag13: hw_shader OFF by default. Diag12 evidence: Mario Party got
    // past the title, then a 36 KB decompiled PICA vertex shader
    // (#9fb57a1e) hung ANGLE's translator (probe TIMEOUT 5s, then even
    // trivial compiles timed out on every context) — crash after title.
    // Software vertex interpretation means the core emits only a small
    // fixed passthrough vertex shader; fragments (all probe-proven) still
    // run on GPU. Cost: vertex work moves to CPU, may lower FPS.
    // ?hwshader=1 opts back in. shader_jit stays enabled: with hw_shader
    // off it JITs the CPU-side shader interpretation (speed), and it does
    // not produce decompiled GLSL vertex shaders; ?shaderjit=0 A/Bs it.
    citra_use_hw_shader: onOff('hwshader', 'disabled'),
    citra_use_shader_jit: onOff('shaderjit', 'enabled'),
    citra_shaders_accurate_mul: onOff('accmul', 'disabled'),
    citra_use_disk_shader_cache: onOff('diskcache', 'enabled'),
    citra_resolution_factor: String(resParam >= 1 && resParam <= 4 ? resParam : 1),
    citra_texture_filter: word('texfilter', 'none'),
    citra_texture_sampling: word('texsampling', 'auto'),
    citra_custom_textures: 'disabled',
    citra_dump_textures: 'disabled',
    citra_render_3d: word('render3d', 'off'),
    citra_factor_3d: '0',
    citra_layout_option: word('layout', 'default'),
    citra_swap_screen: word('swap', 'top'),
    citra_swap_screen_mode: 'toggle',
    citra_large_screen_proportion: '4.00',
    citra_use_virtual_sd: 'enabled',
    // NOTE: citra_use_libretro_save_path is deliberately NOT set: 'enabled'
    // moves the user dir out of the IDBFS saves mount and in-game saves
    // would stop persisting (verified headlessly 2026-12-19).
    citra_analog_deadzone: '15',
    citra_enable_mouse_touchscreen: 'enabled',
    citra_enable_touch_touchscreen: 'enabled',
    citra_enable_touch_pointer_timeout: 'disabled',
    citra_enable_motion: 'enabled',
    citra_motion_sensitivity: '100',
  };
  // v46 ladder rungs 3/4 (explicit URL params win).
  if (bootRung >= 3 && !urlParams.has('shaderjit')) coreOptions.citra_use_shader_jit = 'disabled';
  if (bootRung >= 4 && !urlParams.has('diskcache')) coreOptions.citra_use_disk_shader_cache = 'disabled';
  if (useSw) {
    // v44 software-renderer low-memory profile. Mario Party Island Tour
    // died at boot in SW mode with a messageless worker stop (wasm trap /
    // OOM): SW rendering is CPU-heavy and the old defaults also paid for
    // New-3DS RAM (256 MB guest vs 128 MB), the PICA shader JIT and the
    // disk shader cache, none of which the software rasterizer needs.
    // Explicit URL params still win (?new3ds=1, ?shaderjit=1, ?diskcache=1).
    if (urlParams.get('new3ds') !== '1') coreOptions.citra_is_new_3ds = 'disabled';
    if (!urlParams.has('shaderjit')) coreOptions.citra_use_shader_jit = 'disabled';
    if (!urlParams.has('diskcache')) coreOptions.citra_use_disk_shader_cache = 'disabled';
    coreOptions.citra_resolution_factor = '1';
    log('[web3ds] software low-memory profile: new_3ds=' + coreOptions.citra_is_new_3ds +
        ' shader_jit=' + coreOptions.citra_use_shader_jit +
        ' disk_cache=' + coreOptions.citra_use_disk_shader_cache + ' resolution=1x');
  }
  for (const [k, v] of Object.entries(coreOptions)) extraArgs.push(`--opt=${k}=${v}`);
  log('[web3ds] renderer=' + (useSw ? 'software' : 'WebGL2 GPU') +
      ' shaders=' + (urlParams.get('shaders') === 'async' ? 'async' : 'sync') +
      ' accurate_mul=' + coreOptions.citra_shaders_accurate_mul +
      ' hw_shader=' + coreOptions.citra_use_hw_shader +
      ' shader_jit=' + coreOptions.citra_use_shader_jit +
      ' disk_cache=' + coreOptions.citra_use_disk_shader_cache +
      ' resolution=' + coreOptions.citra_resolution_factor + 'x' +
      ' texfilter=' + coreOptions.citra_texture_filter +
      ' texsampling=' + coreOptions.citra_texture_sampling +
      ' render_3d=' + coreOptions.citra_render_3d +
      ' glslfix=' + (glslFixes.join('+') || 'none') +
      (shaderDump ? ' shaderdump=1' : '') +
      ' layout=' + coreOptions.citra_layout_option + ' swap=' + coreOptions.citra_swap_screen +
      (presentMode ? ' present=' + presentMode : '') +
      ' cpu=' + cpu + '%');
  let offscreen = null;
  if (!useSw && canvas.transferControlToOffscreen) {
    try { offscreen = canvas.transferControlToOffscreen(); }
    catch (err) {
      // Already-transferred canvas (e.g. restart after GPU boot): swap in a
      // fresh element and retry once before giving up on the GPU path.
      log('[video] canvas transfer failed (' + err.message + '), retrying with a fresh canvas');
      try { offscreen = freshCanvas().transferControlToOffscreen(); }
      catch (err2) { log('[video] OffscreenCanvas unavailable, software renderer: ' + err2.message); }
    }
  }
  if (crashRestartLowMemory && !useSw) log('[web3ds] crash-restart low-memory boot: INITIAL_MEMORY=512 MB, ROM cache 16 MB (old core may still be freeing)');
  // v45: EVERY boot defaults to the 512 MB reservation (growable), not
  // just software/crash-restart. Fresh GPU Mario Party boots also died
  // messageless after pre-flight (v42-v44 changed nothing on the fresh
  // GPU path except opaque canvas + crash capture, so the 1 GB commit
  // under memory pressure is the suspect). ?memory=1024 restores 1 GB.
  const bootLowMemory = urlParams.get('memory') !== '1024';
  // v46 rung 1: 384 MB initial reservation (growable). ?memory=<MB> wins.
  const memParam = parseInt(urlParams.get('memory'), 10);
  const initialMemoryMB = (memParam >= 256 && memParam <= 1024) ? memParam
    : bootRung >= 1 ? 384 : 512;
  // v46 rung 2: opaque canvas off. ?opaque= wins.
  const bootOpaque = urlParams.has('opaque') ? urlParams.get('opaque') !== '0' : bootRung < 2;
  log('[ladder] rung ' + bootRung + ' config: INITIAL_MEMORY=' + initialMemoryMB +
      ' MB opaque=' + bootOpaque + ' shader_jit=' + coreOptions.citra_use_shader_jit +
      ' disk_cache=' + coreOptions.citra_use_disk_shader_cache);
  crashRestartLowMemory = false;
  navigator.storage?.persist?.().catch(() => {});
  // v47: do not transfer the canvas / post boot until the worker script
  // has actually evaluated and said hello. v46 posted into a worker that
  // died loading its top-level imports; the transfer was lost and every
  // rung repeated the same messageless death. If hello never comes, the
  // crash handler (or this timeout) drives the ladder instead.
  markStage('waiting-worker-hello');
  const helloOk = await Promise.race([
    helloPromise,
    new Promise((r) => setTimeout(() => r(false), 20000)),
  ]);
  if (!helloOk) {
    markStage('worker-hello-timeout');
    if (!workerCrashShown) handleWorkerCrash({ message: 'worker script did not load within 20 s (hello never arrived)' });
    return;
  }
  if (workerCrashShown) return; // died after hello; ladder already retrying
  markStage('worker-hello-ok');
  if (offscreen) {
    // managedCache:true = core reads the picked file lazily; no giant ROM copy in browser storage.
    markStage('boot-posted-gpu');
    worker.postMessage({ type: 'boot', file, extraArgs, managedCache: true, lowMemory: bootLowMemory, initialMemoryMB, rung: bootRung, glslFixes, shaderDump, present: presentMode, opaque: bootOpaque, canvas: offscreen }, [offscreen]);
  } else {
    if (!extraArgs.includes('--sw')) extraArgs.push('--sw');
    try { swCtx = canvas.getContext('2d'); }
    catch { swCtx = freshCanvas().getContext('2d'); } // transferred canvas: never throw here
    status('Software renderer (no OffscreenCanvas/WebGL2 path) — heavy 3D games will be slow.', 'warn');
    markStage('boot-posted-sw');
    worker.postMessage({ type: 'boot', file, extraArgs, managedCache: true, lowMemory: true, initialMemoryMB, rung: bootRung, glslFixes, shaderDump, present: presentMode, opaque: bootOpaque });
  }
  canvas.focus({ preventScroll: true });
}

/* ---------------- input + video loop ---------------- */
function readGamepad() {
  const pad = navigator.getGamepads ? [...navigator.getGamepads()].find((p) => p && p.connected) : null;
  if (!pad) return { buttons: 0, axes: [0, 0, 0, 0], name: '' };
  let buttons = 0;
  for (const [idx, id] of Object.entries(PAD_BUTTONS)) {
    const b = pad.buttons[idx];
    if (b && (b.pressed || b.value > 0.5)) buttons |= 1 << id;
  }
  const axes = [0, 1, 2, 3].map((i) => {
    const v = pad.axes[i] || 0;
    return Math.abs(v) < 0.15 ? 0 : v;
  });
  return { buttons, axes, name: pad.id };
}
let lastSeq = 0;
let swImage = null;
function frame() {
  if (!memory) { requestAnimationFrame(frame); return; } // restart in progress
  const accepting = running() && !paused && !document.hidden;
  const pad = accepting ? readGamepad() : { buttons: 0, axes: [0, 0, 0, 0], name: '' };
  $('padInfo').textContent = 'Gamepad: ' + (pad.name || 'none detected');
  writeI('buttons', accepting ? keyButtons | pad.buttons : 0);
  const key = { analogLX: 0, analogLY: 0, analogRX: 0, analogRY: 0 };
  for (const id of keySticks) {
    const b = BINDINGS.find((x) => x.id === id);
    if (b && b.axis) key[b.axis] += b.dir;
  }
  const axis = (name, idx) => writeI(name, accepting
    ? Math.round(Math.max(-1, Math.min(1, key[name] || pad.axes[idx])) * 0x7fff) : 0);
  axis('analogLX', 0); axis('analogLY', 1); axis('analogRX', 2); axis('analogRY', 3);
  if (swCtx) { // software renderer: copy framebuffer (both screens) from shared memory
    const seq = readI('frameSeq');
    if (seq !== lastSeq) {
      lastSeq = seq;
      const w = readI('fbWidth'), h = readI('fbHeight'), ptr = readI('fbPtr');
      if (w > 0 && h > 0) {
        if (!swImage || swImage.width !== w || swImage.height !== h) {
          canvas.width = w; canvas.height = h;
          swImage = new ImageData(w, h);
        }
        swImage.data.set(u8().subarray(ptr, ptr + w * h * 4));
        swCtx.putImageData(swImage, 0, 0);
      }
    }
  }
  requestAnimationFrame(frame);
}
let lastMsgSeq = 0;
let lastHeartbeatAt = 0, lastHeartbeatFrame = 0;
function updateStats() {
  if (!memory) return;
  const st = readI('status');
  const fps = readF('emuFps');
  $('fpsBadge').textContent = 'FPS ' + fps.toFixed(1) + ' · ' + Math.round(fps / 59.83 * 100) + '% speed';
  $('coreBadge').innerHTML = 'Core: <b>' + (STATUS[st] ?? st) + '</b>' +
    (st === 2 ? ' · frame ' + readI('framesTotal') : '');
  if (st === 2 && performance.now() - lastHeartbeatAt >= 10000) {
    const fr = readI('framesTotal');
    log('[web3ds] heartbeat frame=' + fr + ' (+' + (fr - lastHeartbeatFrame) + '/10s) fps=' +
      fps.toFixed(1) + ' status=' + st + ' hidden=' + document.hidden +
      (audioStats ? ' audio{rate=' + audioStats.rate + ' prod=' + audioStats.prodRate +
        ' buf=' + audioStats.bufferedMs + '/' + audioStats.targetMs + 'ms underruns=' +
        audioStats.underrunEvents + ' reprimes=' + audioStats.reprimes + '}' : ' audio{no stats}'));
    lastHeartbeatAt = performance.now(); lastHeartbeatFrame = fr;
  }
  const msgSeq = readI('messageSeq');
  if (msgSeq !== lastMsgSeq) {
    lastMsgSeq = msgSeq;
    const bytes = u8().slice(base + OFF.message, base + OFF.message + 256);
    const msg = new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(0)));
    if (msg) {
      lastCoreMsg = msg;
      log('[core] ' + msg);
      let hint = '';
      if (/encrypted/i.test(msg)) hint = ' — this dump is encrypted; Azahar needs a decrypted dump of your own cartridge.';
      else if (/not supported|invalid format|obtain loader/i.test(msg))
        hint = ' — use a decrypted .cci/.3ds/.cxi/.app or homebrew .3dsx.';
      status(msg + hint, st === 3 || /encrypt|fail|error|unable|not supported/i.test(msg) ? 'warn' : 'muted');
    }
  }
  if (st === 3 && isGpuContextFailure(lastCoreMsg)) showGpuContextFailed();
  else if (st === 3 && !loadFailShown) {
    loadFailShown = true;
    const tail = logLines.slice(-8).join(' | ');
    status('The core could not load this file.' + (lastCoreMsg ? ' Core said: ' + lastCoreMsg : ' (core gave no message)') +
      ' Use Copy log below and paste it when reporting, then "Change game".', 'warn');
    showCrashBar('The core could not load this file. Last log lines: ' + tail +
      ' Try: Clear shader cache + restart, the homebrew demo, or Ctrl+Shift+R.');
    renderLog();
  }
}
function resetInput() {
  keyButtons = 0;
  keySticks.clear();
  screenPointer = null;
  if (memory) for (const k of ['buttons', 'analogLX', 'analogLY', 'analogRX', 'analogRY', 'pointerDown']) writeI(k, 0);
}
const isControl = (t) => t instanceof Element && !!t.closest('input, textarea, select, button, a, [contenteditable="true"]');
addEventListener('keydown', (e) => {
  if (capturingBind) {
    e.preventDefault();
    const id = capturingBind;
    capturingBind = null;
    if (e.code === 'Escape') { renderKeybinds(); return; }
    setKeybind(id, e.code);
    status('Keybind updated: ' + BINDINGS.find((b) => b.id === id).label + ' = ' + prettyCode(e.code) +
      ' (saved, applies immediately).', 'good');
    return;
  }
  const b = bindingForCode(e.code);
  if (!b) return;
  if (b.action) {
    if (isControl(e.target) && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
    e.preventDefault();
    if (!e.repeat) (b.action === 'save' ? saveSlot : loadSlot)(selectedSlot);
    return;
  }
  if (!running() || isControl(e.target)) return;
  if (b.bit !== undefined) { keyButtons |= 1 << b.bit; e.preventDefault(); }
  if (b.axis) { keySticks.add(b.id); e.preventDefault(); }
});
addEventListener('keyup', (e) => {
  const b = bindingForCode(e.code);
  if (!b) return;
  if (b.bit !== undefined) keyButtons &= ~(1 << b.bit);
  if (b.axis) keySticks.delete(b.id);
});
renderKeybinds();
$('resetBindsBtn')?.addEventListener('click', () => {
  capturingBind = null;
  keybinds = Object.fromEntries(BINDINGS.map((b) => [b.id, b.def]));
  saveKeybinds();
  resetInput();
  renderKeybinds();
  status('Keybinds reset to defaults.', 'good');
});
addEventListener('blur', resetInput);
document.addEventListener('visibilitychange', () => { if (document.hidden) { resetInput(); if (worker) worker.postMessage({ type: 'sync' }); } });
addEventListener('gamepadconnected', (e) => { $('padInfo').textContent = 'Gamepad: ' + e.gamepad.id; });

/* touch: pointer position over the whole 400x480 frame; core maps it onto the bottom screen */
function pointer(e, down) {
  if (!running() || paused) return;
  const r = canvas.getBoundingClientRect();
  const coord = (pos, start, size) =>
    Math.round(Math.max(-1, Math.min(1, ((pos - start) / size) * 2 - 1)) * 0x7fff);
  writeI('pointerX', coord(e.clientX, r.left, r.width));
  writeI('pointerY', coord(e.clientY, r.top, r.height));
  if (down !== undefined) writeI('pointerDown', down ? 1 : 0);
}
function bindCanvas() {
  canvas.addEventListener('pointerdown', (e) => {
    if (screenPointer !== null || !running()) return;
    e.preventDefault();
    ensureAudio();
    screenPointer = e.pointerId;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic/stale pointer */ }
    pointer(e, true);
  });
  canvas.addEventListener('pointermove', (e) => { if (screenPointer === e.pointerId) pointer(e); });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    canvas.addEventListener(type, (e) => {
      if (screenPointer !== e.pointerId) return;
      if (memory) writeI('pointerDown', 0);
      screenPointer = null;
    });
  }
}
bindCanvas();

/* ---------------- save-state slots (localStorage bridge) ---------------- */
async function captureThumbnail() {
  if (!$('thumbToggle').checked || !worker) return { dataUrl: null, bytes: null };
  try {
    const { preview } = await requestCommand('capture-preview', {}, 3000);
    if (!preview) return { dataUrl: null, bytes: null };
    const blob = preview instanceof Blob ? preview : new Blob([preview], { type: 'image/webp' });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const dataUrl = await new Promise((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => resolve(null);
      r.readAsDataURL(blob);
    });
    return { dataUrl, bytes };
  } catch {
    return { dataUrl: null, bytes: null };
  }
}
async function saveSlot(slot) {
  if (!running()) { status('Load a game and wait until it is running before saving a state.', 'warn'); return; }
  const existing = store.list(gameId())[slot];
  if (existing && !existing.error &&
      !confirm('Slot ' + (slot + 1) + ' already has a state from ' +
               new Date(existing.createdAt).toLocaleString() + '. Overwrite it?')) return;
  try {
    status('Saving state to slot ' + (slot + 1) + '…');
    const thumb = await captureThumbnail();
    await requestCommand('save-state', { slot: slot + 1, preview: thumb.bytes });
    const { state } = await requestCommand('export-state', { slot: slot + 1 });
    const bytes = state instanceof Uint8Array ? state : new Uint8Array(state);
    const info = await store.save(gameId(), slot, bytes,
      { gameName: gameName(), core: 'azahar', thumbnail: thumb.dataUrl });
    status('Saved slot ' + (slot + 1) + ': ' + fmtBytes(info.rawSize) + ' core state → ' +
           (info.storage === 'localStorage'
             ? fmtBytes(info.storedSize) + ' in localStorage.'
             : 'too big for localStorage, so the state is in IndexedDB and localStorage keeps the slot index.'),
           'good');
  } catch (e) {
    status('Save failed: ' + e.message, 'warn');
    if (e.code === 'QUOTA' && e.envelope &&
        confirm('Browser storage is full. Download this state as a file instead?'))
      download(gameName() + '-slot' + (slot + 1) + '.web3ds-state', JSON.stringify(e.envelope));
  }
  renderSlots();
}
async function loadSlot(slot) {
  if (!worker) { status('Load the game first, then load its state.', 'warn'); return; }
  try {
    const found = await store.load(gameId(), slot);
    if (!found) { status('Slot ' + (slot + 1) + ' is empty for this game.', 'warn'); return; }
    if (found.meta.core === 'shell') {
      status('Slot ' + (slot + 1) + ' is a Phase 1 shell state — it cannot load into the real core. Save a new state while playing.', 'warn');
      return;
    }
    status('Loading state from slot ' + (slot + 1) + '…');
    await requestCommand('import-state', { slot: slot + 1, state: found.bytes });
    await requestCommand('load-state', { slot: slot + 1 });
    status('Loaded slot ' + (slot + 1) + ' (saved ' + new Date(found.meta.createdAt).toLocaleString() +
           ', stored in ' + (found.meta.storage === 'localStorage' ? 'localStorage' : 'IndexedDB overflow') + ').', 'good');
  } catch (e) {
    status('Load failed: ' + e.message, 'warn');
  }
}
function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function renderSlots() {
  const list = store.list(gameId());
  const wrap = $('slots');
  wrap.innerHTML = '';
  list.forEach((info, slot) => {
    const div = document.createElement('div');
    div.className = 'slot' + (slot === selectedSlot ? ' selected' : '');
    div.addEventListener('click', () => { selectedSlot = slot; renderSlots(); });
    let html = '<b>Slot ' + (slot + 1) + '</b>';
    if (info && info.thumbnail) html += '<img alt="" src="' + info.thumbnail + '">';
    else html += '<div class="empty">' + (info ? 'no screenshot' : 'empty') + '</div>';
    html += '<div class="meta">' + (info
      ? (info.error ? '<span class="warn">' + escapeHtml(info.error) + '</span>'
        : escapeHtml(info.gameName || '') + '<br>' + new Date(info.createdAt).toLocaleString() +
          '<br>' + fmtBytes(info.rawSize) + ' · ' + escapeHtml(info.core || '') + ' core' +
          '<br>' + (info.storage === 'localStorage' ? 'in localStorage' : 'IndexedDB (too big for localStorage)'))
      : 'No state saved') + '</div>';
    div.innerHTML = html;
    const row = document.createElement('div');
    row.className = 'row';
    const mk = (label, fn, disabled) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.disabled = !!disabled;
      b.addEventListener('click', (e) => { e.stopPropagation(); selectedSlot = slot; fn(); });
      row.appendChild(b);
    };
    mk('Save', () => saveSlot(slot));
    mk('Load', () => loadSlot(slot), !info || info.error);
    mk('Export', async () => {
      try { download(gameName() + '-slot' + (slot + 1) + '.web3ds-state', await store.exportText(gameId(), slot)); }
      catch (e) { status(e.message, 'warn'); }
    }, !info || info.error);
    mk('Delete', async () => {
      if (!confirm('Delete the state in slot ' + (slot + 1) + '?')) return;
      await store.remove(gameId(), slot);
      if (worker) await requestCommand('delete-state', { slot: slot + 1 }).catch(() => {});
      renderSlots();
    }, !info);
    div.appendChild(row);
    wrap.appendChild(div);
  });
  const used = store.usageBytes();
  $('storageText').textContent = 'localStorage used by Web3DS: ' + fmtBytes(used) + ' of roughly 5 MB';
  $('storageMeter').style.width = Math.min(100, used / (5 * 1024 * 1024) * 100) + '%';
}
// In-game saves (SD/NAND in IDBFS): export/import the whole save folder.
$('exportSavesBtn')?.addEventListener('click', async () => {
  if (!worker) { status('Start a game first, then export in-game saves.', 'warn'); return; }
  try {
    const r = await requestCommand('export-saves', {}, 30000);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(r.archive);
    a.download = 'web3ds-in-game-saves.zip';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    status(`Exported ${r.files} in-game save file(s).`, 'good');
  } catch (e) { status('Export in-game saves failed: ' + e.message, 'bad'); }
});
$('importSavesBtn')?.addEventListener('click', () => $('importSavesInput').click());
$('importSavesInput')?.addEventListener('change', async () => {
  const f = $('importSavesInput').files[0]; $('importSavesInput').value = '';
  if (!f) return;
  if (!worker) { status('Start a game first, then import in-game saves.', 'warn'); return; }
  if (!confirm('Import in-game saves? Matching save files in this browser get replaced.')) return;
  try {
    const r = await requestCommand('import-saves', { archive: new Uint8Array(await f.arrayBuffer()) }, 30000);
    status(`Imported ${r.files} save file(s) — restart the game to use them.`, 'good');
  } catch (e) { status('Import in-game saves failed: ' + e.message, 'bad'); }
});
$('importBtn').addEventListener('click', () => $('importInput').click());
$('importInput').addEventListener('change', async () => {
  const f = $('importInput').files[0];
  if (!f) return;
  try {
    const info = await store.importText(await f.text());
    status('Imported state into slot ' + (info.slot + 1) + ' for game ' + info.gameId +
           (info.gameId === gameId() ? '.' : ' — load that game to use it.') +
           ' Stored in ' + (info.storage === 'localStorage' ? 'localStorage.' : 'IndexedDB overflow.'), 'good');
  } catch (e) {
    status('Import failed: ' + e.message, 'warn');
  }
  renderSlots();
});


// A canvas whose control was transferred to the worker can never be used
// again — and cloneNode() of it inherits the transferred/placeholder state
// in Chrome, so getContext()/transferControlToOffscreen() on the clone
// throw "Cannot get context from a canvas that has transferred its control
// to offscreen" (Jaspy hit this via Clear shader cache + restart,
// 2026-12-19). Always swap in a brand-new element instead.
function freshCanvas() {
  const fresh = document.createElement('canvas');
  fresh.id = canvas.id;
  fresh.className = canvas.className;
  fresh.width = 400;
  fresh.height = 480;
  fresh.tabIndex = -1;
  fresh.setAttribute('aria-label', canvas.getAttribute('aria-label') || 'Nintendo 3DS top and bottom screens');
  canvas.replaceWith(fresh);
  canvas = fresh;
  bindCanvas();
  return fresh;
}

/* ---------------- crash recovery / restart / renderer ---------------- */
function showCrashBar(text) {
  $('crashText').textContent = text;
  $('crashBar').hidden = false;
}
function hideCrashBar() { $('crashBar').hidden = true; }
function updateRendererBtn() {
  $('rendererBtn').textContent = 'Renderer: ' + (useSw ? 'Software (slow)' : 'WebGL2 (GPU)');
}
// Restart the SAME game in-page: terminate the worker, swap in a fresh
// canvas (the old one was transferred to the worker as OffscreenCanvas and
// cannot be transferred twice), and boot the same File object again.
// Stored saves/states in browser storage are untouched.
async function restartGame(swOverride) {
  if (restartInProgress) { log('[web3ds] restart already in progress — ignoring duplicate'); return; }
  if (!currentFile) { status('Load a game first.', 'warn'); return; }
  restartInProgress = true;
  try { await restartGameInner(swOverride); } finally { restartInProgress = false; }
}
async function restartGameInner(swOverride) {
  if (swOverride !== undefined) {
    useSw = !!swOverride;
    localStorage.setItem('web3ds:v1:renderer', useSw ? 'sw' : 'gl');
  }
  const file = currentFile;
  const crashed = workerCrashShown;
  if (crashed) {
    // v45: a crashed worker cannot sync saves or ack shutdown — asking it
    // only burned 5 s + 1.5 s and logged a scary TIMEOUT. Terminate it,
    // settle longer so Chrome frees its contexts/memory, and boot the
    // replacement low-memory (512 MB) instead of another 1 GB reservation.
    log('[web3ds] restarting after crash: skipping sync/shutdown (worker already dead), low-memory boot');
    crashRestartLowMemory = true;
  } else {
    try { if (worker) await requestCommand('sync-saves', {}, 5000); } catch { /* slow worker: saves already synced periodically */ }
    await shutdownWorker(); // lose GL contexts explicitly (diag7)
  }
  // v44: drop every reference to the old core's shared memory BEFORE the
  // new worker allocates its own. The audio worklet held the whole 1 GB
  // buffer and the page held `memory`, so a renderer switch/restart could
  // OOM-trap the new worker at boot with no message.
  try { audioNode?.port.postMessage({ type: 'release' }); } catch { /* audio optional */ }
  audioStats = null;
  memory = null;
  base = 0;
  if (worker) worker.terminate();
  worker = null;
  // Diag8: give Chrome a beat to actually free the old worker's contexts
  // before the new worker asks for one (exhaustion "every time" on restart).
  // Software mode gets longer: its worker + shared memory are the big ones.
  await new Promise((r) => setTimeout(r, crashed ? 2500 : useSw ? 900 : 600));
  swCtx = null;
  swImage = null;
  lastSeq = 0;
  paused = false;
  $('pauseBtn').textContent = 'Pause';
  $('pauseBtn').disabled = true;
  $('muteBtn').disabled = true;
  failRequests('Restarting');
  resetInput();
  freshCanvas(); // NOT cloneNode: a clone of a transferred canvas stays transferred
  $('placeholder').style.display = 'none';
  log('[web3ds] restarting ' + file.name + ' (' + (useSw ? 'software renderer' : 'WebGL2 GPU') + ')…');
  await boot(file);
}
async function clearShaderCache(restart) {
  if (!worker) {
    status('Shader cache lives in the core storage — load a game first, then clear it (it applies on restart).', 'warn');
    return;
  }
  let cleared;
  try {
    ({ cleared } = await requestCommand('clear-shader-cache'));
  } catch (e) {
    status('Could not clear shader cache: ' + e.message, 'warn');
    return;
  }
  log('[web3ds] shader cache cleared: ' + (cleared.length ? cleared.join(', ') : '(already empty)'));
  status('Shader cache cleared (' + cleared.length + ' entries). Saves and states untouched.', 'good');
  if (restart) {
    try { await restartGame(); }
    catch (e) { status('Shader cache cleared, but restart failed: ' + e.message, 'warn'); }
  }
}

/* ---------------- page wiring ---------------- */
const drop = $('drop');
const fileInput = $('fileInput');
drop.addEventListener('click', () => fileInput.click());
drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') fileInput.click(); });
fileInput.addEventListener('change', () => { bootRung = 0; boot(fileInput.files[0]); });
for (const ev of ['dragover', 'dragenter'])
  drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); });
for (const ev of ['dragleave', 'drop'])
  drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); });
drop.addEventListener('drop', (e) => { bootRung = 0; boot(e.dataTransfer.files[0]); });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => e.preventDefault());

$('demoBtn').addEventListener('click', async () => {
  try {
    status('Loading included homebrew demo (Craftus Reloaded, MIT)…');
    // GitHub Pages build ships the demo base64-encoded as text; local builds
    // have the plain .3dsx. Prefer plain, fall back to decoding the .b64.
    let blob = null;
    const res = await fetch('./homebrew/craftus_reloaded.3dsx');
    if (res.ok && !(res.headers.get('content-type') || '').includes('text/html')) blob = await res.blob();
    if (!blob) {
      const b64 = await fetch('./homebrew/craftus_reloaded.3dsx.b64');
      if (!b64.ok) throw new Error('HTTP ' + b64.status);
      const bin = atob((await b64.text()).replace(/\s+/g, ''));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      blob = new Blob([bytes]);
    }
    boot(new File([blob], 'craftus_reloaded.3dsx'));
  } catch (e) {
    status('Could not load the demo: ' + e.message + ' — try a hard-refresh (Ctrl+Shift+R)', 'warn');
  }
});
$('pauseBtn').addEventListener('click', () => {
  paused = !paused;
  worker?.postMessage({ type: 'menu-pause', paused });
  $('pauseBtn').textContent = paused ? 'Resume' : 'Pause';
  if (audioCtx) (paused ? audioCtx.suspend() : audioCtx.resume()).catch(() => {});
  resetInput();
});
$('muteBtn').addEventListener('click', () => {
  muted = !muted;
  $('muteBtn').textContent = muted ? 'Unmute' : 'Mute';
  audioNode?.port.postMessage({ type: 'mute', muted });
  if (!muted) ensureAudio();
});
$('fsBtn').addEventListener('click', () => {
  const el = $('screenWrap');
  if (document.fullscreenElement) document.exitFullscreen();
  else el.requestFullscreen?.();
});
async function copyShaderReport() {
  if (!shaderReport) {
    status('No shader failure captured yet — the report fills in if a GPU shader fails to compile/link.', 'muted');
    return;
  }
  const text = 'Web3DS shader report\npage: ' + location.href + '\nua: ' + navigator.userAgent +
    '\n\n' + shaderReport;
  try {
    await navigator.clipboard.writeText(text);
    status('Shader report copied (' + Math.round(text.length / 1024) + ' KB) — paste it in chat.', 'good');
  } catch {
    // Clipboard API can be blocked; fall back to a download.
    download('web3ds-shader-report.txt', text);
    status('Clipboard blocked, so the shader report downloaded as web3ds-shader-report.txt instead.', 'warn');
  }
}
$('restartBtn').addEventListener('click', () => restartGame());
$('crashCopyBtn').addEventListener('click', copyShaderReport);
$('copyShaderBtn').addEventListener('click', copyShaderReport);
$('copyLogBtn').addEventListener('click', async () => {
  const text = 'Web3DS log v' + EXPECTED_VERSION + '\npage: ' + location.href + '\nua: ' + navigator.userAgent +
    '\nstatus: ' + $('status').textContent +
    '\npreflight: count=' + preflightCount + ' passed=' + preflightPassed +
    '\nladder: rung=' + bootRung + '/' + LADDER_MAX + ' stable=' + bootStable + ' lastStage=' + lastBootStage +
    '\naudio: ' + (audioStats ? JSON.stringify(audioStats) : 'no stats') +
    (memory ? ' dropped=' + readI('audioDropped') + ' producedFrames=' + readI('audioFrames') : '') +
    '\n\n' + logLines.join('\n');
  try { await navigator.clipboard.writeText(text); status('Log copied — paste it in chat.', 'good'); }
  catch { download('web3ds-log.txt', text); status('Clipboard blocked, log downloaded as web3ds-log.txt.', 'warn'); }
});
$('crashRestartBtn').addEventListener('click', () => restartGame());
{ const cb = $('autoRestartChk');
  if (cb) { cb.checked = localStorage.getItem('web3ds:v1:auto-restart') === '1';
    cb.addEventListener('change', () => {
      localStorage.setItem('web3ds:v1:auto-restart', cb.checked ? '1' : '0');
      log('[web3ds] auto-restart after crash: ' + (cb.checked ? 'ON (once per boot)' : 'off'));
    }); } }
$('crashSwBtn').addEventListener('click', () => restartGame(true));
$('crashCacheBtn').addEventListener('click', () => clearShaderCache(true));
$('clearCacheBtn').addEventListener('click', () => {
  if (confirm('Clear the shader cache? The next boot recompiles shaders (brief stutter). Saves and states are not touched.'))
    clearShaderCache(!!currentFile);
});
$('rendererBtn').addEventListener('click', async () => {
  const next = !useSw;
  if (currentFile && worker) {
    if (confirm('Switch to the ' + (next ? 'software renderer (slower, bypasses GPU shader issues)' : 'WebGL2 GPU renderer (fast)') +
                ' and restart the game?')) await restartGame(next);
  } else {
    useSw = next;
    localStorage.setItem('web3ds:v1:renderer', useSw ? 'sw' : 'gl');
    updateRendererBtn();
    status('Renderer for the next game: ' + (useSw ? 'software (slow)' : 'WebGL2 GPU') + '.', 'muted');
  }
});
$('cpuSelect').addEventListener('change', () => {
  localStorage.setItem('web3ds:v1:cpu', $('cpuSelect').value);
  status('CPU clock ' + $('cpuSelect').value + '% applies on the next restart/boot.', 'muted');
});
$('changeBtn').addEventListener('click', async () => {
  if (!confirm('Change game? The page reloads (in-game saves and states already saved stay in browser storage).')) return;
  try { if (worker) await requestCommand('sync-saves'); } catch { /* reload anyway */ }
  await shutdownWorker(); // free GL contexts before the reload (diag7)
  if (worker) worker.terminate();
  location.reload();
});
addEventListener('pagehide', () => {
  resetInput();
  if (worker) {
    worker.postMessage({ type: 'sync' });
    worker.postMessage({ type: 'shutdown' }); // best-effort context release
  }
});
const savedCpu = localStorage.getItem('web3ds:v1:cpu');
if (savedCpu && [...$('cpuSelect').options].some((o) => o.value === savedCpu)) $('cpuSelect').value = savedCpu;
updateRendererBtn();
const settings = JSON.parse(localStorage.getItem('web3ds:v1:settings') || '{}');
if (settings.thumbnails === false) $('thumbToggle').checked = false;
$('thumbToggle').addEventListener('change', () => {
  localStorage.setItem('web3ds:v1:settings', JSON.stringify({ thumbnails: $('thumbToggle').checked }));
});
if (!crossOriginIsolated)
  status('Heads-up: this page is not cross-origin isolated yet, so the core cannot start. ' +
         'It should reload itself in a moment — if it does not, hard-refresh with Ctrl+Shift+R.', 'warn');
renderSlots();
