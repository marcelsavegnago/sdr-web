// P25 Phase 1 identifier (TIA-102): tells the network access code, the number of the network and
// site, and whether someone is talking, encrypted or sending data. On purpose, it neither decodes
// voice or messages nor keeps the numbers of who is talking. Includes the encoder that makes the
// Demo and test signals. 100% RX-only.
import { PatternFinder } from "./fsk.js";
import {
  DigitalRadioDecoder, LEVELS, RATE, countOnes, crcOf, filler, hexDibits, shapeDibits, symbolAverage, toBits, toBytes, toDibits, toNumber, transmitPulse,
} from "./four-level.js";
import { ReedSolomon } from "./reed-solomon.js";

const SPS = 10; // 4800 symbols of two bits per second
const SYNC = "5575F5FF77FF";
const SYNC_SYMBOLS = 24;
const NID_SYMBOLS = 33; // 32 and one status symbol
const START_SCORE = 0.85;
const NEXT_SCORE = 0.6; // where the next frame should start, if it has the known code
const LOST = 0.72 * RATE;

const DUID = { HEADER: 0, END: 3, VOICE_1: 5, CONTROL: 7, VOICE_2: 10, DATA: 12, END_WITH_LINK: 15 };
/** Symbols on the air. Control and data: the shortest, as they tell their own size. */
const FRAME_SYMBOLS = new Map([[DUID.HEADER, 396], [DUID.END, 72], [DUID.VOICE_1, 864], [DUID.CONTROL, 180], [DUID.VOICE_2, 864], [DUID.DATA, 180], [DUID.END_WITH_LINK, 216]]);
const BODY = 56; // symbols of the sync and of the NID, without the status symbol
const BLOCK_SYMBOLS = 98;
const MAX_CONTROL_BLOCKS = 3;

/** Where the 24 words of 10 bits with the link control or the cipher are, among the voice. */
const LINK_WORDS = [144, 236, 328, 420, 512, 604].flatMap((at) => [0, 5, 10, 15].map((i) => BODY + at + i));

const CLEAR = 0x80;
const CIPHERS = new Map([[0x81, "des"], [0x83, "3des"], [0x84, "aes256"], [0x85, "aes128"], [0x9f, "desxl"], [0xaa, "arc4"]]);
const SERVICE_EMERGENCY = 0x80;
const SERVICE_PRIVACY = 0x40;
const STANDARD = 0;

const LINK = { GROUP: 0, INDIVIDUAL: 3, SITE: 0x63, NETWORK: 0x64 }; // the last two have the bit of the short format
const CONTROL = { PHASE_2: 0x33, SITE: 0x3a, NETWORK: 0x3b };
const RESERVED_SYSTEMS = [0, 0xfff]; // all zeros and all ones are not numbers of real networks
const RESERVED_WACNS = [0, 0xfffff];
const FORMAT_RESPONSE = 3;
const TRUNKING_FORMATS = [0x15, 0x17]; // control messages that do not fit in one block
/** What a data packet carries, by its service access point. */
const SERVICES = new Map([[0x20, "registration"], [0x30, "location"], [0x01, "encrypted"], [0x29, "encrypted"]]);

// --- Error correction ---

const HEX_FIELD = { fieldPolynomial: 0x43, symbolBits: 6, firstRoot: 1 };
const RS_LINK = new ReedSolomon({ ...HEX_FIELD, parityBytes: 12 });
const RS_CIPHER = new ReedSolomon({ ...HEX_FIELD, parityBytes: 8 });
const RS_HEADER = new ReedSolomon({ ...HEX_FIELD, parityBytes: 16 });

/** What each bit of the network access code and of the type adds to the 64 bits, in two halves. */
const BCH = 0xcd930bdd3b2bn;
const NID_ROWS = Array.from({ length: 16 }, (_, i) => {
  let word = 1n << BigInt(47 + i);
  const data = word;
  for (let bit = 46 + i + 1; bit >= 47; bit--) if ((word >> BigInt(bit)) & 1n) word ^= BCH << BigInt(bit - 47);
  const code = (data | word) << 1n;
  return [Number(code >> 32n), Number(code & 0xffffffffn)];
});

