// Live Audio-to-Image SSTV Decoder & Encoder (RX-only)
// Supports Martin M1/M2, Scottie S1/S2, Robot 36, and PD120 (ISS standard)

export const SSTV_MODES = Object.freeze({
  martin1: Object.freeze({
    key: "martin1",
    name: "Martin M1",
    vis: 44,
    width: 320,
    height: 256,
    colorSpace: "GBR",
    syncMs: 4.862,
    porchMs: 0.572,
    sepMs: 0.572,
    scanMs: 146.432,
    lineMs: 446.446,
  }),
  martin2: Object.freeze({
    key: "martin2",
    name: "Martin M2",
    vis: 40,
    width: 320,
    height: 256,
    colorSpace: "GBR",
    syncMs: 4.862,
    porchMs: 0.572,
    sepMs: 0.572,
    scanMs: 73.216,
    lineMs: 226.798,
  }),
  scottie1: Object.freeze({
    key: "scottie1",
    name: "Scottie S1",
    vis: 60,
    width: 320,
    height: 256,
    colorSpace: "GBR",
    initialSyncMs: 9.0,
    syncMs: 9.0,
    porchMs: 1.5,
    sepMs: 1.5,
    scanMs: 138.240,
    lineMs: 428.220,
  }),
  scottie2: Object.freeze({
    key: "scottie2",
    name: "Scottie S2",
    vis: 56,
    width: 320,
    height: 256,
    colorSpace: "GBR",
    initialSyncMs: 9.0,
    syncMs: 9.0,
    porchMs: 1.5,
    sepMs: 1.5,
    scanMs: 88.064,
    lineMs: 277.692,
  }),
  robot36: Object.freeze({
    key: "robot36",
    name: "Robot 36",
    vis: 8,
    width: 320,
    height: 240,
    colorSpace: "YCbCr-R36",
    syncMs: 9.0,
    porchMs: 3.0,
    yScanMs: 88.0,
    sepMs: 4.5,
    chromaPorchMs: 1.5,
    chromaScanMs: 44.0,
    lineMs: 150.0,
  }),
  pd120: Object.freeze({
    key: "pd120",
    name: "PD120 (ISS)",
    vis: 95,
    width: 640,
    height: 496,
    colorSpace: "YCbCr-PD",
    syncMs: 20.0,
    porchMs: 2.08,
    scanMs: 121.6,
    lineMs: 508.48,
  }),
});

export const VIS_TO_MODE = Object.freeze({
  44: "martin1",
  40: "martin2",
  60: "scottie1",
  56: "scottie2",
  8: "robot36",
  95: "pd120",
});

// The ISS sent its images in 145.800 MHz for years; the 2026 series were in 437.550 MHz
export const SSTV_ISS_FREQ_HZ = 437_550_000;
export const SSTV_FREQS_HZ = Object.freeze([SSTV_ISS_FREQ_HZ, 145_800_000, 437_625_000]);

