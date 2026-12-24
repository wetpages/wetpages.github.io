// WebWii controller layer (Wii-only UI): any Gamepad API pad (incl. VEX
// V5 controller, which presents as a USB/Bluetooth HID gamepad) is
// calibrated in the UI as a Wii Remote, feeding the frontend wiimote
// layer below (window.__webwiiWiimote). The GC mapping functions further
// down are internal only — src/input.js still feeds that pad state to
// the core host, whose input IDs must not change — and are not shown
// anywhere in the UI.
export const PADMAP_STORE = "webwii:v1:padmap";
export const GC_CONTROLS = ["A","B","X","Y","START","L","R","Z","D_UP","D_DOWN","D_LEFT","D_RIGHT"];
export const GC_AXES = ["stickX","stickY","cStickX","cStickY"];

export function isVexPad(id = "") { return /vex/i.test(String(id)); }

export function standardMapping(id = "") {
  return { id, deadzone: 0.18,
    buttons: { A:0, B:1, X:2, Y:3, L:4, R:5, Z:8, START:9, D_UP:12, D_DOWN:13, D_LEFT:14, D_RIGHT:15 },
    triggers: { L:6, R:7 },
    axes: { stickX:{axis:0,dir:1}, stickY:{axis:1,dir:1}, cStickX:{axis:2,dir:1}, cStickY:{axis:3,dir:1} } };
}
// VEX V5 guess: 2 sticks + 12 buttons (L1/L2/R1/R2, D-pad, X/A/Y/B).
// Exact HID order is unverified — press-to-map calibration fixes it.
export function vexGuessMapping(id = "") {
  const m = standardMapping(id);
  m.buttons = { A:1, B:3, X:0, Y:2, L:4, R:6, Z:5, START:7, D_UP:8, D_DOWN:9, D_LEFT:10, D_RIGHT:11 };
  m.triggers = {};
  return m;
}
export function defaultMappingFor(pad) {
  return isVexPad(pad?.id) ? vexGuessMapping(pad.id) : standardMapping(pad?.id || "");
}
export function loadPadMapping(storage = globalThis.localStorage) {
  try { const m = JSON.parse(storage?.getItem(PADMAP_STORE) || "null");
    return m && m.buttons && m.axes ? m : null; } catch { return null; }
}
export function savePadMapping(m, storage = globalThis.localStorage) {
  try { storage?.setItem(PADMAP_STORE, JSON.stringify(m)); } catch {}
  return m;
}
export function applyDeadzone(v, dz = 0.18) {
  if (!Number.isFinite(v) || Math.abs(v) < dz) return 0;
  return Math.sign(v) * (Math.abs(v) - dz) / (1 - dz);
}
// Returns {pressed:Set of GC names, axes:{stickX..:-1..1}, triggers:{L,R:0..1}}
export function applyPadMapping(pad, mapping) {
  const pressed = new Set(), axes = {}, triggers = { L:0, R:0 };
  if (!pad || !mapping) return { pressed, axes, triggers };
  for (const [name, idx] of Object.entries(mapping.buttons || {}))
    if (pad.buttons?.[idx]?.pressed) pressed.add(name);
  for (const [name, idx] of Object.entries(mapping.triggers || {})) {
    triggers[name] = pad.buttons?.[idx]?.value ?? 0;
    if (triggers[name] >= 0.5) pressed.add(name);
  }
  for (const name of GC_AXES) {
    const a = mapping.axes?.[name];
    axes[name] = a ? applyDeadzone((pad.axes?.[a.axis] ?? 0) * (a.dir || 1), mapping.deadzone ?? 0.18) : 0;
  }
  const t = 0.55;
  if (axes.stickY <= -t) pressed.add("STICK_UP"); if (axes.stickY >= t) pressed.add("STICK_DOWN");
  if (axes.stickX <= -t) pressed.add("STICK_LEFT"); if (axes.stickX >= t) pressed.add("STICK_RIGHT");
  if (axes.cStickY <= -t) pressed.add("C_STICK_UP"); if (axes.cStickY >= t) pressed.add("C_STICK_DOWN");
  if (axes.cStickX <= -t) pressed.add("C_STICK_LEFT"); if (axes.cStickX >= t) pressed.add("C_STICK_RIGHT");
  return { pressed, axes, triggers };
}
// Calibration capture: first button pressed / axis deflected past 0.6
// that wasn't already active in `baseline`.
export function capturePadInput(pad, baseline = { buttons: [], axes: [] }) {
  if (!pad) return null;
  for (let i = 0; i < (pad.buttons?.length || 0); i++)
    if (pad.buttons[i]?.pressed && !baseline.buttons?.[i]) return { type: "button", index: i };
  for (let i = 0; i < (pad.axes?.length || 0); i++) {
    const v = pad.axes[i] ?? 0, b = baseline.axes?.[i] ?? 0;
    if (Math.abs(v) > 0.6 && Math.abs(b) <= 0.6) return { type: "axis", index: i, dir: Math.sign(v) || 1 };
  }
  return null;
}
export function padSnapshot(pad) {
  return { buttons: [...(pad?.buttons || [])].map(b => !!b?.pressed),
           axes: [...(pad?.axes || [])] };
}

