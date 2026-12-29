// Live Digital & CW Decoders in pure ES Modules (Browser Worker + Node.js)
// - CwDecoder: Goertzel 700 Hz envelope + adaptive WPM + full ITU Morse table
// - AprsDecoder: Bell 202 AFSK 1200 baud + PLL + NRZI + HDLC + CRC-16 CCITT + AX.25
// - RdsDecoder: FM RDS 57 kHz BPSK 1187.5 bps (IEC 62106) + CRC-10 syndrome + PI/PS/RT

import { parseAprsPosition } from "./aprs-position.js";

export { parseAprsPosition };

const TWO_PI = Math.PI * 2;

// ============================================================================
// 1. CW (Morse) Decoder
// ============================================================================

export const ITU_MORSE_TO_CHAR = Object.freeze({
  ".-": "A",
  "-...": "B",
  "-.-.": "C",
  "-..": "D",
  ".": "E",
  "..-.": "F",
  "--.": "G",
  "....": "H",
  "..": "I",
  ".---": "J",
  "-.-": "K",
  ".-..": "L",
  "--": "M",
  "-.": "N",
  "---": "O",
  ".--.": "P",
  "--.-": "Q",
  ".-.": "R",
  "...": "S",
  "-": "T",
  "..-": "U",
  "...-": "V",
  ".--": "W",
  "-..-": "X",
  "-.--": "Y",
  "--..": "Z",
  "-----": "0",
  ".----": "1",
  "..---": "2",
  "...--": "3",
  "....-": "4",
  ".....": "5",
  "-....": "6",
  "--...": "7",
  "---..": "8",
  "----.": "9",
  ".-.-.-": ".",
  "--..--": ",",
  "..--..": "?",
  ".----.": "'",
  "-.-.--": "!",
  "-..-.": "/",
  "-.--.": "(",
  "-.--.-": ")",
  ".-...": "&",
  "---...": ":",
  "-.-.-.": ";",
  "-...-": "=",
  ".-.-.": "+",
  "-....-": "-",
  "..--.-": "_",
  ".-..-.": '"',
  "...-..-": "$",
  ".--.-.": "@",
  // Common prosigns
  "...-.-": " <SK> ",
  "-.-..": " <KN> ",
});

export class CwDecoder {
  constructor(options = {}) {
    this.toneHz = options.toneHz || 700;
    this.blockMs = options.blockMs || 6;
    this.maxTextLength = options.maxTextLength || 4000;
    this.reset();
  }

  reset() {
    this._sampleRate = 48_000;
    this._blockSamples = Math.max(32, Math.round((this._sampleRate * this.blockMs) / 1000));
    this._coeff = 2 * Math.cos((TWO_PI * this.toneHz) / this._sampleRate);
    this._s1 = 0;
    this._s2 = 0;
    this._count = 0;

    this._noiseFloor = 0.005;
    this._signalPeak = 0.05;
    this._keyDown = false;
    this._stateDurMs = 0;
    this._ditMs = 70; // ~17 WPM initial
    this._symbols = "";
    this._emittedSpace = true;
    this.text = "";
    this.wpm = Math.round(1200 / this._ditMs);
  }

  _configureRate(sampleRate) {
    if (sampleRate === this._sampleRate) return;
    this._sampleRate = sampleRate;
    this._blockSamples = Math.max(32, Math.round((sampleRate * this.blockMs) / 1000));
    this._coeff = 2 * Math.cos((TWO_PI * this.toneHz) / sampleRate);
    this._s1 = 0;
    this._s2 = 0;
    this._count = 0;
  }

  processAudio(audio, sampleRate = 48_000) {
    if (!audio || audio.length === 0) return { appended: "", wpm: this.wpm };
    this._configureRate(sampleRate);

    const N = this._blockSamples;
    const coeff = this._coeff;
    const stepMs = (N / sampleRate) * 1000;
    let s1 = this._s1;
    let s2 = this._s2;
    let count = this._count;
    let appended = "";

    for (let i = 0; i < audio.length; i++) {
      const s0 = audio[i] + coeff * s1 - s2;
      s2 = s1;
      s1 = s0;
      count++;

      if (count >= N) {
        const power = Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2);
        const mag = Math.sqrt(power) / (N * 0.5);
        s1 = 0;
        s2 = 0;
        count = 0;

        appended += this._processEnvelope(mag, stepMs);
      }
    }

    this._s1 = s1;
    this._s2 = s2;
    this._count = count;

