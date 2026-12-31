// DMR identifier (ETSI TS 102 361): tells the color code, the network and whether each time
// slot is in use, encrypted or carrying data, and of which kind. On purpose, it neither decodes
// voice, messages or positions nor keeps the numbers of who is talking. The formats of Motorola
// and Hytera have no public standard: they were checked against messages published by listeners. Includes the encoder that makes the Demo and test signals. 100% RX-only.
import { PatternFinder, SampleHistory, sampleAt } from "./fsk.js";
import { ReedSolomon } from "./reed-solomon.js";

const RATE = 48_000;
const SPS = 10; // 4800 symbols of two bits per second
const BURST_SYMBOLS = 144; // 30 ms: the time slot and the announcement channel (CACH) before it
const SYNC_AT = 66; // the CACH (12 symbols) and the first half of the burst (54) come before it
const SYNC_SYMBOLS = 24;
const AFTER_SYNC = BURST_SYMBOLS - SYNC_AT - SYNC_SYMBOLS;
const START_SCORE = 0.85;
const NEXT_SCORE = 0.8;
const MAX_MISSES = 12;
const SHOW_MS = 1000; // how long a short message stays on the screen
const VOICE_LOST_MS = 720; // two voice superframes without a sign of it

// Voice sync words; the ones for data are their opposite, symbol by symbol
const SYNC_WORDS = [
  { source: "repeater", voice: "755FD7DF75F7", slot: null },
  { source: "mobile", voice: "7F7D5DD57DFD", slot: null },
  { source: "direct", voice: "5D577F7757FF", slot: 1 },
  { source: "direct", voice: "7DFFD5F55D5F", slot: 2 },
];

const TYPE = { PRIVACY: 0, VOICE_HEADER: 1, TERMINATOR: 2, CSBK: 3, DATA_HEADER: 6, DATA_HALF: 7, DATA_THREE_QUARTERS: 8, IDLE: 9 };
const ACTIVITY_OF_TYPE = ["voice", "voice", "idle", "control", "control", "control", "data", "data", "data", "idle", "data", "data"];
const LC_MASK = { [TYPE.VOICE_HEADER]: 0x96, [TYPE.TERMINATOR]: 0x99 };
const PRIVACY_MASK = 0x6969;
const DATA_HEADER_MASK = 0xcccc;
const CSBK_MASK = 0xa5a5;
const CSBK_ALOHA = 0x19;
const SLC_ACTIVITY = 1;
const SLC_CONTROL_CHANNEL = 2;
const SLC_PAYLOAD_CHANNEL = 3;
const SLC_XPT = 8;
const SLC_CONNECT_PLUS = [9, 10]; // voice and control channel
const SLC_CAPACITY_PLUS = 15;

const FEATURES = { STANDARD: 0, CONNECT_PLUS: 0x06, MOTOROLA: 0x10, HYTERA: 0x68 };
const MAKERS = new Map([[0x06, "Motorola"], [0x10, "Motorola"], [0x08, "Hytera"], [0x68, "Hytera"]]);
const CSBK_CAPACITY_PLUS = 0x3e; // status of the channels of the site
const CSBK_CAPACITY_PLUS_SITES = 0x3b; // rest channels of the neighbors: only when sites are linked
const CSBK_XPT = 0x0a; // status of the repeaters of the site

const CIPHERS = new Map([[0x01, "arc4"], [0x21, "arc4"], [0x22, "des"], [0x04, "aes128"], [0x24, "aes128"], [0x05, "aes256"], [0x25, "aes256"]]);
const SERVICE_EMERGENCY = 0x80;
const SERVICE_PRIVACY = 0x40;

/** What a packet carries, by its UDP port: 4001 to 4007 of Motorola, 5016 and 5017 of the standard. */
const PORTS = new Map([[4001, "lrrp"], [4005, "registration"], [4007, "text"], [5016, "text"], [5017, "location"]]);
const PORT_INDEXES = [null, 5016, 5017]; // in the compressed header
const UDT_KINDS = new Map([[3, "text"], [4, "text"], [5, "location"], [7, "text"], [10, "text"]]);
const FORMAT = { UDT: 0, RESPONSE: 1, UNCONFIRMED: 2, CONFIRMED: 3, DEFINED: 13, RAW: 14, PROPRIETARY: 15 };
const SERVICE = { UDP_COMPRESSED: 3, IP: 4 };
const IP_START = 24; // bytes with the ports, when the IP header has the usual size

const LEVELS = [1, 3, -1, -3]; // of the dibits 00, 01, 10 and 11
const toBits = (value, size) => Array.from({ length: size }, (_, i) => Math.floor(value / 2 ** (size - 1 - i)) % 2);
const toNumber = (bits) => bits.reduce((n, b) => n * 2 + b, 0);
const hexDibits = (hex) => [...hex].flatMap((ch) => [parseInt(ch, 16) >> 2, parseInt(ch, 16) & 3]);

// --- Error correction ---

function countOnes(word) {
  let n = 0;
  for (let w = word; w; w &= w - 1) n++;
  return n;
}

const nearest = (codewords, word, maxErrors) => codewords.findIndex((c) => countOnes(c ^ word) <= maxErrors);

/** Slot type, Golay (20,8): the remainder of the polynomial and an even parity bit. */
export const SLOT_TYPES = Array.from({ length: 256 }, (_, data) => {
  let r = data << 11;
  for (let bit = 18; bit >= 11; bit--) if ((r >> bit) & 1) r ^= 0xc75 << (bit - 11);
  const code = (data << 11) | r;
  return (code << 1) | (countOnes(code) & 1);
});

