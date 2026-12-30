// AIS receiver (ITU-R M.1371): ships, base stations and buoys on 161.975 and 162.025 MHz.
// Both channels are taken straight from the I/Q samples, whatever is being listened to.
// Includes the encoder that makes the Demo and test signals. 100% RX-only.
import { crc16Ccitt } from "./decoders.js";
import { PatternFinder, SampleHistory } from "./fsk.js";

export const AIS_CENTER_HZ = 162_000_000;
export const AIS_CHANNELS = Object.freeze([
  Object.freeze({ name: "A", freqHz: 161_975_000 }),
  Object.freeze({ name: "B", freqHz: 162_025_000 }),
]);

const BAUD = 9600;
const TRAINING_BITS = 24;
const FLAG = [0, 1, 1, 1, 1, 1, 1, 0];
const MAX_FRAME_BITS = 1280; // five slots
const MIN_FRAME_BYTES = 11; // the shortest message in use, plus the check
const START_SCORE = 0.6;

/** AIS sends a zero as a change of tone and a one as no change. */
function toTones(bits, first = 1) {
  let tone = first;
  return bits.map((bit) => (tone = bit ? tone : -tone));
}

// The end of the training sequence and the start flag
const START_TONES = toTones([...Array.from({ length: 16 }, (_, i) => i & 1), ...FLAG]);

/** Which way each half-cosine symbol points, for a sequence of tones: see _readBurst(). */
function toSymbols(tones) {
  let symbol = 1;
  return [1, ...tones.map((tone) => (symbol = tone > 0 ? symbol : -symbol))];
}

const START_SYMBOLS = toSymbols(START_TONES);

// Carrier errors tried on the start of a burst, in radians per bit: up to 600 Hz
const SLOPES = Array.from({ length: 17 }, (_, n) => {
  const slope = (n - 8) * 0.05;
  const angles = START_SYMBOLS.map((_, i) => slope * (i - START_SYMBOLS.length + 1));
  return { slope, cos: Float64Array.from(angles, Math.cos), sin: Float64Array.from(angles, Math.sin) };
});

/** Undoes bit stuffing up to the end flag. Returns the frame bytes, null (broken) or undefined (goes on). */
function readFrame(nextBit, maxBits) {
  const bytes = [];
  let byte = 0;
  let count = 0;
  let ones = 0;
  for (let n = 0; n < maxBits; n++) {
    const bit = nextBit();
    if (bit === null) return undefined;
    if (bit) {
      if (++ones > 6) return null;
    } else {
      if (ones === 6) return count === 7 ? Uint8Array.from(bytes) : null; // 0111111 of the flag were taken as data
      if (ones === 5) {
        ones = 0;
        continue;
      }
      ones = 0;
    }
    byte |= bit << count;
    if (++count === 8) {
      bytes.push(byte);
      byte = 0;
      count = 0;
    }
  }
  return null;
}

/** Returns the message bytes when the frame check sequence matches. */
function checkFrame(frame) {
  if (!frame || frame.length < MIN_FRAME_BYTES) return null;
  const n = frame.length - 2;
  return crc16Ccitt(frame, n) === (frame[n] | (frame[n + 1] << 8)) ? frame.subarray(0, n) : null;
}

/** Bursts of one channel, from its I/Q samples at about five samples per bit. */
export class AisChannelReceiver {
  constructor() {
    this.finder = new PatternFinder(START_TONES);
    this.setSampleRate(48_000);
  }

  setSampleRate(sampleRate) {
    if (sampleRate === this.sampleRate) return;
    this.sampleRate = sampleRate;
    this.samplesPerBit = sampleRate / BAUD;
    const keep = Math.ceil((MAX_FRAME_BITS + 80) * this.samplesPerBit);
    this.tone = new SampleHistory(keep);
    this.i = new SampleHistory(keep);
    this.q = new SampleHistory(keep);
    this.reset();
  }