    if (appended) {
      this.text += appended;
      if (this.text.length > this.maxTextLength) {
        this.text = this.text.slice(this.text.length - this.maxTextLength);
      }
    }
    return { appended, wpm: this.wpm };
  }

  _processEnvelope(mag, stepMs) {
    // Adaptive noise floor & signal peak
    if (mag < this._noiseFloor) {
      this._noiseFloor = 0.85 * this._noiseFloor + 0.15 * mag;
    } else {
      this._noiseFloor = 0.996 * this._noiseFloor + 0.004 * mag;
    }

    if (mag > this._signalPeak) {
      this._signalPeak = 0.65 * this._signalPeak + 0.35 * mag;
    } else {
      this._signalPeak = 0.996 * this._signalPeak + 0.004 * mag;
    }

    const contrast = this._signalPeak - this._noiseFloor;
    const validSignal = this._signalPeak > Math.max(0.015, this._noiseFloor * 2.2) && contrast > 0.01;
    const thrHigh = this._noiseFloor + 0.45 * contrast;
    const thrLow = this._noiseFloor + 0.28 * contrast;

    let nextDown = this._keyDown;
    if (!validSignal) {
      nextDown = false;
    } else if (!this._keyDown && mag >= thrHigh) {
      nextDown = true;
    } else if (this._keyDown && mag <= thrLow) {
      nextDown = false;
    }

    let out = "";

    if (nextDown === this._keyDown) {
      this._stateDurMs += stepMs;
      if (!this._keyDown) {
        if (this._symbols.length > 0 && this._stateDurMs >= this._ditMs * 2.25) {
          out += this._flushChar();
        }
        if (!this._emittedSpace && this._stateDurMs >= this._ditMs * 5.6) {
          out += " ";
          this._emittedSpace = true;
        }
      }
    } else {
      if (this._keyDown) {
        // Key released: classify dit or dah
        const dur = this._stateDurMs;
        if (dur >= 18) {
          if (dur < this._ditMs * 2.0) {
            this._symbols += ".";
            this._ditMs = Math.max(34, Math.min(150, 0.8 * this._ditMs + 0.2 * dur));
          } else {
            this._symbols += "-";
            this._ditMs = Math.max(34, Math.min(150, 0.85 * this._ditMs + 0.15 * (dur / 3)));
          }
          this.wpm = Math.max(8, Math.min(35, Math.round(1200 / this._ditMs)));
          this._emittedSpace = false;
          if (this._symbols.length > 8) {
            out += this._flushChar();
          }
        }
      }
      this._keyDown = nextDown;
      this._stateDurMs = stepMs;
    }

    return out;
  }

  _flushChar() {
    if (!this._symbols) return "";
    const ch = ITU_MORSE_TO_CHAR[this._symbols] || "";
    this._symbols = "";
    return ch;
  }
}

// ============================================================================
// 2. APRS (Bell 202 AFSK 1200 baud / NRZI / HDLC / CRC-16 CCITT / AX.25)
// ============================================================================

export function crc16Ccitt(bytes, length = bytes.length) {
  let crc = 0xffff;
  for (let i = 0; i < length; i++) {
    crc ^= bytes[i] & 0xff;
    for (let b = 0; b < 8; b++) {
      if (crc & 1) crc = (crc >>> 1) ^ 0x8408;
      else crc >>>= 1;
    }
  }
  return (~crc) & 0xffff;
}

function encodeAx25Address(callsignWithSsid, isLast = false, repeated = false) {
  const [callRaw, ssidRaw] = callsignWithSsid.toUpperCase().split("-");
  const call = (callRaw || "").padEnd(6, " ").slice(0, 6);
  const ssid = Math.max(0, Math.min(15, parseInt(ssidRaw || "0", 10) || 0));
  const out = new Uint8Array(7);
  for (let i = 0; i < 6; i++) {
    out[i] = (call.charCodeAt(i) & 0x7f) << 1;
  }
  out[6] = ((repeated ? 0x80 : 0x00) | 0x60 | ((ssid & 0x0f) << 1) | (isLast ? 0x01 : 0x00)) & 0xff;
  return out;
}

function decodeAx25Address(bytes, offset) {
  let call = "";
  for (let i = 0; i < 6; i++) {
    const c = (bytes[offset + i] >>> 1) & 0x7f;
    if (c !== 0x20) call += String.fromCharCode(c);
  }
  const ssidByte = bytes[offset + 6];
  const ssid = (ssidByte >>> 1) & 0x0f;
  const repeated = Boolean(ssidByte & 0x80);
  const isLast = Boolean(ssidByte & 0x01);
  return {
    callsign: ssid > 0 ? `${call}-${ssid}` : call,
    repeated,
    isLast,
  };
}

