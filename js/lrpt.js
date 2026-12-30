// Meteor-M weather satellite images (LRPT, 137 MHz): offset QPSK at 72 ksym/s, a K=7
// convolutional code, CCSDS frames with Reed-Solomon and strips compressed like JPEG.
// Written from the published CCSDS and JPEG (ITU T.81) formats. Receive-only.
import { ReedSolomon } from "./reed-solomon.js";

export const LRPT_FREQ_HZ = 137_900_000; // Meteor-M N2-4
export const LRPT_SYMBOL_RATE = 72_000;
export const LRPT_PASS_HZ = 66_000; // half of the signal plus tuning error
export const LRPT_STOP_HZ = 120_000;
export const LRPT_LINE_WIDTH = 1568;
export const LRPT_STRIP_WIDTH = 112;
export const LRPT_STRIP_HEIGHT = 8;
export const LRPT_LINES_PER_SECOND = 6.5;
export const LRPT_FIRST_APID = 64; // channel 1 of the instrument; channel 6 is 69

const TARGET_RATE = 4 * LRPT_SYMBOL_RATE;
const ROLL_OFF = 0.6;
const TAU = 2 * Math.PI;

// --- Reception: carrier and symbol timing ---

function rootRaisedCosine(rate) {
  const half = Math.round((4 * rate) / LRPT_SYMBOL_RATE);
  const taps = new Float32Array(2 * half + 1);
  const b = ROLL_OFF;
  let energy = 0;
  for (let n = -half; n <= half; n++) {
    const t = (n * LRPT_SYMBOL_RATE) / rate;
    let v;
    if (n === 0) v = 1 - b + (4 * b) / Math.PI;
    else if (Math.abs(1 - (4 * b * t) ** 2) < 1e-6) v = (b / Math.SQRT2) * ((1 + 2 / Math.PI) * Math.sin(Math.PI / (4 * b)) + (1 - 2 / Math.PI) * Math.cos(Math.PI / (4 * b)));
    else v = (Math.sin(Math.PI * t * (1 - b)) + 4 * b * t * Math.cos(Math.PI * t * (1 + b))) / (Math.PI * t * (1 - (4 * b * t) ** 2));
    taps[n + half] = v;
    energy += v * v;
  }
  return taps.map((v) => v / Math.sqrt(energy));
}

/** In-place radix-2 transform of split real and imaginary parts. */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2;
    for (let k = 0; k < half; k++) {
      const c = Math.cos((TAU * k) / size);
      const s = -Math.sin((TAU * k) / size);
      for (let a = k; a < n; a += size) {
        const b = a + half;
        const r = re[b] * c - im[b] * s;
        const q = re[b] * s + im[b] * c;
        re[b] = re[a] - r;
        im[b] = im[a] - q;
        re[a] += r;
        im[a] += q;
      }
    }
  }
}

const BLOCK = 1024; // samples per correction of the loops, about 3.6 ms
const SEARCH_SIZE = 16_384;
const SEARCH_RANGE_HZ = 9_000;
const LINE_FOUND = 7; // times the average of the spectrum
const LOCK_LOST = 0.042;

/**
 * The square of an offset QPSK signal has two lines, at twice the carrier error plus and
 * minus the symbol rate. Their phases give the carrier phase and the symbol timing, with
 * no decision on the symbols: this keeps working well below the level where images decode.
 */
export class LrptDemodulator {
  constructor(rate) {
    this.rate = rate;
    this.taps = rootRaisedCosine(rate);
    this.reset();
  }

  reset() {
    this.locked = false;
    this.freqHz = 0;
    this.quality = 0;
    this._arm = 0;
    this._pending = new Float32Array(0);
    this._startLoops(0);
  }

  _startLoops(freqHz) {
    const history = this.taps.length - 1;
    this.freqHz = freqHz;
    this._theta = 0;
    this._phi = 0;
    this._late = 0;
    this._crossed = 0; // half symbols already read
    this._symbolHz = LRPT_SYMBOL_RATE;
    this._re = new Float32Array(history + BLOCK);
    this._im = new Float32Array(history + BLOCK);
    this._out = new Float32Array(2 * (BLOCK + 3)); // filtered samples, after the last 3 of the block before
    this._phases = new Float64Array(BLOCK + 3);
    this._level = 0;
    this._fresh = 40; // blocks with faster loops
    this.quality = 0.2;
  }

  /** The receiver moved its tuning: the signal is now this much lower or higher. */
  shift(hz) {
    this.freqHz += hz;
  }

