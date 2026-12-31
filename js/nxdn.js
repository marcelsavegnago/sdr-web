// NXDN identifier (NXDN Forum, TS 1-A): tells the radio access number, the network and site, and
// whether someone is talking, encrypted or sending data. On purpose, it neither decodes voice or
// messages nor keeps the numbers of who is talking. Reads the two speeds: 4800 bit/s, in channels
// of 6.25 kHz, and 9600 bit/s, in 12.5 kHz. Includes the encoder that makes the Demo and test
// signals. 100% RX-only.
import { PatternFinder } from "./fsk.js";
import {
  DigitalRadioDecoder, LEVELS, convolve, crcOf, filler, hexDibits, rootRaisedCosine, shapeDibits, symbolAverage, toBits, toBytes, toDibits, toNumber, transmitPulse,
} from "./four-level.js";

const SPEEDS = [{ rate: 4800, sps: 20 }, { rate: 9600, sps: 10 }];
const SYNC = hexDibits("CDF59");
const SYNC_SYMBOLS = SYNC.length;
const FRAME_SYMBOLS = 192;
const BODY_SYMBOLS = FRAME_SYMBOLS - SYNC_SYMBOLS;
const LICH_SYMBOLS = 8;
const START_SCORE = 0.9;
const NEXT_SCORE = 0.75;
const MAX_MISSES = 8;
const LOST_AFTER_START = 2; // a sync word so short is found in noise too

/** What the first bits of each frame say: which channel this is and what comes in it. */
const CHANNEL = { CONTROL: 0, TRUNKED: 1, CONVENTIONAL: 2, TYPE_D: 3 };
const CONTENT = { SINGLE: 0, DATA: 1, SUPERFRAME: 2, IDLE: 3 };
const TAKEN_BOTH = 0; // control messages instead of the voice: the whole frame, or one half
const TAKEN_FIRST = 1;
const TAKEN_SECOND = 2;

const MESSAGE = { VOICE_CALL: 0x01, RELEASE: 0x08, DATA_HEADER: 0x09, SITE: 0x18, SERVICES: 0x19, STATUS: 0x32, SHORT_DATA_HEADER: 0x38 };
const OPTION_EMERGENCY = 0x80;
const CALL_INDIVIDUAL = 4; // of the three bits of the call type; the ones below are of groups
const CIPHERS = [null, "scramble", "des", "aes"];
/** Bits of the network and of the site, by the first two of the location. */
const LOCATIONS = [{ systemBits: 10, siteBits: 12 }, { systemBits: 17, siteBits: 5 }, { systemBits: 14, siteBits: 8 }];

// --- Channel coding ---

/** The frame is mixed with this sequence, which inverts some of the symbols. */
const SCRAMBLE = (() => {
  let register = 0xe4;
  return Float32Array.from({ length: BODY_SYMBOLS }, () => {
    const bit = register & 1;
    register = (register >> 1) | ((((register >> 4) & 1) ^ bit) << 8);
    return bit ? -1 : 1;
  });
})();

/** info: bits before the check. skipped: which of the coded bits are not sent, in each period. */
const CODES = {
  link: { info: 26, crc: [6, 0x27, 0x3f], sent: 60, depth: 12, period: 6, skipped: [5] },
  half: { info: 80, crc: [12, 0x80f, 0xfff], sent: 144, depth: 16, period: 4, skipped: [1] },
  data: { info: 184, crc: [15, 0x4cc5, 0x7fff], sent: 348, depth: 12, period: 14, skipped: [3, 11] },
  control: { info: 155, crc: [16, 0x1021, 0xffff], sent: 300, depth: 12, period: 14, skipped: [3, 11] },
};
const TAIL = 4;

/** For each bit sent, which of the coded ones it is. */
for (const code of Object.values(CODES)) {
  const total = 2 * (code.info + code.crc[0] + TAIL);
  const kept = Array.from({ length: total }, (_, i) => i).filter((i) => !code.skipped.includes(i % code.period));
  const width = code.sent / code.depth;
  code.total = total;
  code.order = Array.from({ length: code.sent }, (_, i) => kept[Math.floor(i / width) + code.depth * (i % width)]);
}