// --- Wii Remote frontend emulation ---
// HONEST LIMIT: the wasm-dolphin core contains WiimoteEmu, but the host
// exports only GC SetInputMask/SetInputState — there is NO export to
// feed Wii Remote state into the core yet (core rebuild pending). This
// state is tracked/displayed in the frontend (pointer=mouse,
// buttons=keys/pad calibration, tilt=pad axes, shake=button/key) and
// does NOT reach the game yet. It is shaped ready to hand to the core
// the moment that export lands.
export const SHAKE_DIRECTIONS = ["SHAKE_UP","SHAKE_DOWN","SHAKE_LEFT","SHAKE_RIGHT","SHAKE_FORWARD","SHAKE_BACK"];
export const WIIMOTE_BUTTONS = ["A","B","1","2","PLUS","MINUS","HOME","D_UP","D_DOWN","D_LEFT","D_RIGHT","SHAKE",...SHAKE_DIRECTIONS];
export const WIIMOTE_CONTROLS = WIIMOTE_BUTTONS;
export const WIIMOTE_AXES = ["tiltX","tiltY"];
export const WIIMOTE_PADMAP_STORE = "webwii:v1:wiimote-padmap";

export function wiimoteStandardMapping(id = "") {
  return { id, deadzone: 0.18,
    buttons: { A:0, B:1, "1":2, "2":3, SHAKE:4, MINUS:8, PLUS:9, HOME:16,
               D_UP:12, D_DOWN:13, D_LEFT:14, D_RIGHT:15 },
    axes: { tiltX:{axis:2,dir:1}, tiltY:{axis:3,dir:1} } };
}
// VEX V5 guess: 12 buttons (face X/A/Y/B, L1/L2/R1/R2, D-pad) mapped
// onto the Wii Remote. Exact HID order is unverified — press-to-map
// calibration fixes it.
export function wiimoteVexGuessMapping(id = "") {
  return { id, deadzone: 0.18,
    buttons: { A:1, B:3, "1":0, "2":2, MINUS:4, SHAKE:5, PLUS:6, HOME:7,
               D_UP:8, D_DOWN:9, D_LEFT:10, D_RIGHT:11 },
    axes: { tiltX:{axis:2,dir:1}, tiltY:{axis:3,dir:1} } };
}
export function defaultWiimoteMappingFor(pad) {
  return isVexPad(pad?.id) ? wiimoteVexGuessMapping(pad.id) : wiimoteStandardMapping(pad?.id || "");
}
export function loadWiimotePadMapping(storage = globalThis.localStorage) {
  try {
    const m = JSON.parse(storage?.getItem(WIIMOTE_PADMAP_STORE) || "null");
    if (m && m.buttons && m.axes) return m;
    // Migrate a pre-Wii-only calibration: A/B/D-pad button indices carry
    // over, the rest fall back to the standard Wii Remote defaults.
    const old = loadPadMapping(storage);
    if (old?.buttons) {
      const base = isVexPad(old.id) ? wiimoteVexGuessMapping(old.id) : wiimoteStandardMapping(old.id || "");
      for (const name of ["A","B","D_UP","D_DOWN","D_LEFT","D_RIGHT"])
        if (Number.isInteger(old.buttons[name])) base.buttons[name] = old.buttons[name];
      if (Number.isFinite(old.deadzone)) base.deadzone = old.deadzone;
      return base;
    }
  } catch {}
  return null;
}
export function saveWiimotePadMapping(m, storage = globalThis.localStorage) {
  try { storage?.setItem(WIIMOTE_PADMAP_STORE, JSON.stringify(m)); } catch {}
  return m;
}
// Returns {pressed:Set of Wii Remote names, tilt:{x,y}, shake:boolean}
export function applyWiimotePadMapping(pad, mapping) {
  const pressed = new Set(), tilt = { x: 0, y: 0 };
  if (!pad || !mapping) return { pressed, tilt, shake: false };
  for (const [name, idx] of Object.entries(mapping.buttons || {}))
    if (WIIMOTE_BUTTONS.includes(name) && pad.buttons?.[idx]?.pressed) pressed.add(name);
  const dz = mapping.deadzone ?? 0.18;
  const ax = mapping.axes?.tiltX, ay = mapping.axes?.tiltY;
  tilt.x = ax ? applyDeadzone((pad.axes?.[ax.axis] ?? 0) * (ax.dir || 1), dz) : 0;
  tilt.y = ay ? applyDeadzone((pad.axes?.[ay.axis] ?? 0) * (ay.dir || 1), dz) : 0;
  return { pressed, tilt, shake: pressed.has("SHAKE") };
}
export function createWiimoteState() {
  return { pointer: { x: 0.5, y: 0.5, visible: false }, pressed: new Set(),
           tilt: { x: 0, y: 0 }, shake: false, reachesCore: false };
}
export function wiimoteFromInputs({ mouse = null, keys = new Set(), padAxes = null,
                                    padPressed = new Set(), tilt = null } = {}) {
  const s = createWiimoteState();
  if (mouse) s.pointer = { x: mouse.x, y: mouse.y, visible: true };
  for (const b of WIIMOTE_BUTTONS) if (keys.has(b) || padPressed.has(b)) s.pressed.add(b);
  if (tilt) s.tilt = { x: tilt.x || 0, y: tilt.y || 0 };
  else if (padAxes) s.tilt = { x: padAxes.cStickX || 0, y: padAxes.cStickY || 0 };
  s.shake = s.pressed.has("SHAKE");
  s.shakeDirs = new Set(SHAKE_DIRECTIONS.filter(d => s.pressed.has(d)));
  return s;
}

