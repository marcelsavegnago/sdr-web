// Passive 433.92 MHz ISM environmental / weather sensor decoder (OOK / PPM).
// RX-only. Decodes only weather telemetry (temperature, humidity, battery, channel)
// from Nexus/Rubicson-style and Prologue-style 36-bit PPM sensors.
// Unrecognized OOK bursts are reported only as aggregate RF metrics
// (burst count, average pulse width, SNR) — never as raw bits or codes.

export const ISM_433_FREQ_HZ = 433_920_000;
export const ISM_TARGET_RATE_HZ = 40_000;

function bitsToBytes(bits) {
  const out = new Uint8Array(Math.ceil(bits.length / 8));
  for (let i = 0; i < bits.length; i++) {
    if (bits[i]) out[i >> 3] |= 0x80 >> (i & 7);
  }
  return out;
}

function signExtend12(v) {
  return v & 0x800 ? v - 0x1000 : v;
}

/** CRC-8 used by the Rubicson / Solight TE44 family (same layout, last byte is CRC, not humidity). */
function crc8(bytes, poly, init) {
  let crc = init;
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x80 ? ((crc << 1) ^ poly) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
}

/**
 * Decode a 36-bit Nexus / Rubicson-style weather frame.
 * Layout: [id 8][battery 1][test 1][channel 2][temp 12 signed x10][1111][humidity 8]
 */
export function decodeNexusBits(bits) {
  if (!bits || bits.length < 36 || bits.length > 37) return null;
  const b = bitsToBytes(bits.slice(0, 36));
  if ((b[3] & 0xf0) !== 0xf0) return null;
  if ((b[0] === 0 && b[2] === 0 && b[3] === 0) || (b[0] === 0xff && b[2] === 0xff && b[3] === 0xff)) return null;
  if ((b[1] & 0x30) === 0x30) return null; // channel 4 invalid
  const tempRaw = signExtend12(((b[1] & 0x0f) << 8) | b[2]);
  const tempC = tempRaw / 10;
  if (tempC < -50 || tempC > 70) return null;
  const humidity = ((b[3] & 0x0f) << 4) | (b[4] >> 4);
  if (humidity > 100) return null;
  // Rubicson-style frames carry a CRC in the last byte; don't misreport it as humidity.
  const crcIn = [b[0], b[1], b[2], b[3] & 0xf0, ((b[3] & 0x0f) << 4) | (b[4] >> 4)];
  if (crc8(crcIn, 0x31, 0x6c) === 0) return null;
  return {
    protocol: "Nexus",
    id: b[0],
    batteryOk: (b[1] & 0x80) !== 0,
    channel: ((b[1] & 0x30) >> 4) + 1,
    tempC: Math.round(tempC * 10) / 10,
    humidity: humidity === 0 ? null : humidity,
  };
}

/**
 * Decode a 36-bit Prologue-style weather frame.
 * Layout: [type 4 = 1001/0101/0110][id 8][batt 1][button 1][channel 2][temp 12 signed x10][humidity 8]
 */
export function decodePrologueBits(bits) {
  if (!bits || bits.length < 36 || bits.length > 37) return null;
  const b = bitsToBytes(bits.slice(0, 36));
  const type = b[0] >> 4;
  if (type !== 0x9 && type !== 0x5 && type !== 0x6) return null;
  const tempRaw = signExtend12((b[2] << 4) | (b[3] >> 4));
  if (tempRaw < -500 || tempRaw > 700) return null;
  const humidity = ((b[3] & 0x0f) << 4) | (b[4] >> 4);
  if (humidity > 100 && humidity !== 0xcc) return null;
  const channelRaw = b[1] & 0x03;
  return {
    protocol: "Prologue",
    id: ((b[0] & 0x0f) << 4) | (b[1] >> 4),
    batteryOk: (b[1] & 0x08) !== 0,
    channel: channelRaw + 1,
    tempC: Math.round(tempRaw) / 10,
    humidity: humidity === 0xcc ? null : humidity,
  };
}

function pushBitsMsb(arr, value, count) {
  for (let i = count - 1; i >= 0; i--) arr.push((value >> i) & 1);
}

/**
 * Build a 36-bit Nexus weather frame (array of 0/1).
 */