export function encodeAx25AprsFrame({ src, dst = "APRS", path = ["WIDE1-1"], info }) {
  const addrList = [
    { call: dst, repeated: false },
    { call: src, repeated: false },
    ...path.map((p) => {
      const rep = p.endsWith("*");
      return { call: rep ? p.slice(0, -1) : p, repeated: rep };
    }),
  ];
  const infoBytes = new TextEncoder().encode(info || "");
  const payload = new Uint8Array(addrList.length * 7 + 2 + infoBytes.length);
  let pos = 0;
  for (let i = 0; i < addrList.length; i++) {
    const enc = encodeAx25Address(addrList[i].call, i === addrList.length - 1, addrList[i].repeated);
    payload.set(enc, pos);
    pos += 7;
  }
  payload[pos++] = 0x03; // UI frame control
  payload[pos++] = 0xf0; // No layer 3 protocol (PID)
  payload.set(infoBytes, pos);

  const fcs = crc16Ccitt(payload, payload.length);
  const frame = new Uint8Array(payload.length + 2);
  frame.set(payload, 0);
  frame[payload.length] = fcs & 0xff;
  frame[payload.length + 1] = (fcs >>> 8) & 0xff;
  return frame;
}


export function parseAx25Frame(bytes) {
  if (!bytes || bytes.length < 18) return null;
  const dataLen = bytes.length - 2;
  const expectedFcs = crc16Ccitt(bytes, dataLen);
  const receivedFcs = (bytes[dataLen] & 0xff) | ((bytes[dataLen + 1] & 0xff) << 8);
  if (expectedFcs !== receivedFcs) return null;

  const dst = decodeAx25Address(bytes, 0);
  const src = decodeAx25Address(bytes, 7);
  const path = [];
  let offset = 14;
  let last = src.isLast;
  while (!last && offset + 7 <= dataLen) {
    const digi = decodeAx25Address(bytes, offset);
    path.push(digi.repeated ? `${digi.callsign}*` : digi.callsign);
    last = digi.isLast;
    offset += 7;
  }
  if (!last || offset + 2 > dataLen) return null;

  const control = bytes[offset++];
  const pid = bytes[offset++];
  const infoSlice = bytes.subarray(offset, dataLen);
  let info = "";
  let rawInfo = "";
  for (let i = 0; i < infoSlice.length; i++) {
    const c = infoSlice[i];
    rawInfo += String.fromCharCode(c);
    if (c >= 32 && c <= 126) info += String.fromCharCode(c);
    else if (c === 10 || c === 13) info += " ";
  }
  info = info.trim();
  const pathStr = path.length ? `,${path.join(",")}` : "";
  const raw = `${src.callsign}>${dst.callsign}${pathStr}:${info}`;

  const position = parseAprsPosition(rawInfo.replace(/[\r\n]+$/, ""), dst.callsign);

  return {
    src: src.callsign,
    dst: dst.callsign,
    path,
    control,
    pid,
    info,
    raw,
    position,
  };
}

export function buildHdlcBitStream(frameBytes, preambleFlags = 24, tailFlags = 4) {
  const bits = [];
  const pushFlag = () => {
    // 0x7E = 01111110 (sent LSB-first or MSB-first, symmetric)
    bits.push(0, 1, 1, 1, 1, 1, 1, 0);
  };
  for (let i = 0; i < preambleFlags; i++) pushFlag();

  let ones = 0;
  for (let i = 0; i < frameBytes.length; i++) {
    const byte = frameBytes[i];
    for (let b = 0; b < 8; b++) {
      const bit = (byte >>> b) & 1;
      bits.push(bit);
      if (bit === 1) {
        ones++;
        if (ones === 5) {
          bits.push(0); // HDLC bit-stuffing
          ones = 0;
        }
      } else {
        ones = 0;
      }
    }
  }
  for (let i = 0; i < tailFlags; i++) pushFlag();

  // NRZI encode: bit 0 -> toggle tone, bit 1 -> keep tone
  const nrzi = new Uint8Array(bits.length);
  let state = 1;
  for (let i = 0; i < bits.length; i++) {
    if (bits[i] === 0) state ^= 1;
    nrzi[i] = state;
  }
  return nrzi;
}

export function generateAfsk1200Audio(frameBytes, sampleRate = 48_000, amp = 0.75) {
  const nrzi = buildHdlcBitStream(frameBytes);
  const samplesPerBit = sampleRate / 1200;
  const totalSamples = Math.ceil(nrzi.length * samplesPerBit);
  const audio = new Float32Array(totalSamples);
  let phase = 0;

  for (let i = 0; i < totalSamples; i++) {
    const bitIdx = Math.min(nrzi.length - 1, Math.floor(i / samplesPerBit));
    const freq = nrzi[bitIdx] ? 1200 : 2200;
    phase += (TWO_PI * freq) / sampleRate;
    if (phase > TWO_PI) phase -= TWO_PI;
    audio[i] = amp * Math.sin(phase);
  }
  return audio;
}