/** Header of the voice bursts without sync, quadratic residue (16,7). */
const QR_PARITY = [0x04f, 0x11e, 0x1b7, 0x1e2, 0x1c9, 0x0e5, 0x073];
export const EMBEDDED = Array.from({ length: 128 }, (_, data) =>
  QR_PARITY.reduce((code, row, i) => ((data >> (6 - i)) & 1 ? code ^ row : code), data << 9)
);

const TACT_PARITY = [0b101, 0b111, 0b110, 0b011];
const TACTS = Array.from({ length: 16 }, (_, data) =>
  TACT_PARITY.reduce((code, row, i) => ((data >> (3 - i)) & 1 ? code ^ row : code), data << 3)
);

/** Hamming codes, by the parity bits of each data bit. */
const HAMMING_13_9 = [15, 14, 7, 10, 5, 11, 12, 6, 3];
const HAMMING_15_11 = [9, 13, 15, 14, 7, 10, 5, 11, 12, 6, 3];
const HAMMING_16_11 = [19, 26, 31, 28, 14, 21, 11, 22, 25, 13, 7];
const HAMMING_17_12 = [27, 31, 29, 28, 14, 7, 17, 26, 13, 20, 10, 5];

const hammingParity = (bits, rows) => rows.reduce((p, row, i) => (bits[i] ? p ^ row : p), 0);

/** Corrects one wrong bit in place. Returns false when there are more. */
function correctHamming(bits, rows) {
  const parityBits = bits.length - rows.length;
  const wrong = hammingParity(bits, rows) ^ toNumber(bits.slice(rows.length));
  if (wrong === 0) return true;
  const at = rows.indexOf(wrong);
  if (at >= 0) bits[at] ^= 1;
  else if (countOnes(wrong) === 1) bits[rows.length + parityBits - 1 - Math.log2(wrong)] ^= 1;
  else return false;
  return true;
}

const withParity = (bits, rows, size) => [...bits, ...toBits(hammingParity(bits, rows), size)];
const matrixBit = (index) => (index * 181) % 196;

/** The 96 bits inside the 196 of a data burst, or null when noise destroyed them. */
export function decodeBlock(sent) {
  const cell = (row, col) => matrixBit(row * 15 + col + 1);
  const bits = Uint8Array.from(sent);
  let clean = false;
  for (let pass = 0; pass < 4 && !clean; pass++) {
    for (let col = 0; col < 15; col++) {
      const column = Array.from({ length: 13 }, (_, row) => bits[cell(row, col)]);
      if (correctHamming(column, HAMMING_13_9)) column.forEach((b, row) => (bits[cell(row, col)] = b));
    }
    clean = true;
    for (let row = 0; row < 9; row++) {
      const line = Array.from({ length: 15 }, (_, col) => bits[cell(row, col)]);
      const before = line.join();
      const ok = correctHamming(line, HAMMING_15_11);
      if (ok) line.forEach((b, col) => (bits[cell(row, col)] = b));
      if (!ok || line.join() !== before) clean = false;
    }
  }
  if (!clean) return null;
  const out = [];
  for (let row = 0; row < 9; row++) for (let col = row === 0 ? 3 : 0; col < 11; col++) out.push(bits[cell(row, col)]);
  return out;
}

export function encodeBlock(info) {
  const data = [0, 0, 0, ...info];
  const rows = Array.from({ length: 9 }, (_, row) => withParity(data.slice(row * 11, row * 11 + 11), HAMMING_15_11, 4));
  const columns = Array.from({ length: 15 }, (_, col) => withParity(rows.map((line) => line[col]), HAMMING_13_9, 4));
  const sent = new Uint8Array(196);
  columns.forEach((column, col) => column.forEach((b, row) => (sent[matrixBit(row * 15 + col + 1)] = b)));
  return sent;
}

function blockCrc(bits) {
  let crc = 0;
  for (const b of bits) crc = ((crc << 1) ^ (((crc >> 15) & 1) ^ b ? 0x1021 : 0)) & 0xffff;
  return crc ^ 0xffff;
}

function shortCrc(bits) {
  let crc = 0;
  for (const b of bits) crc = ((crc << 1) ^ (((crc >> 7) & 1) ^ b ? 0x07 : 0)) & 0xff;
  return crc;
}

/** Whether the last 16 of the 96 bits agree with the others. */
const crcMatches = (block, mask) => (blockCrc(block.slice(0, 80)) ^ mask) === toNumber(block.slice(80));

const LC_CODE = new ReedSolomon({ fieldPolynomial: 0x11d, firstRoot: 1, parityBytes: 3 });
/** The three check bytes of a link control message, whose first byte has the highest power. */
export const lcParity = (bytes) => LC_CODE.parity(Uint8Array.from(bytes).reverse()).reverse();
const toBytes = (bits) => Uint8Array.from({ length: bits.length / 8 }, (_, i) => toNumber(bits.slice(8 * i, 8 * i + 8)));

/** Short message spread over four announcement channels, or null. */
export function decodeShortLc(fragments) {
  const sent = fragments.flat();
  const rows = Array.from({ length: 4 }, (_, row) => Array.from({ length: 17 }, (_, col) => sent[col * 4 + row]));
  if (!rows.slice(0, 3).every((row) => correctHamming(row, HAMMING_17_12))) return null;
  const bits = rows.slice(0, 3).flatMap((row) => row.slice(0, 12));
  const lc = bits.slice(0, 28);
  return shortCrc(lc) === toNumber(bits.slice(28)) ? lc : null;
}

export function encodeShortLc(lc) {
  const bits = [...lc, ...toBits(shortCrc(lc), 8)];
  const rows = [0, 12, 24].map((at) => withParity(bits.slice(at, at + 12), HAMMING_17_12, 5));
  rows.push(rows[0].map((b, col) => b ^ rows[1][col] ^ rows[2][col]));
  const sent = Array.from({ length: 68 }, (_, i) => rows[i % 4][i >> 2]);
  return [0, 17, 34, 51].map((at) => sent.slice(at, at + 17));
}

