// VDL Mode 2 decoder: digital messages between aircraft and ground stations near 136 MHz,
// in bursts of D8PSK at 10,500 symbols per second. Written from the public standards (ICAO
// Annex 10 and ETSI EN 301 841). Includes the encoder that makes the Demo and test signals.
// 100% RX-only.
import { encodeAcarsFrame, parseAcarsBody } from "./acars.js";
import { SampleHistory } from "./fsk.js";
import { ReedSolomon } from "./reed-solomon.js";

export const VDL2_COMMON_HZ = 136_975_000; // the same in the whole world
export const VDL2_SPACING_HZ = 25_000;
/** Other channels vary from country to country, so all of these are watched when they are inside the received band. */
export const VDL2_CHANNELS_HZ = Object.freeze(Array.from({ length: 16 }, (_, i) => VDL2_COMMON_HZ - (15 - i) * VDL2_SPACING_HZ));

const BAUD = 10_500;
const ROLL_OFF = 0.6;
const CHANNEL_PASS_HZ = 8_400; // of the signal, each side of the center
const CHANNEL_STOP_HZ = 16_500;
const SLICE_RATE = 512_000;
const CHANNEL_RATE = 45_000;

// Phase change of each group of three bits, in eighths of a turn, and the inverse
const STEP_OF_BITS = [0, 1, 3, 2, 7, 6, 4, 5];
const BITS_OF_STEP = STEP_OF_BITS.reduce((out, step, bits) => ((out[step] = bits), out), []);
const SYNC_BITS = [0, 2, 3, 6, 0, 1, 5, 6, 1, 4, 3, 7, 5, 7, 4, 2];
const SYNC_STEPS = SYNC_BITS.map((b) => STEP_OF_BITS[b]);
const SYNC_SCORE = 0.7;
const CLEAR_SYNC_SCORE = 0.85; // from here on it was a transmission, even if the rest cannot be read
const RAMP_SYMBOLS = 5;

const HEADER_BITS = 25; // reserved (3), length (17), check (5)
const HEADER_SYMBOLS = Math.ceil(HEADER_BITS / 3);
const MIN_BITS = 13 * 8; // two flags, addresses, control and check
const MAX_BITS = 33_008; // two of the longest frames allowed
const DATA_BYTES = 249; // of each Reed-Solomon block
const BLOCK_BYTES = 255;

const DEG45 = Math.PI / 4;

/** Bits that are combined with the transmitted ones, from the reserved bits on. */
function scramblingBits(count) {
  const out = new Uint8Array(count);
  let register = 0b110100101011001; // first stage in the highest bit
  for (let i = 0; i < count; i++) {
    const bit = ((register >> 14) ^ register) & 1;
    out[i] = bit;
    register = (register >> 1) | (bit << 14);
  }
  return out;
}

const SCRAMBLING = scramblingBits(HEADER_BITS + 8 * (MAX_BITS / 8 + 6 * Math.ceil(MAX_BITS / 8 / DATA_BYTES)) + 3);

// --- Header ---

// Check bits changed by each of the 20 bits before them
const HEADER_COLUMNS = [6, 7, 9, 10, 11, 12, 14, 15, 17, 19, 21, 22, 24, 25, 26, 27, 28, 29, 30, 31];

const headerCheck = (bits) => HEADER_COLUMNS.reduce((sum, column, n) => (bits[n] ? sum ^ column : sum), 0);

/** Length of the data, in bits, or null when it makes no sense. One wrong bit is corrected. */
export function readHeader(received) {
  const bits = Array.from({ length: HEADER_BITS }, (_, n) => received[n] ^ SCRAMBLING[n]);
  const wrong = headerCheck(bits) ^ bits.slice(20).reduce((v, b) => 2 * v + b, 0);
  if (wrong) {
    const at = HEADER_COLUMNS.indexOf(wrong);
    if (at >= 0) bits[at] ^= 1;
    else if (wrong & (wrong - 1)) return null; // not even in the check itself
  }
  const length = bits.slice(3, 20).reduce((v, b, k) => v + b * 2 ** k, 0);
  return length >= MIN_BITS && length <= MAX_BITS ? length : null;
}