  reset() {
    this.tone.reset();
    this.i.reset();
    this.q.reset();
    this._lastI = 0;
    this._lastQ = 0;
    this._f1 = 0;
    this._f2 = 0;
    this.searchAt = 0; // next position to be tried as the end of a start flag
    this.failedAt = -1; // the last one that led nowhere
  }

  /** Returns the messages that ended in these samples, as bytes. */
  process(sampI, sampQ) {
    const n = sampI.length;
    const tone = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      const re = sampI[k] * this._lastI + sampQ[k] * this._lastQ;
      const im = sampQ[k] * this._lastI - sampI[k] * this._lastQ;
      this._lastI = sampI[k];
      this._lastQ = sampQ[k];
      const f = Math.atan2(im, re); // radians per sample
      tone[k] = (f + this._f1 + this._f2) / 3;
      this._f2 = this._f1;
      this._f1 = f;
    }
    this.tone.push(tone);
    this.i.push(sampI);
    this.q.push(sampQ);

    const { finder, samplesPerBit: spb } = this;
    const margin = Math.ceil(1.5 * spb) + 2;
    const found = [];
    let at = Math.max(this.searchAt, this.tone.start + Math.ceil(finder.span(spb)) + margin);
    while (at + margin < this.tone.end) {
      if (Math.abs(finder.match(this.tone.data, at - this.tone.start, spb).score) < START_SCORE) {
        at++;
        continue;
      }
      const best = finder.refine(this.tone.data, at - this.tone.start, spb, spb / 2, 0.25);
      const position = best.at + this.tone.start;
      const burst = Math.abs(position - this.failedAt) < 0.5 ? null : this._readBurst(best);
      if (burst === undefined) break; // still being received
      if (burst) found.push(burst.bytes);
      else this.failedAt = position;
      at = burst ? Math.ceil(burst.end + this.tone.start) : at + 1;
    }
    this.searchAt = at;
    return found;
  }

  /**
   * The tones are half a cycle per bit apart, so the signal is also a sequence of
   * overlapping half-cosine pulses two bits long, each one pointing a quarter turn from
   * the previous: received against the phase of the carrier, they resist more noise than
   * the tones do. start: position of the last bit of the start flag in the histories.
   */
  _readBurst(start) {
    const spb = this.samplesPerBit;
    const dataI = this.i.data;
    const dataQ = this.q.data;
    const freq = start.mean; // carrier error, radians per sample
    const flip = Math.sign(start.score);
    // The tone of each sample is centered 1.5 samples before it; a symbol ends its bit
    const origin = start.at - 1.5 + spb / 2;
    const reach = Math.ceil(spb);

    // Samples without the carrier error, in order, as they are needed
    const base = Math.max(0, Math.floor(origin - (START_SYMBOLS.length + 1) * spb));
    const flatI = [];
    const flatQ = [];
    const flatten = (to) => {
      for (let n = base + flatI.length; n <= to; n++) {
        const a = -freq * (n - origin);
        const c = Math.cos(a);
        const s = Math.sin(a);
        flatI.push(dataI[n] * c - dataQ[n] * s);
        flatQ.push(dataI[n] * s + dataQ[n] * c);
      }
    };

    /** Symbol k: 0 = the one at the end of the start flag. null = not received yet. */
    const pulse = (k, shift) => {
      const center = origin + shift + k * spb;
      const from = Math.ceil(center - spb);
      const to = Math.floor(center + spb);
      if (from < base || to >= dataI.length) return null;
      flatten(to);
      let re = 0;
      let im = 0;
      for (let n = from; n <= to; n++) {
        const w = Math.cos((Math.PI * (n - center)) / (2 * spb));
        re += w * flatI[n - base];
        im += w * flatQ[n - base];
      }
      // A quarter turn per bit, in the direction of the higher tone
      const turn = ((k % 4) + 4) % 4;
      if (turn === 1) return [im, -re];
      if (turn === 2) return [-re, -im];
      if (turn === 3) return [-im, re];
      return [re, im];
    };
    if (origin - (START_SYMBOLS.length + 1) * spb < 0) return null;
    if (origin + 2 * spb + reach >= dataI.length) return undefined;

    // Timing, phase and the rest of the frequency error come from the known start
    const known = flip > 0 ? START_SYMBOLS : toSymbols(START_TONES.map((t) => -t));
    const count = known.length;
    let best = { power: 0 };
    for (let shift = -0.3 * spb; shift <= 0.3 * spb + 1e-9; shift += 0.15 * spb) {
      const z = known.map((s, i) => pulse(i - count + 1, shift).map((v) => v * s));
      for (const { slope, cos, sin } of SLOPES) {
        let re = 0;
        let im = 0;
        for (let i = 0; i < count; i++) {
          re += z[i][0] * cos[i] + z[i][1] * sin[i];
          im += z[i][1] * cos[i] - z[i][0] * sin[i];
        }
        const power = re * re + im * im;
        if (power > best.power) best = { power, shift, slope, phase: Math.atan2(im, re) };
      }
    }
    if (!best.power) return null;

    let { phase, slope } = best;
    let previous = known[count - 1];
    let before = known[count - 2];
    let k = 0;
    const nextBit = () => {
      k++;
      const z = pulse(k, best.shift);
      if (!z) return null;
      phase += slope;
      const c = Math.cos(phase);
      const s = Math.sin(phase);
      const along = z[0] * c + z[1] * s;
      const across = z[1] * c - z[0] * s;
      const symbol = along >= 0 ? 1 : -1;
      const error = (across * symbol) / (Math.hypot(along, across) + 1e-12);
      phase += 0.06 * error;
      slope += 0.0015 * error;
      const bit = symbol === before ? 1 : 0; // the same tone twice
      before = previous;
      previous = symbol;
      return bit;
    };
    const frame = readFrame(nextBit, MAX_FRAME_BITS);
    if (frame === undefined) return undefined;
    const bytes = checkFrame(frame);
    return bytes && { bytes, end: origin + k * spb };
  }
}

