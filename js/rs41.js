// Vaisala RS41 radiosonde decoder: weather balloons on 400 to 406 MHz, one frame per
// second at 4800 baud. Written from the public descriptions of the frame format.
// Includes the encoder that makes the Demo and test signals. 100% RX-only.
import { PatternFinder, SampleHistory, sampleAt } from "./fsk.js";

export const RS41_BAND_HZ = Object.freeze([400_000_000, 406_000_000]);

const BAUD = 4800;
const FRAME_BYTES = 320;
const LONG_FRAME_BYTES = 518; // with data of other instruments on the same balloon
const PARITY_AT = 8;
const PARITY_BYTES = 24; // of each of the two interleaved codewords
const TYPE_AT = 56; // the protected data start here
const BLOCKS_AT = 57;
const LONG_FRAME = 0xf0;
const HEADER = [0x10, 0xb6, 0xca, 0x11, 0x22, 0x96, 0x12, 0xf8];
const START_SCORE = 0.55;

const BLOCK_STATUS = 0x79;
const BLOCK_MEASUREMENTS = 0x7a;
const BLOCK_POSITION = 0x7b;
const BLOCK_TIME = 0x7c;
const BLOCK_SATELLITES = 0x7d;
const BLOCK_EMPTY = 0x76;
const BLOCK_SIZES = new Map([[BLOCK_STATUS, 40], [BLOCK_POSITION, 21], [BLOCK_TIME, 30]]);

// The frame is sent XORed with this sequence, repeated, so that it has no long runs of equal bits
const WHITENING = Uint8Array.from([
  0x96, 0x83, 0x3e, 0x51, 0xb1, 0x49, 0x08, 0x98, 0x32, 0x05, 0x59, 0x0e, 0xf9, 0x44, 0xc6, 0x26,
  0x21, 0x60, 0xc2, 0xea, 0x79, 0x5d, 0x6d, 0xa1, 0x54, 0x69, 0x47, 0x0c, 0xdc, 0xe8, 0x5c, 0xf1,
  0xf7, 0x76, 0x82, 0x7f, 0x07, 0x99, 0xa2, 0x2c, 0x93, 0x7c, 0x30, 0x63, 0xf5, 0x10, 0x2e, 0x61,
  0xd0, 0xbc, 0xb4, 0xb6, 0x06, 0xaa, 0xf4, 0x23, 0x78, 0x6e, 0x3b, 0xae, 0xbf, 0x7b, 0x4c, 0xc1,
]);

/** The bits on the air: each byte starts with its lowest bit. */
function airBits(frame) {
  const bits = new Uint8Array(frame.length * 8);
  frame.forEach((byte, i) => {
    const sent = byte ^ WHITENING[i % WHITENING.length];
    for (let b = 0; b < 8; b++) bits[8 * i + b] = (sent >> b) & 1;
  });
  return bits;
}

/** CRC-16 of the blocks (polynomial 0x1021, highest bit first, starting with ones). */
export function blockCrc(bytes) {
  let crc = 0xffff;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let b = 0; b < 8; b++) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
  }
  return crc;
}

// --- Reed-Solomon (255, 231) over GF(256), polynomial 0x11D, roots a^0 to a^23 ---

const EXP = new Uint8Array(510);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
}

const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
const divide = (a, b) => (a ? EXP[LOG[a] + 255 - LOG[b]] : 0);

/** Polynomials have the constant term first. */
function polyMul(a, b, maxTerms = a.length + b.length - 1) {
  const out = new Uint8Array(Math.min(maxTerms, a.length + b.length - 1));
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length && i + j < out.length; j++) out[i + j] ^= mul(a[i], b[j]);
  return out;
}

function polyAt(poly, x) {
  let y = 0;
  for (let i = poly.length - 1; i >= 0; i--) y = mul(y, x) ^ poly[i];
  return y;
}

const GENERATOR = Array.from({ length: PARITY_BYTES }, (_, i) => [EXP[i], 1]).reduce((g, root) => polyMul(g, root), [1]);

export function reedSolomonParity(data) {
  const rest = new Uint8Array(PARITY_BYTES);
  for (let i = data.length - 1; i >= 0; i--) {
    const feedback = data[i] ^ rest[PARITY_BYTES - 1];
    for (let k = PARITY_BYTES - 1; k > 0; k--) rest[k] = rest[k - 1] ^ mul(feedback, GENERATOR[k]);
    rest[0] = mul(feedback, GENERATOR[0]);
  }
  return rest;
}