export class AprsDecoder {
  constructor(options = {}) {
    this.maxPackets = options.maxPackets || 100;
    this.reset();
  }

  reset() {
    this._sampleRate = 48_000;
    this._initCorrelator(48_000);
    this._bitPhase = 0;
    this._prevSign = 1;
    this._preEmphPrev = 0;
    this._prevToneBit = 1;
    this._flagReg = 0;
    this._inFrame = false;
    this._onesCount = 0;
    this._curByte = 0;
    this._bitPos = 0;
    this._frameBuf = new Uint8Array(340);
    this._frameLen = 0;
    this.packets = [];
  }

  _initCorrelator(sampleRate) {
    this._sampleRate = sampleRate;
    const W = Math.max(8, Math.round(sampleRate / 1200));
    this._winLen = W;
    this._winIdx = 0;
    this._mCosBuf = new Float32Array(W);
    this._mSinBuf = new Float32Array(W);
    this._sCosBuf = new Float32Array(W);
    this._sSinBuf = new Float32Array(W);
    this._sumMCos = 0;
    this._sumMSin = 0;
    this._sumSCos = 0;
    this._sumSSin = 0;
    this._markPhase = 0;
    this._spacePhase = 0;
  }

  processAudio(audio, sampleRate = 48_000) {
    if (!audio || audio.length === 0) return [];
    if (sampleRate !== this._sampleRate) {
      this._initCorrelator(sampleRate);
    }

    const W = this._winLen;
    const markStep = (TWO_PI * 1200) / sampleRate;
    const spaceStep = (TWO_PI * 2200) / sampleRate;
    const bitStep = 1200 / sampleRate;
    const newPackets = [];

    let mPhase = this._markPhase;
    let sPhase = this._spacePhase;
    let idx = this._winIdx;
    let sumMC = this._sumMCos;
    let sumMS = this._sumMSin;
    let sumSC = this._sumSCos;
    let sumSS = this._sumSSin;
    let bitPhase = this._bitPhase;
    let prevSign = this._prevSign;

    let prePrev = this._preEmphPrev;
    for (let i = 0; i < audio.length; i++) {
      const raw = audio[i];
      const x = raw - 0.65 * prePrev;
      prePrev = raw;

      const mc = x * Math.cos(mPhase);
      const ms = x * Math.sin(mPhase);
      const sc = x * Math.cos(sPhase);
      const ss = x * Math.sin(sPhase);

      mPhase += markStep;
      if (mPhase > TWO_PI) mPhase -= TWO_PI;
      sPhase += spaceStep;
      if (sPhase > TWO_PI) sPhase -= TWO_PI;

      sumMC += mc - this._mCosBuf[idx];
      sumMS += ms - this._mSinBuf[idx];
      sumSC += sc - this._sCosBuf[idx];
      sumSS += ss - this._sSinBuf[idx];

      this._mCosBuf[idx] = mc;
      this._mSinBuf[idx] = ms;
      this._sCosBuf[idx] = sc;
      this._sSinBuf[idx] = ss;
      idx++;
      if (idx >= W) idx = 0;

      const disc = sumMC * sumMC + sumMS * sumMS - (sumSC * sumSC + sumSS * sumSS);
      const sign = disc >= 0 ? 1 : 0;

      // Soft PLL clock recovery: ideal transition at bitPhase == 0.5
      if (sign !== prevSign) {
        const err = bitPhase - 0.5;
        bitPhase -= err * 0.28;
        prevSign = sign;
      }

      bitPhase += bitStep;
      if (bitPhase >= 1.0) {
        bitPhase -= 1.0;
        const pkt = this._pushToneBit(sign);
        if (pkt) newPackets.push(pkt);
      }
    }

    this._markPhase = mPhase;
    this._spacePhase = sPhase;
    this._winIdx = idx;
    this._sumMCos = sumMC;
    this._sumMSin = sumMS;
    this._sumSCos = sumSC;
    this._sumSSin = sumSS;
    this._bitPhase = bitPhase;
    this._prevSign = prevSign;
    this._preEmphPrev = prePrev;

    return newPackets;
  }

