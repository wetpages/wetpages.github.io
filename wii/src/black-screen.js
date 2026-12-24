// Detect the wgpu "black screen of death": core running at full speed,
// frames advancing, Wii Remote being polled -- but nothing visible
// (presentation collapsed to a few fps / no visual change).
// Jaspy 2026-12-21: ALWAYS use GPU, just print the error. This detector
// only reports (once) -- it never falls back to the software renderer.
export class BlackScreenDetector {
  constructor({ graceMs = 10000, sustainMs = 5000, now = () => performance.now() } = {}) {
    this.graceMs = graceMs; this.sustainMs = sustainMs; this.now = now;
    this.startedAt = null; this.badSince = null; this.lastFrame = null; this.fired = false;
  }
  reset() { this.startedAt = null; this.badSince = null; this.lastFrame = null; }
  // Returns true once when the black-screen error should be printed.
  update(info, backend) {
    if (this.fired) return false;
    const t = this.now();
    if (!info?.running || backend !== "WebGPU-Real") { this.badSince = null; return false; }
    if (this.startedAt == null) this.startedAt = t;
    const frame = Number(info.frame) || 0;
    const advancing = this.lastFrame == null || frame > this.lastFrame;
    this.lastFrame = frame;
    const speed = Number(info.gameSpeed) || 0;
    const visual = info.visualChangeFps == null ? null : Number(info.visualChangeFps);
    const present = Number(info.presentationFps ?? info.fps) || 0;
    const black = advancing && speed >= 50 && frame > 300 &&
      ((visual != null && visual <= 1) || present <= 10);
    if (!black || t - this.startedAt < this.graceMs) { if (!black) this.badSince = null; return false; }
    if (this.badSince == null) this.badSince = t;
    if (t - this.badSince >= this.sustainMs) { this.fired = true; return true; }
    return false;
  }
}
export function blackScreenError(info, backend) {
  const present = Math.round(Number(info?.presentationFps ?? info?.fps) || 0);
  const visual = info?.visualChangeFps == null ? "n/a" : Math.round(Number(info.visualChangeFps) || 0);
  const speed = Math.round(Number(info?.gameSpeed) || 0);
  return `[gpu-error] BLACK SCREEN on GPU renderer (${backend}): game running ` +
    `at ${speed}% speed, frame ${info?.frame ?? 0}, but presentation=${present} fps, ` +
    `visual-change=${visual} fps -- core is alive, GPU present path shows nothing. ` +
    `Staying on GPU (no software fallback). GPU errors above/below this line are the cause to fix.`;
}
