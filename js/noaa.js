// Live NOAA APT (137 MHz) Weather Satellite Decoder & Encoder (RX-only)
// 2400 Hz AM subcarrier -> 4160 px/s -> 2080 px/line (2 lines/sec) with Sync A & Sync B lock

export const NOAA_LINE_WIDTH = 2080;
export const NOAA_PIXEL_RATE = 4160; // 2080 px * 2 lines/sec
export const NOAA_CARRIER_HZ = 2400;
export const NOAA_FREQS_HZ = Object.freeze([137_100_000, 137_620_000, 137_912_500]);

// Official NOAA APT line layout (total = 2080 px):
// Sync A (39) + Space A (47) + Ch A (909) + Tele A (45) + Sync B (39) + Space B (47) + Ch B (909) + Tele B (45)
export const NOAA_SYNC_A_LEN = 39;
export const NOAA_SPACE_LEN = 47;
export const NOAA_CH_LEN = 909;
export const NOAA_TELE_LEN = 45;
export const NOAA_CH_A_START = 86;   // 39 + 47
export const NOAA_SYNC_B_START = 1040;
export const NOAA_CH_B_START = 1126; // 1040 + 39 + 47

// Official Sync A (1040 Hz, 7 cycles: 4 black + 7*(2 white, 2 black) + 7 black = 39 px)
export const SYNC_A_PATTERN = Object.freeze([
  0, 0, 0, 0,
  1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0,
  0, 0, 0, 0, 0, 0, 0,
]);

// Official Sync B (832 Hz, 7 cycles: 4 black + 7*(3 white, 2 black) = 39 px)
export const SYNC_B_PATTERN = Object.freeze([
  0, 0, 0, 0,
  1, 1, 1, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0, 0,
]);

function makeNormalizedTemplate(bits) {
  const arr = new Float32Array(bits.length);
  let mean = 0;
  for (let i = 0; i < bits.length; i++) mean += bits[i];
  mean /= bits.length;
  let norm2 = 0;
  for (let i = 0; i < bits.length; i++) {
    arr[i] = bits[i] - mean;
    norm2 += arr[i] * arr[i];
  }
  const inv = 1 / Math.sqrt(norm2 || 1);
  for (let i = 0; i < bits.length; i++) arr[i] *= inv;
  return arr;
}

const SYNC_A_TPL = makeNormalizedTemplate(SYNC_A_PATTERN);
const SYNC_B_TPL = makeNormalizedTemplate(SYNC_B_PATTERN);

function correlateTemplate(buf, offset, tpl) {
  const n = tpl.length;
  if (offset < 0 || offset + n > buf.length) return -1;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += buf[offset + i];
  mean /= n;
  let dot = 0;
  let varSum = 0;
  for (let i = 0; i < n; i++) {
    const d = buf[offset + i] - mean;
    dot += d * tpl[i];
    varSum += d * d;
  }
  if (varSum < 1e-9) return 0;
  return dot / Math.sqrt(varSum);
}

class ComplexBiquad {
  constructor() {
    this.b0 = 1;
    this.b1 = 0;
    this.b2 = 0;
    this.a1 = 0;
    this.a2 = 0;
    this._sr = 0;
    this._fc = 0;
    this.reset();
  }

  configure(cutoffHz, sampleRate, q = 0.70710678) {
    if (this._sr === sampleRate && this._fc === cutoffHz) return;
    this._sr = sampleRate;
    this._fc = cutoffHz;
    const fc = Math.max(100, Math.min(sampleRate * 0.45, cutoffHz));
    const w0 = (2 * Math.PI * fc) / sampleRate;
    const cosW = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const invA0 = 1 / (1 + alpha);
    this.b0 = ((1 - cosW) * 0.5) * invA0;
    this.b1 = (1 - cosW) * invA0;
    this.b2 = this.b0;
    this.a1 = (-2 * cosW) * invA0;
    this.a2 = (1 - alpha) * invA0;
  }

  reset() {
    this.x1I = 0;
    this.x2I = 0;
    this.y1I = 0;
    this.y2I = 0;
    this.x1Q = 0;
    this.x2Q = 0;
    this.y1Q = 0;
    this.y2Q = 0;
  }