  _pushToneBit(toneBit) {
    // NRZI decode: same tone = 1, tone transition = 0
    const bit = toneBit === this._prevToneBit ? 1 : 0;
    this._prevToneBit = toneBit;

    if (bit === 1) {
      this._onesCount++;
      if (this._onesCount >= 7) {
        // HDLC abort (7+ consecutive ones)
        this._inFrame = false;
        this._frameLen = 0;
        this._curByte = 0;
        this._bitPos = 0;
        return null;
      }
      if (!this._inFrame) return null;
      this._curByte |= 1 << this._bitPos;
      this._bitPos++;
      if (this._bitPos === 8) {
        if (this._frameLen < this._frameBuf.length) {
          this._frameBuf[this._frameLen++] = this._curByte;
        } else {
          this._inFrame = false;
        }
        this._curByte = 0;
        this._bitPos = 0;
      }
      return null;
    }

    // bit === 0
    const ones = this._onesCount;
    this._onesCount = 0;

    if (ones === 5) {
      // HDLC stuffed zero — discard
      return null;
    }

    if (ones === 6) {
      // HDLC flag 0x7E (01111110)
      let decoded = null;
      if (this._inFrame && this._bitPos === 7 && this._frameLen >= 18) {
        const pkt = parseAx25Frame(this._frameBuf.subarray(0, this._frameLen));
        if (pkt) {
          decoded = { ...pkt, timestamp: Date.now() };
          this.packets.unshift(decoded);
          if (this.packets.length > this.maxPackets) {
            this.packets.length = this.maxPackets;
          }
        }
      }
      this._inFrame = true;
      this._curByte = 0;
      this._bitPos = 0;
      this._frameLen = 0;
      return decoded;
    }

    if (!this._inFrame) return null;

    // Regular 0 bit
    this._bitPos++;
    if (this._bitPos === 8) {
      if (this._frameLen < this._frameBuf.length) {
        this._frameBuf[this._frameLen++] = this._curByte;
      } else {
        this._inFrame = false;
      }
      this._curByte = 0;
      this._bitPos = 0;
    }
    return null;
  }
}

// ============================================================================
// 3. FM RDS Decoder (IEC 62106 — 57 kHz BPSK 1187.5 bps + CRC-10 + PI/PS/RT)
// ============================================================================

const RDS_POLY = 0x5b9; // x^10 + x^8 + x^7 + x^5 + x^4 + x^3 + 1
const RDS_OFFSETS = Object.freeze({
  A: 0x0fc,
  B: 0x198,
  C: 0x168,
  CP: 0x350,
  D: 0x1b4,
});

export function rdsCrc10(data16) {
  let reg = (data16 & 0xffff) << 10;
  for (let i = 25; i >= 10; i--) {
    if ((reg >>> i) & 1) {
      reg ^= RDS_POLY << (i - 10);
    }
  }
  return reg & 0x3ff;
}

export function buildRdsBlock(data16, offsetName) {
  const offset = RDS_OFFSETS[offsetName];
  const check = (rdsCrc10(data16) ^ offset) & 0x3ff;
  return (((data16 & 0xffff) << 10) | check) >>> 0;
}

export function buildRdsGroups({ pi = 0x4b1a, ps = "SDR WEB ", rt = "SDR Web RX-Only WebUSB Receiver", pty = 10 } = {}) {
  const psPadded = String(ps).padEnd(8, " ").slice(0, 8);
  const rtWithCr = String(rt).slice(0, 63) + "\r";
  const rtSegs = Math.min(16, Math.ceil(rtWithCr.length / 4));
  const rtPadded = rtWithCr.padEnd(rtSegs * 4, " ");
  const groups = [];

  // 4x Group 0A (PS, 2 chars per group)
  for (let seg = 0; seg < 4; seg++) {
    const b = (0 << 12) | (0 << 11) | ((pty & 0x1f) << 5) | (seg & 0x03);
    const c = 0xe0e0; // AF filler
    const d = ((psPadded.charCodeAt(seg * 2) & 0xff) << 8) | (psPadded.charCodeAt(seg * 2 + 1) & 0xff);
    groups.push([
      buildRdsBlock(pi, "A"),
      buildRdsBlock(b, "B"),
      buildRdsBlock(c, "C"),
      buildRdsBlock(d, "D"),
    ]);
  }

  // Group 2A (RadioText, 4 chars per group)
  for (let seg = 0; seg < rtSegs; seg++) {
    const b = (2 << 12) | (0 << 11) | ((pty & 0x1f) << 5) | (0 << 4) | (seg & 0x0f);
    const base = seg * 4;
    const c = ((rtPadded.charCodeAt(base) & 0xff) << 8) | (rtPadded.charCodeAt(base + 1) & 0xff);
    const d = ((rtPadded.charCodeAt(base + 2) & 0xff) << 8) | (rtPadded.charCodeAt(base + 3) & 0xff);
    groups.push([
      buildRdsBlock(pi, "A"),
      buildRdsBlock(b, "B"),
      buildRdsBlock(c, "C"),
      buildRdsBlock(d, "D"),
    ]);
  }

  return groups;
}