export function encodeNexusFrame({ id = 1, batteryOk = true, channel = 1, tempC = 20, humidity = 50 } = {}) {
  const bits = [];
  const ch = Math.max(1, Math.min(3, Math.round(channel))) - 1;
  let t = Math.round(Number(tempC) * 10);
  t = Math.max(-2048, Math.min(2047, t)) & 0xfff;
  const hum = humidity == null ? 0 : Math.max(0, Math.min(100, Math.round(humidity)));
  pushBitsMsb(bits, id & 0xff, 8);
  bits.push(batteryOk ? 1 : 0, 0);
  pushBitsMsb(bits, ch, 2);
  pushBitsMsb(bits, t, 12);
  pushBitsMsb(bits, 0xf, 4);
  pushBitsMsb(bits, hum, 8);
  return bits;
}

/**
 * Build a 36-bit Prologue weather frame (array of 0/1).
 */
export function encodePrologueFrame({ type = 0x9, id = 1, batteryOk = true, channel = 1, tempC = 20, humidity = 50 } = {}) {
  const bits = [];
  const ch = Math.max(1, Math.min(4, Math.round(channel))) - 1;
  let t = Math.round(Number(tempC) * 10);
  t = Math.max(-2048, Math.min(2047, t)) & 0xfff;
  const hum = humidity == null ? 0xcc : Math.max(0, Math.min(100, Math.round(humidity)));
  pushBitsMsb(bits, type & 0x0f, 4);
  pushBitsMsb(bits, id & 0xff, 8);
  bits.push(batteryOk ? 1 : 0, 0);
  pushBitsMsb(bits, ch, 2);
  pushBitsMsb(bits, t, 12);
  pushBitsMsb(bits, hum, 8);
  return bits;
}

/**
 * Render PPM OOK envelope segments for a frame repeated `repeats` times.
 * Returns Float32 envelope samples at sampleRate plus segment list.
 * Nexus: pulse 500 µs, gap 1000/2000 µs (0/1), sync gap 4000 µs.
 * Prologue: pulse 500 µs, gap 2000/4000 µs (0/1), sync gap 9000 µs.
 */
export function renderPpmEnvelope(bits, { protocol = "Nexus", sampleRate = ISM_TARGET_RATE_HZ, repeats = 4, amplitude = 0.5, noise = 0.01, leadUs = 3000, tailUs = 12000, rng = Math.random } = {}) {
  const timing =
    protocol === "Prologue"
      ? { pulse: 500, zero: 2000, one: 4000, sync: 9000 }
      : { pulse: 500, zero: 1000, one: 2000, sync: 4000 };
  const segs = []; // { level, us }
  segs.push({ level: 0, us: leadUs });
  for (let r = 0; r < repeats; r++) {
    for (const bit of bits) {
      segs.push({ level: 1, us: timing.pulse });
      segs.push({ level: 0, us: bit ? timing.one : timing.zero });
    }
    segs.push({ level: 1, us: timing.pulse });
    segs.push({ level: 0, us: timing.sync });
  }
  segs.push({ level: 0, us: tailUs });
  const totalUs = segs.reduce((s, g) => s + g.us, 0);
  const n = Math.ceil((totalUs * sampleRate) / 1e6);
  const out = new Float32Array(n);
  let pos = 0; // in samples (float)
  let idx = 0;
  for (const seg of segs) {
    const len = (seg.us * sampleRate) / 1e6;
    const end = pos + len;
    while (idx < n && idx < end) {
      const nz = noise ? (rng() * 2 - 1) * noise : 0;
      out[idx] = Math.max(0, (seg.level ? amplitude : 0.004) + nz + 0.004);
      idx++;
    }
    pos = end;
  }
  return out;
}

class PpmFramer {
  constructor(name, classify, decode) {
    this.name = name;
    this.classify = classify; // gapUs -> "0" | "1" | "sync" | null
    this.decode = decode;
    this.bits = [];
    this.rows = [];
  }

  resetBits() {
    this.bits = [];
  }

  /** Feed gap after a pulse. Returns decoded frame or null. */
  onGap(gapUs) {
    const c = this.classify(gapUs);
    if (c === "0" || c === "1") {
      if (this.bits.length < 48) this.bits.push(c === "1" ? 1 : 0);
      return null;
    }
    if (c === "sync") {
      const bits = this.bits;
      this.bits = [];
      if (bits.length >= 36 && bits.length <= 37) {
        const frame = this.decode(bits);
        if (frame) return frame;
      }
      return null;
    }
    this.bits = [];
    return null;
  }
}