export function writeHeader(length) {
  const bits = [0, 0, 0, ...Array.from({ length: 17 }, (_, k) => (length >> k) & 1)];
  const check = headerCheck(bits);
  return [...bits, ...Array.from({ length: 5 }, (_, k) => (check >> (4 - k)) & 1)];
}

// --- Error correction ---

const CODE = new ReedSolomon({ fieldPolynomial: 0x187, firstRoot: 120, parityBytes: 6 });

/** Bytes of check in a block, fewer in a short one. */
const parityCount = (length) => (length < 3 ? 0 : length <= 30 ? 2 : length <= 67 ? 4 : 6);

/** The blocks of a burst with `length` bytes, and where each byte that arrives belongs. */
function burstLayout(length) {
  const blocks = [];
  for (let at = 0; at < length; at += DATA_BYTES) {
    const size = Math.min(DATA_BYTES, length - at);
    blocks.push({ size, parity: parityCount(size) });
  }
  const order = [];
  for (let column = 0; column < BLOCK_BYTES; column++) {
    blocks.forEach(({ size, parity }, block) => {
      if (column < DATA_BYTES ? column < size : column - DATA_BYTES < parity) order.push([block, column]);
    });
  }
  return { blocks, order };
}

/** Corrects a block in place. doubt: how unsure each byte is. Returns the bytes changed, or -1. */
function correctBlock(block, { size, parity }, doubt) {
  if (parity === 0) return 0;
  const word = Uint8Array.from(block).reverse();
  const missing = Array.from({ length: 6 - parity }, (_, i) => i); // check bytes that are not sent
  const attempt = (erasures) => {
    const copy = word.slice();
    const changed = CODE.correct(copy, erasures);
    if (changed < 0) return -1;
    // Between the data and the check there is nothing on the air to be wrong
    for (let at = size; at < DATA_BYTES; at++) if (copy[BLOCK_BYTES - 1 - at] !== 0) return -1;
    let fixed = 0;
    for (let at = 0; at < DATA_BYTES + parity; at++) {
      const value = copy[BLOCK_BYTES - 1 - at];
      if (block[at] !== value) fixed++;
      block[at] = value;
    }
    return fixed;
  };
  let fixed = attempt(missing);
  if (fixed >= 0) return fixed;
  // Too many errors: take the most doubtful bytes as wrong. The check of each frame comes later.
  const sent = [...Array(size).keys(), ...Array.from({ length: parity }, (_, i) => DATA_BYTES + i)].sort((a, b) => doubt[b] - doubt[a]);
  for (let n = 2; n <= parity && fixed < 0; n += 2) fixed = attempt([...missing, ...sent.slice(0, n).map((at) => BLOCK_BYTES - 1 - at)]);
  return fixed;
}

/** Check of HDLC frames (CRC-16/X.25). */
export function frameCrc(bytes) {
  let crc = 0xffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let b = 0; b < 8; b++) crc = crc & 1 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
  }
  return crc ^ 0xffff;
}

/** Frames between flags whose check matches. */
export function extractFrames(bits) {
  const frames = [];
  let ones = 0;
  let current = null;
  for (const bit of bits) {
    if (bit) {
      ones++;
      if (ones > 6) current = null; // abandoned
      else if (current) current.push(1);
      continue;
    }
    if (ones === 6) {
      // A flag: it ends a frame and starts another. Its first seven bits were taken as data.
      if (current) {
        const length = current.length - 7;
        if (length >= 11 * 8 && length % 8 === 0) {
          const bytes = Uint8Array.from({ length: length / 8 }, (_, i) => current.slice(8 * i, 8 * i + 8).reduce((v, b, k) => v | (b << k), 0));
          if (frameCrc(bytes.subarray(0, -2)) === (bytes.at(-2) | (bytes.at(-1) << 8))) frames.push(bytes.subarray(0, -2));
        }
      }
      current = [];
    } else if (ones !== 5) current?.push(0); // after five ones, the zero was put there by the transmitter
    ones = 0;
  }
  return frames;
}

// --- Contents of a frame ---

const EVERYONE = "FFFFFF";
const STATION_KINDS = { 1: "aircraft", 4: "ground", 5: "ground", 7: "all" };