let nidTable = null; // every codeword, in two halves without the parity bit
function nidCodewords() {
  if (nidTable) return nidTable;
  const high = new Uint32Array(65536);
  const low = new Uint32Array(65536);
  for (let i = 1; i < 65536; i++) {
    const bit = 31 - Math.clz32(i);
    high[i] = high[i ^ (1 << bit)] ^ NID_ROWS[bit][0];
    low[i] = low[i ^ (1 << bit)] ^ NID_ROWS[bit][1];
  }
  return (nidTable = { high, low });
}

export function encodeNid(nac, duid) {
  const { high, low } = nidCodewords();
  const data = (nac << 4) | duid;
  return [...toBits(high[data], 32), ...toBits(low[data] + ((countOnes(high[data]) + countOnes(low[data])) & 1), 32)];
}

/** The network access code and the type of the frame, or null with more than 11 wrong bits. */
export function decodeNid(bits) {
  const { high, low } = nidCodewords();
  const a = toNumber(bits.slice(0, 32));
  const b = toNumber(bits.slice(32, 63)) * 2;
  const direct = a >>> 16;
  let best = direct;
  if (high[direct] !== a || low[direct] !== b) {
    let errors = 12;
    best = -1;
    for (let i = 0; i < 65536; i++) {
      const n = countOnes(high[i] ^ a);
      if (n >= errors) continue;
      const total = n + countOnes(low[i] ^ b);
      if (total < errors) [errors, best] = [total, i];
    }
  }
  return best < 0 ? null : { nac: best >> 4, duid: best & 15 };
}

const HAMMING_ROWS = [0b1110, 0b1101, 0b1011, 0b0111, 0b0011, 0b1100];
const HAMMING = Array.from({ length: 64 }, (_, data) => HAMMING_ROWS.reduce((code, row, i) => ((data >> (5 - i)) & 1 ? code ^ row : code), data << 4));
const GOLAY = Array.from({ length: 4096 }, (_, data) => {
  let r = data << 11;
  for (let bit = 22; bit >= 11; bit--) if ((r >> bit) & 1) r ^= 0xc75 << (bit - 11);
  const code = (data << 11) | r;
  return (code << 1) | (countOnes(code) & 1);
});

/** Repairing all that the code can takes noise for a message: this much of it is kept to check the result. */
const SPARE_PARITY = 3;

/** The bytes of a message sent as values of six bits, or null. words: as received, each with `hexes` values. */
function decodeHexes(words, codewords, maxErrors, hexes, code) {
  const size = words.length * hexes;
  const received = new Uint8Array(size); // the first one has the highest power
  const doubtful = [];
  words.forEach((word, i) => {
    const data = codewords.findIndex((c) => countOnes(c ^ word) <= maxErrors);
    for (let k = 0; k < hexes; k++) {
      const at = size - 1 - (i * hexes + k);
      if (data < 0) doubtful.push(at);
      else received[at] = (data >> (6 * (hexes - 1 - k))) & 63;
    }
  });
  if (doubtful.length > code.parityBytes - SPARE_PARITY) return null;
  const before = received.slice();
  if (code.correct(received, doubtful) < 0) return null;
  const errors = received.reduce((n, value, at) => n + (value !== before[at] && !doubtful.includes(at) ? 1 : 0), 0);
  if (2 * errors + doubtful.length > code.parityBytes - SPARE_PARITY) return null;
  return toBytes(Array.from(received.slice(code.parityBytes).reverse()).flatMap((h) => toBits(h, 6)));
}

/** How each message of a call is protected: the short code of its words, and the one over them all. */
const MESSAGES = {
  link: [HAMMING, 1, 1, RS_LINK],
  cipher: [HAMMING, 1, 1, RS_CIPHER],
  end: [GOLAY, 3, 2, RS_LINK],
  header: [GOLAY.slice(0, 64), 3, 1, RS_HEADER],
};
export const decodeCallMessage = (name, words) => decodeHexes(words, ...MESSAGES[name]);

function encodeHexes(bytes, codewords, hexes, code) {
  const bits = [...bytes].flatMap((b) => toBits(b, 8));
  const data = Uint8Array.from({ length: bits.length / 6 }, (_, i) => toNumber(bits.slice(6 * i, 6 * i + 6))).reverse();
  const sent = [...code.parity(data), ...data].reverse();
  const size = Math.ceil(Math.log2(codewords.at(-1)));
  return Array.from({ length: sent.length / hexes }, (_, i) => toBits(codewords[toNumber(sent.slice(i * hexes, (i + 1) * hexes).flatMap((h) => toBits(h, 6)))], size));
}