export class Ism433Decoder {
  constructor() {
    this.sensors = new Map();
    this.otherBursts = 0;
    this.otherPulseWidthUs = 0;
    this.otherSnrDb = 0;
    this.burstsTotal = 0;
    this._resetStream();
    this._nexus = new PpmFramer(
      "Nexus",
      (g) => {
        if (g >= 650 && g < 1500) return "0";
        if (g >= 1500 && g < 3000) return "1";
        if (g >= 3000 && g < 6500) return "sync";
        return null;
      },
      decodeNexusBits
    );
    this._prologue = new PpmFramer(
      "Prologue",
      (g) => {
        if (g >= 1300 && g < 3000) return "0";
        if (g >= 3000 && g < 6300) return "1";
        if (g >= 6800 && g < 14000) return "sync";
        return null;
      },
      decodePrologueBits
    );
    this._pending = new Map(); // candidate key -> { count, frame }
  }

  _resetStream() {
    this._level = 0;
    this._runLen = 0;
    this._havePulse = false;
    this._noise = 0.01;
    this._peak = 0.05;
    this._burst = null;
    this._envRate = 0;
  }

  reset() {
    this._resetStream();
    this._nexus.resetBits();
    this._prologue.resetBits();
  }

  clear() {
    this.sensors.clear();
    this.otherBursts = 0;
    this.otherPulseWidthUs = 0;
    this.otherSnrDb = 0;
    this.burstsTotal = 0;
    this._pending.clear();
    this.reset();
  }

  getSensors() {
    return Array.from(this.sensors.values()).map((s) => ({ ...s }));
  }

  getStats() {
    return {
      sensors: this.sensors.size,
      otherBursts: this.otherBursts,
      otherPulseWidthUs: Math.round(this.otherPulseWidthUs),
      otherSnrDb: Math.round(this.otherSnrDb * 10) / 10,
      burstsTotal: this.burstsTotal,
    };
  }

  _startBurst() {
    this.burstsTotal++;
    this._burst = { pulses: 0, pulseWidthSumUs: 0, peak: 0, noise: this._noise, decoded: 0 };
  }

  _endBurst(nowMs) {
    const b = this._burst;
    this._burst = null;
    if (!b) return;
    if (b.decoded === 0 && b.pulses >= 10) {
      this.otherBursts++;
      const avg = b.pulseWidthSumUs / Math.max(1, b.pulses);
      this.otherPulseWidthUs = this.otherPulseWidthUs ? this.otherPulseWidthUs * 0.7 + avg * 0.3 : avg;
      const snr = 20 * Math.log10((b.peak + 1e-6) / (b.noise + 1e-6));
      this.otherSnrDb = this.otherBursts > 1 ? this.otherSnrDb * 0.7 + snr * 0.3 : snr;
    }
    this._nexus.resetBits();
    this._prologue.resetBits();
    void nowMs;
  }

  _acceptFrame(frame, nowMs, out) {
    if (this._burst) this._burst.decoded++;
    const key = `${frame.protocol}:${frame.id}:${frame.channel}`;
    // Require two identical frames (same fields) before publishing, to reject accidental matches.
    const sig = `${key}:${frame.tempC}:${frame.humidity}:${frame.batteryOk ? 1 : 0}`;
    const pend = this._pending.get(key);
    const confirmed = this.sensors.has(key) || (pend && pend.sig === sig && pend.count >= 1);
    this._pending.set(key, { sig, count: pend && pend.sig === sig ? pend.count + 1 : 1, at: nowMs });
    if (!confirmed) return;

    const snr = this._burst
      ? 20 * Math.log10((this._burst.peak + 1e-6) / (this._burst.noise + 1e-6))
      : 0;
    const prev = this.sensors.get(key);
    const rec = {
      key,
      id: frame.id,
      protocol: frame.protocol,
      channel: frame.channel,
      tempC: frame.tempC,
      humidity: frame.humidity,
      batteryOk: frame.batteryOk,
      snrDb: Math.round(Math.max(0, Math.min(80, snr)) * 10) / 10,
      packets: prev ? prev.packets + 1 : 1,
      lastSeenMs: nowMs,
    };
    this.sensors.set(key, rec);
    out.push({ ...rec });
  }

  _onPulseGap(pulseUs, gapUs, nowMs, out) {
    if (pulseUs < 180 || pulseUs > 1300) {
      // Not a PPM weather pulse; break framing.
      this._nexus.resetBits();
      this._prologue.resetBits();
      if (gapUs > 15000 && this._burst) this._endBurst(nowMs);
      return;
    }
    if (this._burst) {
      this._burst.pulses++;
      this._burst.pulseWidthSumUs += pulseUs;
    }
    if (gapUs > 15000) {
      // End of transmission burst
      this._nexus.onGap(gapUs);
      this._prologue.onGap(gapUs);
      if (this._burst) this._endBurst(nowMs);
      return;
    }
    const f1 = this._nexus.onGap(gapUs);
    if (f1) this._acceptFrame(f1, nowMs, out);
    const f2 = this._prologue.onGap(gapUs);
    if (f2) this._acceptFrame(f2, nowMs, out);
  }

