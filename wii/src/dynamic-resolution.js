// Dynamic resolution: resolution and FPS are separate knobs. Internal
// render/presentation scale climbs to the max the current scene can afford
// and drops when unique FPS falls below target, so easy scenes get full
// resolution and heavy scenes trade pixels for smoothness. Display upscale
// (picture quality) stays independent on top of whatever scale this picks.

export const RESOLUTION_LADDER = Object.freeze([0.25, 0.375, 0.5, 0.75, 1]);

export const RESOLUTION_MODES = Object.freeze({
  // Fixed at native/max, FPS be damned.
  max: { start: 1, floor: 1, cap: 1 },
  // Start at max, scale down/up to hold target FPS.
  auto: { start: 1, floor: 0.25, cap: 1 },
  // Cap below native for a steadier picture.
  balanced: { start: 0.5, floor: 0.25, cap: 0.75 },
  // Speed first.
  fast: { start: 0.25, floor: 0.25, cap: 0.5 }
});

export function normalizeResolutionMode(value) {
  return Object.hasOwn(RESOLUTION_MODES, value) ? value : "auto";
}

export function normalizeTargetFps(value) {
  const n = Math.round(Number(value) || 30);
  return Math.min(60, Math.max(15, n));
}

export function scaleLabel(scale) {
  const w = Math.round(640 * scale), h = Math.round(480 * scale);
  return `${w}×${h} (${Math.round(scale * 100)}%)`;
}

export class DynamicResolution {
  constructor({ mode = "auto", targetFps = 30, now = () => performance.now() } = {}) {
    this.now = now;
    this.setMode(mode, targetFps);
  }

  setMode(mode, targetFps = this.targetFps) {
    this.mode = normalizeResolutionMode(mode);
    this.targetFps = normalizeTargetFps(targetFps);
    const cfg = RESOLUTION_MODES[this.mode];
    this.index = RESOLUTION_LADDER.indexOf(cfg.start);
    this.floorIndex = RESOLUTION_LADDER.indexOf(cfg.floor);
    this.capIndex = RESOLUTION_LADDER.indexOf(cfg.cap);
    this.lastChangeAt = this.now();
    this.lastSampleAt = 0;
    this.goodStreak = 0;
    this.samples = 0;
    return this.scale;
  }

  get scale() { return RESOLUTION_LADDER[this.index]; }

  // Feed unique (visual-change) FPS. Returns {from,to,fps,reason} on a
  // change, else null. Hysteresis + cooldown stop oscillation; drops are
  // fast (protect smoothness), climbs are slow (prove headroom first).
  update(uniqueFps) {
    const fps = Number(uniqueFps);
    const t = this.now();
    if (!Number.isFinite(fps) || fps <= 0) return null;
    if (t - this.lastSampleAt < 500) return null; // sample at most 2×/s
    this.lastSampleAt = t;
    this.samples += 1;
    if (this.samples <= 2) return null; // boot/JIT grace (gpu29: drop sooner)
    if (this.mode === "max") return null;
    const sinceChange = t - this.lastChangeAt;

    if (fps < this.targetFps * 0.85 && this.index > this.floorIndex && sinceChange > 800) {
      const steps = fps < this.targetFps * 0.55 ? 2 : 1;
      return this.#move(-steps, fps, "fps below target");
    }
    if (fps > this.targetFps * 1.15 && this.index < this.capIndex) {
      this.goodStreak += 1;
      if (this.goodStreak >= 4 && sinceChange > 3000) {
        this.goodStreak = 0;
        return this.#move(1, fps, "fps headroom, raising resolution");
      }
    } else {
      this.goodStreak = 0;
    }
    return null;
  }

  #move(delta, fps, reason) {
    const from = this.scale;
    this.index = Math.min(this.capIndex, Math.max(this.floorIndex, this.index + delta));
    if (this.scale === from) return null;
    this.lastChangeAt = this.now();
    return { from, to: this.scale, fps: Math.round(fps), reason };
  }
}
