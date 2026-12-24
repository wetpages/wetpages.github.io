// Controller setup panel (Wii-only): live gamepad readout + press-to-map
// calibration of a VEX V5 / any pad as a Wii Remote, deadzone, and the
// frontend Wii Remote state (window.__webwiiWiimote), sent to the core
// every frame via SetWiimoteState (Phase 4 rebuilt core).
import { WIIMOTE_CONTROLS, WIIMOTE_AXES, applyWiimotePadMapping, capturePadInput,
  padSnapshot, defaultWiimoteMappingFor, wiimoteStandardMapping,
  wiimoteVexGuessMapping, loadWiimotePadMapping, saveWiimotePadMapping,
  isVexPad, wiimoteFromInputs, nunchukFromInputs, loadOrientation,
  saveOrientation, rotatePressedForOrientation, loadShakeTarget,
  saveShakeTarget, toggleShakeTarget, toggleOrientation, routeShake } from "./controller.js";
import { mapPointer, applyRelativeMovement, CENTER_POINTER } from "./pointer-map.js";

const $ = id => document.getElementById(id);
const LABELS = { A:"A", B:"B (trigger)", "1":"1", "2":"2", PLUS:"+", MINUS:"−",
  HOME:"Home", D_UP:"D-Pad ↑", D_DOWN:"D-Pad ↓", D_LEFT:"D-Pad ←",
  D_RIGHT:"D-Pad →", SHAKE:"Shake", SHAKE_UP:"Shake ↑", SHAKE_DOWN:"Shake ↓",
  SHAKE_LEFT:"Shake ←", SHAKE_RIGHT:"Shake →", SHAKE_FORWARD:"Shake fwd", SHAKE_BACK:"Shake back", tiltX:"Tilt ↔", tiltY:"Tilt ↕" };
let mapping = loadWiimotePadMapping();
let capturing = null; // {kind:'button'|'axis', name, baseline}
const keys = new Set(); const nunchukKeys = new Set(); const mousePressed = new Set(); let mouse = null;
const codeToButton = new Map();

// Keyboard Wii Remote buttons follow the remappable binds saved by
// js/app.js (wiimote_* ids), falling back to the defaults.
const KEY_IDS = { wiimote_a:"A", wiimote_a_click:"A", wiimote_b:"B", wiimote_1:"1", wiimote_2:"2",
  wiimote_plus:"PLUS", wiimote_minus:"MINUS", wiimote_home:"HOME",
  wiimote_up:"D_UP", wiimote_down:"D_DOWN", wiimote_left:"D_LEFT",
  wiimote_right:"D_RIGHT", wiimote_shake:"SHAKE",
  wiimote_shake_up:"SHAKE_UP", wiimote_shake_down:"SHAKE_DOWN",
  wiimote_shake_left:"SHAKE_LEFT", wiimote_shake_right:"SHAKE_RIGHT",
  wiimote_shake_forward:"SHAKE_FORWARD", wiimote_shake_back:"SHAKE_BACK" };
const NUNCHUK_KEY_IDS = { nunchuk_up:"NC_UP", nunchuk_down:"NC_DOWN", nunchuk_left:"NC_LEFT",
  nunchuk_right:"NC_RIGHT", nunchuk_c:"NC_C", nunchuk_z:"NC_Z", nunchuk_shake:"NC_SHAKE",
  nunchuk_tilt_left:"NC_TILT_LEFT", nunchuk_tilt_right:"NC_TILT_RIGHT" };
const NUNCHUK_KEY_DEFAULTS = { KeyW:"NC_UP", KeyS:"NC_DOWN", KeyA:"NC_LEFT", KeyD:"NC_RIGHT",
  KeyC:"NC_C", ShiftLeft:"NC_Z", KeyV:"NC_SHAKE", KeyQ:"NC_TILT_LEFT", KeyE:"NC_TILT_RIGHT" };