/**
 * Corrects a codeword (parity first, highest powers left out when they are zero) in place.
 * erasures: positions known to be doubtful, which cost half of an unknown error.
 * Returns how many bytes changed, or -1 when there are too many errors.
 */
export function reedSolomonCorrect(word, erasures = []) {
  const syndromes = Uint8Array.from({ length: PARITY_BYTES }, (_, i) => polyAt(word, EXP[i]));
  if (syndromes.every((s) => s === 0)) return 0;

  // Berlekamp-Massey, starting from the doubtful positions
  const known = erasures.length;
  let locator = erasures.reduce((p, at) => polyMul(p, [1, EXP[at]]), Uint8Array.of(1));
  let previous = locator;
  let size = known;
  for (let n = known; n < PARITY_BYTES; n++) {
    let gap = 0;
    for (let i = 0; i < locator.length && i <= n; i++) gap ^= mul(locator[i], syndromes[n - i]);
    previous = Uint8Array.of(0, ...previous);
    if (gap === 0) continue;
    const next = new Uint8Array(Math.max(locator.length, previous.length));
    next.set(locator);
    for (let i = 0; i < previous.length; i++) next[i] ^= mul(gap, previous[i]);
    if (2 * size <= n + known) {
      size = n + known + 1 - size;
      previous = locator.map((v) => divide(v, gap));
    }
    locator = next;
  }
  while (locator.length > 1 && locator.at(-1) === 0) locator = locator.subarray(0, -1);
  const degree = locator.length - 1;
  if (degree !== size || 2 * (degree - known) + known > PARITY_BYTES) return -1;

  const evaluator = polyMul(syndromes, locator, PARITY_BYTES);
  const slope = locator.map((_, i) => (i % 2 === 0 && i + 1 < locator.length ? locator[i + 1] : 0)); // derivative
  const fixes = [];
  for (let at = 0; at < word.length; at++) {
    const inverse = EXP[(255 - at) % 255];
    if (polyAt(locator, inverse) !== 0) continue;
    const divisor = polyAt(slope, inverse);
    if (divisor === 0) return -1;
    fixes.push([at, mul(EXP[at], divide(polyAt(evaluator, inverse), divisor))]);
  }
  if (fixes.length !== degree) return -1; // some would be outside of the frame
  let changed = 0;
  for (const [at, value] of fixes) {
    word[at] ^= value;
    if (value) changed++;
  }
  return changed;
}

/** Position in the frame of byte `at` of one of the two codewords. */
const framePosition = (half, at) => (at < PARITY_BYTES ? PARITY_AT + half * PARITY_BYTES + at : TYPE_AT + 2 * (at - PARITY_BYTES) + half);

/** Corrects a frame in place. doubt: how unsure each byte is. Returns the bytes changed, or -1 if a half was lost. */
export function correctFrame(frame, doubt = null) {
  const length = PARITY_BYTES + (frame.length - TYPE_AT) / 2;
  let total = 0;
  for (const half of [0, 1]) {
    const word = Uint8Array.from({ length }, (_, at) => frame[framePosition(half, at)]);
    let changed = reedSolomonCorrect(word);
    if (changed < 0 && doubt) {
      // Too many errors: take the most doubtful bytes as wrong
      const worst = Array.from({ length }, (_, at) => at).sort((a, b) => doubt[framePosition(half, b)] - doubt[framePosition(half, a)]);
      for (let n = 4; n <= 16 && changed < 0; n += 4) changed = reedSolomonCorrect(word, worst.slice(0, n));
    }
    if (changed < 0) {
      total = -1;
      continue;
    }
    word.forEach((byte, at) => (frame[framePosition(half, at)] = byte));
    if (total >= 0) total += changed;
  }
  return total;
}

// --- Contents ---

const EARTH_A = 6_378_137; // WGS84
const EARTH_F = 1 / 298.257223563;
const EARTH_E2 = EARTH_F * (2 - EARTH_F);
const DEG = 180 / Math.PI;

/** Meters from the center of the Earth to degrees and meters above the ellipsoid. */
export function ecefToGeodetic(x, y, z) {
  const p = Math.hypot(x, y);
  let lat = Math.atan2(z, p * (1 - EARTH_E2));
  let altitudeM = 0;
  for (let i = 0; i < 6; i++) {
    const n = EARTH_A / Math.sqrt(1 - EARTH_E2 * Math.sin(lat) ** 2);
    altitudeM = p * Math.cos(lat) + z * Math.sin(lat) - (EARTH_A * EARTH_A) / n;
    lat = Math.atan2(z, p * (1 - (EARTH_E2 * n) / (n + altitudeM)));
  }
  return { lat: lat * DEG, lon: Math.atan2(y, x) * DEG, altitudeM };
}