function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function freqToByte(hz) {
  const v = ((hz - 1500) / 800) * 255;
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function byteToFreq(b) {
  return 1500 + (Math.max(0, Math.min(255, b)) / 255) * 800;
}

function yCbCrToRgb(y, cb, cr) {
  const dCb = cb - 128;
  const dCr = cr - 128;
  const r = clampByte(y + 1.402 * dCr);
  const g = clampByte(y - 0.344136 * dCb - 0.714136 * dCr);
  const b = clampByte(y + 1.772 * dCb);
  return [r, g, b];
}

function rgbToYCbCr(r, g, b) {
  const y = clampByte(0.299 * r + 0.587 * g + 0.114 * b);
  const cb = clampByte(128 - 0.168736 * r - 0.331264 * g + 0.5 * b);
  const cr = clampByte(128 + 0.5 * r - 0.418688 * g - 0.081312 * b);
  return [y, cb, cr];
}

// 2nd-order Butterworth complex low-pass filter for quadrature baseband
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
    const fc = Math.max(50, Math.min(sampleRate * 0.45, cutoffHz));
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
 * Live Audio-to-Image SSTV Decoder.
 * Processes demodulated audio blocks (48 kHz or 12 kHz) and emits RGBA rows line-by-line.
 */
export class SstvDecoder {
  constructor(options = {}) {
    this.manualMode = options.manualMode || "auto"; // "auto" or key in SSTV_MODES
    this.slantPct = Number.isFinite(options.slantPct) ? options.slantPct : 0;
    this._bq1 = new ComplexBiquad();
    this._bq2 = new ComplexBiquad();
    this.reset();
  }

  setManualMode(modeKey) {
    const next = modeKey && SSTV_MODES[modeKey] ? modeKey : "auto";
    if (next !== this.manualMode) {
      this.manualMode = next;
      if (next !== "auto" && this.state === "idle") {
        // Stay idle until sync pulse triggers reception in manual mode
      }
    }
  }

  setSlantPct(pct) {
    if (!Number.isFinite(pct)) return;
    this.slantPct = Math.max(-2, Math.min(2, pct));
  }

  reset() {
    this.state = "idle"; // "idle" | "vis" | "receiving" | "complete"
    this.modeKey = null;
    this.visCode = null;
    this.line = 0;
    this.totalLines = 0;
    this.width = 0;
    this.height = 0;

    // Quadrature discriminator state (centered at 1700 Hz, decimated to ~12 kHz)
    this._ncoPhase = 0;
    this._decAccI = 0;
    this._decAccQ = 0;
    this._decCount = 0;
    this._prevI = 1;
    this._prevQ = 0;
    this._bq1.reset();
    this._bq2.reset();
    this._effRate = 12_000;

    // VIS state machine
    this._visPhase = "WAIT_LEADER1";
    this._visCount = 0;
    this._visMiss = 0;
    this._visBitIdx = 0;
    this._visBitSample = 0;
    this._visBitSum = 0;
    this._visBitCount = 0;
    this._visBits = 0;

    // Manual sync trigger counter
    this._manualSyncCount = 0;

    // Line sample buffer for current line (instantaneous freq in Hz)
    this._lineBuf = new Float32Array(12_000);
    this._lineLen = 0;
    this._skipSamples = 0;
    this._txLineIndex = 0;
    this._lineTargetFloat = 0;
    this._lineCarry = 0;

    // Robot 36 even-line buffer
    this._r36EvenY = null;
    this._r36EvenCr = null;
  }

  getStatus() {
    const mode = this.modeKey ? SSTV_MODES[this.modeKey] : null;
    return {
      state: this.state,
      modeKey: this.modeKey,
      modeName: mode ? mode.name : null,
      visCode: this.visCode,
      line: this.line,
      totalLines: this.totalLines,
      width: this.width,
      height: this.height,
      manualMode: this.manualMode,
      slantPct: this.slantPct,
    };
  }

  _startMode(modeKey, visCode = null, rate = this._effRate) {
    const mode = SSTV_MODES[modeKey];
    if (!mode) return;
    this.state = "receiving";
    this.modeKey = modeKey;
    this.visCode = visCode;
    this.line = 0;
    this.totalLines = mode.height;
    this.width = mode.width;
    this.height = mode.height;
    this._txLineIndex = 0;
    this._lineLen = 0;
    this._lineCarry = 0;
    this._r36EvenY = null;
    this._r36EvenCr = null;

    // Scottie modes have an initial 9.0 ms sync pulse right after VIS stop bit
    if (mode.initialSyncMs && visCode !== null) {
      this._skipSamples = Math.round((mode.initialSyncMs * 0.001) * rate);
    } else {
      this._skipSamples = 0;
    }

    const maxLineSamples = Math.ceil(((mode.lineMs * 1.05) * 0.001) * rate) + 64;
    if (this._lineBuf.length < maxLineSamples) {
      this._lineBuf = new Float32Array(maxLineSamples);
    }
  }

  _sampleSegmentAvg(buf, len, startMs, durMs, width, rate) {
    const out = new Uint8Array(width);
    const scale = 1 + this.slantPct * 0.01;
    const sStart = (startMs * scale * 0.001) * rate;
    const sDur = (durMs * scale * 0.001) * rate;
    const pxStep = sDur / width;

    for (let x = 0; x < width; x++) {
      const a = sStart + x * pxStep;
      const b = a + pxStep;
      const i0 = Math.max(0, Math.min(len - 1, Math.floor(a)));
      const i1 = Math.max(i0, Math.min(len - 1, Math.floor(b)));
      let sum = 0;
      let cnt = 0;
      for (let i = i0; i <= i1; i++) {
        sum += buf[i];
        cnt++;
      }
      out[x] = freqToByte(cnt > 0 ? sum / cnt : 1500);
    }
    return out;
  }

  _decodeCurrentLine(rate, rowsOut) {
    const mode = SSTV_MODES[this.modeKey];
    if (!mode) return;
    const buf = this._lineBuf;
    const len = this._lineLen;
    const w = mode.width;

    if (mode.colorSpace === "GBR") {
      let gStart, bStart, rStart;
      if (mode.key.startsWith("martin")) {
        gStart = mode.syncMs + mode.porchMs;
        bStart = gStart + mode.scanMs + mode.sepMs;
        rStart = bStart + mode.scanMs + mode.sepMs;
      } else {
        // Scottie: sep(1.5) -> G -> sep(1.5) -> B -> sync(9.0) -> porch(1.5) -> R
        gStart = mode.sepMs;
        bStart = gStart + mode.scanMs + mode.sepMs;
        rStart = bStart + mode.scanMs + mode.syncMs + mode.porchMs;
      }
      const gRow = this._sampleSegmentAvg(buf, len, gStart, mode.scanMs, w, rate);
      const bRow = this._sampleSegmentAvg(buf, len, bStart, mode.scanMs, w, rate);
      const rRow = this._sampleSegmentAvg(buf, len, rStart, mode.scanMs, w, rate);
      const rgba = new Uint8ClampedArray(w * 4);
      for (let x = 0; x < w; x++) {
        const o = x * 4;
        rgba[o] = rRow[x];
        rgba[o + 1] = gRow[x];
        rgba[o + 2] = bRow[x];
        rgba[o + 3] = 255;
      }
      rowsOut.push({
        line: this.line,
        totalLines: mode.height,
        width: w,
        height: mode.height,
        modeKey: mode.key,
        modeName: mode.name,
        visCode: this.visCode,
        rgba,
      });
      this.line++;
    } else if (mode.colorSpace === "YCbCr-R36") {
      const yStart = mode.syncMs + mode.porchMs;
      const cStart = yStart + mode.yScanMs + mode.sepMs + mode.chromaPorchMs;
      const yRow = this._sampleSegmentAvg(buf, len, yStart, mode.yScanMs, w, rate);
      const cRow = this._sampleSegmentAvg(buf, len, cStart, mode.chromaScanMs, w, rate);

      if ((this._txLineIndex & 1) === 0) {
        this._r36EvenY = yRow;
        this._r36EvenCr = cRow;
      } else {
        const evenY = this._r36EvenY || yRow;
        const evenCr = this._r36EvenCr || new Uint8Array(w).fill(128);
        const oddCb = cRow;

        // Emit even row (line - 1) and odd row (line) with full Cr + Cb
        const rgbaEven = new Uint8ClampedArray(w * 4);
        const rgbaOdd = new Uint8ClampedArray(w * 4);
        for (let x = 0; x < w; x++) {
          const [re, ge, be] = yCbCrToRgb(evenY[x], oddCb[x], evenCr[x]);
          const [ro, go, bo] = yCbCrToRgb(yRow[x], oddCb[x], evenCr[x]);
          const o = x * 4;
          rgbaEven[o] = re;
          rgbaEven[o + 1] = ge;
          rgbaEven[o + 2] = be;
          rgbaEven[o + 3] = 255;
          rgbaOdd[o] = ro;
          rgbaOdd[o + 1] = go;
          rgbaOdd[o + 2] = bo;
          rgbaOdd[o + 3] = 255;
        }
        rowsOut.push({
          line: this.line,
          totalLines: mode.height,
          width: w,
          height: mode.height,
          modeKey: mode.key,
          modeName: mode.name,
          visCode: this.visCode,
          rgba: rgbaEven,
        });
        this.line++;
        if (this.line < mode.height) {
          rowsOut.push({
            line: this.line,
            totalLines: mode.height,
            width: w,
            height: mode.height,
            modeKey: mode.key,
            modeName: mode.name,
            visCode: this.visCode,
            rgba: rgbaOdd,
          });
          this.line++;
        }
      }
    } else if (mode.colorSpace === "YCbCr-PD") {
      const y0Start = mode.syncMs + mode.porchMs;
      const crStart = y0Start + mode.scanMs;
      const cbStart = crStart + mode.scanMs;
      const y1Start = cbStart + mode.scanMs;
      const y0 = this._sampleSegmentAvg(buf, len, y0Start, mode.scanMs, w, rate);
      const cr = this._sampleSegmentAvg(buf, len, crStart, mode.scanMs, w, rate);
      const cb = this._sampleSegmentAvg(buf, len, cbStart, mode.scanMs, w, rate);
      const y1 = this._sampleSegmentAvg(buf, len, y1Start, mode.scanMs, w, rate);

      const rgba0 = new Uint8ClampedArray(w * 4);
      const rgba1 = new Uint8ClampedArray(w * 4);
      for (let x = 0; x < w; x++) {
        const [r0, g0, b0] = yCbCrToRgb(y0[x], cb[x], cr[x]);
        const [r1, g1, b1] = yCbCrToRgb(y1[x], cb[x], cr[x]);
        const o = x * 4;
        rgba0[o] = r0;
        rgba0[o + 1] = g0;
        rgba0[o + 2] = b0;
        rgba0[o + 3] = 255;
        rgba1[o] = r1;
        rgba1[o + 1] = g1;
        rgba1[o + 2] = b1;
        rgba1[o + 3] = 255;
      }
      rowsOut.push({
        line: this.line,
        totalLines: mode.height,
        width: w,
        height: mode.height,
        modeKey: mode.key,
        modeName: mode.name,
        visCode: this.visCode,
        rgba: rgba0,
      });
      this.line++;
      if (this.line < mode.height) {
        rowsOut.push({
          line: this.line,
          totalLines: mode.height,
          width: w,
          height: mode.height,
          modeKey: mode.key,
          modeName: mode.name,
          visCode: this.visCode,
          rgba: rgba1,
        });
        this.line++;
      }
    }

    this._txLineIndex++;
    if (this.line >= mode.height) {
      this.state = "complete";
      this._visPhase = "WAIT_LEADER1";
      this._visCount = 0;
    }
  }

  _processFreqSample(freqHz, env, rate, rowsOut) {
    // When actively receiving an image, fill line buffer
    if (this.state === "receiving") {
      if (this._skipSamples > 0) {
        this._skipSamples--;
        return;
      }
      if (this._lineLen < this._lineBuf.length) {
        this._lineBuf[this._lineLen++] = freqHz;
      }
      const mode = SSTV_MODES[this.modeKey];
      const scale = 1 + this.slantPct * 0.01;
      const targetFloat = (mode.lineMs * scale * 0.001) * rate + this._lineCarry;
      const targetInt = Math.floor(targetFloat);
      if (this._lineLen >= targetInt) {
        this._lineCarry = targetFloat - targetInt;
        this._decodeCurrentLine(rate, rowsOut);
        this._lineLen = 0;
      }
      return;
    }

    // Manual mode override: start on any clean 1200 Hz sync pulse (>= 4 ms)
    if (this.manualMode !== "auto" && (this.state === "idle" || this.state === "complete")) {
      if (env > 0.02 && freqHz >= 1100 && freqHz <= 1300) {
        this._manualSyncCount++;
        const minSync = Math.round(0.004 * rate);
        if (this._manualSyncCount >= minSync) {
          this._manualSyncCount = 0;
          this._startMode(this.manualMode, SSTV_MODES[this.manualMode].vis, rate);
          // Pre-fill the sync samples already consumed
          for (let k = 0; k < minSync && k < this._lineBuf.length; k++) {
            this._lineBuf[this._lineLen++] = 1200;
          }
          return;
        }
      } else {
        this._manualSyncCount = 0;
      }
    }

    // VIS Code State Machine (Auto mode, also active after "complete" for next image)
    const isLeader = env > 0.015 && freqHz >= 1780 && freqHz <= 2020;
    const isSync = env > 0.015 && freqHz >= 1100 && freqHz <= 1300;
    const msToSamples = (ms) => Math.round((ms * 0.001) * rate);

    switch (this._visPhase) {
      case "WAIT_LEADER1": {
        if (isLeader) {
          this._visCount++;
          this._visMiss = 0;
          if (this._visCount >= msToSamples(150)) {
            this._visPhase = "IN_LEADER1";
          }
        } else {
          this._visMiss++;
          if (this._visMiss > msToSamples(6)) {
            this._visCount = 0;
            this._visMiss = 0;
          }
        }
        break;
      }
      case "IN_LEADER1": {
        if (isLeader) {
          this._visMiss = 0;
        } else if (isSync) {
          this._visPhase = "IN_BREAK";
          this._visCount = 1;
          this._visMiss = 0;
        } else {
          this._visMiss++;
          if (this._visMiss > msToSamples(12)) {
            this._visPhase = "WAIT_LEADER1";
            this._visCount = 0;
            this._visMiss = 0;
          }
        }
        break;
      }
      case "IN_BREAK": {
        if (isSync) {
          this._visCount++;
          if (this._visCount > msToSamples(35)) {
            this._visPhase = "WAIT_LEADER1";
            this._visCount = 0;
          }
        } else if (isLeader && this._visCount >= msToSamples(4)) {
          this._visPhase = "WAIT_LEADER2";
          this._visCount = 1;
          this._visMiss = 0;
          this.state = "vis";
        } else {
          this._visMiss++;
          if (this._visMiss > msToSamples(6)) {
            this._visPhase = "WAIT_LEADER1";
            this._visCount = 0;
            this.state = this.line > 0 ? "complete" : "idle";
          }
        }
        break;
      }
      case "WAIT_LEADER2": {
        if (isLeader) {
          this._visCount++;
          this._visMiss = 0;
          if (this._visCount >= msToSamples(150)) {
            this._visPhase = "IN_LEADER2";
          }
        } else {
          this._visMiss++;
          if (this._visMiss > msToSamples(8)) {
            this._visPhase = "WAIT_LEADER1";
            this._visCount = 0;
            this.state = this.line > 0 ? "complete" : "idle";
          }
        }
        break;
      }
      case "IN_LEADER2": {
        if (isLeader) {
          this._visMiss = 0;
        } else if (isSync) {
          // VIS start bit (30 ms of 1200 Hz) begins
          this._visPhase = "VIS_START";
          this._visCount = 1;
        } else {
          this._visMiss++;
          if (this._visMiss > msToSamples(12)) {
            this._visPhase = "WAIT_LEADER1";
            this._visCount = 0;
            this.state = this.line > 0 ? "complete" : "idle";
          }
        }
        break;
      }
      case "VIS_START": {
        this._visCount++;
        if (this._visCount >= msToSamples(30)) {
          this._visPhase = "VIS_BITS";
          this._visBitIdx = 0;
          this._visBitSample = 0;
          this._visBitSum = 0;
          this._visBitCount = 0;
          this._visBits = 0;
        }
        break;
      }
      case "VIS_BITS": {
        const bitSamples = msToSamples(30);
        const winStart = Math.floor(bitSamples * 0.25);
        const winEnd = Math.floor(bitSamples * 0.75);
        if (this._visBitSample >= winStart && this._visBitSample < winEnd) {
          this._visBitSum += freqHz;
          this._visBitCount++;
        }
        this._visBitSample++;
        if (this._visBitSample >= bitSamples) {
          const avgHz = this._visBitCount > 0 ? this._visBitSum / this._visBitCount : 1200;
          // 1100 Hz = 1, 1300 Hz = 0
          const bit = avgHz < 1200 ? 1 : 0;
          this._visBits |= bit << this._visBitIdx;
          this._visBitIdx++;
          this._visBitSample = 0;
          this._visBitSum = 0;
          this._visBitCount = 0;
          if (this._visBitIdx >= 8) {
            this._visPhase = "VIS_STOP";
            this._visCount = 0;
          }
        }
        break;
      }
      case "VIS_STOP": {
        this._visCount++;
        if (this._visCount >= msToSamples(30)) {
          const data7 = this._visBits & 0x7f;
          const parityBit = (this._visBits >> 7) & 1;
          let ones = parityBit;
          for (let b = 0; b < 7; b++) ones += (data7 >> b) & 1;
          const parityOk = (ones & 1) === 0;
          const detectedKey = parityOk ? VIS_TO_MODE[data7] : null;
          this._visPhase = "WAIT_LEADER1";
          this._visCount = 0;
          if (detectedKey) {
            const useKey = this.manualMode !== "auto" ? this.manualMode : detectedKey;
            this._startMode(useKey, data7, rate);
          } else {
            this.state = this.line > 0 ? "complete" : "idle";
          }
        }
        break;
      }
    }
  }

  /**
   * Process a block of demodulated mono audio samples.
   * Returns { rows: Array<{line, totalLines, width, height, modeKey, modeName, visCode, rgba}>, status }
   */
  processAudio(samples, sampleRate = 48_000) {
    const rows = [];
    if (!samples || !samples.length || !sampleRate) {
      return { rows, status: this.getStatus() };
    }

    const dec = Math.max(1, Math.round(sampleRate / 12_000));
    const effRate = sampleRate / dec;
    this._effRate = effRate;
    const centerHz = 1700;
    const ncoStep = (2 * Math.PI * centerHz) / sampleRate;
    const twoPi = 2 * Math.PI;
    const freqScale = effRate / twoPi;

    // 4th-order Butterworth complex LPF at 900 Hz (passes 1050-2350 Hz = ±650 Hz around 1700 Hz, rejects 3400 Hz image)
    this._bq1.configure(900, effRate, 0.5411961);
    this._bq2.configure(900, effRate, 1.3065630);

    let phase = this._ncoPhase;
    let accI = this._decAccI;
    let accQ = this._decAccQ;
    let cnt = this._decCount;
    let prevI = this._prevI;
    let prevQ = this._prevQ;

    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const cosP = Math.cos(phase);
      const sinP = Math.sin(phase);
      phase += ncoStep;
      if (phase >= twoPi) phase -= twoPi;

      accI += s * cosP;
      accQ += -s * sinP;
      cnt++;

      if (cnt >= dec) {
        const avgI = (accI / cnt) * 2;
        const avgQ = (accQ / cnt) * 2;
        accI = 0;
        accQ = 0;
        cnt = 0;

        const filtI = this._bq2.processI(this._bq1.processI(avgI));
        const filtQ = this._bq2.processQ(this._bq1.processQ(avgQ));
        const env = Math.hypot(filtI, filtQ);
        const re = filtI * prevI + filtQ * prevQ;
        const im = filtQ * prevI - filtI * prevQ;
        prevI = filtI;
        prevQ = filtQ;
        const dPhase = Math.atan2(im, re);
        const instFreq = centerHz + dPhase * freqScale;

        this._processFreqSample(instFreq, env, effRate, rows);
      }
    }

    this._ncoPhase = phase;
    this._decAccI = accI;
    this._decAccQ = accQ;
    this._decCount = cnt;
    this._prevI = prevI;
    this._prevQ = prevQ;

    return { rows, status: this.getStatus() };
  }
}