  processI(x) {
    const y = this.b0 * x + this.b1 * this.x1I + this.b2 * this.x2I - this.a1 * this.y1I - this.a2 * this.y2I;
    this.x2I = this.x1I;
    this.x1I = x;
    this.y2I = this.y1I;
    this.y1I = y;
    return y;
  }

  processQ(x) {
    const y = this.b0 * x + this.b1 * this.x1Q + this.b2 * this.x2Q - this.a1 * this.y1Q - this.a2 * this.y2Q;
    this.x2Q = this.x1Q;
    this.x1Q = x;
    this.y2Q = this.y1Q;
    this.y1Q = y;
    return y;
  }
}

/**
 * Live NOAA APT Decoder.
 * Demodulates 2400 Hz AM subcarrier, resamples to 4160 px/s, correlates Sync A/B,
 * and emits normalized 2080-pixel lines (Uint8Array).
 */
export class NoaaAptDecoder {
  constructor() {
    this._bq1 = new ComplexBiquad();
    this._bq2 = new ComplexBiquad();
    this.reset();
  }

  reset() {
    this._ncoPhase = 0;
    this._bq1.reset();
    this._bq2.reset();

    // Resampler state (audioRate -> 4160 Hz)
    this._resampPos = 0;
    this._prevEnv = 0;

    // Rolling 4160 Hz envelope buffer
    this._buf = new Float32Array(NOAA_LINE_WIDTH * 4);
    this._bufLen = 0;

    // Sync tracking state
    this.synced = false;
    this.linesDecoded = 0;
    this.lastCorr = 0;
    this._missCount = 0;

    // Running envelope min/max for smooth normalization
    this._envMin = 0.05;
    this._envMax = 0.85;
    this._envInit = false;
  }

  getStatus() {
    return {
      synced: this.synced,
      linesDecoded: this.linesDecoded,
      lastCorr: this.lastCorr,
    };
  }

  _appendPixel(val) {
    if (this._bufLen >= this._buf.length) {
      // Shift left by one line to keep bounded memory
      const drop = NOAA_LINE_WIDTH;
      this._buf.copyWithin(0, drop, this._bufLen);
      this._bufLen -= drop;
    }
    this._buf[this._bufLen++] = val;
  }