const parity = (n) => (0x6996 >> ((n ^ (n >> 4)) & 15)) & 1;
/** The two bits sent for each state (the last five bits, the new one the lowest). */
const BRANCHES = Array.from({ length: 32 }, (_, window) => [parity(window & 0b11001) ? -1 : 1, parity(window & 0b10111) ? -1 : 1]);

/** soft: positive for zero, negative for one, the farther the surer. Returns the information bits or null. */
export function decodeMessage(name, soft) {
  const { info, crc, total, order } = CODES[name];
  const coded = new Float32Array(total); // zero where the bit was not sent
  order.forEach((at, i) => (coded[at] = soft[i]));
  let scores = new Float32Array(16).fill(-Infinity);
  scores[0] = 0;
  const from = [];
  for (let i = 0; i < total; i += 2) {
    const next = new Float32Array(16).fill(-Infinity);
    const previous = new Uint8Array(16);
    for (let window = 0; window < 32; window++) {
      const state = window >> 1; // before the new bit, which is the lowest: the oldest one leaves
      const [a, b] = BRANCHES[window];
      const score = scores[state] + a * coded[i] + b * coded[i + 1];
      const to = window & 15;
      if (score > next[to]) {
        next[to] = score;
        previous[to] = state;
      }
    }
    scores = next;
    from.push(previous);
  }
  const bits = [];
  for (let i = from.length - 1, state = 0; i >= 0; i--) {
    bits.unshift(state & 1);
    state = from[i][state];
  }
  const [size, polynomial, start] = crc;
  return crcOf(bits.slice(0, info), size, polynomial, start) === toNumber(bits.slice(info, info + size)) ? bits.slice(0, info) : null;
}

export function encodeMessage(name, bits) {
  const { info, crc, order } = CODES[name];
  const [size, polynomial, start] = crc;
  const data = [...bits, ...Array(info - bits.length).fill(0)];
  const all = [...data, ...toBits(crcOf(data, size, polynomial, start), size), ...Array(TAIL).fill(0)];
  let window = 0;
  const coded = all.flatMap((bit) => {
    window = ((window << 1) | bit) & 31;
    return BRANCHES[window].map((x) => (x < 0 ? 1 : 0));
  });
  return order.map((at) => coded[at]);
}

/** The number of the network and of the site, from the 24 bits of the location. */
export function readLocation(bits) {
  const sizes = LOCATIONS[toNumber(bits.slice(0, 2))];
  if (!sizes) return null;
  return { system: toNumber(bits.slice(2, 2 + sizes.systemBits)), site: toNumber(bits.slice(2 + sizes.systemBits, 24)) };
}

// --- Receiver ---

/** Reads one of the two speeds. */
class NxdnReceiver extends DigitalRadioDecoder {
  constructor({ rate, sps }) {
    super(convolve(rootRaisedCosine(sps), symbolAverage(sps)), (2 * FRAME_SYMBOLS + 40) * sps);
    this.rate = rate;
    this.sps = sps;
    this.finder = new PatternFinder(SYNC.map((d) => LEVELS[d]));
    this.reset();
  }

  reset() {
    super.reset();
    this.searchAt = 0;
    this.track = null; // { at, misses, mean, level } of the last sync word
  }

  _forgetNetwork() {
    super._forgetNetwork(); // { system, site }
    this.channel = null; // "control", "trunked" or "conventional"
    this.source = null;
  }

  _quiet() {
    super._quiet();
    this.parts = [];
    this.lastPacket = null;
  }

  getStatus() {
    const { known, channel, source, rate } = this;
    return { ...super.getStatus(), rate: known ? rate : null, channel: known ? channel : null, source: known ? source : null };
  }

  _advance() {
    return this.track ? this._follow() : this._search();
  }