/** Link control spread over four voice bursts: its nine bytes, or null. */
export function decodeEmbeddedLc(fragments) {
  const sent = fragments.flat();
  const rows = Array.from({ length: 8 }, (_, row) => Array.from({ length: 16 }, (_, col) => sent[col * 8 + row]));
  if (!rows.slice(0, 7).every((row) => correctHamming(row, HAMMING_16_11))) return null;
  if (rows[0].filter((_, col) => rows.reduce((p, row) => p ^ row[col], 0)).length > 1) return null;
  const bytes = toBytes(rows.slice(0, 7).flatMap((row, i) => row.slice(0, i < 2 ? 11 : 10)));
  const checksum = toNumber(rows.slice(2, 7).map((row) => row[10]));
  return bytes.reduce((a, b) => a + b, 0) % 31 === checksum ? bytes : null;
}

export function encodeEmbeddedLc(bytes) {
  const bits = Array.from(bytes, (b) => toBits(b, 8)).flat();
  const checksum = toBits(bytes.reduce((a, b) => a + b, 0) % 31, 5);
  const rows = [bits.slice(0, 11), bits.slice(11, 22)];
  for (let i = 0; i < 5; i++) rows.push([...bits.slice(22 + 10 * i, 32 + 10 * i), checksum[i]]);
  const coded = rows.map((row) => withParity(row, HAMMING_16_11, 5));
  coded.push(coded[0].map((_, col) => coded.reduce((p, row) => p ^ row[col], 0)));
  const sent = Array.from({ length: 128 }, (_, i) => coded[i % 8][i >> 3]);
  return [0, 32, 64, 96].map((at) => sent.slice(at, at + 32));
}

// Rate 3/4 trellis code: the state is the previous group of three bits
const TRELLIS = [
  [0, 8, 4, 12, 2, 10, 6, 14], [4, 12, 2, 10, 6, 14, 0, 8], [1, 9, 5, 13, 3, 11, 7, 15], [5, 13, 3, 11, 7, 15, 1, 9],
  [3, 11, 7, 15, 1, 9, 5, 13], [7, 15, 1, 9, 5, 13, 3, 11], [2, 10, 6, 14, 0, 8, 4, 12], [6, 14, 0, 8, 4, 12, 2, 10],
];
const POINTS = [[1, -1], [-1, -1], [3, -3], [-3, -3], [-3, -1], [3, -1], [-1, -3], [1, -3], [-3, 3], [3, 3], [-1, 1], [1, 1], [1, 3], [-1, 3], [3, 1], [-3, 1]];
const POINT_BITS = POINTS.map(([a, b]) => (LEVELS.indexOf(a) << 2) | LEVELS.indexOf(b));
const TRELLIS_ORDER = [0, 1, 2, 3].flatMap((group) => Array.from({ length: group ? 12 : 13 }, (_, i) => group + 4 * i)); // of the 49 points

/** The 144 bits inside the 196 of a rate 3/4 burst: the most likely ones, right or wrong. */
export function decodeTrellis(sent) {
  const points = new Array(49);
  TRELLIS_ORDER.forEach((at, i) => (points[at] = toNumber(sent.slice(4 * i, 4 * i + 4))));
  let costs = [0, ...Array(7).fill(Infinity)];
  const from = [];
  for (const point of points) {
    const next = Array(8).fill(Infinity);
    const previous = Array(8).fill(0);
    for (let state = 0; state < 8; state++) {
      for (let input = 0; input < 8; input++) {
        const cost = costs[state] + countOnes(POINT_BITS[TRELLIS[state][input]] ^ point);
        if (cost >= next[input]) continue;
        next[input] = cost;
        previous[input] = state;
      }
    }
    costs = next;
    from.push(previous);
  }
  const groups = [];
  for (let i = 48, state = 0; i > 0; i--) groups.unshift((state = from[i][state]));
  return groups.flatMap((g) => toBits(g, 3));
}

export function encodeTrellis(bits) {
  const groups = [...Array.from({ length: 48 }, (_, i) => toNumber(bits.slice(3 * i, 3 * i + 3))), 0];
  const points = groups.map((g, i) => POINT_BITS[TRELLIS[i ? groups[i - 1] : 0][g]]);
  return TRELLIS_ORDER.flatMap((at) => toBits(points[at], 4));
}

// --- Networks of the public standard for trunked systems (Tier III) ---

const NETWORK_MODELS = [
  { model: "tiny", netBits: 9 },
  { model: "small", netBits: 7 },
  { model: "large", netBits: 4 },
  { model: "huge", netBits: 2 },
];

/** The first 14 bits of the system identity code. */
export function readNetwork(bits) {
  const { model, netBits } = NETWORK_MODELS[toNumber(bits.slice(0, 2))];
  return { model, net: toNumber(bits.slice(2, 2 + netBits)), site: toNumber(bits.slice(2 + netBits, 14)) };
}

function networkBits({ model, net, site }) {
  const code = NETWORK_MODELS.findIndex((m) => m.model === model);
  const { netBits } = NETWORK_MODELS[code];
  return [...toBits(code, 2), ...toBits(net, netBits), ...toBits(site, 12 - netBits)];
}

// --- Receiver ---

/** Root raised cosine, roll-off 0.2: half of the pulse shape, at each end of the link. */
const PULSE = (() => {
  const half = 4 * SPS;
  const a = 0.2;
  const taps = Float32Array.from({ length: 2 * half + 1 }, (_, i) => {
    const x = (i - half) / SPS;
    if (x === 0) return 1 - a + (4 * a) / Math.PI;
    if (Math.abs(Math.abs(4 * a * x) - 1) < 1e-9) {
      const q = Math.PI / (4 * a);
      return (a / Math.SQRT2) * ((1 + 2 / Math.PI) * Math.sin(q) + (1 - 2 / Math.PI) * Math.cos(q));
    }
    return (Math.sin(Math.PI * x * (1 - a)) + 4 * a * x * Math.cos(Math.PI * x * (1 + a))) / (Math.PI * x * (1 - (4 * a * x) ** 2));
  });
  return taps;
})();