// Rate 1/2 trellis code: the state is the previous pair of bits
const TRELLIS = [[0, 15, 12, 3], [4, 11, 8, 7], [13, 2, 1, 14], [9, 6, 5, 10]];
const POINTS = [[1, -1], [-1, -1], [3, -3], [-3, -3], [-3, -1], [3, -1], [-1, -3], [1, -3], [-3, 3], [3, 3], [-1, 1], [1, 1], [1, 3], [-1, 3], [3, 1], [-3, 1]];
const PAIR_ORDER = [0, 1, 2, 3].flatMap((group) => Array.from({ length: group ? 12 : 13 }, (_, i) => group + 4 * i)); // of the 49 points

/** The 12 bytes that best explain the levels of 98 symbols, or null when the check fails. */
export function decodeControlBlock(levels) {
  const points = new Array(49);
  PAIR_ORDER.forEach((at, i) => (points[at] = [levels[2 * i], levels[2 * i + 1]]));
  let costs = [0, Infinity, Infinity, Infinity];
  const from = points.map(([a, b]) => {
    const next = Array(4).fill(Infinity);
    const previous = Array(4).fill(0);
    for (let state = 0; state < 4; state++) {
      for (let input = 0; input < 4; input++) {
        const [x, y] = POINTS[TRELLIS[state][input]];
        const cost = costs[state] + (a - x) ** 2 + (b - y) ** 2;
        if (cost < next[input]) [next[input], previous[input]] = [cost, state];
      }
    }
    costs = next;
    return previous;
  });
  const dibits = [];
  for (let i = 48, state = 0; i > 0; i--) dibits.unshift((state = from[i][state]));
  const bits = dibits.flatMap((d) => toBits(d, 2));
  return (crcOf(bits.slice(0, 80), 16, 0x1021, 0) ^ 0xffff) === toNumber(bits.slice(80)) ? toBytes(bits) : null;
}

export function encodeControlBlock(bytes) {
  const bits = [...bytes].flatMap((b) => toBits(b, 8));
  const dibits = [...toDibits([...bits, ...toBits(crcOf(bits, 16, 0x1021, 0) ^ 0xffff, 16)]), 0];
  const points = dibits.map((d, i) => POINTS[TRELLIS[i ? dibits[i - 1] : 0][d]]);
  return PAIR_ORDER.flatMap((at) => points[at].map((level) => LEVELS.indexOf(level)));
}

// --- Receiver ---

/** Without the status symbol, which comes after every 35 symbols of data. */
const withoutStatus = (symbols) => symbols.filter((_, i) => i % 36 !== 35);
/** On the air, frames are filled up to a status symbol. */
const paddedSymbols = (blocks) => 36 * Math.ceil((BODY + blocks * BLOCK_SYMBOLS) / 35);

export class P25Decoder extends DigitalRadioDecoder {
  constructor() {
    super(symbolAverage(SPS), (864 + 80) * SPS);
    this.finder = new PatternFinder(hexDibits(SYNC).map((d) => Math.sign(LEVELS[d])));
    this.reset();
  }

  reset() {
    super.reset();
    this.searchAt = 0;
    this.expectedAt = null; // where the sync word of the next frame ends
    this.frame = null; // { at, mean, level, duid, symbols } being received
    this.heardAt = -Infinity;
  }

  _forgetNetwork() {
    super._forgetNetwork(); // { wacn, system, rfss, site }, with null in what was not heard yet
    this.announced = {}; // the last network and site heard, still to be confirmed
    this.controlChannel = false;
    this.phase2 = false;
  }

  getStatus() {
    const { known, controlChannel, phase2 } = this;
    return { ...super.getStatus(), controlChannel: known && controlChannel, phase2: known && phase2 };
  }

  _advance() {
    return this.frame ? this._finishFrame() : this._search();
  }