  _search() {
    const { history, finder, sps } = this;
    const first = history.start + (SYNC_SYMBOLS + 1) * sps;
    const last = history.end - (BODY_SYMBOLS + 1) * sps;
    const step = sps / 5;
    let at = Math.max(this.searchAt, first);
    for (; at < last; at += step) {
      if (finder.match(history.data, at - history.start, sps).score < START_SCORE) continue;
      const track = { ...this._refine(at), misses: 0, frames: 0 };
      const body = this._body(track);
      // The first symbols are always outer ones: noise does not have that
      if (!body || body.slice(0, LICH_SYMBOLS).some((x) => Math.abs(x) < 1.5) || !this._lich(body)) continue;
      this.track = track;
      this._frame(track, body);
      return true;
    }
    this.searchAt = at;
    this._expire(at);
    return false;
  }

  _refine(near) {
    const { history, finder, sps } = this;
    const best = finder.refine(history.data, near - history.start, sps, 0.3 * sps, sps / 20);
    const at = best.at + history.start;
    const sync = this._symbols(at - (SYNC_SYMBOLS - 1) * sps, SYNC_SYMBOLS, sps, { mean: best.mean, level: 1 });
    const energy = finder.signs.reduce((sum, s) => sum + s * s, 0);
    return { at, score: best.score, mean: best.mean, level: sync.reduce((sum, x, i) => sum + x * finder.signs[i], 0) / energy };
  }

  /** The symbols after the sync word, without the scrambling. */
  _body(track) {
    if (!(track.level > 0)) return null;
    return this._symbols(track.at + this.sps, BODY_SYMBOLS, this.sps, track).map((x, i) => x * SCRAMBLE[i]);
  }

  _follow() {
    const { track, sps } = this;
    const at = track.at + FRAME_SYMBOLS * sps;
    if (at + (BODY_SYMBOLS + 1) * sps >= this.history.end) return false;
    const found = this._refine(at);
    if (found.score >= NEXT_SCORE) Object.assign(track, found);
    else track.at = at;
    track.frames++;
    const read = this._frame(track, this._body(track));
    track.misses = read ? 0 : track.misses + 1;
    if (track.misses > (this.known && this.receiving ? MAX_MISSES : LOST_AFTER_START)) {
      this._endVoice();
      this._quiet();
      this.receiving = false;
      this.track = null;
      this.searchAt = track.at;
    }
    return true;
  }

  /** What kind of frame this is, or null when its check fails. */
  _lich(body) {
    const bits = Array.from(body.slice(0, LICH_SYMBOLS), (x) => (x < 0 ? 1 : 0));
    if ((bits[0] + bits[1] + bits[2] + bits[3]) % 2 !== bits[7]) return null;
    return { channel: 2 * bits[0] + bits[1], content: 2 * bits[2] + bits[3], option: 2 * bits[4] + bits[5], outbound: bits[6] === 1 };
  }

  _message(name, body, at) {
    const { sent } = CODES[name];
    const soft = Array.from(body.slice(at, at + sent / 2)).flatMap((x) => [x, 2 - Math.abs(x)]);
    return decodeMessage(name, soft);
  }

