export const BUTTONS = Object.freeze({
  A: 1 << 0,
  B: 1 << 1,
  X: 1 << 2,
  Y: 1 << 3,
  START: 1 << 4,
  L: 1 << 5,
  R: 1 << 6,
  Z: 1 << 7,
  D_UP: 1 << 8,
  D_DOWN: 1 << 9,
  D_LEFT: 1 << 10,
  D_RIGHT: 1 << 11,
  STICK_UP: 1 << 12,
  STICK_DOWN: 1 << 13,
  STICK_LEFT: 1 << 14,
  STICK_RIGHT: 1 << 15,
  C_STICK_UP: 1 << 16,
  C_STICK_DOWN: 1 << 17,
  C_STICK_LEFT: 1 << 18,
  C_STICK_RIGHT: 1 << 19,
  WII_HOME: 1 << 20,
  WII_SHAKE: 1 << 21,
  NUNCHUK_SHAKE: 1 << 22,
  WII_TILT_LEFT: 1 << 23,
  WII_TILT_RIGHT: 1 << 24,
  WII_TILT_FORWARD: 1 << 25,
  WII_TILT_BACKWARD: 1 << 26,
  NUNCHUK_DISCONNECTED: 1 << 27
});

export const CONTROL_LABELS = Object.freeze([
  "A",
  "B",
  "X",
  "Y",
  "START",
  "L",
  "R",
  "Z",
  "D_UP",
  "D_DOWN",
  "D_LEFT",
  "D_RIGHT",
  "STICK_UP",
  "STICK_DOWN",
  "STICK_LEFT",
  "STICK_RIGHT",
  "C_STICK_UP",
  "C_STICK_DOWN",
  "C_STICK_LEFT",
  "C_STICK_RIGHT",
  "WII_HOME",
  "WII_SHAKE",
  "NUNCHUK_SHAKE",
  "WII_TILT_LEFT",
  "WII_TILT_RIGHT",
  "WII_TILT_FORWARD",
  "WII_TILT_BACKWARD"
]);

// gpu50: WebWii menu remappable binds (webwii:v1:keybinds) win over defaults.
const WEBWII_GC_BIND_IDS = { gc_a:"A", gc_b:"B", gc_x:"X", gc_y:"Y", gc_start:"START",
  gc_l:"L", gc_r:"R", gc_z:"Z", gc_up:"D_UP", gc_down:"D_DOWN", gc_left:"D_LEFT", gc_right:"D_RIGHT",
  gc_stick_up:"STICK_UP", gc_stick_down:"STICK_DOWN", gc_stick_left:"STICK_LEFT", gc_stick_right:"STICK_RIGHT",
  gc_cstick_up:"C_STICK_UP", gc_cstick_down:"C_STICK_DOWN", gc_cstick_left:"C_STICK_LEFT", gc_cstick_right:"C_STICK_RIGHT" };
function webwiiSavedBindings() {
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem("webwii:v1:keybinds") || "{}");
    const out = {};
    for (const [id, btn] of Object.entries(WEBWII_GC_BIND_IDS))
      if (typeof saved[id] === "string" && saved[id]) out[saved[id]] = btn;
    return out;
  } catch { return {}; }
}
export const DEFAULT_KEY_BINDINGS = Object.freeze({ ...webwiiSavedBindings(), ...{
  KeyX: "A",
  KeyZ: "B",
  KeyV: "X",
  KeyB: "Y",
  Enter: "START",
  KeyQ: "L",
  KeyE: "R",
  KeyC: "Z",
  KeyH: "WII_HOME",
  Space: "WII_SHAKE",
  ShiftLeft: "NUNCHUK_SHAKE",
  Numpad4: "WII_TILT_LEFT",
  Numpad6: "WII_TILT_RIGHT",
  Numpad8: "WII_TILT_FORWARD",
  Numpad2: "WII_TILT_BACKWARD",
  ArrowUp: "D_UP",
  ArrowDown: "D_DOWN",
  ArrowLeft: "D_LEFT",
  ArrowRight: "D_RIGHT",
  KeyW: "STICK_UP",
  KeyS: "STICK_DOWN",
  KeyA: "STICK_LEFT",
  KeyD: "STICK_RIGHT",
  KeyI: "C_STICK_UP",
  KeyK: "C_STICK_DOWN",
  KeyJ: "C_STICK_LEFT",
  KeyL: "C_STICK_RIGHT"
} });

const STANDARD_GAMEPAD_BUTTONS = Object.freeze({
  0: "A",
  1: "B",
  2: "X",
  3: "Y",
  4: "L",
  5: "R",
  8: "Z",
  9: "START",
  10: "WII_SHAKE",
  11: "NUNCHUK_SHAKE",
  12: "D_UP",
  13: "D_DOWN",
  14: "D_LEFT",
  15: "D_RIGHT",
  16: "WII_HOME"
});