function nunchukKeyButton(code) {
  try {
    const saved = JSON.parse(localStorage.getItem("webwii:v1:keybinds") || "{}");
    for (const [id, btn] of Object.entries(NUNCHUK_KEY_IDS))
      if (saved[id] === code) return btn;
    if (Object.keys(NUNCHUK_KEY_IDS).some(id => saved[id])) return null;
  } catch {}
  return NUNCHUK_KEY_DEFAULTS[code] || null;
}
const KEY_DEFAULTS = { KeyX:"A", KeyZ:"B", Digit1:"1", Digit2:"2", Equal:"PLUS",
  Minus:"MINUS", KeyH:"HOME", ArrowUp:"D_UP", ArrowDown:"D_DOWN",
  ArrowLeft:"D_LEFT", ArrowRight:"D_RIGHT", Space:"SHAKE",
  KeyI:"SHAKE_UP", KeyK:"SHAKE_DOWN", KeyJ:"SHAKE_LEFT", KeyL:"SHAKE_RIGHT",
  KeyU:"SHAKE_FORWARD", KeyO:"SHAKE_BACK" };
function keyButton(code) {
  try {
    const saved = JSON.parse(localStorage.getItem("webwii:v1:keybinds") || "{}");
    for (const [id, btn] of Object.entries(KEY_IDS))
      if (saved[id] === code) return btn;
    // Remapped set wins, except ids added after the save (shake dirs)
    // keep their defaults until rebound.
    const dflt = KEY_DEFAULTS[code];
    if (dflt) { const id = Object.keys(KEY_IDS).find(k => KEY_IDS[k] === dflt);
      if (id && !saved[id]) return dflt; }
    if (Object.keys(KEY_IDS).some(id => saved[id])) return null;
  } catch {}
  return KEY_DEFAULTS[code] || null;
}