function readAddress(bytes, at) {
  // The lowest bit of each byte tells where the addresses end; the second of the first byte is a flag
  let value = 0;
  for (let b = 2; b < 8; b++) value = value * 2 + ((bytes[at] >> b) & 1);
  for (let i = 1; i < 4; i++) for (let b = 1; b < 8; b++) value = value * 2 + ((bytes[at + i] >> b) & 1);
  const address = (value % 2 ** 24).toString(16).toUpperCase().padStart(6, "0");
  const kind = address === EVERYONE ? "all" : STATION_KINDS[Math.floor(value / 2 ** 24)] ?? "other";
  return { address, kind, flag: (bytes[at] >> 1) & 1 };
}

const UNNUMBERED = { 0x03: "UI", 0x0f: "DM", 0x43: "DISC", 0x87: "FRMR", 0xaf: "XID", 0xe3: "TEST" };
const SUPERVISORY = ["RR", "RNR", "REJ", "SREJ"];

function frameType(control) {
  if ((control & 1) === 0) return "INFO";
  if ((control & 3) === 1) return SUPERVISORY[(control >> 2) & 3];
  return UNNUMBERED[control & 0xef] ?? "?";
}

// Parameters of the frames that stations use to present themselves
const AUTOTUNE = 0x40;
const DESTINATION = 0x83;
const AIRCRAFT_LOCATION = 0x84;
const FREQUENCIES = 0xc0;
const COVERAGE = 0xc1;
const NEAREST = 0xc3;
const GROUND_LOCATION = 0xc8;
const AIRPORT = /^[A-Z]{4}$/;
const ascii = (bytes) => String.fromCharCode(...bytes);

const signed12 = (v) => (v & 0x800 ? v - 0x1000 : v);

/** Degrees, in tenths. */
const readLocation = (v) => ({ lat: signed12((v[0] << 4) | (v[1] >> 4)) / 10, lon: signed12(((v[1] & 15) << 8) | v[2]) / 10 });

/** It comes in steps of 10 kHz, which leaves out the last digit of the 25 kHz channels. */
const readFrequency = (v) => Math.round((100_000_000 + (((v[0] & 15) << 8) | v[1]) * 10_000 + 2_500) / VDL2_SPACING_HZ) * VDL2_SPACING_HZ;

function readAirports(value) {
  const codes = [];
  for (let i = 0; i + 4 <= value.length; i += 4) codes.push(ascii(value.subarray(i, i + 4)));
  return codes.every((c) => AIRPORT.test(c)) ? codes : [];
}

/** What a station says of itself: airports, frequencies and location. */
function readExchange(info) {
  const out = {};
  const add = (key, items) => {
    if (items.length) out[key] = [...new Set([...(out[key] ?? []), ...items])];
  };
  if (info[0] !== 0x82) return out;
  for (let at = 1; at + 3 <= info.length; ) {
    const group = info[at];
    const end = Math.min(info.length, at + 3 + ((info[at + 1] << 8) | info[at + 2]));
    at += 3;
    for (; group === 0xf0 && at + 2 <= end; at += 2 + info[at + 1]) {
      const value = info.subarray(at + 2, Math.min(end, at + 2 + info[at + 1]));
      const id = info[at];
      if (id === COVERAGE || id === NEAREST) add("airports", readAirports(value));
      else if (id === DESTINATION) [out.destination] = readAirports(value);
      else if (id === GROUND_LOCATION && value.length === 3) out.location = readLocation(value);
      else if (id === AIRCRAFT_LOCATION && value.length === 4) out.location = { ...readLocation(value), altitudeFt: value[3] * 1000 };
      else if (id === AUTOTUNE && value.length === 2) add("frequenciesHz", [readFrequency(value)]);
      else if (id === FREQUENCIES) for (let i = 0; i + 6 <= value.length; i += 6) add("frequenciesHz", [readFrequency(value.subarray(i, i + 2))]);
    }
    at = end;
  }
  return out;
}

/** ACARS message carried in a frame. The parity of its characters is checked by the frame already. */
function readAcars(info) {
  if (info.length < 16 || info[0] !== 0xff || info[1] !== 0xff || (info[2] & 0x7f) !== 0x01) return null;
  const body = info.subarray(3);
  const end = body.findIndex((b, i) => i >= 12 && ((b & 0x7f) === 0x03 || (b & 0x7f) === 0x17));
  return end < 0 ? null : parseAcarsBody(body.subarray(0, end + 1));
}