  _search(iq) {
    const n = SEARCH_SIZE;
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      const i = iq[2 * k];
      const q = iq[2 * k + 1];
      const window = 0.5 - 0.5 * Math.cos((TAU * k) / n);
      re[k] = (i * i - q * q) * window;
      im[k] = 2 * i * q * window;
    }
    fft(re, im);
    const bin = this.rate / n;
    const apart = LRPT_SYMBOL_RATE / bin;
    const reach = Math.round((2 * SEARCH_RANGE_HZ) / bin);
    const power = (k) => {
      const at = (Math.round(k) + n) % n;
      return re[at] ** 2 + im[at] ** 2;
    };
    // The lines may fall between two bins
    const line = (k) => Math.max(power(k - 0.5), power(k + 0.5));
    let best = 0;
    let bestAt = 0;
    let sum = 0;
    for (let k = -reach; k <= reach; k++) {
      const up = line(k + apart);
      const down = line(k - apart);
      sum += up + down;
      const both = Math.min(up, down); // a plain carrier has only one
      if (both > best) {
        best = both;
        bestAt = k;
      }
    }
    const average = sum / (2 * (2 * reach + 1));
    return best > LINE_FOUND * average ? (bestAt * bin) / 2 : null;
  }

  /** Interleaved I/Q in; soft bits out, two for each symbol, one of each arm. */
  process(iq) {
    let input = iq;
    if (this._pending.length) {
      input = new Float32Array(this._pending.length + iq.length);
      input.set(this._pending);
      input.set(iq, this._pending.length);
    }
    const soft = [];
    let at = 0;
    for (;;) {
      if (!this.locked) {
        if (input.length - at < 2 * SEARCH_SIZE) break;
        const found = this._search(input.subarray(at));
        if (found === null) {
          at += 2 * SEARCH_SIZE;
          continue;
        }
        this._startLoops(found);
        this.locked = true;
      }
      if (input.length - at < 2 * BLOCK) break;
      this._block(input, at, soft);
      at += 2 * BLOCK;
      if (this.quality < LOCK_LOST) this.locked = false;
    }
    this._pending = input.slice(at);
    return soft;
  }

  _block(iq, from, soft) {
    const { taps, rate, _re: re, _im: im, _out: out, _phases: phases } = this;
    const history = taps.length - 1;
    const step = (-TAU * this.freqHz) / rate;
    for (let k = 0; k < BLOCK; k++) {
      const a = step * k - this._theta;
      const c = Math.cos(a);
      const s = Math.sin(a);
      const i = iq[from + 2 * k];
      const q = iq[from + 2 * k + 1];
      re[history + k] = i * c - q * s;
      im[history + k] = i * s + q * c;
    }
    this._theta = (this._theta - step * BLOCK) % TAU;

    const phaseStep = (TAU * this._symbolHz) / rate;
    const half = history / 2;
    let upRe = 0;
    let upIm = 0;
    let downRe = 0;
    let downIm = 0;
    let total = 0;
    for (let k = 0; k < BLOCK; k++) {
      let i = taps[half] * re[k + half];
      let q = taps[half] * im[k + half];
      for (let t = 0; t < half; t++) {
        const h = taps[t];
        i += h * (re[k + t] + re[k + history - t]);
        q += h * (im[k + t] + im[k + history - t]);
      }
      out[2 * (k + 3)] = i;
      out[2 * (k + 3) + 1] = q;
      const phi = this._phi + phaseStep * k;
      phases[k + 3] = phi;
      const sr = i * i - q * q;
      const si = 2 * i * q;
      const c = Math.cos(phi);
      const s = Math.sin(phi);
      upRe += sr * c + si * s;
      upIm += si * c - sr * s;
      downRe += sr * c - si * s;
      downIm += si * c + sr * s;
      total += i * i + q * q;
    }
    re.copyWithin(0, BLOCK);
    im.copyWithin(0, BLOCK);

    this._level = Math.sqrt(total / BLOCK) || 1;
    const up = Math.atan2(upIm, upRe);
    const down = Math.atan2(downIm, downRe);
    const carrierError = (up + down) / 4;
    const timingError = (up - down) / 2;
    // With a changing Doppler shift the loop runs late by a steady angle: turn the symbols by it
    this._late += 0.1 * (carrierError - this._late);
    this._strobe(soft);
    this._phi += phaseStep * BLOCK;
    const fast = this._fresh > 0;
    if (fast) this._fresh--;
    const gain = fast ? 0.4 : 0.15;
    const drift = fast ? 0.05 : 0.008;
    const seconds = BLOCK / rate;
    this._theta += gain * carrierError;
    this.freqHz += (drift * carrierError) / (TAU * seconds);
    this._phi += gain * timingError;
    this._symbolHz += (drift * 0.3 * timingError) / (TAU * seconds);
    this._symbolHz = Math.min(LRPT_SYMBOL_RATE + 8, Math.max(LRPT_SYMBOL_RATE - 8, this._symbolHz));
    const strength = total ? (Math.hypot(upRe, upIm) + Math.hypot(downRe, downIm)) / (2 * total) : 0;
    this.quality += 0.05 * (strength - this.quality);

    // What the next block needs to interpolate across the border
    out.copyWithin(0, 2 * BLOCK, 2 * (BLOCK + 3));
    const turns = Math.floor(this._phi / TAU) * TAU;
    this._phi -= turns;
    this._crossed -= Math.round(turns / Math.PI);
    for (let k = 0; k < 3; k++) phases[k] = this._phi - phaseStep * (3 - k);
  }

  /** One arm is read when the timing phase is 0 and the other half a symbol later. */
  _strobe(soft) {
    const cos = Math.cos(this._late);
    const sin = Math.sin(this._late);
    const { _out: out, _phases: phases, _level: level } = this;
    for (let k = 1; k < BLOCK + 1; k++) {
      const a = phases[k] / Math.PI;
      const b = phases[k + 1] / Math.PI;
      const crossed = Math.floor(b);
      // The loop moves the phase between blocks: that must not skip or repeat a reading
      if (crossed <= this._crossed) continue;
      this._crossed = crossed;
      const t = Math.max(0, Math.min(1, (crossed - a) / (b - a)));
      const arm = crossed & 1;
      const other = arm ? -sin : sin;
      const read = (n) => out[2 * n + arm] * cos + out[2 * n + 1 - arm] * other;
      const p0 = read(k - 1);
      const p1 = read(k);
      const p2 = read(k + 1);
      const p3 = read(k + 2);
      const v = p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
      if (this._arm !== arm) soft.push(0); // even positions always belong to the first arm
      soft.push(Math.max(-2, Math.min(2, v / level)));
      this._arm = arm ^ 1;
    }
  }
}