const newSlot = () => ({ activity: "idle", activeAt: -Infinity, call: null, emergency: false, encryption: null, voiceAt: null, heardAt: -Infinity, fragments: [], packet: null });

export class DmrDecoder {
  constructor() {
    this.finders = SYNC_WORDS.map(({ voice }) => new PatternFinder(hexDibits(voice).map((d) => Math.sign(LEVELS[d]))));
    this.history = new SampleHistory((2 * BURST_SYMBOLS + 40) * SPS);
    this.reset();
  }

  reset() {
    this.history.reset();
    this.tail = new Float32Array(PULSE.length - 1);
    this.searchAt = 0;
    this.track = null; // { at, family, count, misses, mean, level } of the last burst
    this.freqHz = null;
    this.calls = [];
    this.packets = []; // the data heard in the last call of process: { slot, kind, freqHz, timestamp }
    this._forget();
  }

  _forget() {
    this.source = null;
    this.colorCode = null;
    this.colorVotes = 0;
    this._forgetNetwork();
    this.bursts = 0;
    this.slots = [newSlot(), newSlot()];
    this.slotVotes = 0; // above zero: the even bursts are of slot 1
    this.fragments = [];
  }

  _forgetNetwork() {
    this.network = null;
    this.system = null; // "tier3", "capacityPlus", "linkedCapacityPlus", "connectPlus" or "xpt"
    this.restChannel = null; // Capacity Plus: the channel where the radios wait. XPT: the free repeater
    this.controlChannel = false;
    this.maker = null;
    this.lastConnectPlus = null;
  }

  /**
   * FM discriminator output at 48 kHz. Returns the transmissions of voice that ended:
   * { slot, seconds, call, emergency, encryption, freqHz, timestamp }. getStatus() and
   * `packets` have the rest.
   */
  process(samples, freqHz = null, now = Date.now()) {
    if (freqHz !== this.freqHz) {
      this.reset();
      this.freqHz = freqHz;
    }
    this.now = now;
    this.packets = [];
    this.history.push(this._filter(samples));
    while (this.track ? this._follow() : this._search());
    return this.calls.splice(0);
  }

  /** The color code has to repeat: noise gives a different one each time. */
  get known() {
    return this.colorVotes >= 2;
  }

  getStatus() {
    const { known } = this;
    return {
      receiving: known && this.track !== null,
      freqHz: this.freqHz,
      source: known ? this.source : null,
      colorCode: known ? this.colorCode : null,
      network: this.network,
      system: this.system,
      restChannel: this.restChannel,
      controlChannel: this.controlChannel,
      maker: this.maker,
      slots: this.slots.map(({ activity, call, emergency, encryption }) =>
        known ? { activity, call, emergency, encryption } : { activity: "idle", call: null, emergency: false, encryption: null }
      ),
    };
  }

  _filter(samples) {
    const n = PULSE.length - 1;
    const all = new Float32Array(n + samples.length);
    all.set(this.tail);
    all.set(samples, n);
    const out = new Float32Array(samples.length);
    for (let i = 0; i < out.length; i++) {
      let sum = 0;
      for (let k = 0; k <= n; k++) sum += PULSE[k] * all[i + k];
      out[i] = sum;
    }
    this.tail = all.slice(all.length - n);
    return out;
  }

  /** Looks for a sync word anywhere. Returns true when one was found. */
  _search() {
    const { history } = this;
    const first = history.start + (SYNC_AT + SYNC_SYMBOLS + 1) * SPS;
    const last = history.end - (AFTER_SYNC + 2) * SPS;
    for (let at = Math.max(this.searchAt, first); at < last; at += 2) {
      for (let family = 0; family < this.finders.length; family++) {
        if (Math.abs(this.finders[family].match(history.data, at - history.start, SPS).score) < START_SCORE) continue;
        const track = { ...this._refine(at, family), family, count: 0, misses: 0 };
        this.searchAt = at + SPS;
        if (!this._startsHere(track)) continue;
        this._begin(track);
        return true;
      }
      this.searchAt = at + 2;
    }
    return false;
  }

  /** Noise looks like a sync word now and then: data bursts have their type to prove it. */
  _startsHere(track) {
    return track.score > 0 || this._slotType(this._read(track), 1) !== null;
  }

  _begin(track) {
    const { source, slot } = SYNC_WORDS[track.family];
    if (this.source !== source) this._forget();
    this.source = source;
    this.fragments = [];
    this.slotVotes = 0;
    if (source !== "repeater") this.fixedSlot = slot ?? 1;
    this.track = track;
    this._burst(track, true);
  }

  _refine(at, family) {
    const { history } = this;
    const best = this.finders[family].refine(history.data, at - history.start, SPS, 3, 0.5);
    const position = best.at + history.start;
    let level = 0;
    this.finders[family].signs.forEach((sign, i) => {
      level += sign * Math.sign(best.score) * (this._sample(position + (i - SYNC_SYMBOLS + 1) * SPS) - best.mean);
    });
    return { at: position, score: best.score, mean: best.mean, level: level / SYNC_SYMBOLS };
  }

  _sample(at) {
    return sampleAt(this.history.data, at - this.history.start);
  }

