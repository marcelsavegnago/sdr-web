// FT8 messages: 77 bits of text, a CRC-14 and the LDPC (174, 91) error correcting code.
// Written from "The FT4 and FT8 Communication Protocols" (Franke, Somerville and Taylor,
// QEX, July/August 2020). The table of parity checks and the bit layouts follow ft8_lib,
// Copyright (c) 2018 Kārlis Goba, MIT License: its text is in tests/ft8/README.md.

export const MESSAGE_BITS = 77;
export const DATA_BITS = 91; // message and CRC
export const CODE_BITS = 174;
const CHECKS = CODE_BITS - DATA_BITS;

/** Bits of the codeword in each parity check, counted from 0. */
export const PARITY_CHECKS = (
  "4 31 59 91 92 96 153, 5 32 60 93 115 146, 6 24 61 94 122 151, 7 33 62 95 96 143, " +
  "8 25 63 83 93 96 148, 6 32 64 97 126 138, 5 34 65 78 98 107 154, 9 35 66 99 139 146, " +
  "10 36 67 100 107 126, 11 37 67 87 101 139 158, 12 38 68 102 105 155, 13 39 69 103 149 162, " +
  "8 40 70 82 104 114 145, 14 41 71 88 102 123 156, 15 42 59 106 123 159, 1 33 72 106 107 157, " +
  "16 43 73 108 141 160, 17 37 74 81 109 131 154, 11 44 75 110 121 166, 45 55 64 111 130 161 173, " +
  "8 46 71 112 119 166, 18 36 76 89 113 114 143, 19 38 77 104 116 163, 20 47 70 92 138 165, " +
  "2 48 74 113 128 160, 21 45 78 83 117 121 151, 22 47 58 118 127 164, 16 39 62 112 134 158, " +
  "23 43 79 120 131 145, 19 35 59 73 110 125 161, 20 36 63 94 136 161, 14 31 79 98 132 164, " +
  "3 44 80 124 127 169, 19 46 81 117 135 167, 7 49 58 90 100 105 168, 12 50 61 118 119 144, " +
  "13 51 64 114 118 157, 24 52 76 129 148 149, 25 53 69 90 101 130 156, 20 46 65 80 120 140 170, " +
  "21 54 77 100 140 171, 35 82 133 142 171 174, 14 30 83 113 125 170, 4 29 68 120 134 173, " +
  "1 4 52 57 86 136 152, 26 51 56 91 122 137 168, 52 84 110 115 145 168, 7 50 81 99 132 173, " +
  "23 55 67 95 172 174, 26 41 77 109 141 148, 2 27 41 61 62 115 133, 27 40 56 124 125 126, " +
  "18 49 55 124 141 167, 6 33 85 108 116 156, 28 48 70 85 105 129 158, 9 54 63 131 147 155, " +
  "22 53 68 109 121 174, 3 13 48 78 95 123, 31 69 133 150 155 169, 12 43 66 89 97 135 159, " +
  "5 39 75 102 136 167, 2 54 86 101 135 164, 15 56 87 108 119 171, 10 44 82 91 111 144 149, " +
  "23 34 71 94 127 153, 11 49 88 92 142 157, 29 34 87 97 147 162, 30 50 60 86 137 142 162, " +
  "10 53 66 84 112 128 165, 22 57 85 93 140 159, 28 32 72 103 132 166, 28 29 84 88 117 143 150, " +
  "1 26 45 80 128 147, 17 27 89 103 116 153, 51 57 98 163 165 172, 21 37 73 138 152 169, " +
  "16 47 76 130 137 154, 3 24 30 72 104 139, 9 40 90 106 134 151, 15 58 60 74 111 150 163, " +
  "18 42 79 144 146 152, 25 38 65 99 122 160, 17 42 75 129 170 172"
)
  .split(", ")
  .map((row) => row.split(" ").map((n) => Number(n) - 1));

/** CRC-14 of the message followed by five zeros. */
export function crc14(bits) {
  let crc = 0;
  for (let i = 0; i < 82; i++) {
    const top = (crc >> 13) ^ (i < MESSAGE_BITS ? bits[i] : 0);
    crc = (crc << 1) & 0x3fff;
    if (top) crc ^= 0x2757;
  }
  return crc;
}

export function crcMatches(bits) {
  const crc = crc14(bits);
  for (let i = 0; i < 14; i++) if (bits[MESSAGE_BITS + i] !== ((crc >> (13 - i)) & 1)) return false;
  return true;
}

let generator = null;