// --- Convolutional code: K=7, rate 1/2, polynomials 171 and 133 (octal) ---

const parity = (v) => {
  let p = 0;
  for (; v; v &= v - 1) p ^= 1;
  return p;
};
// Outputs for the 128 contents of the register, newest bit on top
const CODE = Uint8Array.from({ length: 128 }, (_, reg) => (parity(reg & 0x79) << 1) | parity(reg & 0x5b));

export function convolve(bits, state = 0) {
  const out = new Uint8Array(bits.length * 2);
  bits.forEach((bit, n) => {
    const reg = (bit << 6) | state;
    out[2 * n] = CODE[reg] >> 1;
    out[2 * n + 1] = CODE[reg] & 1;
    state = reg >> 1;
  });
  return { bits: out, state };
}

const TRACE = 128; // decisions left to mature before a bit is given

export class Viterbi {
  constructor() {
    this.reset();
  }

  reset() {
    this._metrics = new Float32Array(64);
    this._next = new Float32Array(64);
    this._decisions = new Uint8Array(0);
    this._held = 0;
  }

  /** Soft pairs in (positive: 1). Gives the bits that matured and how well the path fits, up to 1. */
  decode(soft) {
    const steps = soft.length >>> 1;
    const decisions = new Uint8Array((this._held + steps) * 64);
    decisions.set(this._decisions);
    let at = this._held * 64;
    let metrics = this._metrics;
    let next = this._next;
    let total = 0;
    const before = Math.max(...metrics);
    const branch = new Float32Array(4);
    for (let n = 0; n < steps; n++) {
      const a = soft[2 * n];
      const b = soft[2 * n + 1];
      total += Math.abs(a) + Math.abs(b);
      branch[0] = -a - b;
      branch[1] = b - a;
      branch[2] = a - b;
      branch[3] = a + b;
      for (let to = 0; to < 64; to++) {
        // The register is the new bit (top of `to`), then the old state, whose last bit leaves
        const reg = to << 1;
        const m0 = metrics[reg & 63] + branch[CODE[reg]];
        const m1 = metrics[(reg & 63) | 1] + branch[CODE[reg | 1]];
        if (m1 > m0) {
          next[to] = m1;
          decisions[at + to] = 1;
        } else {
          next[to] = m0;
        }
      }
      at += 64;
      [metrics, next] = [next, metrics];
    }
    let best = 0;
    for (let s = 1; s < 64; s++) if (metrics[s] > metrics[best]) best = s;
    const top = metrics[best];
    const fit = total ? (top - before) / total : 0;

    const count = this._held + steps;
    const ready = Math.max(0, count - TRACE);
    const bits = new Uint8Array(ready);
    let state = best;
    for (let n = count - 1; n >= 0; n--) {
      if (n < ready) bits[n] = state >> 5;
      state = ((state << 1) & 63) | decisions[n * 64 + state];
    }
    this._decisions = decisions.slice(ready * 64);
    this._held = count - ready;
    for (let s = 0; s < 64; s++) metrics[s] -= top;
    this._metrics = metrics;
    this._next = next;
    return { bits, fit };
  }
}