// --- Messages ---

const TEXT = "@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_ !\"#$%&'()*+,-./0123456789:;<=>?";

class BitReader {
  constructor(bytes) {
    this.bytes = bytes;
    this.length = bytes.length * 8;
  }

  uint(pos, size) {
    let v = 0;
    for (let i = pos; i < pos + size; i++) v = v * 2 + ((this.bytes[i >> 3] >> (7 - (i & 7))) & 1);
    return v;
  }

  int(pos, size) {
    const v = this.uint(pos, size);
    return v >= 2 ** (size - 1) ? v - 2 ** size : v;
  }

  text(pos, chars) {
    let s = "";
    for (let i = 0; i < chars && pos + 6 <= this.length; i++, pos += 6) s += TEXT[this.uint(pos, 6)];
    return s.split("@")[0].trim();
  }
}

export const NAV_STATUS = Object.freeze([
  "Navegando a motor", "Fundeado", "Sem governo", "Manobra restrita", "Limitado pelo calado",
  "Atracado", "Encalhado", "Pescando", "Navegando a vela",
]);

export function shipTypeName(type) {
  const special = { 30: "Pesca", 31: "Reboque", 32: "Reboque", 33: "Dragagem", 34: "Mergulho", 35: "Militar", 36: "Veleiro", 37: "Recreio",
    50: "Praticagem", 51: "Busca e salvamento", 52: "Rebocador", 53: "Apoio portuário", 55: "Autoridade" };
  const groups = { 2: "Asa em efeito solo", 4: "Alta velocidade", 6: "Passageiros", 7: "Carga", 8: "Petroleiro", 9: "Outro" };
  return special[type] || groups[Math.floor(type / 10)] || "";
}