  _normalizeLine(startIdx) {
    // Estimate min/max from line (and Sync A black/white pulses)
    let minV = Infinity;
    let maxV = -Infinity;
    for (let i = 0; i < NOAA_LINE_WIDTH; i++) {
      const v = this._buf[startIdx + i];
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    if (!this._envInit) {
      this._envMin = minV;
      this._envMax = Math.max(minV + 0.05, maxV);
      this._envInit = true;
    } else {
      this._envMin = this._envMin * 0.75 + minV * 0.25;
      this._envMax = this._envMax * 0.75 + maxV * 0.25;
    }
    const span = Math.max(1e-4, this._envMax - this._envMin);
    const out = new Uint8Array(NOAA_LINE_WIDTH);
    for (let i = 0; i < NOAA_LINE_WIDTH; i++) {
      const n = ((this._buf[startIdx + i] - this._envMin) / span) * 255;
      out[i] = n < 0 ? 0 : n > 255 ? 255 : Math.round(n);
    }
    return out;
  }

  _extractLines(linesOut) {
    while (true) {
      if (!this.synced) {
        // Need at least one full line + search margin
        if (this._bufLen < NOAA_LINE_WIDTH + 64) break;
        const maxSearch = this._bufLen - NOAA_LINE_WIDTH;
        let bestIdx = -1;
        let bestScore = -1;

        for (let i = 0; i <= maxSearch; i++) {
          const cA = correlateTemplate(this._buf, i, SYNC_A_TPL);
          if (cA < 0.48) continue;
          const cB = correlateTemplate(this._buf, i + NOAA_SYNC_B_START, SYNC_B_TPL);
          const score = 0.6 * cA + 0.4 * cB;
          if (score > bestScore) {
            bestScore = score;
            bestIdx = i;
          }
        }

        if (bestIdx >= 0 && bestScore >= 0.58) {
          this.synced = true;
          this.lastCorr = bestScore;
          this._missCount = 0;
          const line = this._normalizeLine(bestIdx);
          this.linesDecoded++;
          linesOut.push({ line, lineNumber: this.linesDecoded, corr: bestScore, synced: true });
          const consume = bestIdx + NOAA_LINE_WIDTH;
          this._buf.copyWithin(0, consume, this._bufLen);
          this._bufLen -= consume;
        } else {
          // Discard searched prefix so we don't re-scan old noise
          const drop = Math.max(1, maxSearch);
          this._buf.copyWithin(0, drop, this._bufLen);
          this._bufLen -= drop;
          break;
        }
      } else {
        // Locked: next Sync A should be right near index 0 (search ±24 px window)
        const win = 24;
        if (this._bufLen < NOAA_LINE_WIDTH + win) break;
        let bestIdx = 0;
        let bestScore = -1;
        for (let i = 0; i <= win * 2 && i + NOAA_LINE_WIDTH <= this._bufLen; i++) {
          const cA = correlateTemplate(this._buf, i, SYNC_A_TPL);
          const cB = correlateTemplate(this._buf, i + NOAA_SYNC_B_START, SYNC_B_TPL);
          const score = 0.6 * cA + 0.4 * cB;
          if (score > bestScore) {
            bestScore = score;
            bestIdx = i;
          }
        }

        if (bestScore >= 0.42) {
          this.lastCorr = bestScore;
          this._missCount = 0;
          const line = this._normalizeLine(bestIdx);
          this.linesDecoded++;
          linesOut.push({ line, lineNumber: this.linesDecoded, corr: bestScore, synced: true });
          const consume = bestIdx + NOAA_LINE_WIDTH;
          this._buf.copyWithin(0, consume, this._bufLen);
          this._bufLen -= consume;
        } else {
          this._missCount++;
          if (this._missCount >= 4) {
            this.synced = false;
            this.lastCorr = bestScore;
          } else {
            // Emit line at nominal offset 0 during brief fade
            const line = this._normalizeLine(0);
            this.linesDecoded++;
            linesOut.push({ line, lineNumber: this.linesDecoded, corr: bestScore, synced: true });
            this._buf.copyWithin(0, NOAA_LINE_WIDTH, this._bufLen);
            this._bufLen -= NOAA_LINE_WIDTH;
          }
        }
      }
    }
  }

  /**
   * Process demodulated FM audio at sampleRate (typically 48 kHz or 24 kHz).
   * Returns { lines: Array<{line: Uint8Array, lineNumber, corr, synced}>, status }
   */
  processAudio(samples, sampleRate = 48_000) {
    const lines = [];
    if (!samples || !samples.length || !sampleRate) {
      return { lines, status: this.getStatus() };
    }

    const twoPi = 2 * Math.PI;
    const ncoStep = (twoPi * NOAA_CARRIER_HZ) / sampleRate;
    // 4th-order Butterworth LPF at 1950 Hz (< 2080 Hz) removes 4800 Hz double-carrier image
    this._bq1.configure(1950, sampleRate, 0.5411961);
    this._bq2.configure(1950, sampleRate, 1.3065630);

    const stepIn = sampleRate / NOAA_PIXEL_RATE;
    let phase = this._ncoPhase;
    let pos = this._resampPos;
    let prevEnv = this._prevEnv;

    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const cosP = Math.cos(phase);
      const sinP = Math.sin(phase);
      phase += ncoStep;
      if (phase >= twoPi) phase -= twoPi;

      const fI = this._bq2.processI(this._bq1.processI(s * cosP * 2));
      const fQ = this._bq2.processQ(this._bq1.processQ(-s * sinP * 2));
      const env = Math.hypot(fI, fQ);

      while (pos <= 1) {
        const interp = prevEnv + (env - prevEnv) * pos;
        this._appendPixel(interp);
        pos += stepIn;
      }
      pos -= 1;
      prevEnv = env;
    }

    this._ncoPhase = phase;
    this._resampPos = pos;
    this._prevEnv = prevEnv;

    this._extractLines(lines);
    return { lines, status: this.getStatus() };
  }
}

/**
 * Render a 2080-pixel NOAA APT line to RGBA using one of 3 palettes:
 *  - "bw": Original P&B (Channel A visible + Channel B IR)
 *  - "msa": Falsa Cor MSA (ocean blue, land green/ochre, clouds white from Ch A + Ch B)
 *  - "thermal": Térmico IR (false-color cloud-top temperature map on Channel B)
 */