  /** Returns whether anything with a check could be read. */
  _frame(track, body) {
    const lich = body && this._lich(body);
    if (!lich) return false;
    const { sps } = this;
    const start = track.at - (SYNC_SYMBOLS - 1) * sps;
    this._expire(start);
    if (lich.channel === CHANNEL.CONTROL) {
      const bits = lich.content === 0 && lich.outbound ? this._message("control", body, LICH_SYMBOLS) : null;
      if (!bits || !this._heard(toNumber(bits.slice(2, 8)), lich)) return false;
      this._active("control", start);
      this._read(toBytes(bits.slice(8, 80)));
      if (bits[1]) this._read(toBytes(bits.slice(80, 152)));
      return true;
    }
    if (lich.channel === CHANNEL.TYPE_D) return false;
    if (lich.content === CONTENT.DATA) {
      const bits = this._message("data", body, LICH_SYMBOLS);
      if (!bits || !this._heard(toNumber(bits.slice(2, 8)), lich)) return false;
      this._active("data", start);
      this._read(toBytes(bits.slice(8)));
      return true;
    }

    const link = this._message("link", body, LICH_SYMBOLS);
    if (link && !this._heard(toNumber(link.slice(2, 8)), lich)) return false;
    if (!link && !this.known) return false;
    if (lich.content === CONTENT.IDLE) {
      if (link) this._endVoice();
      return link !== null;
    }
    if (lich.option !== TAKEN_BOTH && (link || this.voiceAt !== null)) this._voice(start, start + FRAME_SYMBOLS * sps);
    if (lich.content === CONTENT.SUPERFRAME) this._part(link);
    let read = link !== null;
    const halves = { [TAKEN_BOTH]: [0, 1], [TAKEN_FIRST]: [0], [TAKEN_SECOND]: [1] }[lich.option] ?? [];
    for (const half of halves) {
      const bits = this._message("half", body, LICH_SYMBOLS + 30 + 72 * half);
      if (!bits) continue;
      read = true;
      this._read(toBytes(bits));
    }
    return read;
  }

  _heard(code, lich) {
    if (!this._vote(code)) return false;
    this.receiving = true;
    this.channel = ["control", "trunked", "conventional"][lich.channel];
    this.source = lich.outbound ? "repeater" : "radio";
    return true;
  }

  /** Four frames of voice carry one message, for who arrives in the middle of a call. */
  _part(link) {
    const left = link ? toNumber(link.slice(0, 2)) : null; // how many parts are still to come
    if (left === 3) this.parts = [];
    if (left === null || this.parts.length !== 3 - left) {
      this.parts = [];
      return;
    }
    this.parts.push(link.slice(8));
    if (left > 0) return;
    this._read(toBytes(this.parts.flat()));
    this.parts = [];
  }

  /** Marks of the call and of the network: the numbers of who is talking are not read. */
  _read(bytes) {
    const type = bytes[0] & 63;
    if (type === MESSAGE.SITE || type === MESSAGE.SERVICES) {
      const location = readLocation([...bytes.slice(1, 4)].flatMap((b) => toBits(b, 8)));
      if (location) this.network = location;
      return;
    }
    if (this.channel === "control") return; // there, it is about calls in other channels
    if (type === MESSAGE.RELEASE) this._endVoice();
    else if (type === MESSAGE.VOICE_CALL) {
      if (this.voiceAt === null) this._forgetCall();
      this.call = bytes[2] >> 5 >= CALL_INDIVIDUAL ? "individual" : "group";
      this.emergency = (bytes[1] & OPTION_EMERGENCY) !== 0;
      this.encryption = CIPHERS[bytes[7] >> 6];
    } else if (type === MESSAGE.DATA_HEADER || type === MESSAGE.SHORT_DATA_HEADER || type === MESSAGE.STATUS) {
      // The same message is sent more than once
      const text = String(bytes);
      const again = this.lastPacket?.text === text && this.now - this.lastPacket.at < 1000;
      this.lastPacket = { text, at: this.now };
      if (!again) this._countPacket(type === MESSAGE.STATUS ? "status" : type === MESSAGE.SHORT_DATA_HEADER ? "short" : "other");
    }
  }
}

export class NxdnDecoder {
  constructor() {
    this.receivers = SPEEDS.map((speed) => new NxdnReceiver(speed));
    this.packets = [];
  }

  reset() {
    this.receivers.forEach((r) => r.reset());
    this.packets = [];
  }

  /** As in DigitalRadioDecoder. */
  process(samples, freqHz = null, now = Date.now()) {
    const calls = this.receivers.flatMap((r) => r.process(samples, freqHz, now));
    this.packets = this.receivers.flatMap((r) => r.packets);
    return calls;
  }

  /** Of the speed being received, or else of the last one that was. */
  getStatus() {
    const states = this.receivers.map((r) => r.getStatus());
    const live = states.findIndex((s) => s.receiving);
    if (live >= 0) this.last = live;
    return states[this.last ?? 0];
  }
}