/** Data of a frame whose check matched. */
export function parseVdl2Frame(bytes) {
  const to = readAddress(bytes, 0);
  const from = readAddress(bytes, 4);
  const type = frameType(bytes[8]);
  const info = bytes.subarray(9);
  const out = { from: from.address, fromKind: from.kind, to: to.address, toKind: to.kind, type, size: info.length };
  if (from.kind === "aircraft") out.onGround = to.flag === 1;
  if (type === "XID") Object.assign(out, readExchange(info));
  if (type === "INFO" || type === "UI") {
    const acars = readAcars(info);
    if (acars) {
      const { timestamp, ...message } = acars;
      out.acars = message;
    }
  }
  return out;
}

// --- Receiver ---

const sinc = (x) => (Math.abs(x) < 1e-9 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));

/** Pulse of each symbol, t symbols from its center: a whole raised cosine, all of it made by the transmitter. */
function symbolPulse(t) {
  const x = 2 * ROLL_OFF * t;
  return Math.abs(Math.abs(x) - 1) < 1e-6 ? (Math.PI / 4) * sinc(t) : (sinc(t) * Math.cos(Math.PI * ROLL_OFF * t)) / (1 - x * x);
}

/**
 * Filter of the receiver. The pulses arrive ready, so it only removes noise: half of a raised
 * cosine here, as in other systems, would mix each symbol with its neighbors.
 */
const receiverFilter = (t) => 2 * CUTOFF * sinc(2 * CUTOFF * t) * (Math.abs(t) < FILTER_SYMBOLS ? 0.5 + 0.5 * Math.cos((Math.PI * t) / FILTER_SYMBOLS) : 0);

/** Value between samples, from the four around it. */
function smoothAt(x, pos) {
  const i = Math.floor(pos);
  const f = pos - i;
  if (f === 0) return x[i];
  const [a, b, c, d] = [x[i - 1], x[i], x[i + 1], x[i + 2]];
  return b + f * (c - a / 3 - b / 2 - d / 6 + f * ((a + c) / 2 - b + f * ((d - a) / 6 + (b - c) / 2)));
}

const SYNC_PHASES = SYNC_STEPS.reduce((out, step) => [...out, (out.at(-1) + step) % 8], [0]);
const SYNC_COS = SYNC_PHASES.map((p) => Math.cos(p * DEG45));
const SYNC_SIN = SYNC_PHASES.map((p) => Math.sin(p * DEG45));
const POWER_SAMPLES = 32;
const FILTER_SYMBOLS = 4; // each side
const CUTOFF = 0.65; // of the symbol rate
const LOOP_PHASE = 0.2; // how much of the phase error of a symbol is corrected at once
const LOOP_DRIFT = 0.01;

export class Vdl2ChannelReceiver {
  constructor() {
    this.i = new SampleHistory(0);
    this.q = new SampleHistory(0);
    this.setSampleRate(CHANNEL_RATE);
  }

  setSampleRate(rate) {
    if (rate === this.sampleRate) return;
    this.sampleRate = rate;
    this.sps = rate / BAUD;
    const side = Math.ceil(FILTER_SYMBOLS * this.sps);
    this.taps = Float32Array.from({ length: 2 * side + 1 }, (_, k) => receiverFilter((k - side) / this.sps));
    const sum = this.taps.reduce((a, b) => a + b, 0);
    this.taps = this.taps.map((h) => h / sum);
    this.offsets = SYNC_PHASES.map((_, k) => Math.round(k * this.sps));
    this.reset();
  }

  reset() {
    this.i.reset();
    this.q.reset();
    this.tail = new Float32Array(2 * (this.taps.length - 1));
    this.searchAt = 0; // next position to be tried as the first symbol of the synchronization
    this.floor = 0; // power without signal
    this.unreadAt = -1; // a clear synchronization whose contents could not be read so far
  }