export function renderNoaaLineRgba(line2080, palette = "bw") {
  const rgba = new Uint8ClampedArray(NOAA_LINE_WIDTH * 4);
  if (!line2080 || line2080.length < NOAA_LINE_WIDTH) return rgba;

  for (let x = 0; x < NOAA_LINE_WIDTH; x++) {
    const v = line2080[x];
    let r = v;
    let g = v;
    let b = v;

    if (palette === "msa") {
      if (x >= NOAA_CH_A_START && x < NOAA_CH_A_START + NOAA_CH_LEN) {
        const vis = v;
        const ir = line2080[x + NOAA_SYNC_B_START];
        // Clouds: bright in visible AND bright (cold) in IR
        const cloudScore = (vis * 0.55 + ir * 0.45) / 255;
        if (cloudScore > 0.72 || (vis > 195 && ir > 160)) {
          const c = Math.min(255, Math.round(205 + (cloudScore - 0.6) * 130));
          r = c;
          g = c;
          b = Math.min(255, c + 6);
        } else if (vis < 95) {
          // Ocean: deep blue
          const t = vis / 95;
          r = Math.round(14 + t * 24);
          g = Math.round(52 + t * 56);
          b = Math.round(118 + t * 62);
        } else {
          // Land: green to warm ochre
          const t = Math.min(1, (vis - 95) / 110);
          r = Math.round(48 + t * 124);
          g = Math.round(118 + t * 44);
          b = Math.round(56 + t * 34);
        }
      } else if (x >= NOAA_CH_B_START && x < NOAA_CH_B_START + NOAA_CH_LEN) {
        // Subtle cool-gray IR reference on right half
        r = Math.round(v * 0.92);
        g = Math.round(v * 0.96);
        b = Math.min(255, Math.round(v * 1.04));
      }
    } else if (palette === "thermal") {
      if (x >= NOAA_CH_B_START && x < NOAA_CH_B_START + NOAA_CH_LEN) {
        // False-color meteorological IR enhancement (warmer = dark blue/gray, colder cloud tops = cyan -> green -> yellow -> red -> magenta)
        if (v < 90) {
          const t = v / 90;
          r = Math.round(14 + t * 26);
          g = Math.round(24 + t * 56);
          b = Math.round(62 + t * 92);
        } else if (v < 145) {
          const t = (v - 90) / 55;
          r = Math.round(40 - t * 20);
          g = Math.round(80 + t * 125);
          b = Math.round(154 + t * 60);
        } else if (v < 190) {
          const t = (v - 145) / 45;
          r = Math.round(20 + t * 225);
          g = Math.round(205 + t * 35);
          b = Math.round(214 - t * 184);
        } else if (v < 225) {
          const t = (v - 190) / 35;
          r = 245;
          g = Math.round(240 - t * 195);
          b = Math.round(30 - t * 10);
        } else {
          const t = (v - 225) / 30;
          r = Math.round(245 - t * 25);
          g = Math.round(45 - t * 15);
          b = Math.round(20 + t * 215);
        }
      }
    }

    const o = x * 4;
    rgba[o] = r;
    rgba[o + 1] = g;
    rgba[o + 2] = b;
    rgba[o + 3] = 255;
  }
  return rgba;
}

/**
 * Build a synthetic realistic satellite pass line (Channel A visible + Channel B IR)
 * with coastline, ocean, land, and swirling cloud formations for Demo mode.
 */
export function generateNoaaDemoPassLine(lineIndex) {
  const chA = new Uint8Array(NOAA_CH_LEN);
  const chB = new Uint8Array(NOAA_CH_LEN);
  const y = lineIndex * 0.055;

  for (let i = 0; i < NOAA_CH_LEN; i++) {
    const nx = i / NOAA_CH_LEN; // 0..1 west to east
    // Stylized South American Atlantic coastline curve
    const coastX = 0.52 + 0.14 * Math.sin(y * 0.7) + 0.05 * Math.cos(y * 1.9 + nx * 3);
    const isOcean = nx > coastX;

    // Swirling frontal cloud band
    const cloudWave =
      Math.sin(nx * 7.5 + y * 1.1) * 0.5 +
      Math.cos(nx * 14.0 - y * 1.6) * 0.3 +
      Math.sin((nx + y * 0.35) * 19.0) * 0.2;
    const isCloud = cloudWave > 0.42;
    const deepCloud = cloudWave > 0.68;

    let vis, ir;
    if (deepCloud) {
      vis = 235 + Math.round((cloudWave - 0.68) * 50);
      ir = 225 + Math.round((cloudWave - 0.68) * 75);
    } else if (isCloud) {
      vis = 185 + Math.round((cloudWave - 0.42) * 180);
      ir = 155 + Math.round((cloudWave - 0.42) * 240);
    } else if (isOcean) {
      const ripple = Math.sin(nx * 40 + y * 4) * 6;
      vis = Math.round(48 + ripple);
      ir = Math.round(74 + ripple * 0.5);
    } else {
      const terrain = Math.sin(nx * 24 + y * 2.2) * 18 + Math.cos(nx * 53 - y * 3.1) * 10;
      vis = Math.round(128 + terrain);
      ir = Math.round(92 + terrain * 0.5);
    }

    chA[i] = vis < 0 ? 0 : vis > 255 ? 255 : vis;
    chB[i] = ir < 0 ? 0 : ir > 255 ? 255 : ir;
  }
  return { chA, chB };
}