// --- Encoder, only for the simulated signal and the tests ---

const messageBits = (bytes) => bytes.flatMap((b) => toBits(b, 8));

function callMessage(type, { call = "group", encryption = null, emergency = false }) {
  return [type, emergency ? OPTION_EMERGENCY : 0, (call === "individual" ? CALL_INDIVIDUAL : 1) << 5, 0, 1, 0, 2, CIPHERS.indexOf(encryption) << 6, 0];
}

/** The three bytes of the location, in the format with 14 bits for the network and 8 for the site. */
export const nxdnLocation = ({ system, site }) => [...toBytes([1, 0, ...toBits(system, 14), ...toBits(site, 8)])];

/**
 * One frame, in dibits. kind: "control" (network), "start" and "end" of a call, "voice" (part: 0 to
 * 3), "idle" or "data" (message: its bytes).
 */
export function encodeNxdnFrame({ kind, ran, channel = CHANNEL.CONVENTIONAL, outbound = true, part = 0, seed = 1, message = null, network = null, ...call }) {
  const link = (structure, bits = Array(18).fill(0)) => encodeMessage("link", [...toBits(structure, 2), ...toBits(ran, 6), ...bits]);
  let lich;
  let bits;
  if (kind === "control") {
    lich = [CHANNEL.CONTROL, 0, 0];
    bits = [...encodeMessage("control", [1, 0, ...toBits(ran, 6), ...messageBits(message ?? [MESSAGE.SITE, ...nxdnLocation(network), 0, 0, 0, 0, 0])]), ...Array(48).fill(0)];
  } else if (kind === "data") {
    lich = [channel, CONTENT.DATA, 0];
    bits = encodeMessage("data", [0, 0, ...toBits(ran, 6), ...messageBits(message)]);
  } else if (kind === "voice") {
    lich = [channel, CONTENT.SUPERFRAME, 3];
    const about = messageBits(callMessage(MESSAGE.VOICE_CALL, call));
    bits = [...link(3 - part, about.slice(18 * part, 18 * part + 18)), ...filler(288, seed)];
  } else if (kind === "idle") {
    lich = [channel, CONTENT.IDLE, 0];
    bits = [...link(0, [0, 0, ...toBits(0x10, 6), ...Array(10).fill(0)]), ...filler(288, 1)];
  } else {
    lich = [channel, CONTENT.SINGLE, TAKEN_BOTH];
    const half = encodeMessage("half", messageBits(callMessage(kind === "start" ? MESSAGE.VOICE_CALL : MESSAGE.RELEASE, call)));
    bits = [...link(0), ...half, ...half];
  }
  const [type, content, option] = lich;
  const first = [...toBits(type, 2), ...toBits(content, 2), ...toBits(option, 2), outbound ? 1 : 0];
  first.push((first[0] + first[1] + first[2] + first[3]) % 2);
  const body = [...first.flatMap((b) => [b, 1]), ...bits];
  return [...SYNC, ...toDibits(body).map((d, i) => (SCRAMBLE[i] < 0 ? d ^ 2 : d))];
}

/** The frames of one transmission, with `superframes` of four frames of voice. */
export function nxdnCall(superframes, options = {}) {
  const voice = Array.from({ length: 4 * superframes }, (_, i) => ({ kind: "voice", part: i % 4, ...options }));
  return [{ kind: "start", ...options }, ...voice, { kind: "end", ...options }];
}

/**
 * Level of the transmitted frequency at 48 kHz: 1 is 1050 Hz above the center at 4800 bit/s, and
 * 2400 Hz at 9600 bit/s. The end meets the start.
 */
export function generateNxdnSignal(ran, frames, rate = 4800) {
  const { sps } = SPEEDS.find((s) => s.rate === rate);
  return shapeDibits(frames.flatMap((f, i) => encodeNxdnFrame({ ran, seed: i + 1, ...f })), transmitPulse(sps, true), sps);
}