  /** Reads the next expected burst. Returns true when it was already complete. */
  _follow() {
    const { track } = this;
    const step = this.source === "repeater" ? 1 : 2; // a radio transmits in one slot only
    const at = track.at + step * BURST_SYMBOLS * SPS;
    if (at + (AFTER_SYNC + 2) * SPS >= this.history.end) return false;
    const found = this._refine(at, track.family);
    const synced = Math.abs(found.score) >= NEXT_SCORE;
    Object.assign(track, synced ? found : { at }, { count: track.count + step });
    if (this._burst(track, synced)) {
      track.misses = 0;
      return true;
    }
    track.misses++;
    if (track.misses >= MAX_MISSES / step) {
      this.slots.forEach((slot, i) => this._endVoice(slot, i));
      this.slots = [newSlot(), newSlot()];
      this.searchAt = Math.floor(at);
      this.track = null;
    }
    return true;
  }

  /** The 288 bits of a burst, with the announcement channel first. */
  _read({ at, mean, level }) {
    const bits = new Uint8Array(2 * BURST_SYMBOLS);
    for (let i = 0; i < BURST_SYMBOLS; i++) {
      const x = ((this._sample(at + (i - SYNC_AT - SYNC_SYMBOLS + 1) * SPS) - mean) * 3) / level;
      bits[2 * i] = x < 0 ? 1 : 0;
      bits[2 * i + 1] = Math.abs(x) > 2 ? 1 : 0;
    }
    return bits;
  }

  _slotType(bits, maxErrors = 2) {
    const at = 2 * SYNC_AT;
    const word = toNumber([...bits.slice(at - 10, at), ...bits.slice(at + 48, at + 58)]);
    const data = nearest(SLOT_TYPES, word, maxErrors);
    return data < 0 || (data & 15) >= ACTIVITY_OF_TYPE.length ? null : { colorCode: data >> 4, type: data & 15 };
  }

  /** Returns false when nothing could be read. */
  _burst(track, synced) {
    const bits = this._read(track);
    if (this.source === "repeater") this._announcement(bits.slice(0, 24), track.count);
    const index = this.source === "repeater" ? (track.count + (this.slotVotes >= 0 ? 0 : 1)) % 2 : this.fixedSlot - 1;
    const slot = this.slots[index];
    this._expire(track.at);

    if (!synced) {
      // The bursts between two voice syncs only have a header with the color code
      if (slot.activity !== "voice") return false;
      const at = 2 * SYNC_AT;
      const header = nearest(EMBEDDED, toNumber([...bits.slice(at, at + 8), ...bits.slice(at + 40, at + 48)]), 2);
      if (header < 0) return false;
      this._vote(header >> 3);
      if (header >> 3 !== this.colorCode) return false;
      slot.heardAt = track.at;
      this._embedded(slot, header & 3, [...bits.slice(at + 8, at + 40)]);
      return true;
    }
    if (track.score > 0) {
      this._voice(slot, track.at);
      return true;
    }
    const slotType = this._slotType(bits);
    if (!slotType) return false;
    this._vote(slotType.colorCode);
    if (slotType.colorCode !== this.colorCode) return false; // another station, or a wrong reading
    this._data(slot, index, slotType.type, bits, track.at);
    return true;
  }

  _vote(colorCode) {
    if (colorCode === this.colorCode) this.colorVotes = Math.min(8, this.colorVotes + 1);
    else if (--this.colorVotes < 0) {
      this.colorCode = colorCode;
      this.colorVotes = 1;
      this._forgetNetwork();
    }
  }

  _voice(slot, at) {
    if (slot.voiceAt === null) slot.voiceAt = at;
    slot.activity = "voice";
    slot.heardAt = at;
    slot.fragments = [];
  }

  /** Who arrives in the middle of a call finds its description spread over the voice bursts. */
  _embedded(slot, part, fragment) {
    // 1 = first, 3 = middle, 2 = last, 0 = alone
    if (part === 1) slot.fragments = [fragment];
    else if (part && slot.fragments.length) slot.fragments.push(fragment);
    if (part !== 2) return;
    const lc = slot.fragments.length === 4 ? decodeEmbeddedLc(slot.fragments) : null;
    slot.fragments = [];
    if (lc) this._linkControl(slot, lc);
  }

  _data(slot, index, type, bits, at) {
    const activity = ACTIVITY_OF_TYPE[type];
    if (activity !== "voice") this._endVoice(slot, index);
    if (activity === "voice") {
      slot.activity = "voice";
      slot.heardAt = at;
    } else if (activity !== "idle") {
      slot.activity = activity;
      slot.activeAt = at;
    } else if (slot.activity === "voice") slot.activity = "idle";

    const middle = 2 * SYNC_AT;
    const info = [...bits.slice(24, middle - 10), ...bits.slice(middle + 58)];
    if (type >= TYPE.DATA_HALF && type !== TYPE.IDLE && slot.packet) return this._packetBlock(slot, index, type, info);
    this._endPacket(slot, index); // cut short
    if (![TYPE.PRIVACY, TYPE.VOICE_HEADER, TYPE.TERMINATOR, TYPE.CSBK, TYPE.DATA_HEADER].includes(type)) return;
    const block = decodeBlock(info);
    if (!block) return;
    if (type === TYPE.CSBK) this._control(block);
    else if (type === TYPE.PRIVACY) this._privacy(slot, block);
    else if (type === TYPE.DATA_HEADER) this._packetHeader(slot, index, block);
    else this._fullLinkControl(slot, type, block);
  }

  _fullLinkControl(slot, type, block) {
    const bytes = toBytes(block);
    for (let i = 9; i < 12; i++) bytes[i] ^= LC_MASK[type];
    if (lcParity(bytes.slice(0, 9)).every((p, i) => p === bytes[9 + i])) this._linkControl(slot, bytes);
  }