/** For each data bit, the parity bits it changes: solved once from the parity checks. */
export function parityOfDataBits() {
  if (generator) return generator;
  const rows = PARITY_CHECKS.map((bits) => {
    const row = new Uint8Array(CODE_BITS);
    for (const b of bits) row[b] = 1;
    return row;
  });
  for (let col = 0; col < CHECKS; col++) {
    const pivot = rows.findIndex((row, r) => r >= col && row[DATA_BITS + col]);
    [rows[col], rows[pivot]] = [rows[pivot], rows[col]];
    for (let r = 0; r < CHECKS; r++) {
      if (r === col || !rows[r][DATA_BITS + col]) continue;
      for (let k = 0; k < CODE_BITS; k++) rows[r][k] ^= rows[col][k];
    }
  }
  generator = Array.from({ length: DATA_BITS }, (_, bit) => Uint8Array.from(rows, (row) => row[bit]));
  return generator;
}

/** The 174 bits to be sent for a 77-bit message. */
export function encodeCodeword(message) {
  const code = new Uint8Array(CODE_BITS);
  code.set(message);
  const crc = crc14(message);
  for (let i = 0; i < 14; i++) code[MESSAGE_BITS + i] = (crc >> (13 - i)) & 1;
  const parity = parityOfDataBits();
  for (let bit = 0; bit < DATA_BITS; bit++) {
    if (code[bit]) for (let p = 0; p < CHECKS; p++) code[DATA_BITS + p] ^= parity[bit][p];
  }
  return code;
}

// --- Contents ---

const DIGITS = "0123456789";
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const CALL_CHARS = [` ${DIGITS}${LETTERS}`, DIGITS + LETTERS, DIGITS, ` ${LETTERS}`, ` ${LETTERS}`, ` ${LETTERS}`];
const LONG_CALL_CHARS = ` ${DIGITS}${LETTERS}/`;
const TEXT_CHARS = ` ${DIGITS}${LETTERS}+-./?`;

const SPECIAL_CALLS = 2_063_592; // DE, QRZ, CQ and CQ with a word
const HASHED_CALLS = 4_194_304;
const GRIDS = 18 * 18 * 100;
const GRID_PATTERN = /^[A-R]{2}[0-9]{2}$/;

const readBits = (bits, at, count) => {
  let value = 0;
  for (let i = 0; i < count; i++) value = value * 2 + bits[at + i];
  return value;
};

const readBigBits = (bits, at, count) => BigInt(`0b${bits.subarray(at, at + count).join("")}`);

function unpackText(value, chars, length) {
  let text = "";
  const base = BigInt(chars.length);
  for (let i = 0; i < length; i++) {
    text = chars[Number(value % base)] + text;
    value /= base;
  }
  return text.trim();
}

function packText(text, chars, length) {
  let value = 0n;
  for (const c of text.padEnd(length)) {
    const at = chars.indexOf(c);
    if (at < 0) return null;
    value = value * BigInt(chars.length) + BigInt(at);
  }
  return value;
}

/** 22-bit number that stands for a callsign that does not fit in the message. */
export function hashCall(call) {
  const value = packText(call, LONG_CALL_CHARS, 11);
  return value === null ? null : Number(((value * 47055833459n) & 0xffffffffffffffffn) >> 42n);
}

/** Callsigns heard, to give a name to the numbers that stand for them. */
export class CallBook {
  constructor(max = 5000) {
    this.max = max;
    this.clear();
  }

  clear() {
    this._byHash = new Map(); // "bits:hash" -> call
  }

  add(call) {
    const hash = hashCall(call);
    if (hash === null) return;
    for (const bits of [22, 12, 10]) {
      const key = `${bits}:${hash >> (22 - bits)}`;
      this._byHash.delete(key);
      this._byHash.set(key, call);
    }
    while (this._byHash.size > this.max * 3) this._byHash.delete(this._byHash.keys().next().value);
  }

  find(hash, bits) {
    const call = this._byHash.get(`${bits}:${hash}`);
    return call ? `<${call}>` : "<...>";
  }
}

const bareCall = (shown) => (shown.startsWith("<") ? (shown === "<...>" ? null : shown.slice(1, -1)) : shown);

/** Prefix, digit and suffix of an ordinary callsign: random bits seldom look like one. */
export const isPlausibleCall = (call) => /^([A-Z]{1,2}|[A-Z][0-9]|[0-9][A-Z]|3DA)[0-9][A-Z]{1,3}(\/[RP])?$/.test(call);