// --- Frames ---

const SYNC_WORD = 0x1acffc1d;
const FRAME_BYTES = 1020; // after the sync word: 4 interleaved Reed-Solomon words
const WORDS = 4;
const DATA_BYTES = 892;

/** Bytes added to the frame to avoid long runs: x^8 + x^7 + x^5 + x^3 + 1. */
const SCRAMBLE = (() => {
  const out = new Uint8Array(255);
  let reg = 0xff;
  for (let n = 0; n < 255 * 8; n++) {
    out[n >> 3] = (out[n >> 3] << 1) | (reg & 1);
    const bit = parity(reg & 0b10101001);
    reg = (reg >> 1) | (bit << 7);
  }
  return out;
})();

// Meteor-M sends the symbols as they are, not in the dual basis of the CCSDS standard (seen in a real recording)
const RS = new ReedSolomon({ fieldPolynomial: 0x187, firstRoot: 112, parityBytes: 32, rootStep: 11 });

/** Undoes the scrambling and corrects a frame. Returns its 892 bytes and how many were fixed, or null. */
export function correctLrptFrame(frame) {
  const data = new Uint8Array(DATA_BYTES);
  const word = new Uint8Array(255);
  let corrected = 0;
  for (let w = 0; w < WORDS; w++) {
    for (let n = 0; n < 255; n++) {
      const at = n * WORDS + w;
      word[254 - n] = frame[at] ^ SCRAMBLE[at % 255];
    }
    const fixed = RS.correct(word);
    if (fixed < 0) return null;
    corrected += fixed;
    for (let n = 0; n < 223; n++) data[n * WORDS + w] = word[254 - n];
  }
  return { data, corrected };
}

/** Finds the frames in the decoded bits. Feeds on any number of bits at a time. */
export class LrptFramer {
  constructor() {
    this.reset();
  }

  reset() {
    this._last = 0;
    this._shift = 0;
    this._wait = 0; // bits left of the current frame
    this._expect = false; // a sync word is due now
    this._frame = new Uint8Array(FRAME_BYTES);
  }

  process(bits) {
    const frames = [];
    for (const bit of bits) {
      const value = bit ^ this._last; // the bits are sent as changes, so an inverted signal reads the same
      this._last = bit;
      if (this._wait > 0) {
        const at = FRAME_BYTES * 8 - this._wait;
        this._frame[at >> 3] = (this._frame[at >> 3] << 1) | value;
        if (--this._wait === 0) {
          frames.push(this._frame);
          this._frame = new Uint8Array(FRAME_BYTES);
          this._due = 32;
        }
        continue;
      }
      this._shift = ((this._shift << 1) | value) >>> 0;
      let wrong = 0;
      for (let v = (this._shift ^ SYNC_WORD) >>> 0; v; v &= v - 1) wrong++;
      const due = this._due > 0 && --this._due === 0;
      if (wrong <= (due ? 8 : 2)) {
        this._wait = FRAME_BYTES * 8;
        this._due = 0;
      }
    }
    return frames;
  }
}

/** Follows the packets across frames. */
export class LrptPackets {
  constructor() {
    this.reset();
  }

  reset() {
    this._bytes = [];
    this._counter = -1;
    this._synced = false;
  }

  /** data: 892 corrected bytes. Returns the complete packets as { apid, count, body }. */
  process(data) {
    const channel = data[1] & 0x3f;
    if (channel === 63) return []; // filling
    const counter = (data[2] << 16) | (data[3] << 8) | data[4];
    if (counter !== ((this._counter + 1) & 0xffffff)) this._synced = false; // frames were lost
    this._counter = counter;
    const first = ((data[8] & 7) << 8) | data[9];
    const zone = data.subarray(10);
    if (!this._synced) {
      if (first >= zone.length) return [];
      this._bytes = [];
      this._synced = true;
      for (let n = first; n < zone.length; n++) this._bytes.push(zone[n]);
    } else {
      // A wrong length would mix up everything that follows: check it against the pointer
      for (const b of zone) this._bytes.push(b);
    }
    const out = [];
    let at = 0;
    const bytes = this._bytes;
    while (bytes.length - at >= 6) {
      const length = ((bytes[at + 4] << 8) | bytes[at + 5]) + 7;
      if (bytes.length - at < length) break;
      out.push({
        apid: ((bytes[at] & 7) << 8) | bytes[at + 1],
        count: ((bytes[at + 2] & 0x3f) << 8) | bytes[at + 3],
        body: Uint8Array.from(bytes.slice(at + 6, at + length)),
      });
      at += length;
    }
    this._bytes = bytes.slice(at);
    return out;
  }
}