  /** Whether the call is for a group or for one person, and its marks: the numbers are not read. */
  _linkControl(slot, [first, feature, service]) {
    const opcode = first & 0x3f;
    const channelGrant = feature === FEATURES.MOTOROLA && (opcode === 4 || opcode === 7); // Capacity Plus
    if (opcode === 0 || (channelGrant && opcode === 4)) slot.call = "group";
    else if (opcode === 3 || channelGrant) slot.call = "individual";
    else return;
    if (![FEATURES.STANDARD, FEATURES.MOTOROLA, FEATURES.HYTERA].includes(feature)) return;
    if (service & SERVICE_EMERGENCY) slot.emergency = true;
    if (service & SERVICE_PRIVACY) slot.encryption ??= "unknown";
  }

  /** Only the name of the cipher: nothing that would help to open it is kept. */
  _privacy(slot, block) {
    if (!crcMatches(block, PRIVACY_MASK)) return;
    const [algorithm, feature] = toBytes(block);
    slot.encryption = (feature === FEATURES.MOTOROLA && CIPHERS.get(algorithm)) || "unknown";
  }

  /** The kind of a data packet, from its header or, when it is an IP packet, from its UDP port. */
  _packetHeader(slot, index, block) {
    if (!crcMatches(block, DATA_HEADER_MASK)) return;
    const header = toBytes(block);
    const format = header[0] & 15;
    const service = header[1] >> 4;
    if (format === FORMAT.RESPONSE || format === FORMAT.PROPRIETARY) return; // the second one of a packet
    if (format === FORMAT.UNCONFIRMED || format === FORMAT.CONFIRMED) {
      slot.packet = { confirmed: format === FORMAT.CONFIRMED, service, blocks: 0, bytes: [] };
      if (service !== SERVICE.IP && service !== SERVICE.UDP_COMPRESSED) this._endPacket(slot, index);
      return;
    }
    let kind = "other";
    if (format === FORMAT.UDT) kind = (header[9] >> 7 ? null : UDT_KINDS.get(header[1] & 15)) ?? "other";
    else if (format === FORMAT.DEFINED && header[8] >> 2 >= 2 && header[8] >> 2 <= 24) kind = "text";
    else if (format === FORMAT.RAW && !(header[0] & 0x30) && !(header[1] & 15)) kind = "status";
    this._countPacket(index, kind);
  }

  /** Reads the start of the packet up to the ports, and throws it away. */
  _packetBlock(slot, index, type, info) {
    const { packet } = slot;
    let block = null;
    if (type === TYPE.DATA_HALF) block = decodeBlock(info);
    else if (type === TYPE.DATA_THREE_QUARTERS) block = decodeTrellis(info);
    if (!block) return this._endPacket(slot, index);
    const bytes = [...toBytes(block)];
    if (packet.confirmed && bytes[0] >> 1 !== packet.blocks) {
      if (packet.blocks === 0) slot.packet = null; // parts sent again: the packet was already counted
      return this._endPacket(slot, index);
    }
    packet.blocks++;
    packet.bytes.push(...bytes.slice(packet.confirmed ? 2 : 0));
    if (packet.service === SERVICE.UDP_COMPRESSED) this._endPacket(slot, index, compressedPorts(packet.bytes));
    else if (packet.bytes.length >= Math.max(IP_START, 4 * (packet.bytes[0] & 15) + 4)) this._endPacket(slot, index, udpPorts(packet.bytes));
  }

  _endPacket(slot, index, [source, destination] = []) {
    if (!slot.packet) return;
    slot.packet = null;
    this._countPacket(index, PORTS.get(destination) ?? PORTS.get(source) ?? "other");
  }

  _countPacket(index, kind) {
    if (this.known) this.packets.push({ slot: this.source === "mobile" ? null : index + 1, kind, freqHz: this.freqHz, timestamp: this.now });
  }

  _control(block) {
    if (!crcMatches(block, CSBK_MASK)) return;
    const [first, feature, third] = toBytes(block);
    const opcode = first & 0x3f;
    this.maker = MAKERS.get(feature) ?? this.maker;
    if (feature === FEATURES.STANDARD && opcode === CSBK_ALOHA) {
      this.network = readNetwork(block.slice(40, 54));
      this.system = "tier3";
      this.controlChannel = true;
    } else if (feature === FEATURES.MOTOROLA && (opcode === CSBK_CAPACITY_PLUS || opcode === CSBK_CAPACITY_PLUS_SITES)) {
      this._capacityPlus(third & 15, opcode === CSBK_CAPACITY_PLUS_SITES);
    } else if (feature === FEATURES.HYTERA && opcode === CSBK_XPT) this._xpt(third >> 4);
    else if (feature === FEATURES.CONNECT_PLUS) this.system = "connectPlus";
  }

  _capacityPlus(restChannel, linked = false) {
    if (linked || this.system !== "linkedCapacityPlus") this.system = linked ? "linkedCapacityPlus" : "capacityPlus";
    this.restChannel = restChannel || null;
    this.maker = MAKERS.get(FEATURES.MOTOROLA);
  }

  _xpt(freeRepeater) {
    this.system = "xpt";
    this.restChannel = freeRepeater > 0 && freeRepeater < 15 ? freeRepeater : null; // 15: a single repeater
    this.maker = MAKERS.get(FEATURES.HYTERA);
  }

  _announcement(cach, count) {
    const tactAt = [0, 4, 8, 12, 14, 18, 22];
    const tact = nearest(TACTS, toNumber(tactAt.map((i) => cach[i])), 0);
    if (tact < 0) {
      this.fragments = [];
      return;
    }
    const slotTwo = (tact >> 2) & 1;
    this.slotVotes = Math.max(-6, Math.min(6, this.slotVotes + ((count + slotTwo) % 2 ? -1 : 1)));

    const part = tact & 3; // 1 = first, 3 = middle, 2 = last
    if (part === 1) this.fragments = [];
    else if (this.fragments.length !== (part === 2 ? 3 : Math.max(1, Math.min(2, this.fragments.length)))) {
      this.fragments = [];
      return;
    }
    this.fragments.push([...cach].filter((_, i) => !tactAt.includes(i)));
    if (part !== 2) return;
    const lc = decodeShortLc(this.fragments);
    this.fragments = [];
    if (lc) this._shortLc(lc);
  }