/** Fields of a message, without the ones not informed. null: not one that identifies a station. */
export function parseAisMessage(bytes) {
  const b = new BitReader(bytes);
  const type = b.uint(0, 6);
  const msg = { type, mmsi: String(b.uint(8, 30)).padStart(9, "0") };
  const need = { 1: 144, 2: 144, 3: 144, 4: 136, 5: 420, 9: 128, 11: 136, 18: 136, 19: 304, 21: 248, 24: 160, 27: 94 }[type];
  if (type === 0 || type > 27 || b.length < (need || 40)) return null;

  const position = (lonAt, latAt, lonSize = 28, latSize = 27, scale = 600_000) => {
    const lon = b.int(lonAt, lonSize) / scale;
    const lat = b.int(latAt, latSize) / scale;
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) Object.assign(msg, { lat, lon });
  };
  const motion = (sogAt, cogAt, sogUnit = 0.1) => {
    const sog = b.uint(sogAt, 10);
    const cog = b.uint(cogAt, 12);
    if (sog < 1023) msg.speedKt = Math.round(sog * sogUnit * 10) / 10;
    if (cog < 3600) msg.courseDeg = cog / 10;
  };
  const heading = (at) => {
    const v = b.uint(at, 9);
    if (v < 360) msg.headingDeg = v;
  };
  const size = (at) => {
    const length = b.uint(at, 9) + b.uint(at + 9, 9);
    const width = b.uint(at + 18, 6) + b.uint(at + 24, 6);
    if (length) msg.lengthM = length;
    if (width) msg.widthM = width;
  };
  const put = (key, value) => {
    if (value) msg[key] = value;
  };

  if (type <= 3) {
    msg.kind = "ship";
    msg.status = b.uint(38, 4);
    motion(50, 116);
    position(61, 89);
    heading(128);
  } else if (type === 4 || type === 11) {
    if (type === 4) msg.kind = "base";
    position(79, 107);
  } else if (type === 5) {
    msg.kind = "ship";
    put("imo", b.uint(40, 30));
    put("callsign", b.text(70, 7));
    put("name", b.text(112, 20));
    put("shipType", b.uint(232, 8));
    size(240);
    put("draughtM", b.uint(294, 8) / 10);
    put("destination", b.text(302, 20));
  } else if (type === 9) {
    msg.kind = "aircraft";
    motion(50, 116, 1);
    position(61, 89);
  } else if (type === 18 || type === 19) {
    msg.kind = "ship";
    motion(46, 112);
    position(57, 85);
    heading(124);
    if (type === 19) {
      put("name", b.text(143, 20));
      put("shipType", b.uint(263, 8));
      size(271);
    }
  } else if (type === 21) {
    msg.kind = "aid";
    const extra = b.length >= 278 ? b.text(272, Math.floor((b.length - 272) / 6)) : "";
    const name = b.text(43, 20);
    put("name", name.length === 20 ? name + extra : name);
    position(164, 192);
  } else if (type === 24) {
    msg.kind = "ship";
    if (b.uint(38, 2) === 0) put("name", b.text(40, 20));
    else {
      put("shipType", b.uint(40, 8));
      put("callsign", b.text(90, 7));
      if (!msg.mmsi.startsWith("98")) size(132); // boats of a mother ship send her number there
    }
  } else if (type === 27) {
    msg.kind = "ship";
    msg.status = b.uint(40, 4);
    position(44, 62, 18, 17, 600);
    const sog = b.uint(79, 6);
    const cog = b.uint(85, 9);
    if (sog < 63) msg.speedKt = sog;
    if (cog < 360) msg.courseDeg = cog;
  }
  return msg;
}

/** The message as NMEA sentences, which navigation programs read. */
export function toNmea(bytes, channel = "A", sequence = 0) {
  const bits = bytes.length * 8;
  const fill = (6 - (bits % 6)) % 6;
  const padded = new BitReader(Uint8Array.from([...bytes, 0]));
  let payload = "";
  for (let pos = 0; pos < bits; pos += 6) {
    const v = padded.uint(pos, 6);
    payload += String.fromCharCode(v < 40 ? v + 48 : v + 56);
  }
  const parts = payload.match(/.{1,60}/g);
  return parts.map((part, i) => {
    const last = i === parts.length - 1;
    const body = `AIVDM,${parts.length},${i + 1},${parts.length > 1 ? sequence % 10 : ""},${channel},${part},${last ? fill : 0}`;
    let sum = 0;
    for (const ch of body) sum ^= ch.charCodeAt(0);
    return `!${body}*${sum.toString(16).toUpperCase().padStart(2, "0")}`;
  });
}