  _search() {
    const { history, finder } = this;
    const last = history.end - (NID_SYMBOLS + 1) * SPS;
    let at = Math.max(this.searchAt, history.start + (SYNC_SYMBOLS + 1) * SPS);
    for (; at < last; at += 2) {
      if (this.expectedAt !== null && at >= this.expectedAt - 2) {
        const expected = this.expectedAt;
        this.expectedAt = null;
        if (expected < last && this._start(expected, NEXT_SCORE)) return true;
      }
      if (finder.match(history.data, at - history.start, SPS).score >= START_SCORE && this._start(at, START_SCORE)) return true;
    }
    this.searchAt = Math.max(at, this.searchAt);
    this._expire(this.searchAt);
    if (this.searchAt - this.heardAt > LOST) {
      this.receiving = false;
      this._endVoice();
    }
    return false;
  }

  /** Reads the start of a frame. Returns false when it is not one. */
  _start(near, minScore) {
    const { history, finder } = this;
    const best = finder.refine(history.data, near - history.start, SPS, 3, 0.5);
    if (best.score < minScore) return false;
    const at = best.at + history.start;
    const sync = this._symbols(at - (SYNC_SYMBOLS - 1) * SPS, SYNC_SYMBOLS, SPS, { mean: best.mean, level: 1 });
    const level = sync.reduce((sum, x, i) => sum + x * finder.signs[i], 0) / SYNC_SYMBOLS / 3;
    const levels = { mean: best.mean, level };
    // The status symbol is the 12th one after the sync
    const nid = this._symbols(at + SPS, NID_SYMBOLS, SPS, levels).filter((_, i) => i !== 11);
    const found = decodeNid(this._bits(nid));
    if (!found || !FRAME_SYMBOLS.has(found.duid)) return false;
    if (minScore === NEXT_SCORE && found.nac !== this.code) return false;
    this.frame = { at, ...levels, ...found, symbols: FRAME_SYMBOLS.get(found.duid) };
    return true;
  }

  _bits(levels) {
    return Array.from(levels).flatMap((x) => [x < 0 ? 1 : 0, Math.abs(x) > 2 ? 1 : 0]);
  }

  _finishFrame() {
    const { frame, history } = this;
    if (frame.at + (frame.symbols - SYNC_SYMBOLS + 2) * SPS >= history.end) return false;
    const start = frame.at - (SYNC_SYMBOLS - 1) * SPS;
    const onAir = this._symbols(start, frame.symbols, SPS, frame);
    const symbols = withoutStatus(onAir);
    const { duid } = frame;
    if (duid === DUID.CONTROL || duid === DUID.DATA) {
      const more = this._blocksAfter(frame, symbols);
      if (more) {
        frame.symbols = paddedSymbols(more);
        return true;
      }
    }
    this.frame = null;
    this.expectedAt = frame.at + frame.symbols * SPS;
    this.searchAt = Math.floor(this.expectedAt) - 4 * SPS;
    this.heardAt = this.expectedAt;
    if (!this._vote(frame.nac)) return true;
    this.receiving = true;
    this._expire(start);
    if (duid === DUID.CONTROL) this._control(frame.blocks, start);
    else if (duid === DUID.DATA) this._data(frame.blocks[0], start);
    else if (duid === DUID.HEADER) this._header(symbols);
    else if (duid === DUID.VOICE_1 || duid === DUID.VOICE_2) this._voiceFrame(duid, symbols, start);
    else {
      // The end has nothing more about the call, but may tell the network
      this._endVoice();
      if (duid === DUID.END_WITH_LINK) this._linkControl(decodeCallMessage("end", this._words(symbols, Array.from({ length: 12 }, (_, i) => BODY + 12 * i), 12)));
    }
    return true;
  }

  /** Reads the blocks that arrived. Returns how many the frame has when they did not all come. */
  _blocksAfter(frame, symbols) {
    const size = (n) => BODY + n * BLOCK_SYMBOLS;
    frame.blocks ??= [];
    while (size(frame.blocks.length + 1) <= symbols.length) {
      const n = frame.blocks.length;
      const block = decodeControlBlock(symbols.slice(size(n), size(n + 1)));
      frame.blocks.push(block);
      if (frame.duid === DUID.DATA) {
        // Only the header is read: what follows is what the radios told each other
        if (block) frame.symbols = paddedSymbols(1 + (block[6] & 127));
        return 0;
      }
      if (block && block[0] & 0x80) break; // the last one
      if (n + 1 === MAX_CONTROL_BLOCKS) break;
      if (size(n + 2) > symbols.length) return n + 2;
    }
    frame.symbols = paddedSymbols(frame.blocks.length);
    return 0;
  }