function applyDeadzonePad(v) { return Math.abs(v) < 0.18 ? 0 : v; }
function currentPad() {
  const pads = [...(navigator.getGamepads?.() || [])].filter(Boolean);
  return pads.find(p => isVexPad(p.id)) || pads[0] || null;
}
function ensureMapping(pad) {
  if (!mapping && pad) mapping = defaultWiimoteMappingFor(pad);
  return mapping;
}
function renderMap() {
  const el = $("padMapList"); if (!el) return;
  el.innerHTML = "";
  for (const name of WIIMOTE_CONTROLS) {
    const b = document.createElement("button");
    b.textContent = `${LABELS[name]}: button ${mapping?.buttons?.[name] ?? "—"}`;
    b.onclick = () => startCapture("button", name);
    el.append(b);
  }
  for (const name of WIIMOTE_AXES) {
    const a = mapping?.axes?.[name];
    const b = document.createElement("button");
    b.textContent = `${LABELS[name]}: axis ${a?.axis ?? "—"}${a?.dir < 0 ? " (inv)" : ""}`;
    b.onclick = () => startCapture("axis", name);
    el.append(b);
  }
}
function startCapture(kind, name) {
  const pad = currentPad();
  capturing = { kind, name, baseline: padSnapshot(pad) };
  $("padStatus").textContent = kind === "button"
    ? `Press the controller button for Wii Remote ${LABELS[name]}… (Esc cancels)`
    : `Push the stick for Wii Remote ${LABELS[name]}… (Esc cancels)`;
}
addEventListener("keydown", e => {
  if (e.code === "Escape") capturing = null;
  if (/INPUT|TEXTAREA|SELECT/.test(e.target?.tagName || "")) return;
  const wm = keyButton(e.code);
  if (wm) { keys.add(wm); codeToButton.set(e.code, wm); }
  const nc = nunchukKeyButton(e.code);
  if (nc) nunchukKeys.add(nc);
});
addEventListener("keyup", e => {
  const wm = codeToButton.get(e.code) || keyButton(e.code);
  if (wm) keys.delete(wm);
  codeToButton.delete(e.code);
  const nc = nunchukKeyButton(e.code);
  if (nc) nunchukKeys.delete(nc);
});
addEventListener("blur", () => { keys.clear(); nunchukKeys.clear(); mousePressed.clear(); codeToButton.clear(); });
// Pointer: starts dead center. Default mode is pointer-lock calibration
// (Jaspy: "moves your mouse to the middle in the beginning and puts the
// wii thing in the middle") — browsers can't move the OS mouse, so
// clicking the game locks it and relative movement runs from center,
// exactly 1:1 (no gain/nudge: those caused drift in all directions).
// Esc unlocks (browser built-in). Absolute mode is the fallback toggle.
let orientation = loadOrientation();
globalThis.__webwiiOrientation = orientation;
function applyOrientation() {
  globalThis.__webwiiOrientation = orientation;
  document.body?.classList?.toggle("wiimote-horizontal", orientation === "horizontal");
  const sel = $("orientationSelect"); if (sel) sel.value = orientation;
  const btn = $("orientationToggleBtn");
  if (btn) { const h = orientation === "horizontal";
    btn.textContent = h ? "🎮 Remote: ↔ Horizontal" : "🎮 Remote: ↕ Vertical";
    btn.setAttribute("aria-pressed", String(h)); }
  const note = $("orientationNote");
  if (note) note.textContent = orientation === "horizontal"
    ? "Sideways: D-pad arrows stay screen-relative, gravity rotated — games see a sideways remote."
    : "Upright: point at the screen, D-pad as printed.";
}
function setOrientation(o) {
  orientation = saveOrientation(o); applyOrientation();
  window.__webwiiLog?.add("info", `[wiimote] orientation -> ${orientation}`);
}
$("orientationSelect")?.addEventListener("change", e => setOrientation(e.target.value));
// Visible button (not just the Controls select): tap = sideways/upright.
$("orientationToggleBtn")?.addEventListener("click", () => setOrientation(toggleOrientation(orientation)));
applyOrientation();
// Shake target: Space + I/K/J/L/U/O shake the selected device.
let shakeTarget = loadShakeTarget();
function applyShakeTarget() {
  globalThis.__webwiiShakeTarget = shakeTarget;
  const btn = $("shakeTargetBtn");
  if (btn) { const nc = shakeTarget === "nunchuk";
    btn.textContent = nc ? "🫨 Shake: 🥊 Nunchuk" : "🫨 Shake: 🎮 Wii Remote";
    btn.setAttribute("aria-pressed", String(nc)); }
}
function setShakeTarget(t) {
  shakeTarget = saveShakeTarget(t); applyShakeTarget();
  window.__webwiiLog?.add("info", `[shake] shake keys now shake the ${shakeTarget === "nunchuk" ? "Nunchuk" : "Wii Remote"}`);
}
$("shakeTargetBtn")?.addEventListener("click", () => setShakeTarget(toggleShakeTarget(shakeTarget)));
applyShakeTarget();
// gpu57: Reverse Nunchuk stick toggle (button + hotkey M, persisted).
// Default Normal (gpu57 fixed W=up); Reversed flips both stick axes.
// gpu61: this block was inserted INSIDE setShakeTarget(), so
// nunchukReversed was function-scoped and tick() threw ReferenceError
// every frame, killing pointer/diag publishing. Top-level now.
let nunchukReversed = false;
try { nunchukReversed = localStorage.getItem("webwii:v1:nunchuk-reversed") === "1"; } catch {}
function applyNunchukReverse() {
  globalThis.__webwiiNunchukReversed = nunchukReversed;
  const btn = $("nunchukReverseBtn");
  if (btn) { btn.textContent = nunchukReversed ? "🥊 Nunchuk: Reversed" : "🥊 Nunchuk: Normal";
    btn.setAttribute("aria-pressed", String(nunchukReversed)); }
}
function setNunchukReversed(v) {
  nunchukReversed = !!v;
  try { localStorage.setItem("webwii:v1:nunchuk-reversed", nunchukReversed ? "1" : "0"); } catch {}
  applyNunchukReverse();
  window.__webwiiLog?.add("info", `[nunchuk] stick ${nunchukReversed ? "REVERSED" : "normal"}`);
}
$("nunchukReverseBtn")?.addEventListener("click", () => setNunchukReversed(!nunchukReversed));
applyNunchukReverse();
// Remappable hotkeys (🎮 Controls > Hotkeys): T = orientation, N = shake
// target by default. Saved binds win; defaults apply until rebound.
const HOTKEY_DEFAULTS = { toggle_orientation: "KeyT", swap_shake_target: "KeyN", reverse_nunchuk: "KeyM" };
function hotkeyAction(code) {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem("webwii:v1:keybinds") || "{}"); } catch {}
  for (const [id, dflt] of Object.entries(HOTKEY_DEFAULTS))
    if ((saved[id] || dflt) === code) return id;
  return null;
}
addEventListener("keydown", e => {
  if (e.repeat || window.__webwiiListeningBind) return;
  if (/INPUT|TEXTAREA|SELECT/.test(e.target?.tagName || "")) return;
  const action = hotkeyAction(e.code);
  if (!action) return;
  e.preventDefault();
  if (action === "toggle_orientation") setOrientation(toggleOrientation(orientation));
  else if (action === "reverse_nunchuk") setNunchukReversed(!nunchukReversed);
  else setShakeTarget(toggleShakeTarget(shakeTarget));
});
let pointerMode = "locked";
try {
  if (localStorage.getItem("webwii:v1:pointer-mode") === "absolute") pointerMode = "absolute";
  localStorage.removeItem("webwii:v1:pointer-calib"); // old nudge/range = drift
} catch {}
mouse = { ...CENTER_POINTER };
// gpu55: pointer sensitivity slider (persisted, default 1.0x)
let pointerSens = 1;
try { const v = parseFloat(localStorage.getItem("webwii:v1:pointer-sens")); if (v>=0.2&&v<=3) pointerSens=v; } catch {}
const sensEl = $("pointerSens"), sensVal = $("pointerSensVal");
if (sensEl) { sensEl.value = pointerSens; if (sensVal) sensVal.textContent = pointerSens.toFixed(1)+"x";
  sensEl.addEventListener("input", () => { pointerSens = Math.min(3,Math.max(0.2,Number(sensEl.value)||1));
    if (sensVal) sensVal.textContent = pointerSens.toFixed(1)+"x";
    try { localStorage.setItem("webwii:v1:pointer-sens", String(pointerSens)); } catch {} }); }