function unpackCall(bits, at, suffix, book) {
  let n = readBits(bits, at, 28);
  if (n < 3) return ["DE", "QRZ", "CQ"][n];
  if (n <= 1002) return `CQ ${String(n - 3).padStart(3, "0")}`;
  if (n < SPECIAL_CALLS) {
    if (n > 532_443) return null;
    const word = unpackText(BigInt(n - 1003), CALL_CHARS[3], 4);
    return /^[A-Z]+$/.test(word) ? `CQ ${word}` : null;
  }
  n -= SPECIAL_CALLS;
  if (n < HASHED_CALLS) return book.find(n, 22);
  n -= HASHED_CALLS;
  let call = "";
  for (let i = 5; i >= 0; i--) {
    const chars = CALL_CHARS[i];
    call = chars[n % chars.length] + call;
    n = Math.floor(n / chars.length);
  }
  if (n > 0) return null;
  // Prefixes that do not fit, sent as others that no country uses
  if (/^3D0[A-Z]/.test(call)) call = `3DA0${call.slice(3)}`;
  else if (/^Q[A-Z]/.test(call)) call = `3X${call.slice(1)}`;
  call = call.trim();
  if (call.length < 3 || call.includes(" ")) return null;
  return suffix && bits[at + 28] ? call + suffix : call;
}

const formatReport = (db) => `${db < 0 ? "-" : "+"}${String(Math.abs(db)).padStart(2, "0")}`;

function unpackGridOrReport(bits, at) {
  const roger = bits[at];
  const n = readBits(bits, at + 1, 15);
  if (n < GRIDS) {
    const grid = LETTERS[Math.floor(n / 1800)] + LETTERS[Math.floor(n / 100) % 18] + String(n % 100).padStart(2, "0");
    return { text: roger ? `R ${grid}` : grid, grid };
  }
  const code = n - GRIDS;
  if (code < 5) return code === 0 ? null : { text: ["", "", "RRR", "RR73", "73"][code] };
  const db = code > 85 ? code - 136 : code - 35;
  return db < -50 || db > 49 ? null : { text: (roger ? "R" : "") + formatReport(db), reportDb: db };
}

const describe = (to, from, rest, more = {}) => ({
  text: [to, from, rest].filter(Boolean).join(" "),
  cq: to.startsWith("CQ"),
  from: from ? bareCall(from) : null,
  calls: [to, from].map((call) => bareCall(call.replace("TU; ", ""))).filter((call) => call && !/^(CQ|DE$|QRZ$)/.test(call)),
  ...more,
});

/**
 * Text of a 77-bit message, the station that sent it when it says so, and the callsigns in it.
 * null: no program would send these bits.
 */
export function unpackMessage(bits, book = new CallBook()) {
  const type = readBits(bits, 74, 3);
  if (type === 1 || type === 2) {
    const suffix = type === 1 ? "/R" : "/P";
    const to = unpackCall(bits, 0, suffix, book);
    const from = unpackCall(bits, 29, suffix, book);
    const rest = unpackGridOrReport(bits, 58);
    if (!to || !from || !rest || /^(CQ|DE$|QRZ$)/.test(from)) return null;
    if (to.startsWith("CQ") && (bits[58] || rest.reportDb !== undefined)) return null;
    return describe(to, from, rest.text, { grid: rest.grid });
  }
  if (type === 4) {
    const call = unpackText(readBigBits(bits, 12, 58), LONG_CALL_CHARS, 11);
    if (!/^[A-Z0-9/]{3,11}$/.test(call)) return null;
    if (bits[73]) return describe("CQ", call, "");
    const other = book.find(readBits(bits, 0, 12), 12);
    const [to, from] = bits[70] ? [call, other] : [other, call];
    return describe(to, from, ["", "RRR", "RR73", "73"][readBits(bits, 71, 2)]);
  }
  if (type === 3) {
    const to = unpackCall(bits, 1, "", book);
    const from = unpackCall(bits, 29, "", book);
    if (!to || !from) return null;
    const exchange = readBits(bits, 61, 13);
    const serial = exchange > 0 && exchange < 8000 ? ` ${String(exchange).padStart(4, "0")}` : "";
    return describe((bits[0] ? "TU; " : "") + to, from, `${bits[57] ? "R " : ""}5${readBits(bits, 58, 3) + 2}9${serial}`);
  }
  if (type === 5) {
    const square = readBits(bits, 49, 25);
    const field = Math.floor(square / 576);
    if (field >= GRIDS) return null;
    const grid = LETTERS[Math.floor(field / 1800)] + LETTERS[Math.floor(field / 100) % 18] + String(field % 100).padStart(2, "0");
    const locator = grid + LETTERS[Math.floor((square % 576) / 24)] + LETTERS[square % 24];
    const exchange = `${bits[34] ? "R " : ""}5${readBits(bits, 35, 3) + 2}${String(readBits(bits, 38, 11)).padStart(4, "0")} ${locator}`;
    return describe(book.find(readBits(bits, 0, 12), 12), book.find(readBits(bits, 12, 22), 22), exchange, { grid });
  }
  if (type !== 0) return null;
  const subtype = readBits(bits, 71, 3);
  if (subtype === 0) {
    const value = readBigBits(bits, 0, 71);
    if (value >= 42n ** 13n) return null;
    const text = unpackText(value, TEXT_CHARS, 13);
    return text ? { text, cq: false, from: null, calls: [], free: true } : null;
  }
  if (subtype === 1) {
    const first = unpackCall(bits, 0, "", book);
    const second = unpackCall(bits, 28, "", book);
    if (!first || !second) return null;
    const from = book.find(readBits(bits, 56, 10), 10);
    const text = `${first} RR73; ${second} ${from} ${formatReport(2 * readBits(bits, 66, 5) - 30)}`;
    return { text, cq: false, from: bareCall(from), calls: [first, second, bareCall(from)].filter(Boolean) };
  }
  if (subtype === 3 || subtype === 4) {
    const to = unpackCall(bits, 0, "", book);
    const from = unpackCall(bits, 28, "", book);
    if (!to || !from) return null;
    const transmitters = readBits(bits, 57, 4) + (subtype === 3 ? 1 : 17);
    return describe(to, from, `${bits[56] ? "R " : ""}${transmitters}${LETTERS[readBits(bits, 61, 3)]}`);
  }
  if (subtype === 5) return { text: readBigBits(bits, 0, 71).toString(16).toUpperCase(), cq: false, from: null, calls: [], free: true };
  return null;
}