// --- Both channels from the I/Q samples of the radio ---

export class AisDecoder {
  /** createTuner makes a ChannelTuner (dsp.js). */
  constructor(createTuner) {
    this.wide = createTuner();
    this.channels = AIS_CHANNELS.map((ch) => ({ ...ch, tuner: createTuner(), receiver: new AisChannelReceiver() }));
    this.sequence = 0;
  }

  reset() {
    this.wide.reset();
    for (const { tuner, receiver } of this.channels) {
      tuner.reset();
      receiver.reset();
    }
  }

  processIq(iq, sampleRate, centerFreqHz, now = Date.now()) {
    // First a slice with both channels, then each one, at a rate where that costs little
    const slice = this.wide.process(iq, sampleRate, AIS_CENTER_HZ - centerFreqHz, 192_000, 35_000);
    const messages = [];
    for (const { name, freqHz, tuner, receiver } of this.channels) {
      const ch = tuner.process(slice.iq, slice.rate, freqHz - AIS_CENTER_HZ, 48_000, 8_000, 16_000);
      receiver.setSampleRate(ch.rate);
      const n = ch.iq.length >>> 1;
      const i = new Float32Array(n);
      const q = new Float32Array(n);
      for (let k = 0; k < n; k++) {
        i[k] = ch.iq[2 * k];
        q[k] = ch.iq[2 * k + 1];
      }
      for (const bytes of receiver.process(i, q)) {
        const msg = parseAisMessage(bytes);
        if (msg) messages.push({ ...msg, channel: name, nmea: toNmea(bytes, name, this.sequence++), timestamp: now });
      }
    }
    return messages;
  }
}

/** What is known about each station, from the messages received. */
export class VesselTracker {
  // Ships at anchor report every three minutes, and their names come every six
  constructor({ ttlMs = 15 * 60_000, maxTrail = 120 } = {}) {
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
    for (const v of this._map.values()) v.trail = v.trail.slice(-1);
  }

  update({ type, channel, nmea, timestamp, ...fields }, now = timestamp ?? Date.now()) {
    let v = this._map.get(fields.mmsi);
    if (!v) {
      v = { mmsi: fields.mmsi, kind: "", name: "", callsign: "", lat: null, lon: null, speedKt: null, courseDeg: null, headingDeg: null, messages: 0, trail: [] };
      this._map.set(fields.mmsi, v);
    }
    // A position report without speed or heading says that the ship does not know them now
    if (fields.lat !== undefined) v.speedKt = v.courseDeg = v.headingDeg = null;
    Object.assign(v, fields);
    v.messages++;
    v.lastSeen = now;
    const last = v.trail.at(-1);
    if (fields.lat !== undefined && (!last || Math.abs(last.lat - v.lat) > 0.0002 || Math.abs(last.lon - v.lon) > 0.0002)) {
      v.trail.push({ lat: v.lat, lon: v.lon });
      if (v.trail.length > this.maxTrail) v.trail.shift();
    }
    return v;
  }

  /** In a fixed order, so that the list does not move under the pointer. */
  getVessels(now = Date.now()) {
    for (const [mmsi, v] of this._map) if (now - v.lastSeen > this.ttlMs) this._map.delete(mmsi);
    return Array.from(this._map.values(), (v) => ({ ...v, trail: v.trail.slice() })).sort((a, b) => (a.name || a.mmsi).localeCompare(b.name || b.mmsi));
  }
}

// --- Encoder, only for the simulated signal and the tests ---