// gpu58: resolve the canvas dynamically and listen on the viewport/document.
// The host can REPLACE the canvas node (OffscreenCanvas fallback), which
// orphaned listeners bound to the old element — pointer/click/lock all dead.
// Also: if pointer-lock is unavailable/fails, absolute mouse mapping still
// drives the pointer (no click-to-lock gate), and click no longer recenters.
const screenEl = () => document.getElementById("screen");
const viewportEl = () => document.querySelector(".screen-viewport");
const promptEl = $("pointerLockPrompt");
const modeEl = $("pointerModeSelect");
// gpu59: any locked element counts. The host can replace the canvas node,
// so comparing against the current #screen missed a live lock and the
// handler fell through to absolute mapping with clientX/Y frozen at the
// lock point (the middle) — pointer stuck center while mouse was locked.
const isLocked = () => !!document.pointerLockElement;
function updatePrompt() {
  if (promptEl) promptEl.hidden = !(pointerMode === "locked" && !isLocked() && window.__webwiiGameStarted);
}
window.__webwiiCenterPointer = () => {
  window.__webwiiGameStarted = true;
  mouse = { ...CENTER_POINTER };
  updatePrompt();
};
if (modeEl) {
  modeEl.value = pointerMode;
  modeEl.addEventListener("change", () => {
    pointerMode = modeEl.value === "absolute" ? "absolute" : "locked";
    try { localStorage.setItem("webwii:v1:pointer-mode", pointerMode); } catch {}
    if (pointerMode === "absolute" && isLocked()) document.exitPointerLock();
    mouse = { ...CENTER_POINTER }; updatePrompt();
  });
}
function clickIsA() {
  try { const saved = JSON.parse(localStorage.getItem("webwii:v1:keybinds") || "{}");
    return !saved.wiimote_a_click || saved.wiimote_a_click === "MouseLeft"; } catch { return true; }
}
function inViewport(e) {
  const v = viewportEl();
  return !!v && (e.target === v || v.contains(e.target));
}
function absoluteMap(e) {
  const el = screenEl(); if (!el) return;
  const mp = mapPointer(e.clientX, e.clientY, el.getBoundingClientRect());
  mouse = mp ? { x: Math.min(1,Math.max(0,0.5+(mp.x-0.5)*pointerSens)), y: Math.min(1,Math.max(0,0.5+(mp.y-0.5)*pointerSens)) } : mouse;
}
document.addEventListener("pointerdown", e => {
  if (!inViewport(e)) return;
  if (e.button === 0 && clickIsA()) mousePressed.add("A");
  absoluteMap(e); // pointer lands where clicked, even before lock
  if (pointerMode === "locked" && !isLocked()) {
    const el = screenEl();
    try {
      const r = el?.requestPointerLock?.({ unadjustedMovement: true }) ?? el?.requestPointerLock?.();
      r?.catch?.(() => { try { el.requestPointerLock()?.catch?.(() =>
        window.__webwiiLog?.add("info", "[pointer] pointer-lock failed — absolute mouse pointer active")); } catch {} });
    } catch { window.__webwiiLog?.add("info", "[pointer] pointer-lock unavailable — absolute mouse pointer active"); }
  }
});
addEventListener("pointerup", e => { if (e.button === 0) mousePressed.delete("A"); });
addEventListener("pointercancel", () => mousePressed.delete("A"));
let _lockMoveLogged = false;
document.addEventListener("pointerlockchange", () => { _lockMoveLogged = false;
  if (isLocked()) window.__webwiiLog?.add("info", "[pointer] mouse locked — move to point, Esc unlocks");
  updatePrompt();
});
// gpu59: pointer-lock movement comes from mousemove (the canonical
// Pointer Lock event); PointerEvent movementX/Y is unreliable/zero in
// some Chrome paths, which left the Wii pointer locked in the middle.
// Sum coalesced events so fast moves aren't dropped. pointermove now
// only handles the unlocked absolute mapping (no double-counting).
document.addEventListener("mousemove", e => {
  if (!isLocked()) return;
  const el = screenEl() || viewportEl(); if (!el) return;
  let dx = e.movementX || 0, dy = e.movementY || 0;
  try {
    const coalesced = e.getCoalescedEvents?.();
    if (coalesced?.length > 1) {
      dx = coalesced.reduce((a, c) => a + (c.movementX || 0), 0);
      dy = coalesced.reduce((a, c) => a + (c.movementY || 0), 0);
    }
  } catch {}
  if (!dx && !dy) return;
  mouse = applyRelativeMovement(mouse || CENTER_POINTER, dx, dy, el.getBoundingClientRect(), undefined, pointerSens);
  if (!_lockMoveLogged) { _lockMoveLogged = true;
    window.__webwiiLog?.add("info", `[pointer] locked movement dx=${dx} dy=${dy} -> ${mouse.x.toFixed(2)},${mouse.y.toFixed(2)} (gpu59)`); }
});
document.addEventListener("pointermove", e => {
  if (!isLocked() && inViewport(e)) {
    absoluteMap(e); // locked mode too: pointer works before/without lock
  }
});
// gpu60: pointer channel select + diagnostic overlay showing exact
// coords/bytes/mask sent to core (screenshot proves which stage dies).
const chanEl = $("pointerChannelSelect");
try { if (chanEl) chanEl.value = localStorage.getItem("webwii:v1:pointer-channel") || "both"; } catch {}
chanEl?.addEventListener("change", () => { try { localStorage.setItem("webwii:v1:pointer-channel", chanEl.value); } catch {}
  window.__webwiiLog?.add("info", `[pointer] channel -> ${chanEl.value} (gpu60)`); });
