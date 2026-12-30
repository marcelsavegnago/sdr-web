// ADS-B Mode-S (1090 MHz, 2 MSPS) Physical Preamble/PPM Decoder, CRC-24, DF17 Parser, CPR & Tracker
// 100% RX-only, pure ES Module (works in Web Worker and Node.js)

const ADSB_CRC_POLY = 0xfff409;
const AIS_CHARSET = "#ABCDEFGHIJKLMNOPQRSTUVWXYZ##### ###############0123456789######";
const CPR_NZ = 15;
const CPR_DLAT0 = 360 / (4 * CPR_NZ);     // 6.0 deg
const CPR_DLAT1 = 360 / (4 * CPR_NZ - 1); // 360 / 59 deg

export const DEFAULT_RADAR_REF = Object.freeze({
  lat: -21.1364,
  lon: -47.7767,
  label: "SBRP",
});

// Mode-S CRC-24 over first dataBytes (default 11 bytes = 88 bits for DF17)
export function adsbCrc24(bytes, dataBytes = 11) {
  let crc = 0;
  for (let i = 0; i < dataBytes; i++) {
    crc ^= (bytes[i] & 0xff) << 16;
    for (let b = 0; b < 8; b++) {
      crc <<= 1;
      if (crc & 0x1000000) {
        crc ^= ADSB_CRC_POLY;
      }
      crc &= 0xffffff;
    }
  }
  return crc & 0xffffff;
}

export function verifyAdsbCrc24(bytes) {
  if (!bytes || bytes.length !== 14) return false;
  const expected = adsbCrc24(bytes, 11);
  const actual = ((bytes[11] & 0xff) << 16) | ((bytes[12] & 0xff) << 8) | (bytes[13] & 0xff);
  return expected === actual;
}

// Number of longitude zones NL(lat) per ICAO Annex 10
export function cprNL(lat) {
  const absLat = Math.abs(lat);
  if (absLat >= 87) return 1;
  if (absLat === 0) return 59;
  const nz = CPR_NZ;
  const a = 1 - Math.cos(Math.PI / (2 * nz));
  const cosLat = Math.cos((Math.PI / 180) * absLat);
  const b = cosLat * cosLat;
  const ratio = 1 - a / b;
  if (ratio <= -1) return 1;
  if (ratio >= 1) return 59;
  return Math.max(1, Math.min(59, Math.floor((2 * Math.PI) / Math.acos(ratio))));
}

function modPos(x, y) {
  return x - y * Math.floor(x / y);
}

// Encode lat/lon into 17-bit CPR coordinates
export function encodeCpr(lat, lon, isOdd = false) {
  const dLat = isOdd ? CPR_DLAT1 : CPR_DLAT0;
  const yz = Math.floor(131072 * (modPos(lat, dLat) / dLat) + 0.5) & 0x1ffff;
  const rLat = dLat * (Math.floor(lat / dLat) + yz / 131072);
  const nl = cprNL(rLat);
  const ni = Math.max(nl - (isOdd ? 1 : 0), 1);
  const dLon = 360 / ni;
  const xz = Math.floor(131072 * (modPos(lon, dLon) / dLon) + 0.5) & 0x1ffff;
  return { cprLat: yz, cprLon: xz };
}

// Global CPR decode using paired Even (f=0) and Odd (f=1) frames
export function decodeCprGlobal(even, odd, mostRecentIsOdd = false) {
  if (!even || !odd) return null;
  const lat0 = even.cprLat / 131072;
  const lon0 = even.cprLon / 131072;
  const lat1 = odd.cprLat / 131072;
  const lon1 = odd.cprLon / 131072;

  const j = Math.floor(59 * lat0 - 60 * lat1 + 0.5);
  let rLat0 = CPR_DLAT0 * (modPos(j, 60) + lat0);
  let rLat1 = CPR_DLAT1 * (modPos(j, 59) + lat1);
  if (rLat0 >= 270) rLat0 -= 360;
  if (rLat1 >= 270) rLat1 -= 360;

  if (Math.abs(rLat0) > 90 || Math.abs(rLat1) > 90) return null;
  if (cprNL(rLat0) !== cprNL(rLat1)) return null;

  const lat = mostRecentIsOdd ? rLat1 : rLat0;
  const nl = cprNL(lat);
  const ni = Math.max(nl - (mostRecentIsOdd ? 1 : 0), 1);
  const dLon = 360 / ni;
  const m = Math.floor(lon0 * (nl - 1) - lon1 * nl + 0.5);
  let lon = dLon * (modPos(m, ni) + (mostRecentIsOdd ? lon1 : lon0));
  if (lon >= 180) lon -= 360;
  if (lon < -180) lon += 360;

  return { lat, lon };
}

