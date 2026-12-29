// Real-time CTCSS (50 EIA tones) and DCS (Golay 23,12) sub-audible tone detector.
// Operates on pre-high-pass NFM/FM demodulated audio. RX-only analysis.

export const CTCSS_TONES = Object.freeze([
  67.0, 69.3, 71.9, 74.4, 77.0, 79.7, 82.5, 85.4, 88.5, 91.5,
  94.8, 97.4, 100.0, 103.5, 107.2, 110.9, 114.8, 118.8, 123.0, 127.3,
  131.8, 136.5, 141.3, 146.2, 151.4, 156.7, 159.8, 162.2, 165.5, 167.9,
  171.3, 173.8, 177.3, 179.9, 183.5, 186.2, 189.9, 192.8, 196.6, 199.5,
  203.5, 206.5, 210.7, 218.1, 225.7, 229.1, 233.6, 241.8, 250.3, 254.1,
]);

export const DCS_CODES = Object.freeze([
  "023", "025", "026", "031", "032", "036", "043", "047", "051", "053",
  "054", "065", "071", "072", "073", "074", "114", "115", "116", "122",
  "125", "131", "132", "134", "143", "145", "152", "155", "156", "162",
  "165", "172", "174", "205", "212", "223", "225", "226", "243", "244",
  "245", "246", "251", "252", "255", "261", "263", "265", "266", "271",
  "274", "306", "311", "315", "325", "331", "332", "343", "346", "351",
  "356", "364", "365", "371", "411", "412", "413", "423", "431", "432",
  "445", "446", "452", "454", "455", "462", "464", "465", "466", "503",
  "506", "516", "523", "526", "532", "546", "565", "606", "612", "624",
  "627", "631", "632", "654", "662", "664", "703", "712", "723", "731",
  "732", "734", "743", "754",
]);

export const GOLAY_POLY = 0xc75; // x^11 + x^10 + x^6 + x^5 + x^4 + x^2 + 1
export const DCS_BAUD = 134.4;
const SUB_RATE = 3200; // analysis rate for both detectors

function parseOctalCode(octalCode) {
  if (typeof octalCode === "number") {
    // Numeric values are interpreted as the octal digits written in decimal (e.g. 23 -> "023").
    return parseInt(String(octalCode).padStart(3, "0"), 8) & 0x1ff;
  }
  return parseInt(String(octalCode).padStart(3, "0"), 8) & 0x1ff;
}

/**
 * Encode a DCS 23-bit Golay codeword.
 * Transmission order (index 0 transmitted first):
 *   9-bit octal code LSB-first, fixed marker 1,0,0, then 11 Golay parity bits P1..P11.
 * Parity follows the standard DCS / Golay(23,12) code (generator polynomial 0xC75),
 * evaluated with the published DCS parity equations.
 * Returns array of 23 bits (0/1). inverted=true complements every bit (DCS "I").
 */
export function encodeDcsCodeword(octalCode, inverted = false) {
  const code = parseOctalCode(octalCode);
  const c = [];
  for (let i = 0; i < 9; i++) c.push((code >> i) & 1); // c[0] = C1 = LSB
  const C = (n) => c[n - 1];
  const x = (...a) => a.reduce((acc, v) => acc ^ v, 0);
  const P = [
    x(C(1), C(2), C(3), C(4), C(5), C(8)),
    1 ^ x(C(2), C(3), C(4), C(5), C(6), C(9)),
    x(C(1), C(2), C(6), C(7), C(8)),
    1 ^ x(C(2), C(3), C(7), C(8), C(9)),
    1 ^ x(C(1), C(2), C(5), C(9)),
    1 ^ x(C(1), C(4), C(5), C(6), C(8)),
    x(C(1), C(3), C(4), C(6), C(7), C(8), C(9)),
    x(C(2), C(4), C(5), C(7), C(8), C(9)),
    x(C(3), C(5), C(6), C(8), C(9)),
    1 ^ x(C(4), C(6), C(7), C(9)),
    1 ^ x(C(1), C(2), C(3), C(4), C(7)),
  ];
  const bits = [...c, 1, 0, 0, ...P];
  if (inverted) return bits.map((b) => b ^ 1);
  return bits;
}

function bitsToInt(bits) {
  let v = 0;
  for (const b of bits) v = (v << 1) | (b & 1);
  return v >>> 0;
}

const DCS_LOOKUP = (() => {
  const map = new Map();
  for (const code of DCS_CODES) {
    map.set(bitsToInt(encodeDcsCodeword(code, false)), { code, inverted: false });
    map.set(bitsToInt(encodeDcsCodeword(code, true)), { code, inverted: true });
  }
  return map;
})();

