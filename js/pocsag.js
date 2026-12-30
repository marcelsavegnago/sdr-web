// POCSAG pager decoder (ITU-R M.584, code no. 1) at 512, 1200 and 2400 baud,
// plus the encoder that makes the Demo and test signals. 100% RX-only.
import { PatternFinder, SampleHistory, sampleAt } from "./fsk.js";

export const POCSAG_BAUDS = Object.freeze([512, 1200, 2400]);

const SYNC_WORD = 0x7cd215d8;
const IDLE_WORD = 0x7a89c197;
const BATCH_WORDS = 16; // 8 frames of 2 codewords; the 3 low bits of an address tell its frame
const PREAMBLE_BITS = 576;
const SYNC_SCORE = 0.75;
const NEXT_SYNC_SCORE = 0.45; // where one is expected, a poor one will do
const NUMERIC = "0123456789*U -][";
const LOST = "\u25a1"; // shown for what noise destroyed

const wordBits = (word) => Array.from({ length: 32 }, (_, i) => (word >>> (31 - i)) & 1);

// --- BCH(31,21) with an even parity bit: corrects two wrong bits per codeword ---

/** Remainder of the 31 code bits (the codeword without its parity bit). */
function syndrome(code31) {
  let r = code31;
  for (let bit = 30; bit >= 10; bit--) if ((r >>> bit) & 1) r ^= 0x769 << (bit - 10);
  return r;
}

const ERROR_PATTERNS = new Map();
for (let a = 0; a < 31; a++) {
  ERROR_PATTERNS.set(syndrome(1 << a), 1 << a);
  for (let b = 0; b < a; b++) ERROR_PATTERNS.set(syndrome((1 << a) | (1 << b)), (1 << a) | (1 << b));
}

function countOnes(word) {
  let n = 0;
  for (let w = word >>> 0; w; w = (w & (w - 1)) >>> 0) n++;
  return n;
}

/** Codeword for 21 data bits. */
export function encodeCodeword(data21) {
  const code = (data21 << 10) | syndrome(data21 << 10);
  return ((code << 1) | (countOnes(code) & 1)) >>> 0;
}

/**
 * Returns { data (21 bits), errors } or null when there are more than two errors.
 * Equal bits only, which is what a carrier without data gives, pass the check: they are refused.
 */
export function decodeCodeword(word) {
  let code = word >>> 1;
  const s = syndrome(code);
  let errors = 0;
  if (s !== 0) {
    const pattern = ERROR_PATTERNS.get(s);
    if (pattern === undefined) return null;
    code ^= pattern;
    errors = countOnes(pattern);
  }
  if ((countOnes(code) & 1) !== (word & 1)) errors++;
  if (errors > 2 || code === 0 || code === 0x7fffffff) return null;
  return { data: code >>> 10, errors };
}

// --- Message contents: 20 bits per codeword, null for the ones that were lost ---

/** Characters of `size` bits, each sent starting with its lowest bit. null = lost. */
function readCharacters(words, size) {
  const codes = [];
  const total = words.length * 20;
  for (let pos = 0; pos + size <= total; pos += size) {
    let code = 0;
    for (let b = 0; b < size && code !== null; b++) {
      const word = words[Math.floor((pos + b) / 20)];
      code = word === null ? null : code | (((word >>> (19 - ((pos + b) % 20))) & 1) << b);
    }
    codes.push(code);
  }
  return codes;
}

/** Numbers and text look the same on the air, and networks do not always follow the function bits. */
export function decodeContent(words, func) {
  if (words.length === 0) return { type: "tone", text: "" };
  const digits = readCharacters(words, 4);
  const letters = readCharacters(words, 7);
  while (letters.length && letters.at(-1) !== null && letters.at(-1) < 32) letters.pop(); // filling

  const share = (codes, ok) => {
    const known = codes.filter((c) => c !== null);
    return known.length ? known.filter(ok).length / known.length : 0;
  };
  const textual = share(letters, (c) => (c >= 32 && c < 127) || c === 10 || c === 13);
  const numeric = share(digits, (c) => c < 10 || c === 12 || c === 13);
  let type = func === 0 ? "numeric" : "alpha";
  if (type === "numeric" && numeric < 0.8 && textual > 0.95) type = "alpha";
  else if (type === "alpha" && textual < 0.8 && numeric > 0.95) type = "numeric";

  const text =
    type === "numeric"
      ? digits.map((c) => (c === null ? LOST : NUMERIC[c])).join("").trimEnd()
      : letters.map((c) => (c === null ? LOST : c < 32 || c === 127 ? " " : String.fromCharCode(c))).join("").trim();
  return { type, text };
}