/**
 * Generate a recognizable colorful test pattern (SMPTE color bars + Earth horizon)
 * for Demo mode and unit testing.
 */
export function generateSstvTestPattern(width = 320, height = 240) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const bars = [
    [235, 235, 235], // white
    [235, 220, 20],  // yellow
    [20, 220, 235],  // cyan
    [25, 210, 45],   // green
    [220, 35, 220],  // magenta
    [230, 30, 30],   // red
    [30, 60, 235],   // blue
    [20, 20, 25],    // black
  ];
  const barBandEnd = Math.floor(height * 0.45);
  const horizonBase = Math.floor(height * 0.72);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 10;
      let g = 16;
      let b = 34;
      if (y < barBandEnd) {
        const idx = Math.min(bars.length - 1, Math.floor((x / width) * bars.length));
        [r, g, b] = bars[idx];
      } else {
        // Curved Earth horizon seen from ISS
        const nx = (x / width - 0.5) * 2;
        const curveY = horizonBase + nx * nx * (height * 0.14);
        if (y < curveY - 6) {
          // Deep space + subtle star dots
          const star = ((x * 73 + y * 137) % 397) === 0;
          r = star ? 245 : 8;
          g = star ? 245 : 14;
          b = star ? 255 : 32;
        } else if (y < curveY + 4) {
          // Atmospheric cyan-blue glow
          r = 45;
          g = 175;
          b = 245;
        } else {
          // Ocean + stylized continent + clouds
          const wave = Math.sin(x * 0.045) * 18 + Math.cos(y * 0.06) * 12;
          const isLand = x > width * 0.28 && x < width * 0.68 && y > curveY + 12 + wave * 0.4;
          const isCloud = Math.sin(x * 0.08 + y * 0.05) > 0.72;
          if (isCloud) {
            r = 238;
            g = 242;
            b = 248;
          } else if (isLand) {
            r = 68;
            g = 148;
            b = 72;
          } else {
            r = 20;
            g = 78;
            b = 168;
          }
        }
      }
      const o = (y * width + x) * 4;
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = 255;
    }
  }
  return rgba;
}