class Decimator {
  constructor(targetRate) {
    this.targetRate = targetRate;
    this.reset();
  }
  reset() {
    this.acc = 0;
    this.count = 0;
    this.lp = 0;
    this.lp2 = 0;
    this.lp3 = 0;
    this.lp4 = 0;
    this.inRate = 0;
    this.dec = 1;
  }
  /** Average-decimate with a one-pole pre-lowpass. Returns { samples, rate }. */
  process(input, inRate, cutoffHz) {
    if (this.inRate !== inRate) {
      this.inRate = inRate;
      this.dec = Math.max(1, Math.round(inRate / this.targetRate));
      this.alpha = 1 - Math.exp((-2 * Math.PI * cutoffHz * 1.6) / inRate);
      this.acc = 0;
      this.count = 0;
    }
    const out = new Float32Array(Math.ceil(input.length / this.dec) + 1);
    let oi = 0;
    for (let i = 0; i < input.length; i++) {
      this.lp += this.alpha * (input[i] - this.lp);
      this.lp2 += this.alpha * (this.lp - this.lp2);
      this.lp3 += this.alpha * (this.lp2 - this.lp3);
      this.lp4 += this.alpha * (this.lp3 - this.lp4);
      this.acc += this.lp4;
      this.count++;
      if (this.count >= this.dec) {
        if (oi < out.length) out[oi++] = this.acc / this.count;
        this.acc = 0;
        this.count = 0;
      }
    }
    return { samples: out.subarray(0, oi), rate: inRate / this.dec };
  }
}

export class SubtoneDetector {
  constructor() {
    this.reset();
  }

  reset() {
    this._dec = new Decimator(SUB_RATE);
    this._win = [];
    this._winLen = 0;
    this._hop = 0;
    this._candKey = null;
    this._candCount = 0;
    this._locked = null;
    this._missCount = 0;
    this._dcsBuf = [];
    this._dcsCand = null;
    this._dcsCandCount = 0;
    this._dcsLocked = null;
    this._dcsMiss = 0;
    this._lpDcs = 0;
    this._result = { type: null, label: "—", toneHz: null, code: null, inverted: false, snrDb: 0, stable: false };
  }

  get result() {
    return { ...this._result };
  }