const diagEl = document.createElement("div");
diagEl.id = "pointerDiagOverlay";
diagEl.style.cssText = "position:fixed;left:10px;bottom:10px;z-index:9998;background:#000c;color:#0f0;font:700 14px monospace;padding:8px 12px;border:2px solid #0f0;border-radius:8px;pointer-events:none;white-space:pre";
document.body.appendChild(diagEl);
const diagToggle = $("pointerDiagToggle");
setInterval(() => {
  const d = window.__webwiiPointerDiag, wm = window.__webwiiWiimote;
  diagEl.style.display = (!diagToggle || diagToggle.checked) ? "" : "none";
  if (!d) { diagEl.textContent = "🖱 pointer diag: no input sent yet"; return; }
  const bits = [16,17,18,19].map(i => (d.mask >> i) & 1).join("");
  diagEl.textContent = `🖱 mouse ${wm?.pointer?.visible ? wm.pointer.x.toFixed(2)+","+wm.pointer.y.toFixed(2) : "-"} locked=${isLocked()}\n` +
    `sent pointerX=${d.pointerX} pointerY=${d.pointerY} chan=${d.channel}\n` +
    `cStick=${d.cStickX},${d.cStickY} C_STICK bits(U/D/L/R)=${bits} mask=0x${d.mask.toString(16)}`;
}, 250);
document.addEventListener("pointerleave", e => {
  if (pointerMode === "absolute" && inViewport(e)) mouse = null;
}, true);