/** Center of a grid square, such as GG66, in degrees. */
export function gridToPosition(grid) {
  if (!GRID_PATTERN.test(grid)) return null;
  const [lon, lat] = [LETTERS.indexOf(grid[0]), LETTERS.indexOf(grid[1])];
  return { lat: lat * 10 + Number(grid[3]) - 90 + 0.5, lon: lon * 20 + Number(grid[2]) * 2 - 180 + 1 };
}

// --- Encoder, only for the simulated signal and the tests ---

function packCall(call) {
  if (call === "CQ") return 2;
  const word = /^CQ ([A-Z]{1,4}|[0-9]{3})$/.exec(call)?.[1];
  if (word) return DIGITS.includes(word[0]) ? 3 + Number(word) : 1003 + Number(packText(word.padStart(4), CALL_CHARS[3], 4));
  const base = call.replace(/\/[RP]$/, "");
  const aligned = (DIGITS.includes(base[2]) ? base : ` ${base}`).padEnd(6);
  const at = Array.from(aligned, (c, i) => CALL_CHARS[i]?.indexOf(c) ?? -1);
  if (aligned.length !== 6 || at.includes(-1)) return SPECIAL_CALLS + hashCall(call);
  return SPECIAL_CALLS + HASHED_CALLS + at.reduce((n, digit, i) => n * CALL_CHARS[i].length + digit, 0);
}

const toBits = (value, count) => Array.from(BigInt(value).toString(2).padStart(count, "0"), Number);

/** "CQ PY2ABC GG66", "PY2ABC K1JT -12", "CQ PJ4/K1ABC" or up to 13 characters of free text. */
export function packMessage(text) {
  const [, to, from, rest = ""] = /^(CQ (?:[A-Z]{1,4}|[0-9]{3})(?= [A-Z0-9/]+ )|\S+) ([A-Z0-9/]{3,11})(?: (\S+))?$/.exec(text) || [];
  const standard = from && packCall(from) >= SPECIAL_CALLS + HASHED_CALLS;
  const code = { "": 1, RRR: 2, RR73: 3, 73: 4 }[rest];
  const [, roger, db] = /^(R?)([+-][0-9]{2})$/.exec(rest) || [];
  const isGrid = GRID_PATTERN.test(rest) && rest !== "RR73";
  if (standard && (code || db || isGrid)) {
    const field = isGrid
      ? (LETTERS.indexOf(rest[0]) * 18 + LETTERS.indexOf(rest[1])) * 100 + Number(rest.slice(2))
      : GRIDS + (code ?? Number(db) + 35);
    const portable = [to, from].map((call) => (/\/[RP]$/.test(call) ? 1 : 0));
    const type = /\/P( |$)/.test(`${to} ${from}`) ? 2 : 1;
    return Uint8Array.from([
      ...toBits(packCall(to), 28), portable[0], ...toBits(packCall(from), 28), portable[1],
      roger ? 1 : 0, ...toBits(field, 15), ...toBits(type, 3),
    ]);
  }
  if (from && code && from.includes("/")) {
    const cq = to === "CQ";
    return Uint8Array.from([
      ...toBits(cq ? 0 : hashCall(to) >> 10, 12), ...toBits(packText(from.padStart(11), LONG_CALL_CHARS, 11), 58),
      0, ...toBits(cq ? 0 : code - 1, 2), cq ? 1 : 0, ...toBits(4, 3),
    ]);
  }
  const free = text.length <= 13 ? packText(text.padStart(13), TEXT_CHARS, 13) : null;
  if (free === null) throw new Error(`FT8: "${text}"`);
  return Uint8Array.from([...toBits(free, 71), 0, 0, 0, 0, 0, 0]);
}