// --- Image strips: 14 blocks of 8x8, coded like the luminance of a JPEG (ITU T.81, annex K) ---

const ZIGZAG = (() => {
  const order = Array.from({ length: 64 }, (_, i) => i);
  const key = (i) => {
    const row = i >> 3;
    const col = i & 7;
    const d = row + col;
    return d * 8 + (d % 2 ? row : col);
  };
  return Uint8Array.from(order.sort((a, b) => key(a) - key(b)));
})();

const QUANTIZATION = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];

const quantizationFor = (quality) => {
  const q = Math.min(100, Math.max(1, quality));
  const scale = q < 50 ? 5000 / q : 200 - 2 * q;
  return QUANTIZATION.map((v) => Math.min(255, Math.max(1, Math.floor((v * scale + 50) / 100))));
};

const DC_COUNTS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const AC_COUNTS = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const AC_VALUES = (
  "01020300041105122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a434445464748494a" +
  "535455565758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9ca" +
  "d2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9fa"
)
  .match(/../g)
  .map((h) => parseInt(h, 16));

function huffman(counts, values) {
  const read = new Map(); // length and code -> value
  const write = new Map();
  let code = 0;
  let at = 0;
  counts.forEach((count, i) => {
    for (let k = 0; k < count; k++, at++, code++) {
      read.set((1 << (i + 1)) | code, values[at]);
      write.set(values[at], [code, i + 1]);
    }
    code <<= 1;
  });
  return { read, write };
}
const DC = huffman(DC_COUNTS, DC_VALUES);
const AC = huffman(AC_COUNTS, AC_VALUES);

const COSINES = Float32Array.from({ length: 64 }, (_, i) => Math.cos(((2 * (i & 7) + 1) * (i >> 3) * Math.PI) / 16) * (i >> 3 ? 0.5 : Math.SQRT1_2 / 2));

/** Decodes a strip into 112 x 8 pixels, or null when the data make no sense. */
export function decodeStrip(data, quality) {
  const table = quantizationFor(quality);
  const pixels = new Uint8Array(LRPT_STRIP_WIDTH * LRPT_STRIP_HEIGHT);
  const end = data.length * 8;
  let pos = 0;
  const bit = () => (data[pos >> 3] >> (7 - (pos++ & 7))) & 1;
  const symbol = (codes) => {
    let code = 1;
    for (let n = 0; n < 16 && pos < end; n++) {
      code = (code << 1) | bit();
      const value = codes.read.get(code);
      if (value !== undefined) return value;
    }
    return -1;
  };
  const number = (size) => {
    if (!size) return 0;
    let v = 0;
    for (let n = 0; n < size; n++) v = (v << 1) | bit();
    return v < 1 << (size - 1) ? v - (1 << size) + 1 : v;
  };
  const block = new Float32Array(64);
  const half = new Float32Array(64);
  let dc = 0;
  for (let mcu = 0; mcu < LRPT_STRIP_WIDTH / 8; mcu++) {
    block.fill(0);
    const size = symbol(DC);
    if (size < 0) return null;
    dc += number(size);
    block[0] = dc * table[0];
    for (let k = 1; k < 64; k++) {
      const s = symbol(AC);
      if (s < 0) return null;
      if (s === 0) break;
      k += s >> 4;
      if (k > 63) return null;
      if (s & 15) block[ZIGZAG[k]] = number(s & 15) * table[ZIGZAG[k]];
    }
    if (pos > end) return null;
    for (let row = 0; row < 8; row++) {
      for (let x = 0; x < 8; x++) {
        let sum = 0;
        for (let u = 0; u < 8; u++) sum += block[row * 8 + u] * COSINES[u * 8 + x];
        half[row * 8 + x] = sum;
      }
    }
    for (let x = 0; x < 8; x++) {
      for (let y = 0; y < 8; y++) {
        let sum = 128;
        for (let v = 0; v < 8; v++) sum += half[v * 8 + x] * COSINES[v * 8 + y];
        pixels[y * LRPT_STRIP_WIDTH + mcu * 8 + x] = Math.max(0, Math.min(255, Math.round(sum)));
      }
    }
  }
  return pixels;
}

const PACKETS_PER_CHANNEL = 14;
const PACKETS_PER_ROW = 3 * PACKETS_PER_CHANNEL + 1; // three channels and the telemetry
const COUNT_WRAP = 1 << 14;
const NEW_IMAGE_MS = 5 * 60_000;

/** Places each strip in the image by the packet counter, so what is lost leaves a gap of the right size. */
export class LrptImage {
  constructor() {
    this.reset();
  }