// --- Orientation: vertical (pointing) vs horizontal (sideways) ---
// Sideways = remote rotated 90deg CCW (top/IR end pointing left, D-pad
// under left thumb, 1/2 on the right) like Mario Kart / NSMBW. Games
// detect it from the gravity vector, so accel axes rotate; D-pad keys
// stay screen-relative (ArrowUp = up on screen = physical D_RIGHT).
export const ORIENTATION_STORE = "webwii:v1:orientation";
export function loadOrientation(storage = globalThis.localStorage) {
  try { return storage?.getItem(ORIENTATION_STORE) === "horizontal" ? "horizontal" : "vertical"; }
  catch { return "vertical"; }
}
export function saveOrientation(o, storage = globalThis.localStorage) {
  const v = o === "horizontal" ? "horizontal" : "vertical";
  try { storage?.setItem(ORIENTATION_STORE, v); } catch {}
  return v;
}
const DPAD_ROTATE = { D_UP: "D_RIGHT", D_RIGHT: "D_DOWN", D_DOWN: "D_LEFT", D_LEFT: "D_UP" };
export function rotatePressedForOrientation(pressed, orientation) {
  if (orientation !== "horizontal") return new Set(pressed);
  return new Set([...pressed].map(b => DPAD_ROTATE[b] || b));
}
// Accel in screen/vertical-remote space -> remote space. Vertical
// resting gravity is (0,0,1000) milli-g in this frontend's convention;
// sideways the up vector lies along the remote's +X axis -> (1000,0,0).
export function rotateAccelForOrientation({ x = 0, y = 0, z = 0 } = {}, orientation) {
  return orientation === "horizontal" ? { x: z, y, z: -x } : { x, y, z };
}
// Directional shake: alternating accel spike along the named screen
// axis (phase flips each tick while held, like a real shake).
// up/down = Z, left/right = X, forward/back = Y (toward/away from TV).
export const SHAKE_VECTORS = {
  SHAKE_UP: { x: 0, y: 0, z: 1 }, SHAKE_DOWN: { x: 0, y: 0, z: -1 },
  SHAKE_LEFT: { x: -1, y: 0, z: 0 }, SHAKE_RIGHT: { x: 1, y: 0, z: 0 },
  SHAKE_FORWARD: { x: 0, y: 1, z: 0 }, SHAKE_BACK: { x: 0, y: -1, z: 0 }
};
// --- Shake target: shake keys shake the Wii Remote OR the Nunchuk ---
export const SHAKE_TARGET_STORE = "webwii:v1:shake-target";
export function loadShakeTarget(storage = globalThis.localStorage) {
  try { return storage?.getItem(SHAKE_TARGET_STORE) === "nunchuk" ? "nunchuk" : "wiimote"; }
  catch { return "wiimote"; }
}
export function saveShakeTarget(t, storage = globalThis.localStorage) {
  const v = t === "nunchuk" ? "nunchuk" : "wiimote";
  try { storage?.setItem(SHAKE_TARGET_STORE, v); } catch {}
  return v;
}
export function toggleShakeTarget(t) { return t === "nunchuk" ? "wiimote" : "nunchuk"; }
export function toggleOrientation(o) { return o === "horizontal" ? "vertical" : "horizontal"; }
// Route generic+directional shake to the selected device. The dedicated
// Nunchuk shake key (V) always shakes the Nunchuk either way.
export function routeShake(wm, nc, target) {
  nc.shakeDirs = new Set();
  if (target === "nunchuk") {
    nc.shake = nc.shake || !!wm.shake;
    nc.shakeDirs = new Set(wm.shakeDirs || []);
    wm.shake = false; wm.shakeDirs = new Set();
    wm.pressed?.delete("SHAKE");
    for (const d of SHAKE_DIRECTIONS) wm.pressed?.delete(d);
  }
  return { wm, nc };
}
export function shakeAccel(dirs, phase, magnitude = 2500) {
  const out = { x: 0, y: 0, z: 0 }, s = phase ? 1 : -1;
  for (const d of dirs || []) { const v = SHAKE_VECTORS[d]; if (!v) continue;
    out.x += v.x * magnitude * s; out.y += v.y * magnitude * s; out.z += v.z * magnitude * s; }
  return out;
}

// --- Nunchuk frontend state (sent to core via SetNunchukState) ---
export const NUNCHUK_KEYS = ["NC_UP","NC_DOWN","NC_LEFT","NC_RIGHT","NC_C","NC_Z","NC_SHAKE","NC_TILT_LEFT","NC_TILT_RIGHT"];
export function nunchukFromInputs({ keys = new Set(), padStick = null } = {}) {
  let x = (keys.has("NC_RIGHT") ? 1 : 0) - (keys.has("NC_LEFT") ? 1 : 0);
  let y = (keys.has("NC_UP") ? 1 : 0) - (keys.has("NC_DOWN") ? 1 : 0);
  if (padStick && (Math.abs(padStick.x) > 0.05 || Math.abs(padStick.y) > 0.05)) { x = padStick.x; y = -padStick.y; }
  const m = Math.hypot(x, y); if (m > 1) { x /= m; y /= m; }
  return { stickX: x, stickY: y, c: keys.has("NC_C"), z: keys.has("NC_Z"),
           shake: keys.has("NC_SHAKE"), shakeDirs: new Set(),
           tiltX: (keys.has("NC_TILT_RIGHT") ? 1 : 0) - (keys.has("NC_TILT_LEFT") ? 1 : 0) };
}