export const DEFAULT_PAD_STATE = Object.freeze({
  mask: 0,
  stickX: 0x80,
  stickY: 0x80,
  cStickX: 0x80,
  cStickY: 0x80,
  triggerLeft: 0,
  triggerRight: 0,
  analogA: 0,
  analogB: 0
});

const GAMEPAD_STATE_FIELDS = Object.freeze([
  "mask",
  "stickX",
  "stickY",
  "cStickX",
  "cStickY",
  "triggerLeft",
  "triggerRight",
  "analogA",
  "analogB"
]);

export function resolveKeyboardButton(code, bindings = DEFAULT_KEY_BINDINGS) {
  return bindings[code] ?? null;
}

export function updatePressedSet(pressed, button, isPressed) {
  const next = new Set(pressed);

  if (!button) {
    return next;
  }

  if (isPressed) {
    next.add(button);
  } else {
    next.delete(button);
  }

  return next;
}

export function buttonMaskFromPressed(pressed) {
  let mask = 0;

  for (const button of pressed) {
    mask |= BUTTONS[button] ?? 0;
  }

  return mask >>> 0;
}

// §28ci gamepad deadzones, split into two scales:
//   ANALOG: small, so real-use axis motion reads smoothly through to the
//     emulated stick byte. Too-large here and slow stick movements feel
//     "snapped" / digital.
//   DIGITAL: large, so drift on worn Xbox sticks (commonly idles at
//     0.3-0.45 magnitude) doesn't fire phantom STICK_UP / C_STICK_*
//     pressed events. Those are the events that drive menu navigation
//     and the C-stick camera, so they must be drift-tolerant.
// User-reported symptoms in Chrome (2026-05-25): c-stick moving the
// screen and up-button stuck pressed at rest — both fixed by raising the
// digital threshold past typical Xbox drift.
const DEFAULT_GAMEPAD_ANALOG_DEADZONE = 0.18;
const DEFAULT_GAMEPAD_DIGITAL_DEADZONE = 0.55;

export function selectPreferredGamepad(gamepads) {
  let fallback = null;
  let preferred = null;
  let preferredButtonCount = -1;
  const length = Number(gamepads?.length) || 0;

  for (let index = 0; index < length; index += 1) {
    const gamepad = gamepads[index];
    if (!gamepad) {
      continue;
    }
    fallback ??= gamepad;
    if (gamepad.mapping !== "standard") {
      continue;
    }

    const buttonCount = Number(gamepad.buttons?.length) || 0;
    if (!preferred || buttonCount > preferredButtonCount) {
      preferred = gamepad;
      preferredButtonCount = buttonCount;
    }
  }

  return preferred || fallback;
}

export function gamepadInputsEqual(left, right) {
  if (left === right) {
    return true;
  }
  if (!left || !right || left.pressed?.size !== right.pressed?.size) {
    return false;
  }

  for (const button of left.pressed) {
    if (!right.pressed.has(button)) {
      return false;
    }
  }
  for (const field of GAMEPAD_STATE_FIELDS) {
    if (left.state?.[field] !== right.state?.[field]) {
      return false;
    }
  }
  return true;
}

export function pressedFromGamepad(
  gamepad,
  digitalThreshold = DEFAULT_GAMEPAD_DIGITAL_DEADZONE
) {
  return readGamepadInput(gamepad, digitalThreshold).pressed;
}

export function readGamepadInput(
  gamepad,
  digitalThreshold = DEFAULT_GAMEPAD_DIGITAL_DEADZONE,
  analogDeadzone = DEFAULT_GAMEPAD_ANALOG_DEADZONE,
  motionMode = "pointer"
) {
  const pressed = new Set();
  const state = { ...DEFAULT_PAD_STATE };

  if (!gamepad) {
    return { pressed, state };
  }

  for (const [index, button] of Object.entries(STANDARD_GAMEPAD_BUTTONS)) {
    const padButton = gamepad.buttons[Number(index)];
    if (padButton?.pressed) {
      pressed.add(button);
      state.mask |= BUTTONS[button] ?? 0;
    }
  }

  const leftTrigger = gamepad.buttons[6]?.value ?? (gamepad.buttons[4]?.pressed ? 1 : 0);
  const rightTrigger = gamepad.buttons[7]?.value ?? (gamepad.buttons[5]?.pressed ? 1 : 0);
  state.triggerLeft = unitToByte(leftTrigger);
  state.triggerRight = unitToByte(rightTrigger);
  if (state.triggerLeft >= 0x80) {
    pressed.add("L");
    state.mask |= BUTTONS.L;
  }
  if (state.triggerRight >= 0x80) {
    pressed.add("R");
    state.mask |= BUTTONS.R;
  }

  if (gamepad.buttons[0]?.pressed) state.analogA = 0xff;
  if (gamepad.buttons[1]?.pressed) state.analogB = 0xff;

  const [leftX = 0, leftY = 0, rightX = 0, rightY = 0] = gamepad.axes;
  state.stickX = axisToPadByte(leftX, false, analogDeadzone);
  state.stickY = axisToPadByte(leftY, true, analogDeadzone);
  state.cStickX = axisToPadByte(rightX, false, analogDeadzone);
  state.cStickY = axisToPadByte(rightY, true, analogDeadzone);

  if (leftX <= -digitalThreshold) pressed.add("STICK_LEFT");
  if (leftX >= digitalThreshold) pressed.add("STICK_RIGHT");
  if (leftY <= -digitalThreshold) pressed.add("STICK_UP");
  if (leftY >= digitalThreshold) pressed.add("STICK_DOWN");
  if (rightX <= -digitalThreshold) pressed.add("C_STICK_LEFT");
  if (rightX >= digitalThreshold) pressed.add("C_STICK_RIGHT");
  if (rightY <= -digitalThreshold) pressed.add("C_STICK_UP");
  if (rightY >= digitalThreshold) pressed.add("C_STICK_DOWN");

  if (motionMode === "tilt") {
    for (const direction of ["UP", "DOWN", "LEFT", "RIGHT"]) pressed.delete(`C_STICK_${direction}`);
    state.cStickX = state.cStickY = 128;
    for (const button of tiltFromAxes(rightX, rightY, digitalThreshold)) {
      pressed.add(button);
      state.mask |= BUTTONS[button];
    }
  }

  return { pressed, state };
}

