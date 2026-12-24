// Wii pointer coordinate mapping.
//
// The game picture is 4:3 but the page wrapper/fullscreen box is 16:9, and
// the display upscale letterboxes/pillarboxes inside the canvas. Mapping the
// mouse across the whole canvas rect therefore offsets/compresses the Wii
// pointer (it included the black bars). Map through the actual picture
// rect instead: the largest box of the game's aspect centered in the canvas.

export const GAME_ASPECT = 4 / 3;

export function contentRect(rect, aspect = GAME_ASPECT) {
  const w = rect.width, h = rect.height;
  let cw = w, ch = w / aspect;
  if (ch > h) { ch = h; cw = h * aspect; }
  return {
    left: rect.left + (w - cw) / 2,
    top: rect.top + (h - ch) / 2,
    width: cw, height: ch
  };
}

// clientX/Y -> normalized game coords 0..1, or null when the cursor is on
// the black bars (pointer not visible to the game, like pointing off-screen).
// No nudge/scale calibration: saved offsets were a drift source in every
// direction (Jaspy, gpu5 check), so absolute mapping is exact 1:1.
export function mapPointer(clientX, clientY, rect, aspect = GAME_ASPECT) {
  const c = contentRect(rect, aspect);
  if (clientX < c.left || clientX > c.left + c.width ||
      clientY < c.top || clientY > c.top + c.height) return null;
  return { x: (clientX - c.left) / c.width, y: (clientY - c.top) / c.height };
}

// Pointer starts (and recalibrates) dead center, like Jaspy asked:
// browsers cannot move the OS mouse, so pointer-lock relative movement
// from this center is the calibration — mouse and Wii cursor agree.
export const CENTER_POINTER = Object.freeze({ x: 0.5, y: 0.5 });

// Relative (pointer-lock) movement: movementX/Y are CSS px deltas.
// Dividing by the picture size makes it exactly 1:1 — moving the mouse
// across the picture width moves the cursor across the whole screen,
// no gain, no drift. Clamped to the picture.
export function applyRelativeMovement(point, movementX, movementY, rect, aspect = GAME_ASPECT, sensitivity = 1) {
  const c = contentRect(rect, aspect);
  if (!c.width || !c.height) return { ...point };
  const s = Math.min(3, Math.max(0.2, Number(sensitivity) || 1));
  return {
    x: Math.min(1, Math.max(0, point.x + (Number(movementX) || 0) * s / c.width)),
    y: Math.min(1, Math.max(0, point.y + (Number(movementY) || 0) * s / c.height))
  };
}

// Screen-normalized point -> Wii IR camera coordinates.
// Games compute cursor as Position = (1 - Midpoint.x, Midpoint.y)
// (WiiBrew Wiimote/Pointing): X is mirrored, Y is direct. Inverting Y
// too made up/down reversed (Jaspy, gpu4 check) while X was correct.
// No gain compression: the 0.8 range made the cursor lag the mouse
// increasingly toward every edge (drift in all directions). Exact 1:1.
export const POINTER_GAIN = 1;
export function toCameraCoords(point) {
  return {
    x: Math.min(1, Math.max(0, 1 - point.x)),
    y: Math.min(1, Math.max(0, point.y))
  };
}