  /** Channel samples, I and Q interleaved. Returns the bursts that ended in them; those that could not be read have no frames. */
  process(iq) {
    this._filter(iq);
    const { sps, offsets } = this;
    const span = offsets.at(-1);
    const bursts = [];
    const margin = Math.ceil(sps) + 3;
    let at = Math.max(this.searchAt, this.i.start + margin);
    while (at + span + margin + POWER_SAMPLES < this.i.end) {
      if (this.unreadAt >= 0 && at > this.unreadAt + span) {
        bursts.push({ frames: [] });
        this.unreadAt = -1;
      }
      if (!this._hasSignal(at - this.i.start)) {
        at += POWER_SAMPLES;
        continue;
      }
      const stop = at + POWER_SAMPLES;
      let waiting = false;
      while (at < stop) {
        // Some radios and recordings have the spectrum inverted, which turns the phases around
        const side = [1, -1].find((s) => this._score(at - this.i.start, s) >= SYNC_SCORE - 0.15);
        if (!side) {
          at += 2;
          continue;
        }
        const burst = this._readBurst(at - this.i.start, side);
        if (burst === undefined) {
          waiting = true;
          break;
        }
        if (burst.frames) {
          this.unreadAt = -1; // a try next to the right position had failed
          bursts.push(burst);
          at += Math.floor(burst.symbols * sps);
          break;
        }
        if (burst.score >= CLEAR_SYNC_SCORE && this.unreadAt < 0) this.unreadAt = at;
        at += 2;
      }
      if (waiting) break;
    }
    this.searchAt = at;
    this.i.keep = this.q.keep = Math.max(0, this.i.end - at + 2 * margin);
    return bursts;
  }

  _filter(iq) {
    const { taps } = this;
    const history = this.tail.length;
    const x = new Float32Array(history + iq.length);
    x.set(this.tail);
    x.set(iq, history);
    const n = iq.length >>> 1;
    const i = new Float32Array(n);
    const q = new Float32Array(n);
    const half = taps.length >> 1;
    const last = history; // from the first to the last sample under the filter
    for (let k = 0; k < n; k++) {
      let sumI = taps[half] * x[2 * (k + half)];
      let sumQ = taps[half] * x[2 * (k + half) + 1];
      for (let t = 0, a = 2 * k, b = 2 * k + last; t < half; t++, a += 2, b -= 2) {
        sumI += taps[t] * (x[a] + x[b]);
        sumQ += taps[t] * (x[a + 1] + x[b + 1]);
      }
      i[k] = sumI;
      q[k] = sumQ;
    }
    this.tail = x.slice(x.length - history);
    this.i.push(i);
    this.q.push(q);
  }

  _power(at) {
    const i = this.i.data;
    const q = this.q.data;
    let power = 0;
    for (let k = at; k < at + POWER_SAMPLES; k++) power += i[k] * i[k] + q[k] * q[k];
    return power / POWER_SAMPLES;
  }

  /** Most of the time there is only noise, and looking for a burst in it would be wasted. */
  _hasSignal(at) {
    if (this.floor === 0) {
      let lowest = Infinity;
      for (let k = 0; k + POWER_SAMPLES <= this.i.data.length; k += POWER_SAMPLES) lowest = Math.min(lowest, this._power(k) || Infinity);
      this.floor = lowest;
    }
    const power = this._power(at);
    const signal = power > 4 * this.floor;
    this.floor += (power < this.floor ? 0.1 : signal ? 0.0002 : 0.02) * (power - this.floor);
    return signal;
  }

  /** How much the 17 symbols from `at` on look like the synchronization, whatever the frequency error. side: -1 for an inverted spectrum. */
  _score(at, side) {
    const { offsets } = this;
    const i = this.i.data;
    const q = this.q.data;
    let re = 0;
    let im = 0;
    let energy = 1e-20;
    let lastI = 0;
    let lastQ = 0;
    for (let k = 0; k < offsets.length; k++) {
      const a = i[at + offsets[k]];
      const b = side * q[at + offsets[k]];
      const x = a * SYNC_COS[k] + b * SYNC_SIN[k];
      const y = b * SYNC_COS[k] - a * SYNC_SIN[k];
      re += x * lastI + y * lastQ;
      im += y * lastI - x * lastQ;
      energy += a * a + b * b;
      lastI = x;
      lastQ = y;
    }
    return Math.hypot(re, im) / energy;
  }

