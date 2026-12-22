// Plays the emulator's audio ring (stereo s16 at the 3DS DSP rate 32728 Hz,
// in shared wasm memory), resampled to the AudioContext rate.
//
// Audio is DECOUPLED from game speed. The core may run at half speed
// (30 FPS on a slow device), producing audio at ~0.5x realtime; playing it
// back at 1x would drain any buffer and cut out, and playing it at 0.5x
// naively would sound slow-motion. Instead this worklet time-stretches with
// WSOLA (windowed overlap-add with similarity search): grains are read at
// nominal pitch, but grain centers advance at an adaptive rate matching the
// producer (0.35x-1.1x), so sound is continuous and pitch stays normal even
// when the game runs slow. Slight WSOLA artifacts are the tradeoff.
//
// Rate control: producer rate is measured from the ring write counter
// (feed-forward, also measured while priming) plus a PI loop steering the
// buffered amount toward the target (?audiobuf=<ms>, default 250 ms).
// If the producer stalls entirely (pause / <0.35x), output fades via the
// overlap tail and re-primes at a small threshold, not the full target,
// so silence gaps stay short.
const OFF_WRITE = 348;
const OFF_READ = 352;

const GRAIN = 1024;        // output samples per grain (~21 ms at 48 kHz)
const HOP = 256;           // output samples between grains
const SEARCH_TOL = 192;    // WSOLA search range, source frames
const SEARCH_STEP = 16;     // source frames
const CORR_LEN = 384;      // output samples compared in the search
const OLA_SIZE = 8192;     // output-frame ring for overlap-add
const RATE_MIN = 0.35;
const RATE_MAX = 1.1;