  reset() {
    this._base = null;
    this.image = (this.image ?? 0) + 1;
  }

  /** Returns { image, apid, x, y, pixels, timeMs } or null. */
  place({ apid, count, body }) {
    if (apid < LRPT_FIRST_APID || apid >= LRPT_FIRST_APID + 6 || body.length < 15) return null;
    const mcu = body[8];
    if (mcu % PACKETS_PER_CHANNEL !== 0 || mcu >= LRPT_LINE_WIDTH / 8) return null;
    const pixels = decodeStrip(body.subarray(14), body[13]);
    if (!pixels) return null;
    const timeMs = ((body[2] << 24) | (body[3] << 16) | (body[4] << 8) | body[5]) >>> 0;
    const start = count - mcu / PACKETS_PER_CHANNEL; // of this channel in its row
    let row = this._rowOf(apid, start, timeMs);
    if (row === null) {
      this.reset();
      this._base = { apid, start, timeMs, row: 0 };
      row = 0;
    }
    this._base = { apid, start, timeMs, row };
    return { image: this.image, apid, x: mcu * 8, y: row * LRPT_STRIP_HEIGHT, pixels, timeMs };
  }

  _rowOf(apid, start, timeMs) {
    const last = this._base;
    if (!last) return null;
    const gap = Math.abs(timeMs - last.timeMs);
    if (Math.min(gap, 86_400_000 - gap) > NEW_IMAGE_MS) return null;
    let ahead = (((start - last.start) % COUNT_WRAP) + COUNT_WRAP) % COUNT_WRAP;
    if (ahead > COUNT_WRAP / 2) ahead -= COUNT_WRAP;
    // Channels come in order inside of a row
    const order = Math.sign(apid - last.apid);
    const row = last.row + (order >= 0 ? Math.floor(ahead / PACKETS_PER_ROW) : Math.ceil(ahead / PACKETS_PER_ROW));
    const inside = ahead - (row - last.row) * PACKETS_PER_ROW;
    if (inside !== 0 ? inside % PACKETS_PER_CHANNEL !== 0 || order === 0 : order !== 0) return null;
    return row < 0 ? null : row;
  }
}

// --- The whole receiver ---

const CHUNK_PAIRS = 1024;
const GOOD_FIT = 0.8; // of a decoder on the right arrangement; noise gives less
// Which of the two bits comes first, which arm is inverted, and whether the pair starts in the other arm
const ARRANGEMENTS = Array.from({ length: 8 }, (_, n) => ({ swap: n & 1, invert: (n >> 1) & 1, late: n >> 2 }));

export class LrptDecoder {
  /** tuner: a ChannelTuner (dsp.js). */
  constructor(tuner) {
    this.tuner = tuner;
    this.image = new LrptImage();
    this.reset();
  }

  reset() {
    this.tuner.reset();
    this.demodulator = null;
    this.tunedHz = null;
    this.framer = new LrptFramer();
    this.packets = new LrptPackets();
    this.viterbi = new Viterbi();
    this.image.reset();
    this.arrangement = null;
    this._soft = [];
    this._sinceFrame = Infinity;
    this.frames = 0;
    this.lost = 0;
    this.corrected = 0;
    this.fit = 0;
  }

  getStatus() {
    return {
      signal: !!this.demodulator?.locked && this.arrangement !== null,
      synced: this._sinceFrame < 3 * 8192,
      frames: this.frames,
      lost: this.lost,
      corrected: this.corrected,
      offsetHz: Math.round(this.demodulator?.freqHz ?? 0),
    };
  }

  /** Returns the strips decoded from this block. */
  processIq(iq, sampleRate, centerFreqHz, offsetHz) {
    const { iq: channel, rate } = this.tuner.process(iq, sampleRate, offsetHz, TARGET_RATE, LRPT_PASS_HZ, LRPT_STOP_HZ);
    if (this.demodulator?.rate !== rate) this.demodulator = new LrptDemodulator(rate);
    const tunedHz = centerFreqHz + offsetHz;
    if (this.tunedHz !== null && tunedHz !== this.tunedHz) {
      const moved = this.tunedHz - tunedHz;
      if (Math.abs(moved) < SEARCH_RANGE_HZ) this.demodulator.shift(moved); // following the Doppler shift
      else this.demodulator.reset();
    }
    this.tunedHz = tunedHz;
    return this.processSoft(this.demodulator.process(channel));
  }

  processSoft(soft) {
    for (const v of soft) this._soft.push(v);
    const strips = [];
    const need = 2 * CHUNK_PAIRS + 2;
    let at = 0;
    for (; this._soft.length - at >= need; at += 2 * CHUNK_PAIRS) strips.push(...this._chunk(this._soft.slice(at, at + need)));
    if (at) this._soft = this._soft.slice(at);
    return strips;
  }