  /** The synchronization symbols with their known phases removed, and what they tell about the signal. */
  _sync(at, side) {
    const xs = [];
    const ys = [];
    let energy = 1e-20;
    for (let k = 0; k < SYNC_PHASES.length; k++) {
      const a = smoothAt(this.i.data, at + k * this.sps);
      const b = side * smoothAt(this.q.data, at + k * this.sps);
      xs.push(a * SYNC_COS[k] + b * SYNC_SIN[k]);
      ys.push(b * SYNC_COS[k] - a * SYNC_SIN[k]);
      energy += a * a + b * b;
    }
    const turn = (lag, expected) => {
      let re = 0;
      let im = 0;
      for (let k = lag; k < xs.length; k++) {
        re += xs[k] * xs[k - lag] + ys[k] * ys[k - lag];
        im += ys[k] * xs[k - lag] - xs[k] * ys[k - lag];
      }
      const angle = Math.atan2(im, re) - expected;
      return { score: Math.hypot(re, im) / energy, angle: expected + angle - 2 * Math.PI * Math.round(angle / (2 * Math.PI)) };
    };
    return { xs, ys, turn, at };
  }

  /** at: near the first synchronization symbol. Returns undefined while the burst has not ended, and only the score when it cannot be read. */
  _readBurst(at, side) {
    const { sps } = this;
    let best = null;
    for (let d = -0.6 * sps; d <= 0.6 * sps; d += 0.05 * sps) {
      const sync = this._sync(at + d, side);
      sync.short = sync.turn(1, 0);
      if (!best || sync.short.score > best.short.score) best = sync;
    }
    const { score } = best.short;
    if (score < SYNC_SCORE) return { score };
    // The frequency, more exactly with symbols that are further apart
    let drift = best.short.angle; // per symbol
    for (const lag of [3, 8]) drift = best.turn(lag, drift * lag).angle / lag;
    let re = 0;
    let im = 0;
    const end = SYNC_STEPS.length;
    best.xs.forEach((x, k) => {
      const turn = drift * (end - k);
      re += x * Math.cos(turn) - best.ys[k] * Math.sin(turn);
      im += x * Math.sin(turn) + best.ys[k] * Math.cos(turn);
    });
    const state = { side, phase: Math.atan2(im, re), drift, last: 0, bits: [], doubt: [], symbols: 0, start: best.at + end * sps };

    if (!this._readSymbols(state, HEADER_SYMBOLS)) return undefined;
    const length = readHeader(state.bits);
    if (length === null) return { score };
    const bytes = Math.ceil(length / 8);
    const { blocks, order } = burstLayout(bytes);
    const total = HEADER_BITS + 8 * order.length;
    if (!this._readSymbols(state, Math.ceil(total / 3))) return undefined;

    const data = blocks.map(() => new Uint8Array(BLOCK_BYTES));
    const doubts = blocks.map(() => new Float32Array(BLOCK_BYTES));
    order.forEach(([block, column], n) => {
      let byte = 0;
      let doubt = 0;
      for (let b = 0; b < 8; b++) {
        const from = HEADER_BITS + 8 * n + b;
        byte |= (state.bits[from] ^ SCRAMBLING[from]) << b;
        doubt = Math.max(doubt, state.doubt[from]);
      }
      data[block][column] = byte;
      doubts[block][column] = doubt;
    });
    let corrected = 0;
    blocks.forEach((block, n) => {
      const fixed = correctBlock(data[n], block, doubts[n]);
      corrected = fixed < 0 || corrected < 0 ? -1 : corrected + fixed;
    });
    const bits = [];
    blocks.forEach(({ size }, n) => {
      for (let i = 0; i < size; i++) for (let b = 0; b < 8; b++) bits.push((data[n][i] >> b) & 1);
    });
    const frames = extractFrames(bits.slice(0, length));
    if (!frames.length) return { score };
    return { score, frames, corrected, symbols: end + state.symbols, offsetHz: (drift * BAUD) / (2 * Math.PI) };
  }

  /** Reads until `count` symbols after the synchronization. False: they have not arrived yet. */
  _readSymbols(state, count) {
    const { sps } = this;
    if (state.start + count * sps + 3 >= this.i.data.length) return false;
    while (state.symbols < count) {
      state.symbols++;
      const pos = state.start + state.symbols * sps;
      state.phase += state.drift;
      const eighths = (Math.atan2(state.side * smoothAt(this.q.data, pos), smoothAt(this.i.data, pos)) - state.phase) / DEG45;
      const nearest = Math.round(eighths);
      const error = eighths - nearest;
      const step = (((nearest - state.last) % 8) + 8) % 8;
      state.last = nearest;
      state.phase += LOOP_PHASE * error * DEG45;
      state.drift += LOOP_DRIFT * error * DEG45;
      const bits = BITS_OF_STEP[step];
      const doubt = Math.max(Math.abs(error), state.lastDoubt ?? 0); // the change also depends on the symbol before
      state.lastDoubt = Math.abs(error);
      state.bits.push(bits >> 2, (bits >> 1) & 1, bits & 1);
      state.doubt.push(doubt, doubt, doubt);
    }
    return true;
  }
}