  /**
   * Process envelope (magnitude) samples.
   */
  processEnvelope(env, sampleRate, nowMs = Date.now()) {
    const out = [];
    if (!env || !env.length || !(sampleRate > 0)) return out;
    this._envRate = sampleRate;
    const usPerSample = 1e6 / sampleRate;

    for (let i = 0; i < env.length; i++) {
      const v = env[i];
      // Track noise floor (fast down, slow up) and peak (fast up, slow down)
      if (v < this._noise) this._noise += (v - this._noise) * 0.05;
      else this._noise += (v - this._noise) * 0.0004;
      if (v > this._peak) this._peak = v;
      else this._peak += (v - this._peak) * 0.00002;
      if (this._peak < this._noise * 1.5) this._peak = this._noise * 1.5;

      const span = this._peak - this._noise;
      const hi = this._noise + span * 0.55;
      const lo = this._noise + span * 0.35;
      const contrast = this._peak > this._noise * 2.2 && span > 0.01;

      let next = this._level;
      if (!contrast) next = 0;
      else if (this._level === 0 && v > hi) next = 1;
      else if (this._level === 1 && v < lo) next = 0;

      if (next === this._level) {
        this._runLen++;
        // Long silence ends a burst
        if (this._level === 0 && this._burst && this._runLen * usPerSample > 20000) {
          this._endBurst(nowMs);
          this._havePulse = false;
        }
        continue;
      }

      const runUs = this._runLen * usPerSample;
      if (this._level === 1) {
        // pulse ended, gap begins
        this._lastPulseUs = runUs;
        this._havePulse = true;
        if (this._burst) {
          this._burst.peak = Math.max(this._burst.peak, this._peak);
        }
      } else {
        // gap ended, new pulse begins
        if (this._havePulse) {
          this._onPulseGap(this._lastPulseUs, runUs, nowMs, out);
        }
        if (!this._burst) this._startBurst();
      }
      this._level = next;
      this._runLen = 1;
    }
    return out;
  }
}

/**
 * Decimate interleaved IQ to a low-rate envelope around the tuned offset.
 * Keeps state across blocks.
 */
export class EnvelopeDecimator {
  constructor(targetRate = ISM_TARGET_RATE_HZ) {
    this.targetRate = targetRate;
    this.reset();
  }

  reset() {
    this._phase = 0;
    this._accI = 0;
    this._accQ = 0;
    this._count = 0;
    this._lp1 = 0;
    this._lp2 = 0;
  }

  process(iq, sampleRate, offsetHz = 0) {
    const pairs = iq.length >>> 1;
    const dec = Math.max(1, Math.round(sampleRate / this.targetRate));
    const rate = sampleRate / dec;
    const out = new Float32Array(Math.ceil(pairs / dec) + 2);
    let oi = 0;
    const step = (-2 * Math.PI * offsetHz) / sampleRate;
    let phase = this._phase;
    let accI = this._accI;
    let accQ = this._accQ;
    let count = this._count;
    let lp1 = this._lp1;
    let lp2 = this._lp2;
    // Light smoothing at the decimated rate (~8 kHz) to suppress residual noise
    const alpha = 1 - Math.exp((-2 * Math.PI * 8000) / rate);
    for (let i = 0; i < pairs; i++) {
      const I = iq[i * 2];
      const Q = iq[i * 2 + 1];
      let mi = I;
      let mq = Q;
      if (offsetHz !== 0) {
        const c = Math.cos(phase);
        const s = Math.sin(phase);
        mi = I * c - Q * s;
        mq = I * s + Q * c;
        phase += step;
        if (phase > Math.PI * 2) phase -= Math.PI * 2;
        else if (phase < -Math.PI * 2) phase += Math.PI * 2;
      }
      accI += mi;
      accQ += mq;
      count++;
      if (count >= dec) {
        const ai = accI / count;
        const aq = accQ / count;
        accI = 0;
        accQ = 0;
        count = 0;
        const mag = Math.hypot(ai, aq);
        lp1 += alpha * (mag - lp1);
        lp2 += alpha * (lp1 - lp2);
        if (oi < out.length) out[oi++] = lp2;
      }
    }
    this._phase = phase;
    this._accI = accI;
    this._accQ = accQ;
    this._count = count;
    this._lp1 = lp1;
    this._lp2 = lp2;
    return { envelope: out.subarray(0, oi), rate };
  }
}