export function rdsGroupsToDiffBits(groups) {
  const rawBits = [];
  for (const grp of groups) {
    for (const block of grp) {
      for (let i = 25; i >= 0; i--) {
        rawBits.push((block >>> i) & 1);
      }
    }
  }
  const diff = new Uint8Array(rawBits.length);
  let state = 0;
  for (let i = 0; i < rawBits.length; i++) {
    state ^= rawBits[i];
    diff[i] = state;
  }
  return diff;
}

// Continuous 57 kHz RDS BPSK 1187.5 bps baseband modulator for Demo & tests
export class Rds57kModulator {
  constructor(options = {}) {
    const groups = buildRdsGroups(options);
    this.diffBits = rdsGroupsToDiffBits(groups);
    this.amplitude = options.amplitude ?? 0.08;
    this._carrierPhase = 0;
    this._bitPhase = 0;
    this._bitIdx = 0;
    this._lpfState = 0;
  }

  nextSample(sampleRate) {
    const bit = this.diffBits[this._bitIdx];
    const half = this._bitPhase < 0.5 ? 1 : -1;
    const sym = (bit ? 1 : -1) * half;

    // Gentle pulse shaping (~2.4 kHz LPF)
    const alpha = 1 - Math.exp((-TWO_PI * 2_400) / sampleRate);
    this._lpfState += alpha * (sym - this._lpfState);

    const out = this.amplitude * this._lpfState * Math.cos(this._carrierPhase);

    this._carrierPhase += (TWO_PI * 57_000) / sampleRate;
    if (this._carrierPhase > TWO_PI) this._carrierPhase -= TWO_PI;

    this._bitPhase += 1187.5 / sampleRate;
    if (this._bitPhase >= 1.0) {
      this._bitPhase -= 1.0;
      this._bitIdx++;
      if (this._bitIdx >= this.diffBits.length) this._bitIdx = 0;
    }

    return out;
  }
}

class SimpleBiquadLpf {
  constructor() {
    this.b0 = 1;
    this.b1 = 0;
    this.b2 = 0;
    this.a1 = 0;
    this.a2 = 0;
    this.z1 = 0;
    this.z2 = 0;
  }