function geodeticToEcef(lat, lon, altitudeM) {
  const sin = Math.sin(lat / DEG);
  const cos = Math.cos(lat / DEG);
  const n = EARTH_A / Math.sqrt(1 - EARTH_E2 * sin * sin);
  return [(n + altitudeM) * cos * Math.cos(lon / DEG), (n + altitudeM) * cos * Math.sin(lon / DEG), (n * (1 - EARTH_E2) + altitudeM) * sin];
}

/** East, north and up directions of a place, as rows. */
function localAxes(lat, lon) {
  const [sinLat, cosLat, sinLon, cosLon] = [Math.sin(lat / DEG), Math.cos(lat / DEG), Math.sin(lon / DEG), Math.cos(lon / DEG)];
  return [
    [-sinLon, cosLon, 0],
    [-sinLat * cosLon, -sinLat * sinLon, cosLat],
    [cosLat * cosLon, cosLat * sinLon, sinLat],
  ];
}

function readPosition(view) {
  const [x, y, z] = [0, 4, 8].map((at) => view.getInt32(at, true) / 100);
  if (!x && !y && !z) return {}; // no satellites yet
  const { lat, lon, altitudeM } = ecefToGeodetic(x, y, z);
  if (!(altitudeM > -1000 && altitudeM < 60_000)) return {};
  const velocity = [12, 14, 16].map((at) => view.getInt16(at, true) / 100);
  const [east, north, up] = localAxes(lat, lon).map((axis) => axis.reduce((sum, a, i) => sum + a * velocity[i], 0));
  return {
    lat,
    lon,
    altitudeM,
    speedMs: Math.hypot(east, north),
    courseDeg: (Math.atan2(east, north) * DEG + 360) % 360,
    climbMs: up,
    satellites: view.getUint8(18),
  };
}

const GPS_EPOCH_MS = Date.UTC(1980, 0, 6);
const WEEK_MS = 7 * 86_400_000;

/**
 * Data of a frame, from the blocks whose check matches. The layout changes with the model, so
 * blocks are looked for instead of expected at fixed places. null: the serial number was lost.
 */
export function parseRs41Frame(frame) {
  const found = new Map();
  for (let at = BLOCKS_AT; at + 4 <= frame.length; ) {
    const size = frame[at + 1];
    const end = at + 2 + size;
    const plausible = BLOCK_SIZES.get(frame[at]) === size && end + 2 <= frame.length;
    if (!plausible || blockCrc(frame.subarray(at + 2, end)) !== (frame[end] | (frame[end + 1] << 8))) {
      at++;
      continue;
    }
    if (!found.has(frame[at])) found.set(frame[at], new DataView(frame.buffer, frame.byteOffset + at + 2, size));
    at = end + 2;
  }

  const status = found.get(BLOCK_STATUS);
  if (!status) return null;
  const serial = Array.from({ length: 8 }, (_, i) => String.fromCharCode(status.getUint8(2 + i))).join("");
  if (!/^[A-Z][0-9]{7}$/.test(serial)) return null;
  const data = { serial, frame: status.getUint16(0, true), batteryV: status.getUint8(10) / 10 };

  const time = found.get(BLOCK_TIME);
  const week = time?.getUint16(0, true);
  const weekMs = time?.getUint32(2, true);
  // GPS time, which is some seconds ahead of UTC
  if (week > 0 && weekMs < WEEK_MS) data.gpsTimeMs = GPS_EPOCH_MS + week * WEEK_MS + weekMs;
  const position = found.get(BLOCK_POSITION);
  return position ? { ...data, ...readPosition(position) } : data;
}

// --- Receiver ---

const HEADER_SIGNS = Array.from(airBits(Uint8Array.from(HEADER)), (b) => (b ? 1 : -1));

export class Rs41Decoder {
  constructor() {
    this.finder = new PatternFinder(HEADER_SIGNS);
    this._configure(48_000);
  }

  _configure(sampleRate) {
    this.sampleRate = sampleRate;
    this.samplesPerBit = sampleRate / BAUD;
    this.history = new SampleHistory(Math.ceil((LONG_FRAME_BYTES * 8 + 80) * this.samplesPerBit));
    this.window = new Float32Array(Math.max(1, Math.round(this.samplesPerBit)));
    this.step = Math.max(1, Math.floor(this.samplesPerBit / 5));
    this.reset();
  }