  _shortLc(lc) {
    const opcode = toNumber(lc.slice(0, 4));
    if (opcode === SLC_CONTROL_CHANNEL || opcode === SLC_PAYLOAD_CHANNEL) {
      this.network = readNetwork(lc.slice(4, 18));
      this.system = "tier3";
      this.controlChannel = opcode === SLC_CONTROL_CHANNEL;
    } else if (opcode === SLC_ACTIVITY) {
      this.slots.forEach((slot, i) => {
        const activity = toNumber(lc.slice(4 + 4 * i, 8 + 4 * i));
        if (slot.activity !== "voice" || ![8, 9, 12, 13].includes(activity)) return;
        slot.call = activity & 1 ? "individual" : "group";
        slot.emergency = activity >= 12;
      });
    } else if (opcode === SLC_CAPACITY_PLUS && toNumber(lc.slice(4, 12)) === FEATURES.MOTOROLA) this._capacityPlus(toNumber(lc.slice(16, 20)));
    else if (opcode === SLC_XPT && toNumber(lc.slice(4, 12)) === FEATURES.HYTERA) this._xpt(toNumber(lc.slice(12, 16)));
    else if (SLC_CONNECT_PLUS.includes(opcode)) {
      // Nothing in it says whose it is: it has to repeat
      const text = lc.join("");
      if (text === this.lastConnectPlus && (this.system ?? "connectPlus") === "connectPlus") {
        this.system = "connectPlus";
        this.network = { net: toNumber(lc.slice(4, 16)), site: null };
        this.controlChannel = opcode === SLC_CONNECT_PLUS[1];
        this.maker = MAKERS.get(FEATURES.CONNECT_PLUS);
      }
      this.lastConnectPlus = text;
    }
  }

  _expire(at) {
    this.slots.forEach((slot, i) => {
      if (slot.activity === "voice") {
        if (at - slot.heardAt <= (VOICE_LOST_MS * RATE) / 1000) return;
        this._endVoice(slot, i);
        slot.activity = "idle";
      } else if (at - slot.activeAt > (SHOW_MS * RATE) / 1000) slot.activity = "idle";
    });
  }

  _endVoice(slot, index) {
    if (slot.voiceAt !== null && this.known) {
      this.calls.push({
        slot: this.source === "mobile" ? null : index + 1, // a radio alone does not tell its slot
        seconds: (slot.heardAt - slot.voiceAt) / RATE + 0.06,
        call: slot.call,
        emergency: slot.emergency,
        encryption: slot.encryption,
        colorCode: this.colorCode,
        freqHz: this.freqHz,
        timestamp: this.now,
      });
    }
    slot.voiceAt = null;
    slot.call = null;
    slot.emergency = false;
    slot.encryption = null;
    slot.fragments = [];
  }
}

function udpPorts(bytes) {
  const at = 4 * (bytes[0] & 15);
  const isUdp = bytes[0] >> 4 === 4 && bytes[9] === 17;
  return isUdp ? [(bytes[at] << 8) | bytes[at + 1], (bytes[at + 2] << 8) | bytes[at + 3]] : [];
}

/** An index stands for each usual port; the others come after the indexes. */
function compressedPorts(bytes) {
  const [source, destination] = [bytes[3], bytes[4]];
  if ((source | destination) & 0x80) return [];
  const written = [(bytes[5] << 8) | bytes[6], (bytes[7] << 8) | bytes[8]];
  return [source, destination].map((index) => (index ? PORT_INDEXES[index] : written.shift()));
}

// --- Encoder, only for the simulated signal and the tests ---

/** Bits that only fill the bursts: there is no voice nor message in the simulated signal. */
function filler(size, seed) {
  let x = (seed * 2654435761 + 1) >>> 0;
  return Array.from({ length: size }, () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x & 1;
  });
}

const IDLE_BLOCK = toBits(0xff, 8).concat(
  ..."83 DF 17 32 09 4E D1 E7 CD 8A 91".split(" ").map((byte) => toBits(parseInt(byte, 16), 8))
);
export const idleBlock = () => IDLE_BLOCK.slice();

const linkControlOf = (call, encryption) =>
  Uint8Array.from([call === "individual" ? 3 : 0, 0, encryption ? SERVICE_PRIVACY : 0, 0, 0, 1, 0, 0, 2]);

function voiceHeaderBlock(call, encryption, mask) {
  const bytes = linkControlOf(call, encryption);
  return [...bytes, ...Array.from(lcParity(bytes), (p) => p ^ mask)].flatMap((b) => toBits(b, 8));
}

function alohaBlock(network) {
  const bits = [1, 0, ...toBits(CSBK_ALOHA, 6), ...toBits(0, 8 + 24), ...networkBits(network), 0, 1, ...toBits(0, 24)];
  return [...bits, ...toBits(blockCrc(bits) ^ CSBK_MASK, 16)];
}

const checkedBlock = (bytes, mask) => {
  const bits = [...bytes].flatMap((b) => toBits(b, 8));
  return [...bits, ...toBits(blockCrc(bits) ^ mask, 16)];
};

/** Announces the cipher; the fields that a radio would need to open the call are empty. */
function privacyBlock(encryption) {
  const algorithm = [...CIPHERS].find(([code, name]) => code >= 0x20 && name === encryption)?.[0] ?? 0x3f;
  return checkedBlock([algorithm, FEATURES.MOTOROLA, 0, 0, 0, 0, 0, 0, 0, 0], PRIVACY_MASK);
}