/**
 * Encode one standard 2080-pixel NOAA APT line (0.5 s) AM-modulated onto a 2400 Hz carrier.
 * Optional state object { phase } preserves carrier phase across consecutive lines.
 */
export function encodeNoaaAptLine(chAPixels, chBPixels, sampleRate = 48_000, state = null) {
  const line = new Uint8Array(NOAA_LINE_WIDTH);

  // Sync A (39 px)
  for (let i = 0; i < NOAA_SYNC_A_LEN; i++) {
    line[i] = SYNC_A_PATTERN[i] ? 244 : 11;
  }
  // Space A (47 px, dark)
  for (let i = 0; i < NOAA_SPACE_LEN; i++) {
    line[39 + i] = 14;
  }
  // Channel A (909 px)
  for (let i = 0; i < NOAA_CH_LEN; i++) {
    line[NOAA_CH_A_START + i] = chAPixels && i < chAPixels.length ? chAPixels[i] : 128;
  }
  // Telemetry A (45 px)
  const wedgeA = state && Number.isFinite(state.lineIndex) ? ((state.lineIndex >> 3) % 8) * 32 + 16 : 128;
  for (let i = 0; i < NOAA_TELE_LEN; i++) {
    line[995 + i] = wedgeA;
  }

  // Sync B (39 px)
  for (let i = 0; i < NOAA_SYNC_A_LEN; i++) {
    line[NOAA_SYNC_B_START + i] = SYNC_B_PATTERN[i] ? 244 : 11;
  }
  // Space B (47 px, bright)
  for (let i = 0; i < NOAA_SPACE_LEN; i++) {
    line[NOAA_SYNC_B_START + 39 + i] = 240;
  }
  // Channel B (909 px)
  for (let i = 0; i < NOAA_CH_LEN; i++) {
    line[NOAA_CH_B_START + i] = chBPixels && i < chBPixels.length ? chBPixels[i] : 128;
  }
  // Telemetry B (45 px)
  const wedgeB = state && Number.isFinite(state.lineIndex) ? (240 - ((state.lineIndex >> 3) % 8) * 32) : 128;
  for (let i = 0; i < NOAA_TELE_LEN; i++) {
    line[2035 + i] = wedgeB;
  }

  const numSamples = Math.round(sampleRate * 0.5); // 2 lines/sec
  const out = new Float32Array(numSamples);
  const twoPi = 2 * Math.PI;
  const step = (twoPi * NOAA_CARRIER_HZ) / sampleRate;
  let phase = state && Number.isFinite(state.phase) ? state.phase : 0;

  for (let i = 0; i < numSamples; i++) {
    const pxFloat = (i / numSamples) * NOAA_LINE_WIDTH;
    const p0 = Math.min(NOAA_LINE_WIDTH - 1, Math.floor(pxFloat));
    const p1 = Math.min(NOAA_LINE_WIDTH - 1, p0 + 1);
    const frac = pxFloat - p0;
    const val = (line[p0] + (line[p1] - line[p0]) * frac) / 255;
    // AM modulation onto 2400 Hz carrier (8%..92% depth, matching real APT envelope)
    const amp = 0.08 + 0.84 * val;
    out[i] = Math.sin(phase) * amp;
    phase += step;
    if (phase >= twoPi) phase -= twoPi;
  }

  if (state) {
    state.phase = phase;
    if (Number.isFinite(state.lineIndex)) state.lineIndex++;
  }
  return out;
}