  reset() {
    this.history.reset();
    this.window.fill(0);
    this.windowPos = 0;
    this.sum = 0;
    this.searchAt = 0; // next position to be tried as the end of a header
    this.failedAt = -1; // the last one that led nowhere
  }

  /** Discriminator output, without de-emphasis. Either polarity is accepted. Returns the frames that ended in it. */
  process(samples, sampleRate = 48_000, now = Date.now()) {
    if (sampleRate !== this.sampleRate) this._configure(sampleRate);
    const { window, history, finder, samplesPerBit: spb } = this;
    const smooth = new Float32Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      this.sum += samples[i] - window[this.windowPos];
      window[this.windowPos] = samples[i];
      this.windowPos = (this.windowPos + 1) % window.length;
      smooth[i] = this.sum / window.length;
    }
    history.push(smooth);

    const frames = [];
    const margin = Math.ceil(spb) + 2;
    let at = Math.max(this.searchAt, history.start + Math.ceil(finder.span(spb)) + margin);
    while (at + margin < history.end) {
      if (Math.abs(finder.match(history.data, at - history.start, spb).score) < START_SCORE) {
        at += this.step;
        continue;
      }
      const best = finder.refine(history.data, at - history.start, spb, spb / 2, spb / 20);
      const position = best.at + history.start;
      const result = Math.abs(position - this.failedAt) < spb / 4 ? null : this._readFrame(best);
      if (result === undefined) break; // still being received
      if (result) {
        frames.push({ ...result.data, corrected: result.corrected, timestamp: now });
        at = Math.ceil(position + result.bits * spb);
      } else {
        this.failedAt = position;
        at += this.step;
      }
    }
    this.searchAt = at;
    return frames;
  }

  /** start: the header found. Returns undefined while the frame has not ended, null when it cannot be read. */
  _readFrame(start) {
    const { data } = this.history;
    const spb = this.samplesPerBit;
    const read = (length) => {
      const count = (length - HEADER.length) * 8;
      if (start.at + count * spb + 1 >= data.length) return undefined;
      const levels = Float32Array.from({ length: count }, (_, i) => sampleAt(data, start.at + (i + 1) * spb));
      // The whole frame tells the level between one and zero better than the header alone
      let middle = start.mean;
      for (let pass = 0; pass < 3; pass++) {
        const sums = [0, 0];
        const counts = [0, 0];
        for (const x of levels) {
          const side = x > middle ? 1 : 0;
          sums[side] += x;
          counts[side]++;
        }
        if (counts[0] && counts[1]) middle = (sums[0] / counts[0] + sums[1] / counts[1]) / 2;
      }
      const sign = Math.sign(start.score);
      const frame = new Uint8Array(length);
      const doubt = new Float32Array(length);
      frame.set(HEADER);
      for (let i = HEADER.length; i < length; i++) {
        let byte = 0;
        let weakest = Infinity;
        for (let b = 0; b < 8; b++) {
          const x = (levels[(i - HEADER.length) * 8 + b] - middle) * sign;
          if (x > 0) byte |= 1 << b;
          weakest = Math.min(weakest, Math.abs(x));
        }
        frame[i] = byte ^ WHITENING[i % WHITENING.length];
        doubt[i] = -weakest;
      }
      const corrected = correctFrame(frame, doubt);
      return { data: parseRs41Frame(frame), corrected, type: frame[TYPE_AT], bits: count };
    };

    const short = read(FRAME_BYTES);
    if (!short) return undefined;
    // A long frame read as a short one fails the correction, but its first blocks may still be good
    if (short.corrected < 0 && (short.data || short.type === LONG_FRAME)) {
      const long = read(LONG_FRAME_BYTES);
      if (!long) return undefined;
      if (long.data && (long.corrected >= 0 || long.type === LONG_FRAME)) return long;
    }
    return short.data ? short : null;
  }
}

/** What is known about each sonde, from the frames received. */
export class SondeTracker {
  constructor({ ttlMs = 30 * 60_000, maxTrail = 2000 } = {}) {
    this.ttlMs = ttlMs;
    this.maxTrail = maxTrail;
    this._map = new Map();
  }

  get size() {
    return this._map.size;
  }

  clear() {
    this._map.clear();
  }

  clearTrails() {
    for (const s of this._map.values()) s.trail = s.trail.slice(-1);
  }

