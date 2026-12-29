// ACARS MSK 2400 baud Decoder, CRC-16 CCITT (0x1021), Parser & Audio Generator
// 100% RX-only, pure ES Module (works in Web Worker and Node.js)

const ACARS_BAUD = 2400;
const CHAR_SYN = 0x16;
const CHAR_SOH = 0x01;
const CHAR_STX = 0x02;
const CHAR_ETX = 0x03;
const CHAR_ETB = 0x17;
const CHAR_DEL = 0x7f;

// Odd parity helpers for 7-bit ASCII
export function addOddParity(byte7) {
  const v = byte7 & 0x7f;
  let ones = 0;
  for (let i = 0; i < 7; i++) ones += (v >> i) & 1;
  return ones % 2 === 0 ? v | 0x80 : v;
}

export function checkOddParity(byte8) {
  let ones = 0;
  for (let i = 0; i < 8; i++) ones += (byte8 >> i) & 1;
  return (ones & 1) === 1;
}

// ACARS CRC-16 CCITT (polynomial 0x1021, reflected LSB-first 0x8408, init 0x0000)
export function acarsCrc16(bytes, length = bytes.length) {
  let crc = 0x0000;
  for (let i = 0; i < length; i++) {
    crc ^= bytes[i] & 0xff;
    for (let b = 0; b < 8; b++) {
      if (crc & 1) crc = (crc >>> 1) ^ 0x8408;
      else crc = crc >>> 1;
    }
  }
  return crc & 0xffff;
}

// Encode an ACARS frame into transmitted bytes (including pre-key +, *, SYN, SYN, SOH, ..., ETX, CRC16, DEL)
export function encodeAcarsFrame({
  mode = "2",
  registration = "PR-GXA",
  ack = "",
  label = "H1",
  blockId = "1",
  msgNo = "M01A",
  flight = "GL1420",
  text = "POS SBRP FL145",
  moreBlocks = false,
} = {}) {
  const reg7 = String(registration).toUpperCase().replace(/[^A-Z0-9.-]/g, "").padStart(7, ".").slice(-7);
  const lbl2 = String(label).toUpperCase().padEnd(2, " ").slice(0, 2);
  const mode1 = String(mode).slice(0, 1) || "2";
  const ack1 = String(ack).slice(0, 1) || "";
  const blk1 = String(blockId).slice(0, 1) || "1";

  const body = [];
  const pushStr = (s) => {
    for (let i = 0; i < s.length; i++) body.push(addOddParity(s.charCodeAt(i)));
  };

  pushStr(mode1);
  pushStr(reg7);
  pushStr(ack1);
  pushStr(lbl2);
  pushStr(blk1);

  const hasText = Boolean(text || msgNo || flight);
  if (hasText) {
    body.push(addOddParity(CHAR_STX));
    if (msgNo) pushStr(String(msgNo).padEnd(4, " ").slice(0, 4));
    if (flight) pushStr(String(flight).toUpperCase().padEnd(6, " ").slice(0, 6));
    if (text) pushStr(String(text));
  }

  body.push(addOddParity(moreBlocks ? CHAR_ETB : CHAR_ETX));

  const crc = acarsCrc16(body, body.length);

  // Full wire byte sequence: '+' '*' SYN SYN SOH [body] CRC_LO CRC_HI DEL
  const full = [
    addOddParity(0x2b), // '+'
    addOddParity(0x2a), // '*'
    addOddParity(CHAR_SYN),
    addOddParity(CHAR_SYN),
    addOddParity(CHAR_SOH),
    ...body,
    crc & 0xff,
    (crc >> 8) & 0xff,
    addOddParity(CHAR_DEL),
  ];

  return new Uint8Array(full);
}

// Generate MSK 2400 baud audio, phase-continuous. On the air the tone tells whether
// the bit changed: 2400 Hz = same as the previous bit, 1200 Hz = different.
export function generateAcarsAudio(frameBytes, sampleRate = 48_000, amp = 0.72, prekeyBits = 128) {
  const spb = sampleRate / ACARS_BAUD; // 20 samples/bit @ 48 kHz
  const bits = [];
  // Pre-key: continuous 2400 Hz (1 bits) for bit-clock & AGC settle
  for (let i = 0; i < prekeyBits; i++) bits.push(1);
  // LSB-first per byte
  for (let i = 0; i < frameBytes.length; i++) {
    const b = frameBytes[i];
    for (let k = 0; k < 8; k++) bits.push((b >> k) & 1);
  }
  // Short tail
  for (let i = 0; i < 8; i++) bits.push(1);

  const totalSamples = Math.round(bits.length * spb);
  const out = new Float32Array(totalSamples);
  const twoPi = Math.PI * 2;
  let phase = 0;

  for (let n = 0; n < totalSamples; n++) {
    const bitIdx = Math.min(bits.length - 1, Math.floor(n / spb));
    const prevBit = bitIdx > 0 ? bits[bitIdx - 1] : 1;
    const freq = bits[bitIdx] === prevBit ? 2400 : 1200;
    phase += (twoPi * freq) / sampleRate;
    if (phase > twoPi) phase -= twoPi;
    out[n] = amp * Math.sin(phase);
  }
  return out;
}