  _words(symbols, starts, length) {
    return starts.map((at) => toNumber(this._bits(symbols.slice(at, at + length))));
  }

  _header(symbols) {
    this._endVoice();
    const words = this._words(symbols, Array.from({ length: 36 }, (_, i) => BODY + 9 * i), 9);
    const bytes = decodeCallMessage("header", words);
    if (bytes) this._cipher(bytes[10], bytes);
  }

  _voiceFrame(duid, symbols, start) {
    this._voice(start, start + 864 * SPS);
    const words = this._words(symbols, LINK_WORDS, 5);
    if (duid === DUID.VOICE_1) return this._linkControl(decodeCallMessage("link", words));
    const bytes = decodeCallMessage("cipher", words);
    if (bytes) this._cipher(bytes[9], bytes);
  }

  /** Only the name of the cipher: nothing that would help to open it is kept. */
  _cipher(algorithm, bytes) {
    if (bytes.every((b) => b === 0)) return;
    this.encryption = algorithm === CLEAR ? null : CIPHERS.get(algorithm) ?? "unknown";
  }

  /** Whether the call is for a group or for one person, and its marks: the numbers are not read. */
  _linkControl(bytes) {
    if (!bytes || bytes[0] & 0x80) return;
    if (bytes[0] === LINK.SITE) this._learn({ system: ((bytes[2] & 15) << 8) | bytes[3], rfss: bytes[4], site: bytes[5] });
    else if (bytes[0] === LINK.NETWORK) this._learn({ wacn: (bytes[2] << 12) | (bytes[3] << 4) | (bytes[4] >> 4), system: ((bytes[4] & 15) << 8) | bytes[5] });
    if (bytes[1] !== STANDARD || this.voiceAt === null) return;
    if (bytes[0] === LINK.GROUP) this.call = "group";
    else if (bytes[0] === LINK.INDIVIDUAL) this.call = "individual";
    else return;
    if (bytes[2] & SERVICE_EMERGENCY) this.emergency = true;
    if (bytes[2] & SERVICE_PRIVACY) this.encryption ??= "unknown";
  }

  /** sure: from a message with a check of its own. The others have to be told twice in a row. */
  _learn(fields, sure = false) {
    if (RESERVED_SYSTEMS.includes(fields.system) || RESERVED_WACNS.includes(fields.wacn)) return;
    const kind = "wacn" in fields ? "network" : "site";
    const text = JSON.stringify(fields);
    const again = this.announced[kind] === text;
    this.announced[kind] = text;
    if (!again && !sure) return;
    const { network } = this;
    const same = network && (network.system === null || network.system === fields.system);
    this.network = { wacn: null, system: null, rfss: null, site: null, ...(same ? network : {}), ...fields };
  }

  _control(blocks, at) {
    this._active("control", at);
    for (const block of blocks) {
      if (!block || block[0] & 0x40 || block[1] !== STANDARD) continue;
      const opcode = block[0] & 63;
      if (opcode === CONTROL.SITE) this._learn({ system: ((block[3] & 15) << 8) | block[4], rfss: block[5], site: block[6] }, true);
      else if (opcode === CONTROL.NETWORK) this._learn({ wacn: (block[3] << 12) | (block[4] << 4) | (block[5] >> 4), system: ((block[5] & 15) << 8) | block[6] }, true);
      else if (opcode === CONTROL.PHASE_2) this.phase2 = true;
      if (opcode === CONTROL.SITE || opcode === CONTROL.NETWORK) this.controlChannel = true;
    }
  }

  _data(header, at) {
    const format = header ? header[0] & 31 : null;
    this._active(TRUNKING_FORMATS.includes(format) ? "control" : "data", at);
    if (!header || format === FORMAT_RESPONSE || TRUNKING_FORMATS.includes(format)) return;
    this._countPacket(SERVICES.get(header[1] & 63) ?? "other");
  }
}

// --- Encoder, only for the simulated signal and the tests ---

const putWords = (body, starts, words) => words.forEach((word, i) => body.splice(starts[i] - BODY, word.length / 2, ...toDibits(word)));