  update({ timestamp, ...fields }, now = timestamp ?? Date.now()) {
    let s = this._map.get(fields.serial);
    if (!s) {
      s = { serial: fields.serial, lat: null, lon: null, altitudeM: null, maxAltitudeM: null, speedMs: null, courseDeg: null, climbMs: null, batteryV: null, frames: 0, trail: [] };
      this._map.set(fields.serial, s);
    }
    Object.assign(s, fields);
    s.frames++;
    s.lastSeen = now;
    if (fields.lat !== undefined) {
      s.maxAltitudeM = Math.max(s.maxAltitudeM ?? -Infinity, s.altitudeM);
      const last = s.trail.at(-1);
      if (!last || Math.abs(last.lat - s.lat) > 0.0005 || Math.abs(last.lon - s.lon) > 0.0005) {
        s.trail.push({ lat: s.lat, lon: s.lon });
        if (s.trail.length > this.maxTrail) s.trail.shift();
      }
    }
    // The balloon bursts at its highest point and the sonde comes down by parachute
    s.descending = s.climbMs !== null && s.climbMs < -2 && s.maxAltitudeM - s.altitudeM > 200;
    return s;
  }

  getSondes(now = Date.now()) {
    for (const [serial, s] of this._map) if (now - s.lastSeen > this.ttlMs) this._map.delete(serial);
    return Array.from(this._map.values(), (s) => ({ ...s, trail: s.trail.slice() })).sort((a, b) => a.serial.localeCompare(b.serial));
  }
}

// --- Encoder, only for the simulated signal and the tests ---

export function encodeRs41Frame({ serial, frame = 0, batteryV = 2.9, lat, lon, altitudeM, speedMs = 0, courseDeg = 0, climbMs = 0, satellites = 9, gpsTimeMs = GPS_EPOCH_MS + 2400 * WEEK_MS, long = false }) {
  const out = new Uint8Array(long ? LONG_FRAME_BYTES : FRAME_BYTES);
  out.set(HEADER);
  out[TYPE_AT] = long ? LONG_FRAME : 0x0f;
  let at = BLOCKS_AT;
  const block = (id, size, fill = () => {}) => {
    out[at] = id;
    out[at + 1] = size;
    fill(new DataView(out.buffer, at + 2, size));
    const crc = blockCrc(out.subarray(at + 2, at + 2 + size));
    out[at + 2 + size] = crc & 0xff;
    out[at + 3 + size] = crc >> 8;
    at += size + 4;
  };
  block(BLOCK_STATUS, 40, (v) => {
    v.setUint16(0, frame, true);
    for (let i = 0; i < 8; i++) v.setUint8(2 + i, serial.charCodeAt(i));
    v.setUint8(10, Math.round(batteryV * 10));
  });
  block(BLOCK_MEASUREMENTS, 42);
  const sinceEpoch = gpsTimeMs - GPS_EPOCH_MS;
  block(BLOCK_TIME, 30, (v) => {
    v.setUint16(0, Math.floor(sinceEpoch / WEEK_MS), true);
    v.setUint32(2, sinceEpoch % WEEK_MS, true);
  });
  block(BLOCK_SATELLITES, 89);
  block(BLOCK_POSITION, 21, (v) => {
    if (lat === undefined) return;
    geodeticToEcef(lat, lon, altitudeM).forEach((m, i) => v.setInt32(4 * i, Math.round(m * 100), true));
    const local = [speedMs * Math.sin(courseDeg / DEG), speedMs * Math.cos(courseDeg / DEG), climbMs];
    const axes = localAxes(lat, lon);
    for (let i = 0; i < 3; i++) v.setInt16(12 + 2 * i, Math.round(axes.reduce((sum, axis, k) => sum + axis[i] * local[k], 0) * 100), true);
    v.setUint8(18, satellites);
  });
  while (at < out.length) block(BLOCK_EMPTY, Math.min(255, out.length - at - 4));
  for (const half of [0, 1]) {
    const data = Uint8Array.from({ length: (out.length - TYPE_AT) / 2 }, (_, i) => out[TYPE_AT + 2 * i + half]);
    out.set(reedSolomonParity(data), PARITY_AT + half * PARITY_BYTES);
  }
  return out;
}

/** Transmitted frequency of a frame, -1 to 1, after the alternating bits that announce it. */
export function generateRs41Signal(frame, sampleRate = 48_000) {
  const preamble = Array.from({ length: 320 }, (_, i) => i & 1);
  const bits = [...preamble, ...airBits(frame)];
  const spb = sampleRate / BAUD;
  return Float32Array.from({ length: Math.ceil(bits.length * spb) }, (_, i) => (bits[Math.min(bits.length - 1, Math.floor(i / spb))] ? 1 : -1));
}