// --- Receiver ---

/** Follows the transmissions of one speed. */
class BaudReader {
  constructor(baud, sampleRate) {
    this.baud = baud;
    this.samplesPerBit = sampleRate / baud;
    this.finder = new PatternFinder(wordBits(SYNC_WORD).map((b) => (b ? 1 : -1)));
    const batchBits = (BATCH_WORDS + 2) * 32;
    this.history = new SampleHistory(Math.ceil((batchBits + 40) * this.samplesPerBit));
    this.window = new Float32Array(Math.max(1, Math.round(this.samplesPerBit)));
    this.step = Math.max(1, Math.floor(this.samplesPerBit / 8));
    this.reset();
  }

  reset() {
    this.history.reset();
    this.window.fill(0);
    this.windowPos = 0;
    this.sum = 0;
    this.searchAt = 0; // next position to be tried as the end of a sync codeword
    this.sync = null; // { at, mean, sign } of the batch being received
    this.message = null;
  }

  process(samples, emit) {
    // The mean over one bit is the best filter for square bits
    const { window } = this;
    const smooth = new Float32Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      this.sum += samples[i] - window[this.windowPos];
      window[this.windowPos] = samples[i];
      this.windowPos = (this.windowPos + 1) % window.length;
      smooth[i] = this.sum / window.length;
    }
    this.history.push(smooth);
    while (this.sync ? this._batch(emit) : this._search());
  }

  /** Looks for a sync codeword anywhere. Returns true when one was found. */
  _search() {
    const { history, finder, samplesPerBit: spb } = this;
    const margin = Math.ceil(spb / 2) + 2; // room to refine
    const first = history.start + Math.ceil(finder.span(spb)) + margin;
    let at = Math.max(this.searchAt, first);
    for (; at + margin < history.end; at += this.step) {
      if (Math.abs(finder.match(history.data, at - history.start, spb).score) < SYNC_SCORE) continue;
      this.sync = this._syncNear(at, SYNC_SCORE);
      if (this.sync) return true;
    }
    this.searchAt = at;
    return false;
  }

  _syncNear(at, minScore, sign = 0) {
    const { history, samplesPerBit: spb } = this;
    const best = this.finder.refine(history.data, at - history.start, spb, spb / 2, spb / 16);
    if (Math.abs(best.score) < minScore || best.score * sign < 0) return null;
    return { at: best.at + history.start, mean: best.mean, sign: Math.sign(best.score) };
  }

  /** Reads the batch after a sync codeword. Returns true when it was complete. */
  _batch(emit) {
    const { history, samplesPerBit: spb, sync } = this;
    const next = sync.at + (BATCH_WORDS + 1) * 32 * spb; // end of the next sync codeword
    if (next + spb >= history.end) return false;

    const words = [];
    let good = 0;
    for (let w = 0; w < BATCH_WORDS; w++) {
      let word = 0;
      for (let b = 0; b < 32; b++) {
        const x = sampleAt(history.data, sync.at + (w * 32 + b + 1) * spb - history.start);
        word = (word << 1) | ((x - sync.mean) * sync.sign > 0 ? 1 : 0);
      }
      const decoded = decodeCodeword(word >>> 0);
      if (decoded && decoded.errors <= 1) good++;
      words.push(decoded);
    }
    if (good < BATCH_WORDS / 2) {
      // Not a transmission, or too weak: a real one may have started meanwhile
      this._finish(emit);
      this.searchAt = Math.ceil(sync.at + spb);
      this.sync = null;
      return true;
    }
    words.forEach((word, i) => this._word(word, i >> 1, emit));

    this.sync = this._syncNear(next, NEXT_SYNC_SCORE, sync.sign);
    if (!this.sync) {
      this._finish(emit);
      this.searchAt = Math.floor(next - 31 * spb);
    }
    return true;
  }

  _word(word, frame, emit) {
    if (!word) {
      this.message?.words.push(null);
      return;
    }
    if (word.data >>> 20) {
      if (!this.message) return; // the start of this message was lost
      this.message.words.push(word.data & 0xfffff);
      this.message.corrected += word.errors;
      return;
    }
    this._finish(emit);
    if (word.data === IDLE_WORD >>> 11) return;
    this.message = {
      address: (((word.data >>> 2) & 0x3ffff) << 3) | frame,
      func: word.data & 3,
      words: [],
      corrected: word.errors,
    };
  }

  _finish(emit) {
    const { message } = this;
    if (!message) return;
    this.message = null;
    const { words, address, func, corrected } = message;
    while (words.length && words.at(-1) === null) words.pop(); // probably what follows the message
    const lost = words.filter((w) => w === null).length;
    emit({ address, func, baud: this.baud, ...decodeContent(words, func), corrected, lost });
  }
}