  _arrange(chunk, { swap, invert, late }) {
    const out = new Float32Array(2 * CHUNK_PAIRS);
    for (let n = 0; n < CHUNK_PAIRS; n++) {
      const a = chunk[2 * n + late];
      const b = chunk[2 * n + late + 1] * (invert ? -1 : 1);
      out[2 * n] = swap ? b : a;
      out[2 * n + 1] = swap ? a : b;
    }
    return out;
  }

  _chunk(chunk) {
    let result = this.arrangement && this.viterbi.decode(this._arrange(chunk, this.arrangement));
    if (!result || result.fit < GOOD_FIT) {
      // Lost, or the carrier slipped a quarter of a turn: look for the arrangement that fits
      const fits = ARRANGEMENTS.map((arrangement) => ({ arrangement, fit: new Viterbi().decode(this._arrange(chunk, arrangement)).fit })).sort((a, b) => b.fit - a.fit);
      if (fits[0].arrangement !== this.arrangement && fits[0].fit > fits[1].fit + 0.03) {
        this.arrangement = fits[0].arrangement;
        this.viterbi.reset();
        result = this.viterbi.decode(this._arrange(chunk, this.arrangement));
      }
    }
    this.fit = result?.fit ?? 0;
    if (!result) return [];
    this._sinceFrame += result.bits.length;
    const strips = [];
    for (const frame of this.framer.process(result.bits)) {
      const good = correctLrptFrame(frame);
      if (!good) {
        this.lost++;
        continue;
      }
      this.frames++;
      this.corrected += good.corrected;
      this._sinceFrame = 0;
      for (const packet of this.packets.process(good.data)) {
        const strip = this.image.place(packet);
        if (strip) strips.push(strip);
      }
    }
    return strips;
  }
}

// --- Encoder, only for the simulated signal and the tests ---

export function encodeStrip(pixels, quality) {
  const table = quantizationFor(quality);
  const bits = [];
  const put = (value, size) => {
    for (let n = size - 1; n >= 0; n--) bits.push((value >> n) & 1);
  };
  const sizeOf = (v) => (v ? 32 - Math.clz32(Math.abs(v)) : 0);
  const number = (v, size) => put(v < 0 ? v + (1 << size) - 1 : v, size);
  let dc = 0;
  for (let mcu = 0; mcu < LRPT_STRIP_WIDTH / 8; mcu++) {
    const half = new Float32Array(64);
    const block = new Int32Array(64);
    for (let y = 0; y < 8; y++) {
      for (let u = 0; u < 8; u++) for (let x = 0; x < 8; x++) half[y * 8 + u] += (pixels[y * LRPT_STRIP_WIDTH + mcu * 8 + x] - 128) * COSINES[u * 8 + x];
    }
    for (let v = 0; v < 8; v++) {
      for (let u = 0; u < 8; u++) {
        let sum = 0;
        for (let y = 0; y < 8; y++) sum += half[y * 8 + u] * COSINES[v * 8 + y];
        block[v * 8 + u] = Math.round(sum / table[v * 8 + u]);
      }
    }
    const change = block[0] - dc;
    dc = block[0];
    put(...DC.write.get(sizeOf(change)));
    number(change, sizeOf(change));
    let run = 0;
    for (let k = 1; k < 64; k++) {
      const v = block[ZIGZAG[k]];
      if (!v) {
        run++;
        continue;
      }
      for (; run > 15; run -= 16) put(...AC.write.get(0xf0));
      put(...AC.write.get((run << 4) | sizeOf(v)));
      number(v, sizeOf(v));
      run = 0;
    }
    if (run) put(...AC.write.get(0));
  }
  while (bits.length % 8) bits.push(1);
  return Uint8Array.from({ length: bits.length / 8 }, (_, n) => parseInt(bits.slice(n * 8, n * 8 + 8).join(""), 2));
}

/** Makes the signal of a satellite, one row of strips at a time. */
export class LrptEncoder {
  constructor({ apids = [64, 65, 67], quality = 80, count = 0, timeMs = 43_200_000 } = {}) {
    Object.assign(this, { apids, quality, count, timeMs });
    this.queue = []; // bytes of packets not sent yet
    this.starts = []; // where packets start in the queue
    this.counter = 0;
    this.last = 0;
    this.state = 0;
  }

  _packet(apid, body) {
    const length = body.length - 1;
    this.starts.push(this.queue.length);
    this.queue.push(0x08 | (apid >> 8), apid & 255, 0xc0 | (this.count >> 8), this.count & 255, length >> 8, length & 255, ...body);
    this.count = (this.count + 1) % COUNT_WRAP;
  }