/** Slices of neighboring channels, taken from the whole band one after the other, cost less than each channel from the start. */
const GROUP_CHANNELS = 4;
const GROUP_RATE = 125_000;

const middleOf = (channels) => (channels[0].freqHz + channels.at(-1).freqHz) / 2;
const reachOf = (channels) => (channels.at(-1).freqHz - channels[0].freqHz) / 2 + CHANNEL_PASS_HZ;

export class Vdl2Decoder {
  /** createTuner makes a ChannelTuner (dsp.js). */
  constructor(createTuner) {
    this.createTuner = createTuner;
    this.plan = "";
    this.reset();
  }

  reset() {
    this.wide = this.createTuner();
    this.groups = [];
    this.plan = "";
    this.unread = []; // channels of the transmissions noticed in the last block that could not be read
  }

  /** Channels whose signal is inside usableHz, each side of the center. */
  static channelsInside(centerFreqHz, usableHz) {
    return VDL2_CHANNELS_HZ.filter((f) => Math.abs(f - centerFreqHz) + CHANNEL_PASS_HZ <= usableHz);
  }

  _prepare(sampleRate, centerFreqHz, usableHz) {
    const plan = `${sampleRate}|${centerFreqHz}|${usableHz}`;
    if (plan === this.plan) return;
    this.reset();
    this.plan = plan;
    const channels = Vdl2Decoder.channelsInside(centerFreqHz, usableHz).map((freqHz) => ({ freqHz, tuner: this.createTuner(), receiver: new Vdl2ChannelReceiver() }));
    for (let n = 0; n < channels.length; n += GROUP_CHANNELS) this.groups.push({ tuner: this.createTuner(), channels: channels.slice(n, n + GROUP_CHANNELS) });
  }

  processIq(iq, sampleRate, centerFreqHz, usableHz, now = Date.now()) {
    this._prepare(sampleRate, centerFreqHz, usableHz);
    const { wide, groups } = this;
    if (!groups.length) return [];
    const all = groups.flatMap((g) => g.channels);
    const middle = middleOf(all);
    const slice = wide.process(iq, sampleRate, middle - centerFreqHz, SLICE_RATE, reachOf(all));
    const out = [];
    this.unread = [];
    for (const { tuner: groupTuner, channels } of groups) {
      const part = groupTuner.process(slice.iq, slice.rate, middleOf(channels) - middle, GROUP_RATE, reachOf(channels));
      for (const { freqHz, tuner, receiver } of channels) {
        const ch = tuner.process(part.iq, part.rate, freqHz - middleOf(channels), CHANNEL_RATE, CHANNEL_PASS_HZ, CHANNEL_STOP_HZ);
        receiver.setSampleRate(ch.rate);
        for (const { frames, corrected } of receiver.process(ch.iq)) {
          if (!frames.length) this.unread.push(freqHz);
          for (const frame of frames) out.push({ ...parseVdl2Frame(frame), freqHz, corrected, timestamp: now });
        }
      }
    }
    return out;
  }
}

// --- Encoder, only for the simulated signal and the tests ---

const KIND_CODES = { aircraft: 1, ground: 5, all: 7 };
const TYPE_CODES = { INFO: 0x00, RR: 0x01, UI: 0x03, XID: 0xaf };

function writeAddress(kind, address, flag, last) {
  const bits = (KIND_CODES[kind] * 2 ** 24 + parseInt(address, 16)).toString(2).padStart(27, "0");
  const reversed = (from, to) => parseInt([...bits.slice(from, to)].reverse().join(""), 2);
  return [(reversed(0, 6) << 2) | (flag << 1), reversed(6, 13) << 1, reversed(13, 20) << 1, (reversed(20, 27) << 1) | last];
}