export class PocsagDecoder {
  constructor() {
    this._configure(48_000);
  }

  _configure(sampleRate) {
    this.sampleRate = sampleRate;
    this.readers = POCSAG_BAUDS.map((baud) => new BaudReader(baud, sampleRate));
  }

  reset() {
    for (const reader of this.readers) reader.reset();
  }

  /**
   * Discriminator output (not de-emphasized nor high-pass filtered: a long run of equal
   * bits is a constant level). Either polarity is accepted. Returns the finished messages.
   */
  process(samples, sampleRate = 48_000, now = Date.now()) {
    if (sampleRate !== this.sampleRate) this._configure(sampleRate);
    const messages = [];
    for (const reader of this.readers) reader.process(samples, (m) => messages.push({ ...m, timestamp: now }));
    return messages;
  }
}

// --- Encoder, only for the simulated signal and the tests ---

function contentWords(text, type) {
  const bits = [];
  for (const ch of String(text)) {
    const [code, size] = type === "numeric" ? [NUMERIC.indexOf(ch), 4] : [ch.charCodeAt(0) & 0x7f, 7];
    if (code < 0) throw new Error(`"${ch}" cannot be sent as a number`);
    for (let b = 0; b < size; b++) bits.push((code >> b) & 1);
  }
  while (bits.length % 20) bits.push(...(type === "numeric" ? [0, 0, 1, 1] : [0])); // spaces or nulls
  const words = [];
  for (let i = 0; i < bits.length; i += 20) words.push(bits.slice(i, i + 20).reduce((w, b) => (w << 1) | b, 0));
  return words;
}

/** messages: [{ address, func, type: "alpha" | "numeric" | "tone", text }]. Returns the bits to be sent. */
export function encodePocsag(messages, preambleBits = PREAMBLE_BITS) {
  const words = [];
  for (const { address, type = "alpha", func = type === "numeric" ? 0 : 3, text = "" } of messages) {
    const frame = address & 7;
    while (((words.length % BATCH_WORDS) >> 1) !== frame) words.push(IDLE_WORD);
    words.push(encodeCodeword(((address >>> 3) << 2) | func));
    if (type !== "tone") for (const w of contentWords(text, type)) words.push(encodeCodeword((1 << 20) | w));
  }
  do words.push(IDLE_WORD);
  while (words.length % BATCH_WORDS);

  const bits = Array.from({ length: preambleBits }, (_, i) => (i + 1) & 1);
  words.forEach((word, i) => {
    if (i % BATCH_WORDS === 0) bits.push(...wordBits(SYNC_WORD));
    bits.push(...wordBits(word));
  });
  return Uint8Array.from(bits);
}

/** Level of the transmitted frequency, -1 to 1. On the air, a one is the lower frequency. */
export function generatePocsagSignal(bits, baud, sampleRate = 48_000) {
  const spb = sampleRate / baud;
  const out = new Float32Array(Math.ceil(bits.length * spb));
  for (let i = 0; i < out.length; i++) out[i] = bits[Math.min(bits.length - 1, Math.floor(i / spb))] ? -1 : 1;
  return out;
}