  _frame() {
    const data = new Uint8Array(DATA_BYTES);
    data.set([0x40, 0x05, this.counter >> 16, (this.counter >> 8) & 255, this.counter & 255]);
    this.counter = (this.counter + 1) & 0xffffff;
    const room = DATA_BYTES - 10;
    const first = this.starts.length && this.starts[0] < room ? this.starts[0] : 0x7ff;
    data[8] = first >> 8;
    data[9] = first & 255;
    data.set(this.queue.slice(0, room), 10);
    this.queue = this.queue.slice(room);
    this.starts = this.starts.filter((s) => s >= room).map((s) => s - room);
    return encodeLrptFrame(data);
  }

  /** pixelAt(apid, x, line 0 to 7): 0 to 255. Returns the coded bits, two for each symbol. */
  row(pixelAt) {
    const { timeMs } = this;
    const time = [0, 0, (timeMs >>> 24) & 255, (timeMs >> 16) & 255, (timeMs >> 8) & 255, timeMs & 255, 0, 0];
    for (const apid of this.apids) {
      for (let n = 0; n < PACKETS_PER_CHANNEL; n++) {
        const left = n * LRPT_STRIP_WIDTH;
        const pixels = Uint8Array.from({ length: LRPT_STRIP_WIDTH * 8 }, (_, i) => pixelAt(apid, left + (i % LRPT_STRIP_WIDTH), Math.floor(i / LRPT_STRIP_WIDTH)));
        this._packet(apid, [...time, n * PACKETS_PER_CHANNEL, 0, 0, 0xff, 0xf0, this.quality, ...encodeStrip(pixels, this.quality)]);
      }
    }
    this._packet(70, [...time, ...new Uint8Array(110)]);
    this.timeMs = (timeMs + Math.round((LRPT_STRIP_HEIGHT * 1000) / LRPT_LINES_PER_SECOND)) % 86_400_000;
    const bits = [];
    while (this.queue.length >= DATA_BYTES - 10) for (const byte of this._frame()) for (let b = 7; b >= 0; b--) bits.push((this.last ^= (byte >> b) & 1));
    const coded = convolve(bits, this.state);
    this.state = coded.state;
    return coded.bits;
  }
}

/** Adds the parity, the scrambling and the sync word to the 892 bytes of a frame. */
export function encodeLrptFrame(data) {
  const out = new Uint8Array(4 + FRAME_BYTES);
  out.set([0x1a, 0xcf, 0xfc, 0x1d]);
  for (let w = 0; w < WORDS; w++) {
    const word = new Uint8Array(223);
    for (let n = 0; n < 223; n++) word[222 - n] = data[n * WORDS + w];
    const check = RS.parity(word);
    for (let n = 0; n < 255; n++) {
      const at = n * WORDS + w;
      out[4 + at] = (n < 223 ? data[at] : check[254 - n]) ^ SCRAMBLE[at % 255];
    }
  }
  return out;
}

/** Offset QPSK: the first bit of each pair goes in one arm and the second, half a symbol later, in the other. */
export class LrptModulator {
  constructor(rate) {
    this.rate = rate;
    this.span = 4;
    this.symbols = new Float32Array(4 * this.span); // the last ones, still in the filter
    this.time = 0; // of the next sample, in symbols, from the start of the ones kept
    const steps = 256;
    this.steps = steps;
    this.pulse = rootRaisedCosine(LRPT_SYMBOL_RATE * steps).map((v) => v * Math.sqrt(steps));
  }

  modulate(bits) {
    const { span, steps, pulse } = this;
    const old = this.symbols.length;
    const all = new Float32Array(old + bits.length);
    all.set(this.symbols);
    for (let n = 0; n < bits.length; n++) all[old + n] = bits[n] ? 1 : -1;
    const step = LRPT_SYMBOL_RATE / this.rate;
    const last = all.length / 2 - span;
    const count = Math.max(0, Math.ceil((last - span - this.time) / step));
    const iq = new Float32Array(2 * count);
    for (let k = 0; k < count; k++) {
      const t = this.time + k * step + span;
      for (let arm = 0; arm < 2; arm++) {
        const center = t - arm / 2;
        let sum = 0;
        for (let s = Math.max(0, Math.ceil(center - span)); s <= center + span && 2 * s + arm < all.length; s++) sum += all[2 * s + arm] * pulse[Math.round((center - s + span) * steps)];
        iq[2 * k + arm] = sum * Math.SQRT1_2;
      }
    }
    const end = this.time + count * step;
    const drop = Math.floor(end);
    this.symbols = all.slice(2 * drop);
    this.time = end - drop;
    return iq;
  }
}