class Gaemboy3DSAudio extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ready = false;
    this.muted = false;
    this.primed = false;
    this.everPrimed = false;
    this.needSync = false;
    this.waitQuanta = 0;
    this.outFrame = 0;
    this.srcPos = 0;         // source frame the output is centered on
    this.grainSrc = 0;       // nominal source start of next grain
    this.nextGrainOut = 0;   // output frame of next grain start
    this.rate = 1;           // consumption rate vs realtime
    this.prodRate = 1;       // measured producer rate vs realtime
    this.integral = 0;
    this.lastWrite = null;
    this.underrunEvents = 0;
    this.silentQuanta = 0;
    this.reprimes = 0;
    this.starved = false;
    this.statsCounter = 0;
    this.ola = new Float32Array(OLA_SIZE * 2);
    this.olaW = new Float32Array(OLA_SIZE);
    this.window = new Float32Array(GRAIN);
    for (let i = 0; i < GRAIN; i++)
      this.window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / GRAIN); // Hann
    this.port.onmessage = ({ data }) => {
      if (data.type === 'init') {
        this.i32 = new Int32Array(data.buffer);
        this.i16 = new Int16Array(data.buffer);
        this.base = data.state;
        this.ringPtr = data.ringPtr;
        this.ringFrames = data.ringFrames;
        this.srcRate = data.srcRate;
        this.baseStep = data.srcRate / sampleRate;
        this.grainSrcLen = GRAIN * this.baseStep;
        const ms = Math.min(500, Math.max(20, data.targetMs || 250));
        // Ring is ~500 ms; keep target <=60% so the producer has headroom
        // and priming is always reachable.
        this.target = Math.min(
          Math.floor((ms / 1000) * data.srcRate),
          Math.floor(this.ringFrames * 0.6));
        this.targetMs = Math.round((this.target / data.srcRate) * 1000);
        // Re-prime at a small threshold: waiting for the full target after
        // an underrun turns a rate deficit into long silence loops.
        this.reprime = Math.min(this.target, Math.max(
          Math.floor(0.02 * data.srcRate),
          Math.min(Math.floor(0.05 * data.srcRate), Math.floor(this.target * 0.15))));
        this.primed = false;
        this.everPrimed = false;
        this.needSync = true;
        this.waitQuanta = 0;
        this.rate = 1;
        this.prodRate = 1;
        this.integral = 0;
        this.lastWrite = null;
        this.underrunEvents = 0;
        this.silentQuanta = 0;
        this.reprimes = 0;
        this.starved = false;
        this.ola.fill(0);
        this.olaW.fill(0);
        this.ready = true;
      } else if (data.type === 'release') {
        // v44: drop the old core's shared buffer so restart/renderer-switch
        // can actually free its 1 GB before the new worker allocates.
        this.ready = false; this.primed = false;
        this.i32 = null; this.i16 = null;
      } else if (data.type === 'mute') {
        this.muted = data.muted;
      } else if (data.type === 'stats') {
        this.postStats();
      }
    };
  }

  postStats() {
    if (!this.ready) return;
    const write = Atomics.load(this.i32, (this.base + OFF_WRITE) >> 2) >>> 0;
    const buffered = this.primed ? Math.max(0, write - this.srcPos) : 0;
    this.port.postMessage({
      type: 'audio-stats',
      srcRate: this.srcRate, ctxRate: sampleRate,
      targetMs: this.targetMs,
      bufferedMs: Math.round((buffered / this.srcRate) * 1000),
      rate: +this.rate.toFixed(3),
      prodRate: +this.prodRate.toFixed(3),
      underrunEvents: this.underrunEvents,
      silentQuanta: this.silentQuanta,
      reprimes: this.reprimes,
      primed: this.primed,
    });
  }

  // Linear-interpolated stereo sample at absolute source frame pos.
  sampleAt(pos, out) {
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const ring = this.ringPtr >> 1;
    const frames = this.ringFrames;
    const a = ring + (((idx % frames) + frames) % frames) * 2;
    const b = ring + ((((idx + 1) % frames) + frames) % frames) * 2;
    out[0] = (this.i16[a] + (this.i16[b] - this.i16[a]) * frac) / 32768;
    out[1] = (this.i16[a + 1] + (this.i16[b + 1] - this.i16[a + 1]) * frac) / 32768;
  }

  // WSOLA: pick the grain start near nominal whose head best matches the
  // already-synthesized overlap, so splices don't click/echo as much.
  searchOffset(grainOut, nominalSrc, write) {
    let best = 0;
    let bestScore = -Infinity;
    const s = [0, 0];
    for (let d = -SEARCH_TOL; d <= SEARCH_TOL; d += SEARCH_STEP) {
      const start = nominalSrc + d;
      if (start + this.grainSrcLen > write) continue;
      let dot = 0, eCand = 0, eRef = 0;
      for (let i = 0; i < CORR_LEN; i += 4) {
        const slot = (grainOut + i) % OLA_SIZE;
        const w = this.olaW[slot];
        if (w < 0.05) continue;
        const ref = (this.ola[slot * 2] + this.ola[slot * 2 + 1]) / (2 * w);
        this.sampleAt(start + i * this.baseStep, s);
        const cand = (s[0] + s[1]) / 2;
        dot += ref * cand;
        eCand += cand * cand;
        eRef += ref * ref;
      }
      const score = dot / (Math.sqrt(eCand * eRef) + 1e-9);
      if (score > bestScore) { bestScore = score; best = d; }
    }
    return best;
  }

  addGrain(grainOut, nominalSrc, write) {
    const offset = this.everPrimed && this.olaW[grainOut % OLA_SIZE] > 0.05
      ? this.searchOffset(grainOut, nominalSrc, write) : 0;
    const start = nominalSrc + offset;
    const s = [0, 0];
    for (let i = 0; i < GRAIN; i++) {
      const slot = (grainOut + i) % OLA_SIZE;
      const w = this.window[i];
      this.sampleAt(start + i * this.baseStep, s);
      this.ola[slot * 2] += s[0] * w;
      this.ola[slot * 2 + 1] += s[1] * w;
      this.olaW[slot] += w;
    }
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    const left = out[0];
    const right = out[1] || out[0];
    const quantum = left.length;
    if (!this.ready) { left.fill(0); right.fill(0); return true; }
    const writeIdx = (this.base + OFF_WRITE) >> 2;
    const readIdx = (this.base + OFF_READ) >> 2;
    const write = Atomics.load(this.i32, writeIdx) >>> 0;
    let read = Atomics.load(this.i32, readIdx) >>> 0;

    if (this.needSync) { // discard stale audio from before init
      read = write;
      Atomics.store(this.i32, readIdx, read | 0);
      this.needSync = false;
      this.lastWrite = write;
    }

    // Measure producer rate (also while priming, so a half-speed core is
    // already known before playback starts).
    if (this.lastWrite !== null) {
      const delta = (write - this.lastWrite) >>> 0;
      if (delta <= this.ringFrames) {
        // Bursty producer: most quanta delta=0, burst quanta spike high.
        // Do NOT clamp the spike low or the average is destroyed.
        const inst = Math.min(12, delta / (quantum * this.baseStep));
        this.prodRate += (inst - this.prodRate) * 0.01;
      }
    }
    this.lastWrite = write;

    if (!this.primed) {
      const avail = (write - read) >>> 0;
      const threshold = this.everPrimed ? this.reprime : this.target;
      // Time cap: sparse/slow producer shouldn't mean indefinite silence.
      const maxWait = this.everPrimed ? sampleRate * 0.15 : sampleRate;
      const timedOut = this.waitQuanta * quantum > maxWait &&
        avail >= Math.floor(0.01 * this.srcRate);
      if (avail < threshold && !timedOut) {
        // Producer lapped the ring while we waited: keep only the newest.
        if (avail > this.ringFrames * 0.85) {
          read = (write - this.target) >>> 0;
          Atomics.store(this.i32, readIdx, read | 0);
        }
        left.fill(0); right.fill(0);
        this.silentQuanta++;
        this.waitQuanta++;
        this.outFrame += quantum;
        return true;
      }
      // Start (or resume) centered `threshold` behind the write head.
      this.srcPos = write - Math.min(avail, threshold);
      this.grainSrc = this.srcPos - this.grainSrcLen / 2;
      this.nextGrainOut = this.outFrame;
      this.ola.fill(0);
      this.olaW.fill(0);
      this.integral = 0;
      this.primed = true;
      if (this.everPrimed) this.reprimes++;
      this.everPrimed = true;
      this.starved = false;
      this.waitQuanta = 0;
    }

    // Rate control: feed-forward producer rate + PI on buffer level.
    const buffered = write - this.srcPos;
    const err = (buffered - this.target) / this.target;
    this.integral = Math.max(-0.3, Math.min(0.3,
      this.integral + err * 0.3 * (quantum / sampleRate)));
    this.rate = Math.max(RATE_MIN, Math.min(RATE_MAX,
      this.prodRate + err * 0.4 + this.integral));

    // Schedule grains covering this quantum.
    const needAhead = this.grainSrcLen / 2 + SEARCH_TOL;
    while (this.nextGrainOut < this.outFrame + quantum) {
      if (this.grainSrc + this.grainSrcLen > write ||
          write - this.srcPos < needAhead * 0.5) {
        // Producer stalled beyond the stretch range: fade out via the
        // overlap tail, then re-prime at the small threshold.
        if (!this.starved) { this.underrunEvents++; this.starved = true; }
        this.primed = false;
        this.waitQuanta = 0;
        // Keep the read pointer at what we actually consumed.
        read = Math.min(write, Math.floor(this.srcPos)) >>> 0;
        Atomics.store(this.i32, readIdx, read | 0);
        break;
      }
      this.addGrain(this.nextGrainOut, this.grainSrc, write);
      this.grainSrc += HOP * this.baseStep * this.rate;
      this.nextGrainOut += HOP;
    }

    // Emit this quantum from the overlap-add buffer.
    for (let i = 0; i < quantum; i++) {
      const slot = (this.outFrame + i) % OLA_SIZE;
      const w = this.olaW[slot];
      if (w > 0.001 && !this.muted) {
        left[i] = this.ola[slot * 2] / w;
        right[i] = this.ola[slot * 2 + 1] / w;
      } else {
        left[i] = 0; right[i] = 0;
        if (w <= 0.001) this.silentQuanta++;
      }
      this.ola[slot * 2] = 0;
      this.ola[slot * 2 + 1] = 0;
      this.olaW[slot] = 0;
    }
    this.outFrame += quantum;

    if (this.primed) {
      this.srcPos += quantum * this.baseStep * this.rate;
      // Free ring space behind the oldest grain material still needed.
      const newRead = Math.floor(this.srcPos - this.grainSrcLen / 2 - SEARCH_TOL - 64);
      if (newRead > read && newRead <= write)
        Atomics.store(this.i32, readIdx, newRead | 0);
    }

    if (++this.statsCounter >= Math.round(sampleRate / quantum)) {
      this.statsCounter = 0;
      this.postStats();
    }
    return true;
  }
}

registerProcessor('gaemboy3ds-audio', Gaemboy3DSAudio);