  configure(cutoffHz, sampleRate, q = 0.7071) {
    const w0 = (TWO_PI * Math.min(sampleRate * 0.45, Math.max(100, cutoffHz))) / sampleRate;
    const cosW = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    this.b0 = ((1 - cosW) * 0.5) / a0;
    this.b1 = (1 - cosW) / a0;
    this.b2 = ((1 - cosW) * 0.5) / a0;
    this.a1 = (-2 * cosW) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  reset() {
    this.z1 = 0;
    this.z2 = 0;
  }

  process(x) {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

export class RdsDecoder {
  constructor() {
    this._lpfI = new SimpleBiquadLpf();
    this._lpfQ = new SimpleBiquadLpf();
    this.reset();
  }

  reset() {
    this._mpxRate = 0;
    this._dec = 13;
    this._rdsRate = 19_000;
    this._ncoPhase = 0;
    this._accI = 0;
    this._accQ = 0;
    this._accCount = 0;
    this._lpfI.reset();
    this._lpfQ.reset();

    // Costas loop state
    this._carrierPhase = 0;
    this._carrierFreq = 0;

    // Biphase 1187.5 bps timing recovery
    this._symPhase = 0;
    this._sumFirst = 0;
    this._cntFirst = 0;
    this._sumSecond = 0;
    this._cntSecond = 0;
    this._midSample = 0;
    this._capturedMid = false;
    this._prevRawBit = 0;

    // Block sync & IEC 62106 group state
    this._reg26 = 0;
    this._synced = false;
    this._expectedBlock = 0; // 0=A, 1=B, 2=C/C', 3=D
    this._bitInBlock = 0;
    this._badBlocks = 0;
    this._goodBlocks = 0;
    this._bitCount = 0;
    this._lastSeen = [null, null, null, null]; // per block type: { bit, data }
    this._piCandidate = null;
    this._groupBlocks = [0, 0, 0, 0];
    this._groupValid = [false, false, false, false];

    // Decoded metadata
    this.synced = false;
    this.pi = null;
    this.pty = null;
    this._psChars = new Array(8).fill(" ");
    this._psMask = 0;
    this.ps = "";
    this._rtChars = new Array(64).fill(" ");
    this._rtAbFlag = null;
    this._rtEnd = 64;
    this.rt = "";
    this.groupsDecoded = 0;
  }

  _configureRate(mpxRate) {
    if (Math.abs(mpxRate - this._mpxRate) < 1) return;
    this._mpxRate = mpxRate;
    this._dec = Math.max(1, Math.round(mpxRate / 19_000));
    this._rdsRate = mpxRate / this._dec;
    this._lpfI.configure(2_600, this._rdsRate, 0.7071);
    this._lpfQ.configure(2_600, this._rdsRate, 0.7071);
    this._accI = 0;
    this._accQ = 0;
    this._accCount = 0;
  }

  processMpx(mpx, mpxRate) {
    if (!mpx || mpx.length === 0 || mpxRate < 120_000) return this.getState();
    this._configureRate(mpxRate);

    const ncoStep = (-TWO_PI * 57_000) / mpxRate;
    const dec = this._dec;
    const symStep = 1187.5 / this._rdsRate;
    const maxCarrierFreq = (TWO_PI * 45) / this._rdsRate;

    let nco = this._ncoPhase;
    let accI = this._accI;
    let accQ = this._accQ;
    let accCnt = this._accCount;

    for (let i = 0; i < mpx.length; i++) {
      const s = mpx[i];
      accI += s * Math.cos(nco);
      accQ += s * Math.sin(nco);
      nco += ncoStep;
      if (nco < -TWO_PI) nco += TWO_PI;

      accCnt++;
      if (accCnt >= dec) {
        const fI = this._lpfI.process(accI / accCnt);
        const fQ = this._lpfQ.process(accQ / accCnt);
        accI = 0;
        accQ = 0;
        accCnt = 0;

        // Costas BPSK carrier recovery
        const c = Math.cos(this._carrierPhase);
        const sn = Math.sin(this._carrierPhase);
        const rotI = fI * c + fQ * sn;
        const rotQ = -fI * sn + fQ * c;

        const mag = Math.hypot(rotI, rotQ) + 1e-6;
        const err = (rotI >= 0 ? rotQ : -rotQ) / mag;
        this._carrierFreq = Math.max(
          -maxCarrierFreq,
          Math.min(maxCarrierFreq, this._carrierFreq + 0.0005 * err)
        );
        this._carrierPhase += this._carrierFreq + 0.05 * err;
        if (this._carrierPhase > TWO_PI) this._carrierPhase -= TWO_PI;
        else if (this._carrierPhase < -TWO_PI) this._carrierPhase += TWO_PI;

        // Biphase (Manchester) 1187.5 bps integrate & dump + midpoint timing loop
        if (this._symPhase < 0.5) {
          this._sumFirst += rotI;
          this._cntFirst++;
        } else {
          if (!this._capturedMid) {
            this._midSample = rotI;
            this._capturedMid = true;
          }
          this._sumSecond += rotI;
          this._cntSecond++;
        }

        this._symPhase += symStep;
        if (this._symPhase >= 1.0) {
          const avg1 = this._cntFirst > 0 ? this._sumFirst / this._cntFirst : 0;
          const avg2 = this._cntSecond > 0 ? this._sumSecond / this._cntSecond : 0;
          const sym = avg1 - avg2;
          const rawBit = sym >= 0 ? 1 : 0;
          const diffBit = rawBit ^ this._prevRawBit;
          this._prevRawBit = rawBit;

          const tErr = (sym >= 0 ? this._midSample : -this._midSample) / (Math.abs(sym) + 1e-5);
          const corr = Math.max(-0.12, Math.min(0.12, tErr * 0.06));
          this._symPhase = Math.max(0, this._symPhase - 1.0 - corr);

          this._sumFirst = 0;
          this._cntFirst = 0;
          this._sumSecond = 0;
          this._cntSecond = 0;
          this._capturedMid = false;

          this._pushBit(diffBit);
        }
      }
    }

    this._ncoPhase = nco;
    this._accI = accI;
    this._accQ = accQ;
    this._accCount = accCnt;
    return this.getState();
  }

  _identifyOffset(word26) {
    const data16 = (word26 >>> 10) & 0xffff;
    const check10 = word26 & 0x3ff;
    const rem = (rdsCrc10(data16) ^ check10) & 0x3ff;
    if (rem === RDS_OFFSETS.A) return 0;
    if (rem === RDS_OFFSETS.B) return 1;
    if (rem === RDS_OFFSETS.C || rem === RDS_OFFSETS.CP) return 2;
    if (rem === RDS_OFFSETS.D) return 3;
    return -1;
  }

  /**
   * Noise looks like a valid block about 5 times every 1024 bits, so a lock takes two
   * blocks of the right types at the right distance.
   */
  _findAlignment() {
    const blk = this._identifyOffset(this._reg26);
    if (blk < 0) return false;
    const bit = this._bitCount;
    const valid = [false, false, false, false];
    let found = false;
    for (let back = 1; back <= 4; back++) {
      const type = (blk - back + 4) % 4;
      const seen = this._lastSeen[type];
      if (!seen || bit - seen.bit !== back * 26) continue;
      found = true;
      if (back <= blk) {
        valid[type] = true; // same group
        this._groupBlocks[type] = seen.data;
      }
    }
    const data = (this._reg26 >>> 10) & 0xffff;
    this._lastSeen[blk] = { bit, data };
    if (!found) return false;
    valid[blk] = true;
    this._groupBlocks[blk] = data;
    this._groupValid = valid;
    this._synced = true;
    this._expectedBlock = blk;
    this._bitInBlock = 0;
    this._badBlocks = 0;
    this._goodBlocks = 2;
    this._nextBlock();
    return true;
  }

  _nextBlock() {
    if (this._expectedBlock === 3) {
      this._decodeGroup();
      this._expectedBlock = 0;
      this._groupValid = [false, false, false, false];
    } else {
      this._expectedBlock++;
    }
  }

  _pushBit(bit) {
    this._reg26 = (((this._reg26 << 1) | (bit & 1)) & 0x03ffffff) >>> 0;

    this._bitCount++;

    // Also while losing blocks: after lost samples, the alignment is another one
    if (!this._synced || this._badBlocks >= 2) {
      if (this._findAlignment()) return;
      if (!this._synced) return;
    }

    this._bitInBlock++;
    if (this._bitInBlock < 26) return;
    this._bitInBlock = 0;

    const blk = this._identifyOffset(this._reg26);
    const data16 = (this._reg26 >>> 10) & 0xffff;

    if (blk === this._expectedBlock) {
      this._groupBlocks[blk] = data16;
      this._groupValid[blk] = true;
      this._badBlocks = 0;
      this._goodBlocks++;
      if (this._goodBlocks >= 3) {
        this.synced = true;
      }
    } else {
      this._groupValid[this._expectedBlock] = false;
      this._badBlocks++;
      if (this._badBlocks >= 12) {
        this._synced = false;
        this.synced = false;
        this._goodBlocks = 0;
        return;
      }
    }
    this._nextBlock();
  }

  _decodeGroup() {
    const [A, B, C, D] = this._groupBlocks;
    const [vA, vB, vC, vD] = this._groupValid;
    if (vA) {
      // A wrong block may pass the check now and then: believe it when it repeats
      if (A === this._piCandidate) this.pi = A.toString(16).toUpperCase().padStart(4, "0");
      this._piCandidate = A;
    }
    if (!vB) return;

    const groupType = (B >>> 12) & 0x0f;
    const version = (B >>> 11) & 0x01; // 0 = A, 1 = B
    this.pty = (B >>> 5) & 0x1f;
    this.groupsDecoded++;

    // Group 0A / 0B: Program Service (PS, 8 chars)
    if (groupType === 0 && vD) {
      const seg = B & 0x03;
      const c1 = (D >>> 8) & 0xff;
      const c2 = D & 0xff;
      this._psChars[seg * 2] = c1 >= 32 && c1 <= 126 ? String.fromCharCode(c1) : " ";
      this._psChars[seg * 2 + 1] = c2 >= 32 && c2 <= 126 ? String.fromCharCode(c2) : " ";
      this._psMask |= 1 << seg;
      this.ps = this._psChars.join("");
    }

    // Group 2A: RadioText (RT, up to 64 chars)
    if (groupType === 2 && version === 0 && vC && vD) {
      const ab = (B >>> 4) & 0x01;
      if (this._rtAbFlag !== null && this._rtAbFlag !== ab) {
        this._rtChars.fill(" ");
        this._rtEnd = 64;
      }
      this._rtAbFlag = ab;
      const seg = B & 0x0f;
      const chars = [(C >>> 8) & 0xff, C & 0xff, (D >>> 8) & 0xff, D & 0xff];
      for (let i = 0; i < 4; i++) {
        const pos = seg * 4 + i;
        if (chars[i] === 0x0d) {
          this._rtEnd = Math.min(this._rtEnd, pos);
          break;
        }
        this._rtChars[pos] = chars[i] >= 32 && chars[i] <= 126 ? String.fromCharCode(chars[i]) : " ";
      }
      this.rt = this._rtChars.slice(0, this._rtEnd).join("").trimEnd();
    }
  }

  getState() {
    return {
      synced: this.synced,
      pi: this.pi,
      pty: this.pty,
      ps: this.ps,
      rt: this.rt,
      groupsDecoded: this.groupsDecoded,
    };
  }
}