// Local CPR decode using a reference position (last known position or radar site)
export function decodeCprLocal(cprLat, cprLon, isOdd, refLat, refLon) {
  if (!Number.isFinite(refLat) || !Number.isFinite(refLon)) return null;
  const dLat = isOdd ? CPR_DLAT1 : CPR_DLAT0;
  const j =
    Math.floor(refLat / dLat) +
    Math.floor(0.5 + modPos(refLat, dLat) / dLat - cprLat / 131072);
  const lat = dLat * (j + cprLat / 131072);
  if (Math.abs(lat) > 90) return null;

  const nl = cprNL(lat);
  const ni = Math.max(nl - (isOdd ? 1 : 0), 1);
  const dLon = 360 / ni;
  const m =
    Math.floor(refLon / dLon) +
    Math.floor(0.5 + modPos(refLon, dLon) / dLon - cprLon / 131072);
  let lon = dLon * (m + cprLon / 131072);
  if (lon >= 180) lon -= 360;
  if (lon < -180) lon += 360;

  // Reject impossible local jump (> ~3.2 deg ~ 350 km from reference)
  if (Math.abs(lat - refLat) > 3.2 || Math.abs(lon - refLon) > 3.5) return null;
  return { lat, lon };
}

// Decode Gillham 100-ft Gray code when Q-bit = 0
function decodeGillhamAltitude(altCode) {
  // Reconstruct 11-bit Gray code excluding Q-bit (bit 4)
  const c1 = (altCode >> 11) & 1;
  const a1 = (altCode >> 10) & 1;
  const c2 = (altCode >> 9) & 1;
  const a2 = (altCode >> 8) & 1;
  const c4 = (altCode >> 7) & 1;
  const a4 = (altCode >> 6) & 1;
  const b1 = (altCode >> 5) & 1;
  const b2 = (altCode >> 3) & 1;
  const d2 = (altCode >> 2) & 1;
  const b4 = (altCode >> 1) & 1;
  const d4 = altCode & 1;

  const fiveHundredGray = (d2 << 7) | (d4 << 6) | (a1 << 5) | (a2 << 4) | (a4 << 3) | (b1 << 2) | (b2 << 1) | b4;
  let fiveHundred = 0;
  for (let shift = 7; shift >= 0; shift--) {
    fiveHundred ^= (fiveHundredGray >> shift) & 1 ? (1 << shift) : 0;
    if (shift < 7) {
      const prev = (fiveHundred >> (shift + 1)) & 1;
      const cur = (fiveHundredGray >> shift) & 1;
      fiveHundred = (fiveHundred & ~(1 << shift)) | ((prev ^ cur) << shift);
    }
  }
  const cGray = (c1 << 2) | (c2 << 1) | c4;
  let cVal = 0;
  if (cGray === 1) cVal = 1;
  else if (cGray === 3) cVal = 2;
  else if (cGray === 2) cVal = 3;
  else if (cGray === 6) cVal = 4;
  else if (cGray === 4) cVal = 5;
  else return null;

  if (fiveHundred % 2 === 1) cVal = 6 - cVal;
  return fiveHundred * 500 + cVal * 100 - 1300;
}

export function decodeAdsbAltitude(altCode) {
  if (!altCode) return null;
  const qBit = (altCode >> 4) & 1;
  if (qBit === 1) {
    const n = ((altCode >> 5) << 4) | (altCode & 0x0f);
    return n * 25 - 1000;
  }
  return decodeGillhamAltitude(altCode);
}