/**
 * Encode an RGBA image into a phase-continuous SSTV audio waveform (with full VIS header).
 * Used by Demo mode and unit tests.
 */
export function encodeSstvImage(modeKey, width, height, rgbaPixels, sampleRate = 48_000) {
  const mode = SSTV_MODES[modeKey];
  if (!mode) throw new Error(`Unsupported SSTV mode: ${modeKey}`);

  const w = mode.width;
  const h = mode.height;
  const txLines = mode.colorSpace === "YCbCr-PD" ? Math.ceil(h / 2) : h;
  const headerMs = 300 + 10 + 300 + 30 + 8 * 30 + 30 + (mode.initialSyncMs || 0);
  const totalMs = headerMs + txLines * mode.lineMs + 20;
  const totalSamples = Math.ceil((totalMs * 0.001) * sampleRate);
  const out = new Float32Array(totalSamples);

  let idx = 0;
  let phase = 0;
  let fracAcc = 0;
  const twoPi = 2 * Math.PI;

  const emitTone = (freqHz, durMs) => {
    const exact = (durMs * 0.001) * sampleRate + fracAcc;
    const n = Math.floor(exact);
    fracAcc = exact - n;
    const step = (twoPi * freqHz) / sampleRate;
    for (let i = 0; i < n && idx < totalSamples; i++) {
      out[idx++] = Math.sin(phase) * 0.85;
      phase += step;
      if (phase >= twoPi) phase -= twoPi;
    }
  };

  const emitScan = (values, durMs) => {
    const exact = (durMs * 0.001) * sampleRate + fracAcc;
    const n = Math.floor(exact);
    fracAcc = exact - n;
    const len = values.length;
    for (let i = 0; i < n && idx < totalSamples; i++) {
      const px = Math.min(len - 1, Math.floor((i * len) / n));
      const freqHz = byteToFreq(values[px]);
      out[idx++] = Math.sin(phase) * 0.85;
      phase += (twoPi * freqHz) / sampleRate;
      if (phase >= twoPi) phase -= twoPi;
    }
  };

  // Sample source RGBA with nearest-neighbor scaling if dimensions differ
  const getRgb = (x, y) => {
    const sx = Math.min(width - 1, Math.floor((x * width) / w));
    const sy = Math.min(height - 1, Math.floor((y * height) / h));
    const o = (sy * width + sx) * 4;
    return [rgbaPixels[o], rgbaPixels[o + 1], rgbaPixels[o + 2]];
  };

  // 1. VIS Header
  emitTone(1900, 300); // Leader 1
  emitTone(1200, 10);  // Break
  emitTone(1900, 300); // Leader 2
  emitTone(1200, 30);  // VIS Start bit

  const vis = mode.vis & 0x7f;
  let ones = 0;
  for (let b = 0; b < 7; b++) {
    const bit = (vis >> b) & 1;
    ones += bit;
    emitTone(bit ? 1100 : 1300, 30);
  }
  const parityBit = ones & 1; // even parity
  emitTone(parityBit ? 1100 : 1300, 30);
  emitTone(1200, 30); // VIS Stop bit

  if (mode.initialSyncMs) {
    emitTone(1200, mode.initialSyncMs);
  }

  // 2. Image Lines
  const buf0 = new Uint8Array(w);
  const buf1 = new Uint8Array(w);
  const buf2 = new Uint8Array(w);
  const buf3 = new Uint8Array(w);

  if (mode.colorSpace === "GBR") {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const [r, g, b] = getRgb(x, y);
        buf0[x] = g;
        buf1[x] = b;
        buf2[x] = r;
      }
      if (mode.key.startsWith("martin")) {
        emitTone(1200, mode.syncMs);
        emitTone(1500, mode.porchMs);
        emitScan(buf0, mode.scanMs);
        emitTone(1500, mode.sepMs);
        emitScan(buf1, mode.scanMs);
        emitTone(1500, mode.sepMs);
        emitScan(buf2, mode.scanMs);
        emitTone(1500, mode.sepMs);
      } else {
        // Scottie
        emitTone(1500, mode.sepMs);
        emitScan(buf0, mode.scanMs);
        emitTone(1500, mode.sepMs);
        emitScan(buf1, mode.scanMs);
        emitTone(1200, mode.syncMs);
        emitTone(1500, mode.porchMs);
        emitScan(buf2, mode.scanMs);
      }
    }
  } else if (mode.colorSpace === "YCbCr-R36") {
    for (let y = 0; y < h; y++) {
      const isEven = (y & 1) === 0;
      for (let x = 0; x < w; x++) {
        const [r, g, b] = getRgb(x, y);
        const [yv, cb, cr] = rgbToYCbCr(r, g, b);
        buf0[x] = yv;
        buf1[x] = isEven ? cr : cb;
      }
      emitTone(1200, mode.syncMs);
      emitTone(1500, mode.porchMs);
      emitScan(buf0, mode.yScanMs);
      emitTone(isEven ? 1500 : 2300, mode.sepMs);
      emitTone(1900, mode.chromaPorchMs);
      emitScan(buf1, mode.chromaScanMs);
    }
  } else if (mode.colorSpace === "YCbCr-PD") {
    for (let y = 0; y < h; y += 2) {
      const yNext = Math.min(h - 1, y + 1);
      for (let x = 0; x < w; x++) {
        const [r0, g0, b0] = getRgb(x, y);
        const [r1, g1, b1] = getRgb(x, yNext);
        const [yv0, cb0, cr0] = rgbToYCbCr(r0, g0, b0);
        const [yv1, cb1, cr1] = rgbToYCbCr(r1, g1, b1);
        buf0[x] = yv0;
        buf1[x] = (cr0 + cr1) >> 1;
        buf2[x] = (cb0 + cb1) >> 1;
        buf3[x] = yv1;
      }
      emitTone(1200, mode.syncMs);
      emitTone(1500, mode.porchMs);
      emitScan(buf0, mode.scanMs);
      emitScan(buf1, mode.scanMs);
      emitScan(buf2, mode.scanMs);
      emitScan(buf3, mode.scanMs);
    }
  }

  return out.subarray(0, idx);
}