let _lastDomAt = 0; // gpu51: DOM text writes 4x/s, state publish every RAF
function tick() {
  requestAnimationFrame(tick); // gpu61: schedule FIRST so one error can never kill the input loop
  const _domDue = performance.now() - _lastDomAt >= 250;
  if (_domDue) _lastDomAt = performance.now();
  const pad = currentPad();
  const status = $("padStatus"), live = $("padLive"), wmEl = $("wiimoteLive");
  if (_domDue && status && !capturing) {
    status.textContent = pad
      ? `🎮 ${pad.id} — ${pad.buttons.length} buttons, ${pad.axes.length} axes${isVexPad(pad.id) ? " (VEX V5)" : ""} → Wii Remote`
      : "No controller yet — plug in / pair the VEX V5 controller and press any button.";
  }
  let padPressed = new Set(), tilt = null;
  if (pad) {
    ensureMapping(pad);
    if (capturing) {
      const hit = capturePadInput(pad, capturing.baseline);
      if (hit && ((capturing.kind === "button" && hit.type === "button") ||
                  (capturing.kind === "axis" && hit.type === "axis"))) {
        if (capturing.kind === "button") mapping.buttons[capturing.name] = hit.index;
        else mapping.axes[capturing.name] = { axis: hit.index, dir: hit.dir };
        mapping.id = pad.id;
        saveWiimotePadMapping(mapping); capturing = null; renderMap();
      }
    }
    const r = applyWiimotePadMapping(pad, mapping);
    padPressed = r.pressed; tilt = r.tilt;
    if (_domDue && live) {
      live.textContent =
        `buttons: ${pad.buttons.map((b,i)=>b.pressed?i:"").filter(x=>x!=="").join(" ")||"-"} | ` +
        `axes: ${pad.axes.map(a=>a.toFixed(2)).join(" ")} | Wii Remote pressed: ${[...r.pressed].join(" ")||"-"}`;
    }
  }
  // Always publish the frontend Wii Remote state (keyboard/mouse work
  // with no pad plugged in), ready for the core export when it lands.
  const wm = wiimoteFromInputs({ mouse, keys: new Set([...keys, ...mousePressed]), padPressed, tilt });
  wm.orientation = orientation;
  wm.pressed = rotatePressedForOrientation(wm.pressed, orientation);
  const padStick = pad ? { x: applyDeadzonePad(pad.axes?.[0] ?? 0), y: applyDeadzonePad(pad.axes?.[1] ?? 0) } : null;
  const ncState = nunchukFromInputs({ keys: nunchukKeys, padStick });
  if (nunchukReversed) { ncState.stickX = -ncState.stickX; ncState.stickY = -ncState.stickY; }
  routeShake(wm, ncState, shakeTarget);
  globalThis.__webwiiNunchuk = ncState;
  globalThis.__webwiiWiimote = wm;
  if (_domDue && wmEl) wmEl.textContent =
    `pointer ${wm.pointer.visible ? wm.pointer.x.toFixed(2)+","+wm.pointer.y.toFixed(2) : "-"} · ` +
    `buttons ${[...wm.pressed].join(" ")||"-"} · tilt ${wm.tilt.x.toFixed(2)},${wm.tilt.y.toFixed(2)} ` +
    `(sent to the core)`;
}
$("padResetStandard")?.addEventListener("click", () => { mapping = saveWiimotePadMapping(wiimoteStandardMapping(currentPad()?.id||"")); renderMap(); });
$("padResetVex")?.addEventListener("click", () => { mapping = saveWiimotePadMapping(wiimoteVexGuessMapping(currentPad()?.id||"")); renderMap(); });
$("padDeadzone")?.addEventListener("input", e => {
  ensureMapping(currentPad()); if (!mapping) return;
  mapping.deadzone = Number(e.target.value); saveWiimotePadMapping(mapping);
  $("padDeadzoneVal").textContent = mapping.deadzone.toFixed(2);
});
if (mapping && $("padDeadzone")) { $("padDeadzone").value = mapping.deadzone ?? 0.18;
  $("padDeadzoneVal").textContent = (mapping.deadzone ?? 0.18).toFixed(2); }
renderMap();
requestAnimationFrame(tick);