// Parse validated ACARS body bytes (from mode through ETX/ETB, already CRC-verified)
export function parseAcarsBody(bodyBytes, timestamp = Date.now()) {
  if (!bodyBytes || bodyBytes.length < 13) return null;
  const chars = [];
  for (let i = 0; i < bodyBytes.length; i++) {
    chars.push(bodyBytes[i] & 0x7f);
  }

  const endCode = chars[chars.length - 1];
  if (endCode !== CHAR_ETX && endCode !== CHAR_ETB) return null;

  const toStr = (arr) => arr.map((c) => (c >= 32 && c <= 126 ? String.fromCharCode(c) : "")).join("");

  const mode = String.fromCharCode(chars[0]);
  const rawReg = toStr(chars.slice(1, 8));
  const registration = rawReg.replace(/^\.+/, "").trim() || rawReg.trim();
  const ackCode = chars[8];
  const ack = ackCode === 0x15 ? "NAK" : String.fromCharCode(ackCode);
  const label = toStr(chars.slice(9, 11)).trim();
  const blockId = String.fromCharCode(chars[11]);

  let msgNo = "";
  let flight = "";
  let text = "";

  if (chars[12] === CHAR_STX && chars.length > 14) {
    const payload = toStr(chars.slice(13, chars.length - 1));
    // Standard downlink message often starts with 4-char msgNo + 6-char flight (e.g. M01AGL1420...)
    const m = payload.match(/^([A-Z0-9]{4})([A-Z]{2}[A-Z0-9 ]{4})(.*)$/);
    if (m) {
      msgNo = m[1].trim();
      flight = m[2].trim();
      text = m[3].trim();
    } else {
      text = payload.trim();
    }
  }

  return {
    mode,
    registration,
    ack,
    label,
    blockId,
    msgNo,
    flight,
    text,
    moreBlocks: endCode === CHAR_ETB,
    timestamp,
  };
}

// --- Live ACARS MSK 2400 Baud Audio Decoder ---
//
// MSK is received coherently as offset QPSK: the audio is mixed with an 1800 Hz
// carrier, and each bit is the sign of the I or Q arm (alternating) after a
// half-cosine matched filter two bits long. One bit lasts exactly 3/4 of a
// carrier cycle, so a single phase loop recovers both the carrier and the clock.
// This arrangement undoes the "2400 Hz = same bit" tone coding by itself.

const CARRIER_HZ = 1800;
const CARRIER_RAD_PER_BIT = 1.5 * Math.PI;
const LOOP_GAIN = 0.03; // radians of correction per bit and per unit of phase error

export class AcarsDecoder {
  constructor() {
    this.reset();
  }

  reset() {
    this._initFilter(48_000);
    this._shiftReg = 0;
    this._state = "SYNC"; // "SYNC" | "BODY" | "CRC1" | "CRC2"
    this._invert = 0;
    this._bitBuf = 0;
    this._bitCount = 0;
    this._body = [];
    this._crcLo = 0;
    this.messagesDecoded = 0;
  }

  _initFilter(sampleRate) {
    this._sampleRate = sampleRate;
    this._spb = sampleRate / ACARS_BAUD;
    this._winLen = Math.max(8, Math.ceil(2 * this._spb));
    this._ringI = new Float32Array(this._winLen);
    this._ringQ = new Float32Array(this._winLen);
    this._ringIdx = 0;
    this._phase = 0;
    this._bitPhase = 0;
    this._bitIndex = 0;
  }