class BitWriter {
  constructor() {
    this.bits = [];
  }

  put(value, size) {
    let v = value < 0 ? value + 2 ** size : value;
    const out = [];
    for (let i = 0; i < size; i++, v = Math.floor(v / 2)) out.unshift(v % 2);
    this.bits.push(...out);
    return this;
  }

  text(s, chars) {
    for (let i = 0; i < chars; i++) this.put(i < s.length ? TEXT.indexOf(s[i].toUpperCase()) : 0, 6);
    return this;
  }

  bytes() {
    while (this.bits.length % 8) this.bits.push(0);
    const out = new Uint8Array(this.bits.length / 8);
    this.bits.forEach((bit, i) => (out[i >> 3] |= bit << (7 - (i & 7))));
    return out;
  }
}

/** Class A position report (type 1). */
export function encodeAisPosition({ mmsi, status = 0, speedKt, lat, lon, courseDeg, headingDeg = 511 }) {
  return new BitWriter()
    .put(1, 6).put(0, 2).put(Number(mmsi), 30).put(status, 4).put(-128, 8)
    .put(Math.round(speedKt * 10), 10).put(0, 1)
    .put(Math.round(lon * 600_000), 28).put(Math.round(lat * 600_000), 27)
    .put(Math.round(courseDeg * 10) % 3600, 12).put(Math.round(headingDeg), 9)
    .put(60, 6).put(0, 2).put(0, 3).put(0, 1).put(0, 19)
    .bytes();
}

/** Ship name and voyage (type 5). */
export function encodeAisStatic({ mmsi, imo = 0, callsign = "", name = "", shipType = 0, dimensions = [0, 0, 0, 0], draughtM = 0, destination = "" }) {
  const w = new BitWriter().put(5, 6).put(0, 2).put(Number(mmsi), 30).put(0, 2).put(imo, 30);
  w.text(callsign, 7).text(name, 20).put(shipType, 8);
  dimensions.forEach((d, i) => w.put(d, i < 2 ? 9 : 6));
  return w.put(1, 4).put(0, 9).put(24, 5).put(60, 6).put(Math.round(draughtM * 10), 8).text(destination, 20).put(0, 2).bytes();
}

/** The bits of a whole burst, ready to be sent. */
export function buildAisBurst(bytes) {
  const crc = crc16Ccitt(bytes);
  const bits = Array.from({ length: TRAINING_BITS }, (_, i) => i & 1);
  bits.push(...FLAG);
  let ones = 0;
  for (const byte of [...bytes, crc & 0xff, crc >> 8]) {
    for (let k = 0; k < 8; k++) {
      const bit = (byte >> k) & 1;
      bits.push(bit);
      ones = bit ? ones + 1 : 0;
      if (ones === 5) {
        bits.push(0);
        ones = 0;
      }
    }
  }
  bits.push(...FLAG);
  return bits;
}

/** Transmitted frequency of a burst, -1 to 1 (2400 Hz), with the Gaussian smoothing of GMSK. */
export function generateAisSignal(bytes, sampleRate = 48_000, bt = 0.4) {
  const tones = toTones(buildAisBurst(bytes));
  const spb = sampleRate / BAUD;
  const pad = 8;
  const n = Math.round((tones.length + 2 * pad) * spb);
  const square = (i) => tones[Math.max(0, Math.min(tones.length - 1, Math.floor(i / spb) - pad))];
  const sigma = (Math.sqrt(Math.LN2) / (2 * Math.PI * bt)) * spb; // samples
  const reach = Math.ceil(3 * sigma);
  const kernel = Array.from({ length: 2 * reach + 1 }, (_, i) => Math.exp(-((i - reach) ** 2) / (2 * sigma * sigma)));
  const total = kernel.reduce((a, b) => a + b, 0);
  return Float32Array.from({ length: n }, (_, i) => kernel.reduce((sum, w, j) => sum + w * square(i + j - reach), 0) / total);
}