const networkBlocks = ({ wacn, system, rfss, site }) => [
  [CONTROL.SITE, 0, 0, system >> 8, system & 255, rfss, site, 0, 1, 0],
  [CONTROL.NETWORK, 0, 0, wacn >> 12, (wacn >> 4) & 255, ((wacn & 15) << 4) | (system >> 8), system & 255, 0, 1, 0],
];

function linkBytes({ call = "group", encryption = null, emergency = false, network = null, wide = false }) {
  if (network && wide) {
    const { wacn, system } = network;
    return [LINK.NETWORK, 0, wacn >> 12, (wacn >> 4) & 255, ((wacn & 15) << 4) | (system >> 8), system & 255, 0, 1, 0];
  }
  if (network) return [LINK.SITE, 0, network.system >> 8, network.system & 255, network.rfss, network.site, 0, 1, 0];
  const service = (encryption ? SERVICE_PRIVACY : 0) | (emergency ? SERVICE_EMERGENCY : 0);
  return [call === "individual" ? LINK.INDIVIDUAL : LINK.GROUP, 0, service, 0, 0, 1, 0, 0, 2];
}

const algorithmOf = (encryption) => (encryption ? [...CIPHERS].find(([, name]) => name === encryption)?.[0] ?? 0xfe : CLEAR);

/**
 * One frame, in dibits. kind: "header", "voice1", "voice2", "end", "endWithLink", "control"
 * (blocks: up to three lists of 10 bytes, or the `network` to announce) or "data" (header: 10 bytes).
 * "endWithLink" announces the site of the `network` or, when `wide`, the code of the whole network.
 */
export function encodeP25Frame({ kind, nac, status = 1, seed = 1, blocks = null, header = null, ...call }) {
  const fill = (n) => toDibits(filler(2 * n, seed));
  let duid;
  let body = [];
  if (kind === "header") {
    duid = DUID.HEADER;
    const bytes = [...Array(9).fill(0), 0, algorithmOf(call.encryption), 0, 0, 0, 1];
    body = [...encodeHexes(bytes, GOLAY, 1, RS_HEADER).flatMap((w) => toDibits(w.slice(6))), ...Array(5).fill(0)];
  } else if (kind === "voice1" || kind === "voice2") {
    duid = kind === "voice1" ? DUID.VOICE_1 : DUID.VOICE_2;
    body = fill(784);
    const words =
      kind === "voice1"
        ? encodeHexes(linkBytes(call), HAMMING, 1, RS_LINK)
        : encodeHexes([...Array(9).fill(0), algorithmOf(call.encryption), 0, 0], HAMMING, 1, RS_CIPHER);
    putWords(body, LINK_WORDS, words);
  } else if (kind === "endWithLink") {
    duid = DUID.END_WITH_LINK;
    body = encodeHexes(linkBytes(call), GOLAY, 2, RS_LINK).flatMap(toDibits);
  } else if (kind === "control") {
    duid = DUID.CONTROL;
    const list = (blocks ?? networkBlocks(call.network)).map((b) => b.slice());
    list.at(-1)[0] |= 0x80;
    body = list.flatMap(encodeControlBlock);
  } else if (kind === "data") {
    duid = DUID.DATA;
    body = [...encodeControlBlock(header), ...fill(BLOCK_SYMBOLS * (header[6] & 127))];
  } else duid = DUID.END;
  const symbols = [...hexDibits(SYNC), ...toDibits(encodeNid(nac, duid)), ...body];
  while (symbols.length % 35) symbols.push(0);
  return symbols.flatMap((d, i) => (i % 35 === 34 ? [d, status] : [d]));
}

/** The frames of one transmission, with `pairs` of voice frames of 360 ms. */
export function p25Call(pairs, options = {}) {
  const voice = Array.from({ length: pairs }, () => [{ kind: "voice1", ...options }, { kind: "voice2", ...options }]).flat();
  return [{ kind: "header", ...options }, ...voice, { kind: "end" }];
}

const PULSE = transmitPulse(SPS, false);

/** Level of the transmitted frequency at 48 kHz: 1 is 1800 Hz above the center. The end meets the start. */
export const generateP25Signal = (nac, frames) => shapeDibits(frames.flatMap((f, i) => encodeP25Frame({ nac, seed: i + 1, ...f })), PULSE, SPS);