const SOURCES = { repeater: 0, mobile: 1, direct1: 2, direct2: 3 };

/**
 * One burst without its announcement channel, 264 bits.
 * kind: "idle", "header", "privacy", "terminator", "aloha", "voice" (part: 0 to 5, 0 has the sync) or,
 * with `bytes`, "control" and "dataHeader" (10), "data" (12) and "dataThreeQuarters" (18).
 */
export function encodeBurst({ kind, colorCode, source = "repeater", part = 0, call = "group", encryption = null, bytes = null, network, seed = 1 }) {
  const voiceSync = hexDibits(SYNC_WORDS[SOURCES[source]].voice).flatMap((d) => toBits(d, 2));
  if (kind === "voice") {
    const speech = filler(216, seed);
    const header = toBits(EMBEDDED[(colorCode << 3) | [0, 1, 3, 3, 2, 0][part]], 16);
    const embedded = encodeEmbeddedLc(linkControlOf(call, encryption))[part - 1] ?? toBits(0, 32);
    const middle = part === 0 ? voiceSync : [...header.slice(0, 8), ...embedded, ...header.slice(8)];
    return [...speech.slice(0, 108), ...middle, ...speech.slice(108)];
  }
  const [type, block] = {
    idle: () => [TYPE.IDLE, IDLE_BLOCK],
    header: () => [TYPE.VOICE_HEADER, voiceHeaderBlock(call, encryption, LC_MASK[TYPE.VOICE_HEADER])],
    terminator: () => [TYPE.TERMINATOR, voiceHeaderBlock(call, encryption, LC_MASK[TYPE.TERMINATOR])],
    aloha: () => [TYPE.CSBK, alohaBlock(network)],
    privacy: () => [TYPE.PRIVACY, privacyBlock(encryption)],
    control: () => [TYPE.CSBK, checkedBlock(bytes, CSBK_MASK)],
    dataHeader: () => [TYPE.DATA_HEADER, checkedBlock(bytes, DATA_HEADER_MASK)],
    data: () => [TYPE.DATA_HALF, bytes ? bytes.flatMap((b) => toBits(b, 8)) : filler(96, seed)],
    dataThreeQuarters: () => [TYPE.DATA_THREE_QUARTERS, bytes.flatMap((b) => toBits(b, 8))],
  }[kind]();
  const sent = [...(kind === "dataThreeQuarters" ? encodeTrellis(block) : encodeBlock(block))];
  const slotType = toBits(SLOT_TYPES[(colorCode << 4) | type], 20);
  const dataSync = voiceSync.map((b, i) => (i % 2 ? b : b ^ 1));
  return [...sent.slice(0, 98), ...slotType.slice(0, 10), ...dataSync, ...slotType.slice(10), ...sent.slice(98)];
}

function announcementBits(slot, position, fragment) {
  const part = [1, 3, 3, 2][position];
  const tact = toBits(TACTS[(1 << 3) | ((slot - 1) << 2) | part], 7);
  const payload = fragment.slice();
  return Array.from({ length: 24 }, (_, i) => {
    const at = [0, 4, 8, 12, 14, 18, 22].indexOf(i);
    return at < 0 ? payload.shift() : tact[at];
  });
}

/**
 * Bits of a repeater, slot 1 and slot 2 in turns. slots: for each one, the bursts to be sent
 * ({ kind, ... }); the shorter list is completed with idle ones. announcement: 28 bits to be sent
 * in the place of the usual short message.
 */
export function encodeRepeater({ colorCode, slots, network = null, controlChannel = false, announcement = null }) {
  const pairs = Math.ceil(Math.max(slots[0].length, slots[1].length) / 2) * 2;
  const bits = [];
  let shortLc = null;
  for (let n = 0; n < 2 * pairs; n++) {
    if (n % 4 === 0) {
      const states = slots.map((list) => {
        const burst = list[n >> 1];
        return burst?.kind === "voice" ? (burst.call === "individual" ? 9 : 8) : 0;
      });
      const lc = network
        ? [...toBits(controlChannel ? SLC_CONTROL_CHANNEL : SLC_PAYLOAD_CHANNEL, 4), ...networkBits(network), 0, ...toBits((n / 4) % 512, 9)]
        : [...toBits(SLC_ACTIVITY, 4), ...states.flatMap((s) => toBits(s, 4)), ...toBits(0, 16)];
      shortLc = encodeShortLc(announcement ?? lc);
    }
    const burst = slots[n % 2][n >> 1] ?? { kind: "idle" };
    bits.push(...announcementBits((n % 2) + 1, n % 4, shortLc[n % 4]), ...encodeBurst({ colorCode, network, seed: n + 1, ...burst }));
  }
  return Uint8Array.from(bits);
}

/** The bursts of one transmission: the header, `superframes` of 360 ms of voice and the end. */
export function voiceBursts(superframes, call = "group", encryption = null) {
  const voice = Array.from({ length: 6 * superframes }, (_, i) => ({ kind: "voice", part: i % 6, call, encryption }));
  const privacy = encryption ? [{ kind: "privacy", encryption }] : [];
  return [{ kind: "header", call, encryption }, ...privacy, ...voice, { kind: "terminator", call, encryption }];
}

/** Level of the transmitted frequency at 48 kHz: 1 is 1944 Hz above the center. The end meets the start. */
export function generateDmrSignal(bits) {
  const symbols = Array.from({ length: bits.length / 2 }, (_, i) => LEVELS[2 * bits[2 * i] + bits[2 * i + 1]] / 3);
  const out = new Float32Array(symbols.length * SPS);
  const half = (PULSE.length - 1) / 2;
  symbols.forEach((symbol, i) => {
    PULSE.forEach((tap, k) => (out[(i * SPS + SPS / 2 + k - half + out.length) % out.length] += symbol * tap));
  });
  return out;
}
