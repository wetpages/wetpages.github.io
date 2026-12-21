// Plays the emulator's audio ring (stereo s16 at the 3DS DSP rate, in shared wasm memory) and
// resamples it linearly to the AudioContext rate.
//
// The producer (emulator core) delivers audio in per-frame bursts and, on a
// slower-than-realtime core, unevenly. Draining the ring to zero therefore
// underruns constantly. Instead: prime to a target buffer before starting,
// then dynamically resample (play up to ~3% slower/faster) to hold the ring
// near that target, and fade to silence on underrun instead of hard-zero
// clicks. Target is configurable via ?audiobuf=<ms> (default 100 ms).
const OFF_WRITE = 348;
const OFF_READ = 352;

class Gaemboy3DSAudio extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ready = false;
    this.muted = false;
    this.pos = 0;
    this.underruns = 0;
    this.primed = false;
    this.lastL = 0;
    this.lastR = 0;
    this.fade = 0;
    this.port.onmessage = ({ data }) => {
      if (data.type === 'init') {
        this.i32 = new Int32Array(data.buffer);
        this.i16 = new Int16Array(data.buffer);
        this.base = data.state;
        this.ringPtr = data.ringPtr;
        this.ringFrames = data.ringFrames;
        this.srcRate = data.srcRate;
        this.baseStep = data.srcRate / sampleRate;
        this.step = this.baseStep;
        const ms = Math.min(500, Math.max(20, data.targetMs || 100));
        this.target = Math.floor((ms / 1000) * data.srcRate); // source frames
        this.primed = false;
        this.pos = 0;
        this.ready = true;
      } else if (data.type === 'mute') {
        this.muted = data.muted;
      }
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    const left = out[0];
    const right = out[1] || out[0];
    if (!this.ready) return true;
    const writeIdx = (this.base + OFF_WRITE) >> 2;
    const readIdx = (this.base + OFF_READ) >> 2;
    const write = Atomics.load(this.i32, writeIdx) >>> 0;
    let read = Atomics.load(this.i32, readIdx) >>> 0;
    let avail = (write - read) >>> 0;
    if (avail > this.ringFrames) { // producer lapped us; resync to newest
      read = (write - this.target) >>> 0;
      avail = this.target;
      this.pos = 0;
    }
    // Prime: stay silent until the target buffer has accumulated.
    if (!this.primed) {
      if (avail < this.target) { left.fill(0); right.fill(0); return true; }
      this.primed = true;
    }
    // Dynamic resampling: steer ring level toward target, max +-3% rate.
    const err = (avail - this.target) / this.target; // >0 too much buffered
    const adj = Math.max(-0.05, Math.min(0.05, err * 0.08));
    this.step += (this.baseStep * (1 + adj) - this.step) * 0.05;
    // Hard trim only if latency runs far away (e.g. tab was hidden).
    const maxLag = this.target * 3;
    if (avail > maxLag) {
      read = (read + (avail - maxLag)) >>> 0;
      avail = maxLag;
      this.pos = 0;
    }
    const ring = this.ringPtr >> 1;
    const frames = this.ringFrames;
    for (let i = 0; i < left.length; i++) {
      const idx = Math.floor(this.pos);
      if (idx + 1 >= avail) {
        // Underrun: decay last sample to silence (no click), re-prime.
        this.fade = Math.min(1, this.fade + 1 / 64);
        const g = 1 - this.fade;
        left[i] = this.muted ? 0 : this.lastL * g;
        right[i] = this.muted ? 0 : this.lastR * g;
        this.underruns++;
        if (this.fade >= 1) this.primed = false;
        continue;
      }
      this.fade = 0;
      const frac = this.pos - idx;
      const a = ring + (((read + idx) % frames) * 2);
      const b = ring + (((read + idx + 1) % frames) * 2);
      const l = (this.i16[a] + (this.i16[b] - this.i16[a]) * frac) / 32768;
      const r = (this.i16[a + 1] + (this.i16[b + 1] - this.i16[a + 1]) * frac) / 32768;
      this.lastL = l; this.lastR = r;
      left[i] = this.muted ? 0 : l;
      right[i] = this.muted ? 0 : r;
      this.pos += this.step;
    }
    const consumed = Math.min(Math.floor(this.pos), avail);
    this.pos -= consumed;
    Atomics.store(this.i32, readIdx, (read + consumed) | 0);
    return true;
  }
}

registerProcessor('gaemboy3ds-audio', Gaemboy3DSAudio);