export function tiltFromAxes(x, y, threshold = 0.35) {
  const pressed = new Set();
  if (x < -threshold) pressed.add("WII_TILT_LEFT");
  if (x > threshold) pressed.add("WII_TILT_RIGHT");
  if (y < -threshold) pressed.add("WII_TILT_FORWARD");
  if (y > threshold) pressed.add("WII_TILT_BACKWARD");
  return pressed;
}

export function mergePressedSets(...sets) {
  const merged = new Set();

  for (const set of sets) {
    for (const button of set) {
      merged.add(button);
    }
  }

  return merged;
}

export function formatControlLabel(label) {
  return label.replaceAll("_", " ");
}

export function inputStateFromPressed(pressed, analogState = null, digitalPressed = null) {
  const state = analogState ? { ...DEFAULT_PAD_STATE, ...analogState } : { ...DEFAULT_PAD_STATE };
  state.mask = buttonMaskFromPressed(pressed) | (state.mask >>> 0);

  // A caller with separate sources can exclude gamepad direction indicators
  // from the native mask, while real keyboard directions still override aim.
  if (digitalPressed) {
    const axisMask = 0xff << 12;
    state.mask = (state.mask & ~axisMask) | (buttonMaskFromPressed(digitalPressed) & axisMask);
  }
  const directions = digitalPressed ?? pressed;

  applyDigitalAxis(state, directions, "STICK_LEFT", "STICK_RIGHT", "stickX", !!digitalPressed);
  applyDigitalAxis(state, directions, "STICK_DOWN", "STICK_UP", "stickY", !!digitalPressed);
  applyDigitalAxis(state, directions, "C_STICK_LEFT", "C_STICK_RIGHT", "cStickX", !!digitalPressed);
  applyDigitalAxis(state, directions, "C_STICK_DOWN", "C_STICK_UP", "cStickY", !!digitalPressed);

  if (pressed.has("L")) state.triggerLeft = 0xff;
  if (pressed.has("R")) state.triggerRight = 0xff;
  if (pressed.has("A")) state.analogA = 0xff;
  if (pressed.has("B")) state.analogB = 0xff;

  return state;
}

function applyDigitalAxis(state, pressed, negativeButton, positiveButton, field, preferDigital = false) {
  // Gamepad direction chips are indicators; they must not quantize analog
  // movement (especially the Wii pointer) to full scale past the threshold.
  if (!preferDigital && state[field] !== DEFAULT_PAD_STATE[field]) return;
  const negative = pressed.has(negativeButton);
  const positive = pressed.has(positiveButton);
  if (negative === positive) {
    return;
  }

  state[field] = positive ? 0xe0 : 0x20;
}

function axisToPadByte(axis, invert, deadzone) {
  // §28ci post-deadzone scaling. Without it, axis values just past the
  // deadzone jump to ~deadzone%-of-full immediately, so stick-drift at
  // 0.3-0.4 magnitude that barely clears a 0.2 deadzone still produces
  // a 20%-off-center byte → visible camera drift. Subtract the deadzone
  // and re-scale the surviving 0..1-deadzone range to 0..1 so the byte
  // starts at center and only moves smoothly with real input.
  if (!Number.isFinite(axis)) return clampByte(0x80);
  const mag = Math.abs(axis);
  if (mag < deadzone) return clampByte(0x80);
  const scaled = ((mag - deadzone) / (1 - deadzone)) * Math.sign(axis);
  const oriented = invert ? -scaled : scaled;
  return clampByte(Math.round(0x80 + oriented * 0x60));
}

function unitToByte(value) {
  return clampByte(Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * 0xff));
}

function clampByte(value) {
  return Math.max(0, Math.min(0xff, value | 0));
}