// Parse a 14-byte Mode-S DF17/DF18 frame
export function parseAdsbFrame(bytes, timestamp = Date.now()) {
  if (!bytes || bytes.length !== 14) return null;
  if (!verifyAdsbCrc24(bytes)) return null;

  const df = (bytes[0] >> 3) & 0x1f;
  if (df !== 17 && df !== 18) return null;

  const ca = bytes[0] & 0x07;
  const icao =
    bytes[1].toString(16).padStart(2, "0") +
    bytes[2].toString(16).padStart(2, "0") +
    bytes[3].toString(16).padStart(2, "0");
  const icaoUpper = icao.toUpperCase();

  const me = bytes.subarray(4, 11);
  const tc = (me[0] >> 3) & 0x1f;

  const frame = {
    df,
    ca,
    icao: icaoUpper,
    tc,
    timestamp,
    rawHex: Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase(),
  };

  // TC 1-4: Aircraft Identification & Category
  if (tc >= 1 && tc <= 4) {
    const ec = me[0] & 0x07;
    const c1 = (me[1] >> 2) & 0x3f;
    const c2 = ((me[1] & 0x03) << 4) | ((me[2] >> 4) & 0x0f);
    const c3 = ((me[2] & 0x0f) << 2) | ((me[3] >> 6) & 0x03);
    const c4 = me[3] & 0x3f;
    const c5 = (me[4] >> 2) & 0x3f;
    const c6 = ((me[4] & 0x03) << 4) | ((me[5] >> 4) & 0x0f);
    const c7 = ((me[5] & 0x0f) << 2) | ((me[6] >> 6) & 0x03);
    const c8 = me[6] & 0x3f;
    const chars = [c1, c2, c3, c4, c5, c6, c7, c8]
      .map((idx) => AIS_CHARSET[idx] || " ")
      .join("")
      .replace(/#/g, "")
      .trim();
    frame.kind = "identification";
    frame.callsign = chars;
    frame.category = `${tc}-${ec}`;
    return frame;
  }

  // TC 9-18: Airborne Position (Barometric Altitude)
  if (tc >= 9 && tc <= 18) {
    const altCode = ((me[1] << 4) | ((me[2] >> 4) & 0x0f)) & 0x0fff;
    const altitudeFt = decodeAdsbAltitude(altCode);
    const cprF = (me[2] >> 2) & 1;
    const cprLat = ((me[2] & 0x03) << 15) | (me[3] << 7) | ((me[4] >> 1) & 0x7f);
    const cprLon = ((me[4] & 0x01) << 16) | (me[5] << 8) | me[6];
    frame.kind = "position";
    frame.altitudeFt = altitudeFt;
    frame.cprF = cprF;
    frame.cprLat = cprLat;
    frame.cprLon = cprLon;
    return frame;
  }

  // TC 19: Airborne Velocity
  if (tc === 19) {
    const subtype = me[0] & 0x07;
    frame.kind = "velocity";
    frame.subtype = subtype;

    if (subtype === 1 || subtype === 2) {
      const mult = subtype === 2 ? 4 : 1;
      const ewDir = (me[1] >> 2) & 1;
      const ewRaw = ((me[1] & 0x03) << 8) | me[2];
      const nsDir = (me[3] >> 7) & 1;
      const nsRaw = ((me[3] & 0x7f) << 3) | ((me[4] >> 5) & 0x07);
      if (ewRaw > 0 && nsRaw > 0) {
        const vx = (ewDir ? -1 : 1) * (ewRaw - 1) * mult;
        const vy = (nsDir ? -1 : 1) * (nsRaw - 1) * mult;
        frame.speedKt = Math.round(Math.hypot(vx, vy));
        frame.headingDeg = Math.round(((Math.atan2(vx, vy) * 180) / Math.PI + 360) % 360);
      }
    } else if (subtype === 3 || subtype === 4) {
      const hdgValid = (me[1] >> 2) & 1;
      const hdgRaw = ((me[1] & 0x03) << 8) | me[2];
      const spdRaw = ((me[3] & 0x7f) << 3) | ((me[4] >> 5) & 0x07);
      if (hdgValid) {
        frame.headingDeg = Math.round(((hdgRaw * 360) / 1024) % 360);
      }
      if (spdRaw > 0) {
        frame.speedKt = (spdRaw - 1) * (subtype === 4 ? 4 : 1);
      }
    }

    const vrSign = (me[4] >> 3) & 1;
    const vrRaw = ((me[4] & 0x07) << 6) | ((me[5] >> 2) & 0x3f);
    if (vrRaw > 0) {
      frame.vrateFpm = (vrSign ? -1 : 1) * (vrRaw - 1) * 64;
    }
    return frame;
  }

  frame.kind = "other";
  return frame;
}

// --- Encoder & Synthetic 2 MSPS IQ Burst Generator (for unit tests & Demo Mode) ---

export function encodeAdsbDf17(spec) {
  const bytes = new Uint8Array(14);
  const icaoNum =
    typeof spec.icao === "string"
      ? parseInt(spec.icao.replace(/^0x/i, ""), 16) >>> 0
      : (spec.icao >>> 0);
  bytes[0] = (17 << 3) | ((spec.ca ?? 5) & 0x07);
  bytes[1] = (icaoNum >> 16) & 0xff;
  bytes[2] = (icaoNum >> 8) & 0xff;
  bytes[3] = icaoNum & 0xff;

  const me = bytes.subarray(4, 11);

  if (spec.kind === "identification" || (spec.tc >= 1 && spec.tc <= 4)) {
    const tc = spec.tc ?? 4;
    const ec = spec.ec ?? 3;
    me[0] = ((tc & 0x1f) << 3) | (ec & 0x07);
    const cs = String(spec.callsign || "").toUpperCase().padEnd(8, " ").slice(0, 8);
    const codes = [];
    for (let i = 0; i < 8; i++) {
      const idx = AIS_CHARSET.indexOf(cs[i]);
      codes.push(idx >= 0 ? idx : 32);
    }
    me[1] = ((codes[0] & 0x3f) << 2) | ((codes[1] >> 4) & 0x03);
    me[2] = ((codes[1] & 0x0f) << 4) | ((codes[2] >> 2) & 0x0f);
    me[3] = ((codes[2] & 0x03) << 6) | (codes[3] & 0x3f);
    me[4] = ((codes[4] & 0x3f) << 2) | ((codes[5] >> 4) & 0x03);
    me[5] = ((codes[5] & 0x0f) << 4) | ((codes[6] >> 2) & 0x0f);
    me[6] = ((codes[6] & 0x03) << 6) | (codes[7] & 0x3f);
  } else if (spec.kind === "position" || (spec.tc >= 9 && spec.tc <= 18)) {
    const tc = spec.tc ?? 11;
    const isOdd = Boolean(spec.isOdd ?? spec.cprF);
    const altFt = Math.max(-1000, Math.min(50175, Math.round(spec.altitudeFt ?? 10000)));
    const n = Math.max(0, Math.round((altFt + 1000) / 25));
    // Insert Q-bit = 1 at bit 4
    const altCode = (((n >> 4) & 0x7f) << 5) | (1 << 4) | (n & 0x0f);
    const cpr =
      spec.cprLat !== undefined && spec.cprLon !== undefined
        ? { cprLat: spec.cprLat & 0x1ffff, cprLon: spec.cprLon & 0x1ffff }
        : encodeCpr(spec.lat ?? DEFAULT_RADAR_REF.lat, spec.lon ?? DEFAULT_RADAR_REF.lon, isOdd);

    me[0] = (tc & 0x1f) << 3;
    me[1] = (altCode >> 4) & 0xff;
    me[2] = ((altCode & 0x0f) << 4) | ((isOdd ? 1 : 0) << 2) | ((cpr.cprLat >> 15) & 0x03);
    me[3] = (cpr.cprLat >> 7) & 0xff;
    me[4] = ((cpr.cprLat & 0x7f) << 1) | ((cpr.cprLon >> 16) & 0x01);
    me[5] = (cpr.cprLon >> 8) & 0xff;
    me[6] = cpr.cprLon & 0xff;
  } else if (spec.kind === "velocity" || spec.tc === 19) {
    const subtype = spec.subtype ?? 1;
    const spd = Math.max(0, Math.min(1022, Math.round(spec.speedKt ?? 300)));
    const hdgRad = (((spec.headingDeg ?? 0) % 360) * Math.PI) / 180;
    const vx = Math.round(spd * Math.sin(hdgRad));
    const vy = Math.round(spd * Math.cos(hdgRad));
    const ewDir = vx < 0 ? 1 : 0;
    const ewRaw = Math.min(1023, Math.abs(vx) + 1);
    const nsDir = vy < 0 ? 1 : 0;
    const nsRaw = Math.min(1023, Math.abs(vy) + 1);
    const vrate = Math.round(spec.vrateFpm ?? 0);
    const vrSign = vrate < 0 ? 1 : 0;
    const vrRaw = Math.min(511, Math.round(Math.abs(vrate) / 64) + 1);

    me[0] = (19 << 3) | (subtype & 0x07);
    me[1] = (ewDir << 2) | ((ewRaw >> 8) & 0x03);
    me[2] = ewRaw & 0xff;
    me[3] = (nsDir << 7) | ((nsRaw >> 3) & 0x7f);
    me[4] = ((nsRaw & 0x07) << 5) | (vrSign << 3) | ((vrRaw >> 6) & 0x07);
    me[5] = (vrRaw & 0x3f) << 2;
    me[6] = 0;
  }

  const crc = adsbCrc24(bytes, 11);
  bytes[11] = (crc >> 16) & 0xff;
  bytes[12] = (crc >> 8) & 0xff;
  bytes[13] = crc & 0xff;
  return bytes;
}

// Generate 2 MSPS interleaved IQ burst (240 complex samples = 480 floats) for a 14-byte DF17 frame
export function generateAdsbIqBurst(frameBytes, { amp = 0.72, carrierOffsetRad = 0.08, phase0 = 0 } = {}) {
  const totalSamples = 16 + 112 * 2; // 240 samples @ 2 MSPS (120 us)
  const iq = new Float32Array(totalSamples * 2);
  let ph = phase0;

  const setPulse = (idx) => {
    ph += carrierOffsetRad;
    iq[idx * 2] = amp * Math.cos(ph);
    iq[idx * 2 + 1] = amp * Math.sin(ph);
  };

  // 8 us Mode-S Preamble: high at 0, 2, 7, 9
  setPulse(0);
  setPulse(2);
  setPulse(7);
  setPulse(9);

  // 112 bits PPM: bit 1 -> [high, low], bit 0 -> [low, high]
  for (let b = 0; b < 112; b++) {
    const byteIdx = b >> 3;
    const bitIdx = 7 - (b & 7);
    const bit = (frameBytes[byteIdx] >> bitIdx) & 1;
    const sampleIdx = 16 + b * 2 + (bit ? 0 : 1);
    setPulse(sampleIdx);
  }
  return iq;
}

// --- Physical 2 MSPS ADS-B Decoder ---

const FRAME_SAMPLES = 240; // preamble (16) + 112 bits

const MAX_REPAIR_RANK = 16;
const isExtendedSquitter = (byte) => byte >> 3 === 17 || byte >> 3 === 18;
const icaoOf = (bytes) => (bytes[1] << 16) | (bytes[2] << 8) | bytes[3];
const crcResidue = (bytes) => adsbCrc24(bytes, 11) ^ ((bytes[11] << 16) | (bytes[12] << 8) | bytes[13]);
/** CRC residue left by one wrong bit -> index of that bit. */
const SINGLE_BIT_ERRORS = new Map(
  Array.from({ length: 112 }, (_, bit) => {
    const bytes = new Uint8Array(14);
    bytes[bit >> 3] = 0x80 >> (bit & 7);
    return [crcResidue(bytes), bit];
  }),
);

/**
 * Real pulses rarely line up with our samples: each half-microsecond pulse is shared between
 * sample n (1 - late) and the next one (late). Returns that share and the pulse height,
 * measured on the four preamble pulses (0, 1, 3.5 and 4.5 us), or null without a preamble.
 */
function findPreamble(mag, i, minHigh) {
  const a = mag[i] + mag[i + 1];
  if (a < minHigh) return null;
  const b = mag[i + 2] + mag[i + 3];
  if (b < minHigh) return null;
  const c = mag[i + 7] + mag[i + 8];
  if (c < minHigh) return null;
  const d = mag[i + 9] + mag[i + 10];
  if (d < minHigh) return null;
  const height = (a + b + c + d) / 4;
  const quiet =
    mag[i + 4] + mag[i + 5] + mag[i + 6] + mag[i + 11] + mag[i + 12] + mag[i + 13] + mag[i + 14] + mag[i + 15];
  if (quiet / 8 > height * 0.4) return null;
  if (Math.min(a, b, c, d) < height * 0.5) return null;
  return { height, late: (mag[i + 1] + mag[i + 3] + mag[i + 8] + mag[i + 10]) / (4 * height) };
}

/** Input must be free of DC: a constant offset distorts the pulse heights of weak signals. */
export class AdsbDecoder {
  constructor() {
    this._frameBytes = new Uint8Array(14);
    this._margins = new Float32Array(112); // how clearly each bit was read
    this.reset();
  }

  reset() {
    this._tail = new Float32Array(0);
    this._confirmed = new Set(); // ICAO addresses received without errors
    this.framesDecoded = 0;
  }

  processIq(iqInterleaved, sampleRate = 2_000_000, now = Date.now()) {
    if (!iqInterleaved || iqInterleaved.length < FRAME_SAMPLES * 2) return [];
    // ADS-B PPM requires ~2 MSPS (allow 1.8 - 2.2 MSPS tolerance)
    if (sampleRate < 1_800_000 || sampleRate > 2_200_000) return [];

    const iq = new Float32Array(this._tail.length + iqInterleaved.length);
    iq.set(this._tail);
    iq.set(iqInterleaved, this._tail.length);
    const total = iq.length >> 1;

    const mag = new Float32Array(total);
    let sumMag = 0;
    for (let i = 0; i < total; i++) {
      const re = iq[i * 2];
      const im = iq[i * 2 + 1];
      mag[i] = Math.sqrt(re * re + im * im);
      sumMag += mag[i];
    }
    const minHigh = Math.max(0.004, (sumMag / total) * 1.4);
    // Positions past the limit are examined with the next block, which starts there.
    const limit = Math.max(0, total - FRAME_SAMPLES);
    const out = [];
    let i = 0;
    while (i < limit) {
      const preamble = findPreamble(mag, i, minHigh);
      const parsed = preamble && this._decodeAt(mag, i, preamble, now);
      if (parsed) {
        this.framesDecoded++;
        out.push(parsed);
        i += FRAME_SAMPLES; // skip past decoded frame
      } else {
        i++;
      }
    }
    this._tail = iq.slice(Math.min(i, total) * 2);
    return out;
  }

  _decodeAt(mag, start, { height, late }, now) {
    // Noise makes `late` look larger than it is on weak signals, where assuming that the
    // sampling is aligned reads better. The CRC tells which of the two was right.
    let repaired = null;
    for (const spill of [late, 0]) {
      if (!this._slice(mag, start, height, spill)) continue;
      if (verifyAdsbCrc24(this._frameBytes)) {
        const frame = parseAdsbFrame(this._frameBytes.slice(), now);
        if (frame) this._confirmed.add(icaoOf(this._frameBytes));
        return frame;
      }
      repaired ??= this._repairOneBit(height);
    }
    return repaired && parseAdsbFrame(repaired, now);
  }

  /** Reads the 112 bits into _frameBytes and _margins. False when it is not an ADS-B frame. */
  _slice(mag, start, height, late) {
    const bytes = this._frameBytes;
    // Bit 1 is a pulse then silence, bit 0 the opposite. Expected samples, besides what is
    // left of the previous pulse: [1 - late, late] or [0, 1 - late]. Choose the closer one.
    const w0 = 1 - late;
    const w1 = 2 * late - 1;
    const middle = (height * late * late) / 2;
    let previous = 0; // height still coming from a pulse at the end of the previous bit
    let n = start + 16;
    for (let byteIdx = 0; byteIdx < 14; byteIdx++) {
      let value = 0;
      for (let bit = 0; bit < 8; bit++, n += 2) {
        const margin = w0 * (mag[n] - previous) + w1 * mag[n + 1] - middle;
        const one = margin > 0;
        value = (value << 1) | (one ? 1 : 0);
        previous = one ? 0 : late * height;
        this._margins[byteIdx * 8 + bit] = Math.abs(margin);
      }
      bytes[byteIdx] = value;
      if (byteIdx === 0 && !isExtendedSquitter(value)) return false;
    }
    return true;
  }

  /**
   * Fixes a single wrong bit. To keep the CRC trustworthy, the bit must be among the least
   * certain ones and the aircraft must already have sent a frame without errors.
   */
  _repairOneBit(height) {
    const bit = SINGLE_BIT_ERRORS.get(crcResidue(this._frameBytes));
    if (bit === undefined) return null;
    const margin = this._margins[bit];
    if (margin > height / 2) return null; // clearly received: the frame itself is wrong
    let weaker = 0;
    for (const other of this._margins) if (other < margin) weaker++;
    if (weaker >= MAX_REPAIR_RANK) return null;
    const bytes = this._frameBytes.slice();
    bytes[bit >> 3] ^= 0x80 >> (bit & 7);
    return isExtendedSquitter(bytes[0]) && this._confirmed.has(icaoOf(bytes)) ? bytes : null;
  }
}

// --- Aircraft Tracker (ICAO state, CPR pairing, trails, TTL expiry) ---

export class AdsbTracker {
  constructor({ ttlMs = 90_000, maxTrail = 120 } = {}) {
    this.ttlMs = ttlMs;
    this.maxTrail = maxTrail;
    this._map = new Map();
  }

  clear() {
    this._map.clear();
  }

  clearTrails() {
    for (const ac of this._map.values()) {
      ac.trail = ac.lat !== null && ac.lon !== null
        ? [{ lat: ac.lat, lon: ac.lon, alt: ac.altitudeFt, t: ac.lastSeen }]
        : [];
    }
  }

  update(frame, now = frame?.timestamp ?? Date.now()) {
    if (!frame || !frame.icao) return null;
    let ac = this._map.get(frame.icao);
    if (!ac) {
      ac = {
        icao: frame.icao,
        callsign: "",
        category: "",
        altitudeFt: null,
        lat: null,
        lon: null,
        speedKt: null,
        headingDeg: null,
        vrateFpm: null,
        frames: 0,
        fixes: 0, // positions received
        lastSeen: now,
        trail: [],
        _cprEven: null,
        _cprOdd: null,
      };
      this._map.set(frame.icao, ac);
    }

    ac.frames += 1;
    ac.lastSeen = now;

    if (frame.kind === "identification") {
      if (frame.callsign) ac.callsign = frame.callsign;
      if (frame.category) ac.category = frame.category;
    } else if (frame.kind === "velocity") {
      if (typeof frame.speedKt === "number") ac.speedKt = frame.speedKt;
      if (typeof frame.headingDeg === "number") ac.headingDeg = frame.headingDeg;
      if (typeof frame.vrateFpm === "number") ac.vrateFpm = frame.vrateFpm;
    } else if (frame.kind === "position") {
      if (typeof frame.altitudeFt === "number") ac.altitudeFt = frame.altitudeFt;
      const isOdd = frame.cprF === 1;
      const cprObj = { cprLat: frame.cprLat, cprLon: frame.cprLon, t: now };
      if (isOdd) ac._cprOdd = cprObj;
      else ac._cprEven = cprObj;

      let pos = null;
      if (ac._cprEven && ac._cprOdd && Math.abs(ac._cprEven.t - ac._cprOdd.t) <= 10_000) {
        pos = decodeCprGlobal(ac._cprEven, ac._cprOdd, isOdd);
      }
      if (!pos && ac.lat !== null && ac.lon !== null) {
        // A single frame is ambiguous every ~6 degrees, so it can only refine a known
        // position. The first fix always needs an even/odd pair, wherever the receiver is.
        pos = decodeCprLocal(frame.cprLat, frame.cprLon, isOdd, ac.lat, ac.lon);
      }

      if (pos) {
        ac.lat = pos.lat;
        ac.lon = pos.lon;
        ac.fixes += 1;
        const lastPt = ac.trail[ac.trail.length - 1];
        if (
          !lastPt ||
          Math.abs(lastPt.lat - pos.lat) > 0.0002 ||
          Math.abs(lastPt.lon - pos.lon) > 0.0002
        ) {
          ac.trail.push({ lat: pos.lat, lon: pos.lon, alt: ac.altitudeFt, t: now });
          if (ac.trail.length > this.maxTrail) {
            ac.trail.splice(0, ac.trail.length - this.maxTrail);
          }
        }
      }
    }

    return ac;
  }

  prune(now = Date.now()) {
    for (const [icao, ac] of this._map.entries()) {
      if (now - ac.lastSeen > this.ttlMs) {
        this._map.delete(icao);
      }
    }
  }

  getAircraft(now = Date.now()) {
    this.prune(now);
    return Array.from(this._map.values())
      .map((ac) => ({
        icao: ac.icao,
        callsign: ac.callsign,
        category: ac.category,
        altitudeFt: ac.altitudeFt,
        lat: ac.lat,
        lon: ac.lon,
        speedKt: ac.speedKt,
        headingDeg: ac.headingDeg,
        vrateFpm: ac.vrateFpm,
        frames: ac.frames,
        lastSeen: ac.lastSeen,
        trail: ac.trail,
      }))
      .sort((a, b) => b.lastSeen - a.lastSeen);
  }

  get size() {
    return this._map.size;
  }
}