  _pushBit(bit, out, now) {
    if (this._state === "SYNC") {
      // Shift LSB-first into 24-bit register: SYN (0x16), SYN (0x16), SOH (0x01)
      // Since bytes arrive LSB-first, after 24 bits:
      // byte0 (oldest, SYN) is in bits 0..7, byte1 (SYN) in bits 8..15, byte2 (newest, SOH) in bits 16..23
      this._shiftReg = ((this._shiftReg >>> 1) | ((bit & 1) << 23)) >>> 0;
      const b0 = this._shiftReg & 0xff;
      const b1 = (this._shiftReg >>> 8) & 0xff;
      const b2 = (this._shiftReg >>> 16) & 0xff;
      // The carrier phase is only known up to 180 degrees, so the whole stream may be inverted.
      const inverted = b0 === (CHAR_SYN ^ 0xff) && b1 === (CHAR_SYN ^ 0xff) && b2 === (CHAR_SOH ^ 0xff);
      if (inverted || (b0 === CHAR_SYN && b1 === CHAR_SYN && b2 === CHAR_SOH)) {
        this._state = "BODY";
        this._invert = inverted ? 1 : 0;
        this._bitBuf = 0;
        this._bitCount = 0;
        this._body = [];
      }
      return;
    }

    // Collect 8 bits LSB-first
    this._bitBuf |= ((bit ^ this._invert) & 1) << this._bitCount;
    this._bitCount++;
    if (this._bitCount < 8) return;

    const byte8 = this._bitBuf & 0xff;
    this._bitBuf = 0;
    this._bitCount = 0;

    if (this._state === "BODY") {
      if (!checkOddParity(byte8) || this._body.length > 260) {
        this._state = "SYNC";
        this._shiftReg = 0;
        this._body = [];
        return;
      }
      this._body.push(byte8);
      const char7 = byte8 & 0x7f;
      if (char7 === CHAR_ETX || char7 === CHAR_ETB) {
        this._state = "CRC1";
      }
    } else if (this._state === "CRC1") {
      this._crcLo = byte8;
      this._state = "CRC2";
    } else if (this._state === "CRC2") {
      const rxCrc = this._crcLo | (byte8 << 8);
      const calcCrc = acarsCrc16(this._body, this._body.length);
      if (rxCrc === calcCrc) {
        const parsed = parseAcarsBody(this._body, now);
        if (parsed) {
          this.messagesDecoded++;
          out.push(parsed);
        }
      }
      this._state = "SYNC";
      this._shiftReg = 0;
      this._body = [];
    }
  }

  processAudio(audio, sampleRate = 48_000, now = Date.now()) {
    if (!audio || audio.length === 0) return [];
    if (Math.abs(sampleRate - this._sampleRate) > 10) this._initFilter(sampleRate);

    const out = [];
    const winLen = this._winLen;
    const spb = this._spb;
    const ringI = this._ringI;
    const ringQ = this._ringQ;
    const phaseStep = (2 * Math.PI * CARRIER_HZ) / sampleRate;

    for (let i = 0; i < audio.length; i++) {
      this._phase += phaseStep;
      if (this._phase > Math.PI) this._phase -= 2 * Math.PI;
      const x = audio[i];
      ringI[this._ringIdx] = x * Math.cos(this._phase);
      ringQ[this._ringIdx] = -x * Math.sin(this._phase);
      this._ringIdx = (this._ringIdx + 1) % winLen;

      this._bitPhase += phaseStep;
      if (this._bitPhase < CARRIER_RAD_PER_BIT) continue;
      this._bitPhase -= CARRIER_RAD_PER_BIT;

      // The bit boundary fell `late` samples before the newest sample.
      const late = this._bitPhase / phaseStep;
      let sumI = 0;
      let sumQ = 0;
      let idx = this._ringIdx;
      for (let k = 0; k < winLen; k++) {
        const t = k - (winLen - 1) + late + spb; // samples from the filter center
        if (Math.abs(t) < spb) {
          const w = Math.cos((Math.PI * t) / (2 * spb));
          sumI += w * ringI[idx];
          sumQ += w * ringQ[idx];
        }
        if (++idx === winLen) idx = 0;
      }
      const level = Math.hypot(sumI, sumQ);
      if (level < 1e-9) continue;

      const useQ = this._bitIndex & 1;
      const soft = useQ ? sumQ : sumI;
      const other = useQ ? -sumI : sumQ;
      const error = (soft >= 0 ? other : -other) / level;
      const correction = LOOP_GAIN * error;
      this._phase += correction;
      this._bitPhase += correction;

      const positive = soft >= 0 ? 1 : 0;
      const bit = this._bitIndex & 2 ? positive ^ 1 : positive;
      this._bitIndex = (this._bitIndex + 1) & 3;
      this._pushBit(bit, out, now);
    }

    return out;
  }
}