  /**
   * Feed demodulated audio (pre high-pass). Returns current detection.
   */
  processAudio(audio, sampleRate) {
    if (!audio || !audio.length || !(sampleRate > 0)) return this.result;
    const { samples, rate } = this._dec.process(audio, sampleRate, 280);
    if (!this._winLen) {
      this._winLen = Math.round(rate * 0.24); // ~240 ms
      this._hop = Math.round(this._winLen / 2);
      this._hann = new Float32Array(this._winLen);
      for (let i = 0; i < this._winLen; i++) {
        this._hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (this._winLen - 1)));
      }
      this._coeffs = CTCSS_TONES.map((f) => 2 * Math.cos((2 * Math.PI * f) / rate));
      this._coeffLo = CTCSS_TONES.map((f) => 2 * Math.cos((2 * Math.PI * (f - 2.2)) / rate));
      this._coeffHi = CTCSS_TONES.map((f) => 2 * Math.cos((2 * Math.PI * (f + 2.2)) / rate));
    }

    for (let i = 0; i < samples.length; i++) this._win.push(samples[i]);

    // DCS uses the same decimated stream, low-passed below ~300 Hz (already ~280 Hz).
    this._processDcs(samples, rate);

    while (this._win.length >= this._winLen) {
      this._analyzeCtcss(rate);
      this._win.splice(0, this._hop);
    }
    this._updateResult();
    return this.result;
  }

  _analyzeCtcss() {
    const N = this._winLen;
    const x = this._win;
    // Remove DC
    let mean = 0;
    for (let i = 0; i < N; i++) mean += x[i];
    mean /= N;
    const buf = new Float32Array(N);
    let energy = 0;
    for (let i = 0; i < N; i++) {
      buf[i] = (x[i] - mean) * this._hann[i];
      energy += buf[i] * buf[i];
    }

    const powers = new Float64Array(CTCSS_TONES.length);
    for (let t = 0; t < CTCSS_TONES.length; t++) {
      const coeff = this._coeffs[t];
      let s1 = 0;
      let s2 = 0;
      for (let i = 0; i < N; i++) {
        const s = buf[i] + coeff * s1 - s2;
        s2 = s1;
        s1 = s;
      }
      powers[t] = s1 * s1 + s2 * s2 - coeff * s1 * s2;
    }

    let peakIdx = 0;
    for (let t = 1; t < powers.length; t++) if (powers[t] > powers[peakIdx]) peakIdx = t;
    const sorted = Array.from(powers).sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] || 1e-18;
    let second = 0;
    for (let t = 0; t < powers.length; t++) {
      if (t === peakIdx) continue;
      // ignore immediate neighbours (window leakage)
      if (Math.abs(t - peakIdx) <= 1) continue; // adjacent bins carry Hann leakage of the peak
      if (powers[t] > second) second = powers[t];
    }
    const peak = powers[peakIdx];
    const peakToMedian = peak / (median + 1e-18);
    const peakToSecond = peak / (second + 1e-18);
    const snrDb = 10 * Math.log10(peakToMedian + 1e-18);
    const gPow = (coeff) => {
      let s1 = 0;
      let s2 = 0;
      for (let i = 0; i < N; i++) {
        const s = buf[i] + coeff * s1 - s2;
        s2 = s1;
        s1 = s;
      }
      return s1 * s1 + s2 * s2 - coeff * s1 * s2;
    };
    const offLo = gPow(this._coeffLo[peakIdx]);
    const offHi = gPow(this._coeffHi[peakIdx]);
    const onCenter = peak >= offLo * 1.15 && peak >= offHi * 1.15;

    // Tone must dominate the sub-audible bank.
    const detected =
      energy > 1e-9 &&
      peakToMedian > 40 &&
      peakToSecond > 3.2 &&
      onCenter &&
      snrDb > 16;

    const key = detected ? peakIdx : null;
    if (key !== null && key === this._candKey) this._candCount++;
    else {
      this._candKey = key;
      this._candCount = key === null ? 0 : 1;
    }

    if (key !== null && this._candCount >= 2) {
      this._locked = { idx: key, snrDb };
      this._missCount = 0;
    } else if (this._locked) {
      if (key === this._locked.idx) {
        this._locked.snrDb = snrDb;
        this._missCount = 0;
      } else {
        this._missCount++;
        if (this._missCount >= 3) {
          this._locked = null;
          this._missCount = 0;
        }
      }
    }
  }

  _processDcs(samples, rate) {
    const spb = rate / DCS_BAUD;
    for (let i = 0; i < samples.length; i++) this._dcsBuf.push(samples[i]);
    const need = Math.ceil(spb * 23 * 3) + 4;
    // Evaluate whenever we have at least ~3 codewords (~0.5 s)
    if (this._dcsBuf.length < need) return;

    const buf = this._dcsBuf;
    const phases = 8;
    let best = null;
    const votes = new Map();

    for (let p = 0; p < phases; p++) {
      const phase = (p / phases) * spb;
      const bits = [];
      for (let b = 0; ; b++) {
        const center = phase + (b + 0.5) * spb;
        if (center >= buf.length - 1) break;
        const i0 = Math.floor(center);
        const frac = center - i0;
        const v = buf[i0] * (1 - frac) + buf[i0 + 1] * frac;
        bits.push(v >= 0 ? 1 : 0);
      }
      if (bits.length < 46) continue;
      // Slide 23-bit windows; count exact matches and require repetition (periodic code)
      const counts = new Map();
      for (let s = 0; s + 23 <= bits.length; s++) {
        let v = 0;
        for (let k = 0; k < 23; k++) v = ((v << 1) | bits[s + k]) >>> 0;
        const hit = DCS_LOOKUP.get(v);
        if (hit) {
          const key = hit.code + (hit.inverted ? "I" : "N");
          counts.set(key, (counts.get(key) || 0) + 1);
        }
      }
      for (const [key, c] of counts) {
        // A continuous DCS stream repeats every 23 bits, so aligned windows match repeatedly.
        if (c >= 2) votes.set(key, Math.max(votes.get(key) || 0, c));
      }
    }

    for (const [key, c] of votes) {
      if (!best || c > best.c) best = { key, c };
    }

    if (best) {
      if (this._dcsCand === best.key) this._dcsCandCount++;
      else {
        this._dcsCand = best.key;
        this._dcsCandCount = 1;
      }
      if (this._dcsCandCount >= 1) {
        this._dcsLocked = best.key;
        this._dcsMiss = 0;
      }
    } else {
      this._dcsCand = null;
      this._dcsCandCount = 0;
      if (this._dcsLocked) {
        this._dcsMiss++;
        if (this._dcsMiss >= 3) this._dcsLocked = null;
      }
    }

    // Keep last ~1.2 codewords of overlap for continuity, drop older
    const keep = Math.ceil(spb * 30);
    if (buf.length > keep) buf.splice(0, buf.length - keep);
  }

  _updateResult() {
    if (this._dcsLocked) {
      const inverted = this._dcsLocked.endsWith("I");
      const code = this._dcsLocked.slice(0, 3);
      this._result = {
        type: "DCS",
        label: `DCS D${code}${inverted ? "I" : "N"}`,
        toneHz: null,
        code,
        inverted,
        snrDb: 0,
        stable: true,
      };
      return;
    }
    if (this._locked) {
      const toneHz = CTCSS_TONES[this._locked.idx];
      this._result = {
        type: "CTCSS",
        label: `CTCSS ${toneHz.toFixed(1)} Hz`,
        toneHz,
        code: null,
        inverted: false,
        snrDb: Math.round(this._locked.snrDb * 10) / 10,
        stable: true,
      };
      return;
    }
    this._result = { type: null, label: "—", toneHz: null, code: null, inverted: false, snrDb: 0, stable: false };
  }
}

/** Generate DCS baseband samples (NRZ, ±amplitude) for tests/demo. */
export function generateDcsBaseband(octalCode, inverted, sampleRate, seconds, amplitude = 0.1) {
  const bits = encodeDcsCodeword(octalCode, inverted);
  const n = Math.round(sampleRate * seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const bitIdx = Math.floor((i / sampleRate) * DCS_BAUD) % 23;
    out[i] = (bits[bitIdx] ? 1 : -1) * amplitude;
  }
  return out;
}