/** Contents of the frame in which a ground station presents itself. */
export function encodeStationExchange({ airports = [], location = null, frequenciesHz = [] }) {
  const parameters = [];
  if (airports.length) parameters.push(COVERAGE, 4 * airports.length, ...[...airports.join("")].map((c) => c.charCodeAt(0)));
  if (location) {
    const [lat, lon] = [location.lat, location.lon].map((v) => Math.round(v * 10) & 0xfff);
    parameters.push(GROUND_LOCATION, 3, lat >> 4, ((lat & 15) << 4) | (lon >> 8), lon & 0xff);
  }
  if (frequenciesHz.length) {
    parameters.push(FREQUENCIES, 6 * frequenciesHz.length);
    for (const hz of frequenciesHz) {
      const code = Math.floor((hz - 100_000_000) / 10_000);
      parameters.push(0x20 | (code >> 8), code & 0xff, 0, 0, 0, 0);
    }
  }
  return [0x82, 0xf0, parameters.length >> 8, parameters.length & 0xff, ...parameters];
}

/** Bytes of a frame, without its check. */
export function encodeVdl2Frame({ from, fromKind = "aircraft", to, toKind = "ground", onGround = false, type = "INFO", acars = null, info = [] }) {
  const payload = acars ? [0xff, 0xff, ...encodeAcarsFrame(acars).subarray(4)] : info;
  return Uint8Array.from([...writeAddress(toKind, to, onGround ? 1 : 0, 0), ...writeAddress(fromKind, from, 0, 1), TYPE_CODES[type], ...payload]);
}

/** Bits on the air of a burst with one or more frames, after the synchronization. */
export function encodeVdl2Burst(frames) {
  const FLAG = [0, 1, 1, 1, 1, 1, 1, 0];
  const bits = [...FLAG];
  for (const frame of frames) {
    const crc = frameCrc(frame);
    let ones = 0;
    for (const byte of [...frame, crc & 0xff, crc >> 8]) {
      for (let b = 0; b < 8; b++) {
        const bit = (byte >> b) & 1;
        bits.push(bit);
        ones = bit ? ones + 1 : 0;
        if (ones === 5) {
          bits.push(0);
          ones = 0;
        }
      }
    }
    bits.push(...FLAG);
  }
  const { blocks, order } = burstLayout(Math.ceil(bits.length / 8));
  const data = blocks.map(({ size }, n) => {
    const block = new Uint8Array(BLOCK_BYTES);
    for (let i = 0; i < size; i++) for (let b = 0; b < 8; b++) block[i] |= (bits[8 * (n * DATA_BYTES + i) + b] ?? 0) << b;
    block.set(CODE.parity(block.slice(0, DATA_BYTES).reverse()).reverse(), DATA_BYTES);
    return block;
  });
  const out = writeHeader(bits.length);
  for (const [block, column] of order) for (let b = 0; b < 8; b++) out.push((data[block][column] >> b) & 1);
  while (out.length % 3) out.push(0);
  return out.map((bit, n) => bit ^ SCRAMBLING[n]);
}

/** Complex signal of a burst, I and Q interleaved, with peaks near 1. */
export function generateVdl2Signal(frames, sampleRate) {
  const bits = encodeVdl2Burst(frames);
  const groups = [...Array(RAMP_SYMBOLS).fill(0), ...SYNC_BITS];
  for (let i = 0; i < bits.length; i += 3) groups.push(bits[i] * 4 + bits[i + 1] * 2 + bits[i + 2]);
  let phase = 0;
  const symbols = groups.map((g) => (phase = (phase + STEP_OF_BITS[g]) % 8));
  const sps = sampleRate / BAUD;
  const out = new Float32Array(2 * Math.ceil((symbols.length + 2 * FILTER_SYMBOLS) * sps));
  symbols.forEach((p, k) => {
    const center = (k + FILTER_SYMBOLS) * sps;
    for (let n = Math.ceil(center - FILTER_SYMBOLS * sps); n <= center + FILTER_SYMBOLS * sps; n++) {
      if (2 * n + 1 >= out.length) break;
      const h = 0.7 * symbolPulse((n - center) / sps);
      out[2 * n] += h * Math.cos(p * DEG45);
      out[2 * n + 1] += h * Math.sin(p * DEG45);
    }
  });
  return out;
}
