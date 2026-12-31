import { ChannelBank, USABLE_BAND } from "./channels.js";
import { ImpulseBlanker, ListeningFilter } from "./noise.js";
import { StereoDecoder } from "./stereo.js";
import { CwDecoder, AprsDecoder, RdsDecoder } from "./decoders.js";
import { AdsbDecoder } from "./adsb.js";
import { AcarsDecoder } from "./acars.js";
import { AisDecoder, AIS_CENTER_HZ } from "./ais.js";
import { PocsagDecoder } from "./pocsag.js";
import { DmrDecoder } from "./dmr.js";
import { NxdnDecoder } from "./nxdn.js";
import { P25Decoder } from "./p25.js";
import { LrptDecoder, LRPT_FREQ_HZ, LRPT_PASS_HZ } from "./lrpt.js";
import { Rs41Decoder, RS41_BAND_HZ } from "./rs41.js";
import { Vdl2Decoder, VDL2_CHANNELS_HZ, VDL2_SPACING_HZ } from "./vdl2.js";
import { Ft8Decoder, isFt8Dial } from "./ft8.js";
import { Ism433Decoder, EnvelopeDecimator, ISM_433_FREQ_HZ } from "./ism433.js";
import { SubtoneDetector } from "./ctcss.js";
import { SstvDecoder, SSTV_FREQS_HZ } from "./sstv.js";
import { NoaaAptDecoder } from "./noaa.js";
// Pure-JS Professional SDR DSP Engine
// Radix-2 FFT (1024/2048/4096) with Peak Hold & S-meter,
// 6 Demodulators (WFM, NFM, AM, USB, LSB, CW) with adjustable bandwidth, AGC, and Squelch.

export const MODES = Object.freeze(["WFM", "NFM", "AM", "USB", "LSB", "CW"]);

export const MODE_CONFIG = Object.freeze({
  WFM: Object.freeze({ defaultBw: 180_000, minBw: 100_000, maxBw: 250_000, symmetric: true }),
  NFM: Object.freeze({ defaultBw: 12_500, minBw: 5_000, maxBw: 40_000, symmetric: true }),
  AM: Object.freeze({ defaultBw: 10_000, minBw: 4_000, maxBw: 20_000, symmetric: true }),
  USB: Object.freeze({ defaultBw: 2_700, minBw: 1_000, maxBw: 6_000, symmetric: false, side: "upper" }),
  LSB: Object.freeze({ defaultBw: 2_700, minBw: 1_000, maxBw: 6_000, symmetric: false, side: "lower" }),
  CW: Object.freeze({ defaultBw: 600, minBw: 200, maxBw: 1_500, symmetric: true, bfoHz: 700 }),
});

export const MODE_BANDWIDTH_HZ = Object.freeze({
  WFM: MODE_CONFIG.WFM.defaultBw,
  NFM: MODE_CONFIG.NFM.defaultBw,
  AM: MODE_CONFIG.AM.defaultBw,
  USB: MODE_CONFIG.USB.defaultBw,
  LSB: MODE_CONFIG.LSB.defaultBw,
  CW: MODE_CONFIG.CW.defaultBw,
});

export const AGC_PRESETS = Object.freeze({
  fast: Object.freeze({ attack: 0.08, release: 0.0025, maxGain: 35 }),
  medium: Object.freeze({ attack: 0.03, release: 0.0007, maxGain: 30 }),
  slow: Object.freeze({ attack: 0.012, release: 0.0002, maxGain: 25 }),
  off: Object.freeze({ attack: 0, release: 0, maxGain: 1 }),
});

export function clampBandwidth(mode, bwHz) {
  const cfg = MODE_CONFIG[mode] || MODE_CONFIG.NFM;
  const v = Number.isFinite(bwHz) ? bwHz : cfg.defaultBw;
  return Math.max(cfg.minBw, Math.min(cfg.maxBw, Math.round(v)));
}

/**
 * Convert channel power in dBFS to an S-meter reading (S1..S9..S9+40 dB).
 * Reference: S9 = -55 dBFS, 6 dB per S-unit below S9 (S1 = -103 dBFS).
 */
export function dbfsToSUnits(dbfs) {
  const s9Ref = -55;
  const val = Number.isFinite(dbfs) ? dbfs : -120;
  if (val >= s9Ref) {
    const over = Math.min(40, Math.round(val - s9Ref));
    const overRounded = Math.round(over / 5) * 5;
    const label = overRounded > 0 ? `S9+${overRounded}` : "S9";
    const normalized = Math.min(1, 0.6 + (over / 40) * 0.4);
    return { label, sValue: 9, overDb: over, normalized };
  }
  const rawS = 9 + (val - s9Ref) / 6;
  const clampedS = Math.max(1, Math.min(9, Math.round(rawS)));
  const normalized = Math.max(0, Math.min(0.6, ((rawS - 1) / 8) * 0.6));
  return { label: `S${clampedS}`, sValue: clampedS, overDb: 0, normalized };
}

export class FFT {
  constructor(size = 2048) {
    if ((size & (size - 1)) !== 0 || size < 16) {
      throw new Error("FFT size must be a power of 2 >= 16");
    }
    this.size = size;
    this._bits = Math.log2(size) | 0;
    this._bitRev = new Uint32Array(size);
    this._cos = new Float32Array(size / 2);
    this._sin = new Float32Array(size / 2);
    this._window = new Float32Array(size);
    this._re = new Float32Array(size);
    this._im = new Float32Array(size);
    this._smooth = new Float32Array(size);
    this._peak = new Float32Array(size);
    this._peak.fill(-130);
    this._hasSmooth = false;
    this._hasPeak = false;

    for (let i = 0; i < size; i++) {
      let x = i;
      let r = 0;
      for (let b = 0; b < this._bits; b++) {
        r = (r << 1) | (x & 1);
        x >>>= 1;
      }
      this._bitRev[i] = r;
    }

    const twoPi = Math.PI * 2;
    let winSum = 0;
    for (let i = 0; i < size; i++) {
      const w = 0.5 * (1 - Math.cos((twoPi * i) / (size - 1)));
      this._window[i] = w;
      winSum += w;
    }
    this._invNorm = 1 / winSum;

    for (let i = 0; i < size / 2; i++) {
      const angle = (-twoPi * i) / size;
      this._cos[i] = Math.cos(angle);
      this._sin[i] = Math.sin(angle);
    }
  }

  resetSmoothing() {
    this._hasSmooth = false;
  }

  resetPeakHold() {
    this._peak.fill(-130);
    this._hasPeak = false;
  }

  /** Windowed transform of the I/Q starting at a given pair; the result is in _re/_im. */
  transform(iqInterleaved, firstPair = 0) {
    const N = this.size;
    const re = this._re;
    const im = this._im;
    const win = this._window;
    const bitRev = this._bitRev;

    const availablePairs = Math.floor(iqInterleaved.length / 2) - firstPair;
    const count = Math.min(N, availablePairs);

    // Apply Hann window and bit-reversal copy
    for (let i = 0; i < N; i++) {
      const j = bitRev[i];
      if (i < count) {
        const w = win[i];
        re[j] = iqInterleaved[(firstPair + i) * 2] * w;
        im[j] = iqInterleaved[(firstPair + i) * 2 + 1] * w;
      } else {
        re[j] = 0;
        im[j] = 0;
      }
    }

    // Iterative Cooley-Tukey radix-2 FFT
    for (let len = 2; len <= N; len <<= 1) {
      const half = len >>> 1;
      const step = N / len;
      for (let i = 0; i < N; i += len) {
        let twIdx = 0;
        for (let k = 0; k < half; k++) {
          const wr = this._cos[twIdx];
          const wi = this._sin[twIdx];
          twIdx += step;

          const idx1 = i + k;
          const idx2 = idx1 + half;
          const tr = wr * re[idx2] - wi * im[idx2];
          const ti = wr * im[idx2] + wi * re[idx2];

          re[idx2] = re[idx1] - tr;
          im[idx2] = im[idx1] - ti;
          re[idx1] += tr;
          im[idx1] += ti;
        }
      }
    }
  }

  // Computes FFT-shifted magnitude spectrum in dBFS from interleaved Float32 I/Q
  computeSpectrumDb(iqInterleaved, smoothing = 0.65, peakHold = false) {
    this.transform(iqInterleaved);
    const N = this.size;
    const re = this._re;
    const im = this._im;
    const halfN = N >>> 1;
    const invNorm = this._invNorm;
    const binsDb = new Float32Array(N);
    const smooth = this._smooth;
    const peakArr = this._peak;
    const alpha = Math.max(0, Math.min(0.95, smoothing));

    let peakDb = -140;
    let peakBin = halfN;

    for (let i = 0; i < N; i++) {
      const src = (i + halfN) & (N - 1);
      const mag = Math.sqrt(re[src] * re[src] + im[src] * im[src]) * invNorm;
      let db = 20 * Math.log10(mag + 1e-9);
      if (db < -130) db = -130;
      if (db > 5) db = 5;

      if (!this._hasSmooth) {
        smooth[i] = db;
      } else {
        smooth[i] = alpha * smooth[i] + (1 - alpha) * db;
      }
      const val = smooth[i];
      binsDb[i] = val;
      if (val > peakDb) {
        peakDb = val;
        peakBin = i;
      }
      if (peakHold) {
        if (!this._hasPeak || val > peakArr[i]) {
          peakArr[i] = val;
        }
      }
    }
    this._hasSmooth = true;
    if (peakHold) {
      this._hasPeak = true;
    }

    // Noise floor estimate (30th percentile)
    const sorted = Float32Array.from(binsDb).sort();
    const noiseFloorDb = sorted[Math.floor(N * 0.3)];
    const snrDb = Math.max(0, peakDb - noiseFloorDb);

    return {
      binsDb,
      peakBinsDb: peakHold ? Float32Array.from(peakArr) : null,
      noiseFloorDb,
      peakDb,
      peakBin,
      snrDb,
    };
  }
}

class ComplexBiquad {
  constructor() {
    this.b0 = 1; this.b1 = 0; this.b2 = 0;
    this.a1 = 0; this.a2 = 0;
    this.x1I = 0; this.x2I = 0; this.y1I = 0; this.y2I = 0;
    this.x1Q = 0; this.x2Q = 0; this.y1Q = 0; this.y2Q = 0;
    this._lastFc = -1;
    this._lastFs = -1;
  }

  configure(fc, fs, q = 0.70710678) {
    if (fc === this._lastFc && fs === this._lastFs) return;
    this._lastFc = fc;
    this._lastFs = fs;
    const clampedFc = Math.max(40, Math.min(fs * 0.45, fc));
    const w0 = (2 * Math.PI * clampedFc) / fs;
    const cosW = Math.cos(w0);
    const sinW = Math.sin(w0);
    const alpha = sinW / (2 * q);
    const invA0 = 1 / (1 + alpha);
    this.b0 = ((1 - cosW) * 0.5) * invA0;
    this.b1 = (1 - cosW) * invA0;
    this.b2 = this.b0;
    this.a1 = (-2 * cosW) * invA0;
    this.a2 = (1 - alpha) * invA0;
  }

  reset() {
    this.x1I = this.x2I = this.y1I = this.y2I = 0;
    this.x1Q = this.x2Q = this.y1Q = this.y2Q = 0;
  }

  processI(x) {
    const y = this.b0 * x + this.b1 * this.x1I + this.b2 * this.x2I - this.a1 * this.y1I - this.a2 * this.y2I;
    this.x2I = this.x1I; this.x1I = x;
    this.y2I = this.y1I; this.y1I = y;
    return y;
  }

  processQ(x) {
    const y = this.b0 * x + this.b1 * this.x1Q + this.b2 * this.x2Q - this.a1 * this.y1Q - this.a2 * this.y2Q;
    this.x2Q = this.x1Q; this.x1Q = x;
    this.y2Q = this.y1Q; this.y1Q = y;
    return y;
  }
}

function besselI0(x) {
  let sum = 1;
  let term = 1;
  for (let k = 1; k < 30; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
}

const FIR_KAISER_BETA = 6.76; // ~70 dB stopband
const FIR_WIDTH_FACTOR = 4.32; // transition width [output rates] = factor / taps per output
const FIR_MAX_SPAN = 26; // taps per output sample, bounds CPU at high sample rates

const firSpan = (passHz, stopHz, outputRate) =>
  Math.max(4, Math.ceil((FIR_WIDTH_FACTOR * outputRate) / Math.max(1, stopHz - passHz)));

/** Decimation close to inputRate / targetRate that can be split in two stages. */
export function chooseDecimation(inputRate, targetRate) {
  const factor = Math.max(1, Math.round(inputRate / targetRate));
  if (factor < 11) return factor;
  for (let d = 2; d * d <= factor; d++) if (factor % d === 0) return factor;
  return factor + 1; // prime
}

/**
 * Decimating complex low-pass FIR (Kaiser-windowed sinc). Unlike averaging the
 * input samples, it rejects stations that would fold onto the tuned channel.
 * Large factors are split: a short filter first lowers the rate, removing only what
 * would fold onto the channel, and the sharp one runs on far fewer samples.
 */
export class FirDecimator {
  constructor() {
    this._key = "";
    this.reset();
  }

  /** Pass up to passHz and reject from stopHz (both measured from the channel center). */
  configure(factor, inputRate, passHz, stopHz) {
    const key = `${factor}:${inputRate}:${passHz}:${stopHz}`;
    if (key === this._key) return;
    this._key = key;
    const span = Math.min(FIR_MAX_SPAN, firSpan(passHz, stopHz, inputRate / factor));
    let first = 1;
    let bestCost = span; // multiplications per input sample
    for (let f = 2; f <= factor / 2; f++) {
      const middleRate = inputRate / f;
      if (factor % f !== 0 || middleRate - stopHz <= passHz) continue;
      const firstSpan = firSpan(passHz, middleRate - stopHz, middleRate);
      if (firstSpan > FIR_MAX_SPAN || firstSpan + span / f >= bestCost) continue;
      bestCost = firstSpan + span / f;
      first = f;
    }
    this._first = null;
    if (first > 1) {
      this._first = new FirDecimator();
      this._first._design(first, inputRate, passHz, inputRate / first - stopHz, firSpan(passHz, inputRate / first - stopHz, inputRate / first));
    }
    this._design(factor / first, inputRate / first, passHz, stopHz, span);
  }

  _design(factor, inputRate, passHz, stopHz, span) {
    const n = span * factor + 1;
    const cutoff = (passHz + stopHz) / 2 / inputRate;
    const mid = (n - 1) / 2;
    const taps = new Float32Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const t = i - mid;
      const sinc = t === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * t) / (Math.PI * t);
      const r = t / mid;
      taps[i] = sinc * besselI0(FIR_KAISER_BETA * Math.sqrt(Math.max(0, 1 - r * r)));
      sum += taps[i];
    }
    for (let i = 0; i < n; i++) taps[i] /= sum;
    this.factor = factor;
    this.taps = taps;
    this.reset();
  }

  reset() {
    this._first?.reset();
    const history = this.taps ? this.taps.length - 1 : 0;
    this._history = history;
    this._i = new Float32Array(history);
    this._q = new Float32Array(history);
    this._skip = 0;
    this.outI = new Float32Array(0);
    this.outQ = new Float32Array(0);
  }

  /** Buffers with room for `count` new samples, to be written from index `offset`. */
  begin(count) {
    return this._first ? this._first._begin(count) : this._begin(count);
  }

  _begin(count) {
    const need = this._history + count;
    if (this._i.length < need) {
      const i = new Float32Array(need);
      const q = new Float32Array(need);
      i.set(this._i.subarray(0, this._history));
      q.set(this._q.subarray(0, this._history));
      this._i = i;
      this._q = q;
    }
    return { i: this._i, q: this._q, offset: this._history };
  }

  /** Filter the `count` samples just written; results are in outI/outQ. Returns their number. */
  finish(count) {
    if (!this._first) return this._finish(count);
    const middle = this._first._finish(count);
    const { i, q, offset } = this._begin(middle);
    i.set(this._first.outI.subarray(0, middle), offset);
    q.set(this._first.outQ.subarray(0, middle), offset);
    return this._finish(middle);
  }

  _finish(count) {
    const { taps, factor, _i: bufI, _q: bufQ, _history: history } = this;
    const n = taps.length;
    const maxOut = Math.ceil(count / factor) + 1;
    if (this.outI.length < maxOut) {
      this.outI = new Float32Array(maxOut);
      this.outQ = new Float32Array(maxOut);
    }
    let out = 0;
    let start = this._skip;
    // Most of the time of the whole receiver is spent here. The taps are symmetric and
    // two partial sums let the processor overlap the additions.
    const half = n >> 1;
    const pairs = half & ~1;
    for (; start < count; start += factor) {
      const last = start + n - 1;
      let i0 = 0;
      let i1 = 0;
      let q0 = 0;
      let q1 = 0;
      for (let k = 0; k < pairs; k += 2) {
        const a = start + k;
        const b = last - k;
        const h0 = taps[k];
        const h1 = taps[k + 1];
        i0 += h0 * (bufI[a] + bufI[b]);
        q0 += h0 * (bufQ[a] + bufQ[b]);
        i1 += h1 * (bufI[a + 1] + bufI[b - 1]);
        q1 += h1 * (bufQ[a + 1] + bufQ[b - 1]);
      }
      if (pairs < half) {
        i0 += taps[pairs] * (bufI[start + pairs] + bufI[last - pairs]);
        q0 += taps[pairs] * (bufQ[start + pairs] + bufQ[last - pairs]);
      }
      if (n & 1) {
        i0 += taps[half] * bufI[start + half];
        q0 += taps[half] * bufQ[start + half];
      }
      this.outI[out] = i0 + i1;
      this.outQ[out++] = q0 + q1;
    }
    this._skip = start - count;
    bufI.copyWithin(0, count, count + history);
    bufQ.copyWithin(0, count, count + history);
    return out;
  }
}

/** Writes the I/Q samples, shifted by `step` radians per sample, to bufI and bufQ. */
function shiftFrequency(iq, numPairs, step, startPhase, bufI, bufQ, offset) {
  const stepCos = Math.cos(step);
  const stepSin = Math.sin(step);
  // Rotating a vector is much cheaper than a sine and a cosine per sample; starting
  // again from the exact phase now and then keeps rounding errors from adding up.
  for (let start = 0; start < numPairs; start += 1024) {
    const end = Math.min(numPairs, start + 1024);
    const phase = startPhase + step * start;
    let cosP = Math.cos(phase);
    let sinP = Math.sin(phase);
    for (let i = start; i < end; i++) {
      const rawI = iq[i * 2];
      const rawQ = iq[i * 2 + 1];
      bufI[offset + i] = rawI * cosP - rawQ * sinP;
      bufQ[offset + i] = rawI * sinP + rawQ * cosP;
      const nextCos = cosP * stepCos - sinP * stepSin;
      sinP = cosP * stepSin + sinP * stepCos;
      cosP = nextCos;
    }
  }
}

/** One channel of the band as I/Q samples at a lower rate, for decoders with their own receiver. */
export class ChannelTuner {
  constructor() {
    this._decimator = new FirDecimator();
    this._phase = 0;
  }

  reset() {
    this._decimator.reset();
    this._phase = 0;
  }

  /** The rate obtained is the closest one to targetRate that divides the input rate. */
  process(iq, inputRate, offsetHz, targetRate, passHz, stopHz = null) {
    const numPairs = iq.length >>> 1;
    const factor = chooseDecimation(inputRate, targetRate);
    const rate = inputRate / factor;
    const step = (-2 * Math.PI * offsetHz) / inputRate;
    this._decimator.configure(factor, inputRate, passHz, stopHz ?? rate - passHz);
    const { i, q, offset } = this._decimator.begin(numPairs);
    shiftFrequency(iq, numPairs, step, this._phase, i, q, offset);
    this._phase = (this._phase + step * numPairs) % (2 * Math.PI);
    const count = this._decimator.finish(numPairs);
    const out = new Float32Array(count * 2);
    for (let k = 0; k < count; k++) {
      out[2 * k] = this._decimator.outI[k];
      out[2 * k + 1] = this._decimator.outQ[k];
    }
    return { iq: out, rate };
  }
}

const NOISE_SEGMENTS = 32;
const NOISE_FFT_SIZE = 256; // this runs on every block: a larger one costs more than the demodulation

/**
 * Noise power per Hz, for the automatic squelch. It covers the whole block, because
 * noise from power supplies comes in pulses that one short FFT may hit or miss.
 */
class NoiseMeter {
  constructor() {
    this._fft = new FFT(NOISE_FFT_SIZE);
    this._power = new Float32Array(NOISE_FFT_SIZE);
    this._windowEnergy = this._fft._window.reduce((sum, w) => sum + w * w, 0);
  }

  /** Linear power per Hz, or null when the block is too short. */
  measure(iq, sampleRate) {
    const size = this._fft.size;
    const pairs = iq.length >>> 1;
    const count = Math.min(NOISE_SEGMENTS, Math.floor(pairs / size));
    if (count === 0 || !(sampleRate > 0)) return null;
    const { _re: re, _im: im } = this._fft;
    const power = this._power.fill(0);
    for (let s = 0; s < count; s++) {
      this._fft.transform(iq, Math.floor((s * pairs) / count));
      for (let i = 0; i < size; i++) power[i] += re[i] * re[i] + im[i] * im[i];
    }
    // Most of the band may be stations: take the quieter bins
    const floor = power.sort()[Math.floor(size * 0.3)] / count;
    return floor / (this._windowEnergy * sampleRate);
  }
}

class Agc {
  constructor() {
    this.reset();
  }

  reset() {
    this._gain = 2.0;
  }

  /** Follows the level of `sample` and applies the gain to `target` (normally the same). */
  apply(sample, mode, target = sample) {
    if (mode === "off") return clip(target * 2.5);
    const preset = AGC_PRESETS[mode] || AGC_PRESETS.medium;
    const mag = Math.abs(sample * this._gain);
    const level = 0.28;
    if (mag > level) {
      this._gain += (level / (mag + 1e-6) - 1) * preset.attack * this._gain;
    } else {
      this._gain += preset.release * (preset.maxGain - this._gain);
    }
    if (this._gain < 0.15) this._gain = 0.15;
    if (this._gain > preset.maxGain) this._gain = preset.maxGain;
    return clip(target * this._gain);
  }
}

// The automatic squelch opens this far above the noise in the channel.
const AUTO_SQUELCH_MARGIN_DB = 6;

const clip = (v) => Math.max(-0.98, Math.min(0.98, v));

export class SdrDemodulator {
  constructor(audioSampleRate = 48_000) {
    this.audioSampleRate = audioSampleRate;
    this.mode = "WFM";
    this.bandwidthHz = MODE_CONFIG.WFM.defaultBw;
    this.offsetHz = 0;
    this.squelchDb = -70;
    this.squelchAuto = false;
    this.noiseDb = null; // noise power in the channel, for the automatic squelch
    this.agcMode = "medium";
    this.captureMpx = false;

    // NCO phase for baseband frequency shift
    this._ncoPhase = 0;
    // BFO phase for USB/LSB/CW audio reconstruction
    this._bfoPhase = 0;

    // Channel decimator (all modes) and narrowband channel filter
    this._decimator = new FirDecimator();
    this._bq1 = new ComplexBiquad();
    this._bq2 = new ComplexBiquad();

    // WFM audio decimation accumulator
    this._stage2Acc = 0;
    this._stage2Count = 0;

    // FM discriminator previous sample
    this._prevI = 1;
    this._prevQ = 0;

    // Audio de-emphasis (75 us) & DC blocker
    this._deemphState = 0;
    this._dcPrevIn = 0;
    this._dcPrevOut = 0;

    // AGC state: the audio for the decoders and the filtered one have their own
    this._agc = new Agc();
    this._listenAgc = new Agc();
    this.listening = new ListeningFilter();
    this.listeningRight = new ListeningFilter(); // right channel of FM stereo
    this.stereo = new StereoDecoder(new FirDecimator());

    // Squelch hysteresis & hold state
    this._squelchOpen = false;
    this._squelchHoldRemaining = 0;
    this._signalDb = -100;
  }

  setMode(mode, preserveBw = false) {
    if (!MODE_CONFIG[mode]) return;
    if (this.mode !== mode) {
      this.mode = mode;
      if (!preserveBw) {
        this.bandwidthHz = MODE_CONFIG[mode].defaultBw;
      } else {
        this.bandwidthHz = clampBandwidth(mode, this.bandwidthHz);
      }
      this.reset();
    }
  }

  setBandwidthHz(bwHz) {
    this.bandwidthHz = clampBandwidth(this.mode, bwHz);
  }

  setOffsetHz(offsetHz) {
    this.offsetHz = Number.isFinite(offsetHz) ? offsetHz : 0;
  }

  setSquelchDb(db) {
    this.squelchDb = Number.isFinite(db) ? db : -70;
  }

  setAgcMode(agcMode) {
    if (AGC_PRESETS[agcMode]) {
      this.agcMode = agcMode;
    }
  }

  reset() {
    this._decimator.reset();
    this._bq1.reset();
    this._bq2.reset();
    this._stage2Acc = 0;
    this._stage2Count = 0;
    this._prevI = 1;
    this._prevQ = 0;
    this._deemphState = 0;
    this._dcPrevIn = 0;
    this._dcPrevOut = 0;
    this._agc.reset();
    this._listenAgc.reset();
    this.resetListening();
    this._bfoPhase = 0;
  }

  _applyDcBlock(x) {
    const y = x - this._dcPrevIn + 0.995 * this._dcPrevOut;
    this._dcPrevIn = x;
    this._dcPrevOut = y;
    return y;
  }

  /**
   * Audio for the speaker after the notch and the noise reduction, or null when both are off.
   * `samples` is the demodulated audio before the AGC.
   */
  _listeningAudio(samples, rate, useAgc) {
    if (!this.listening.active) return null;
    // Nothing is heard, and in FM the noise without a carrier says nothing about the next signal.
    if (!this._squelchOpen) return new Float32Array(samples.length);
    const autoNotch = this.mode !== "CW"; // there a steady tone is the signal itself
    const { clean, reference } = this.listening.process(samples, rate, autoNotch);
    for (let i = 0; i < clean.length; i++) {
      clean[i] = useAgc ? this._listenAgc.apply(reference[i], this.agcMode, clean[i]) : clip(clean[i]);
    }
    return clean;
  }

  /** Another channel has other noise, whistles and pilot. */
  resetListening() {
    this.listening.reset();
    this.listeningRight.reset();
    this.stereo.reset();
  }

  /** Broadcast FM audio, filtered at 15 kHz. right is null when both channels are the same. */
  _broadcastAudio(mpx, ifRate, factor) {
    const { left, right } = this.stereo.process(mpx, ifRate, factor);
    const channel = (samples, filter) => {
      if (!this._squelchOpen) return samples.fill(0);
      // No automatic notch: a steady tone may be part of the music
      const { clean } = filter.active ? filter.process(samples, ifRate / factor, false) : { clean: samples };
      return clean.map((v) => clip(v * 0.75));
    };
    return {
      listenAudio: channel(left, this.listening),
      listenRight: right === left ? null : channel(right, this.listeningRight),
    };
  }

  _squelchThreshold() {
    if (!this.squelchAuto) return this.squelchDb;
    // SSB and CW are readable close to the noise, so there it stays open
    if (this.noiseDb === null || ["USB", "LSB", "CW"].includes(this.mode)) return -Infinity;
    return this.noiseDb + AUTO_SQUELCH_MARGIN_DB;
  }

  _updateSquelch(powerSum, powerCount, numOutSamples) {
    const meanPower = powerCount > 0 ? powerSum / powerCount : 1e-12;
    this._signalDb = Math.max(-130, Math.min(5, 10 * Math.log10(meanPower + 1e-12)));

    const openThresh = this._squelchThreshold();
    const closeThresh = openThresh - 2.0; // 2 dB hysteresis
    const holdSamples = Math.round(this.audioSampleRate * 0.35); // 350 ms hold

    if (this._signalDb >= openThresh) {
      this._squelchOpen = true;
      this._squelchHoldRemaining = holdSamples;
    } else if (this._squelchOpen && this._signalDb < closeThresh) {
      this._squelchHoldRemaining -= numOutSamples;
      if (this._squelchHoldRemaining <= 0) {
        this._squelchOpen = false;
        this._squelchHoldRemaining = 0;
      }
    }
  }

  /** Shift the channel to DC and decimate it; returns the number of output samples. */
  _downconvert(iq, numPairs, ncoStep) {
    const { i: bufI, q: bufQ, offset } = this._decimator.begin(numPairs);
    shiftFrequency(iq, numPairs, ncoStep, this._ncoPhase, bufI, bufQ, offset);
    this._ncoPhase = (this._ncoPhase + ncoStep * numPairs) % (2 * Math.PI);
    return this._decimator.finish(numPairs);
  }

  /**
   * Process interleaved Float32 IQ block and return demodulated 48 kHz mono audio + metrics.
   */
  process(iqInterleaved, inputSampleRate) {
    const numPairs = iqInterleaved.length >>> 1;
    if (numPairs === 0 || inputSampleRate <= 0) {
      return {
        audio: new Float32Array(0),
        signalDb: this._signalDb,
        squelchOpen: this._squelchOpen,
      };
    }

    const mode = this.mode;
    const bw = this.bandwidthHz;
    const twoPi = Math.PI * 2;
    const audioRate = this.audioSampleRate;

    // For USB/LSB, shift center of the passband to DC, filter symmetrically at +-bw/2,
    // then mix back by +-bw/2 at audio rate.
    let shiftHz = this.offsetHz;
    if (mode === "USB") shiftHz = this.offsetHz + bw * 0.5;
    else if (mode === "LSB") shiftHz = this.offsetHz - bw * 0.5;

    const ncoStep = (-twoPi * shiftHz) / inputSampleRate;

    // 75 us de-emphasis alpha at 48 kHz
    const deemphAlpha = 1 - Math.exp(-1 / (audioRate * 75e-6));

    if (mode === "WFM") {
      // Stage 1: decimate IQ to ~240 kHz. The FIR is also the channel filter, so its
      // stopband starts well before the neighboring stations 200 and 400 kHz away.
      const targetIfRate = Math.max(240_000, bw * 1.35);
      const dec1 = chooseDecimation(inputSampleRate, targetIfRate);
      const ifRate = inputSampleRate / dec1;
      const dec2 = Math.max(1, Math.round(ifRate / audioRate));

      const passHz = Math.min(ifRate * 0.45, bw * 0.5);
      this._decimator.configure(dec1, inputSampleRate, passHz, Math.min(ifRate - passHz, passHz + 45_000));
      const count = this._downconvert(iqInterleaved, numPairs, ncoStep);
      const { outI: chanI, outQ: chanQ } = this._decimator;

      const maxOut = Math.ceil(numPairs / (dec1 * dec2)) + 4;
      const out = new Float32Array(maxOut);
      let outIdx = 0;
      const mpxOut = new Float32Array(count);

      let prevI = this._prevI;
      let prevQ = this._prevQ;
      let acc2 = this._stage2Acc;
      let c2 = this._stage2Count;
      let deemph = this._deemphState;

      let powerSum = 0;
      let powerCount = 0;
      let fmSum = 0;

      for (let i = 0; i < count; i++) {
        const lpI = chanI[i];
        const lpQ = chanQ[i];
        powerSum += lpI * lpI + lpQ * lpQ;
        powerCount++;

        // Polar FM discriminator
        const re = lpI * prevI + lpQ * prevQ;
        const im = lpQ * prevI - lpI * prevQ;
        prevI = lpI;
        prevQ = lpQ;
        const dPhase = Math.atan2(im, re);

        // Scale FM deviation (~75 kHz full scale)
        const fmNorm = (dPhase * ifRate) / (twoPi * 75_000);
        fmSum += fmNorm;
        mpxOut[i] = fmNorm;
        acc2 += fmNorm;
        c2++;

        if (c2 >= dec2) {
          const audioRaw = acc2 / c2;
          acc2 = 0;
          c2 = 0;

          deemph += deemphAlpha * (audioRaw - deemph);
          if (outIdx < maxOut) {
            out[outIdx++] = clip(deemph * 0.75);
          }
        }
      }

      this._prevI = prevI;
      this._prevQ = prevQ;
      this._stage2Acc = acc2;
      this._stage2Count = c2;
      this._deemphState = deemph;

      const audio = out.subarray(0, outIdx);
      this._updateSquelch(powerSum, powerCount, outIdx);
      const { listenAudio, listenRight } = this._broadcastAudio(mpxOut, ifRate, dec2);
      if (!this._squelchOpen && !this.squelchAuto) audio.fill(0);
      return {
        audio: Float32Array.from(audio),
        listenAudio,
        listenRight,
        signalDb: this._signalDb,
        squelchOpen: this._squelchOpen,
        mpx: this.captureMpx ? mpxOut : null,
        mpxRate: ifRate,
        // Mean deviation of the block: how far the carrier is from the tuned frequency
        carrierOffsetHz: count > 0 ? (fmSum / count) * 75_000 : 0,
        audioRate: ifRate / dec2,
      };
    }

    // Narrowband modes: NFM, AM, USB, LSB, CW
    // Decimate IQ to audioRate (48 kHz) with an anti-aliasing FIR, then apply 2-stage
    // cascaded complex LPF at audioRate with exact adjustable cutoff = bw / 2.
    const dec = chooseDecimation(inputSampleRate, audioRate);
    const effAudioRate = inputSampleRate / dec;
    const cutoffHz = Math.max(80, Math.min(effAudioRate * 0.42, bw * 0.5));
    this._bq1.configure(cutoffHz, effAudioRate, 0.5411961);
    this._bq2.configure(cutoffHz, effAudioRate, 1.3065630);
    this._decimator.configure(dec, inputSampleRate, cutoffHz, effAudioRate - cutoffHz);
    const count = this._downconvert(iqInterleaved, numPairs, ncoStep);
    const { outI: chanI, outQ: chanQ } = this._decimator;
    const bq1 = this._bq1;
    const bq2 = this._bq2;

    const maxOut = Math.ceil(numPairs / dec) + 4;
    const out = new Float32Array(maxOut);
    let outIdx = 0;
    const captureSub = mode === "NFM" && this._subBuf;
    const useAgc = mode !== "NFM";
    const beforeAgc = useAgc && this.listening.active ? new Float32Array(maxOut) : null;

    let prevI = this._prevI;
    let prevQ = this._prevQ;
    let deemph = this._deemphState;
    let bfoPhase = this._bfoPhase;

    // BFO frequency for SSB / CW reconstruction at audio rate
    let bfoHz = 0;
    if (mode === "USB") bfoHz = bw * 0.5;
    else if (mode === "LSB") bfoHz = -bw * 0.5;
    else if (mode === "CW") bfoHz = MODE_CONFIG.CW.bfoHz;
    const bfoStep = (twoPi * bfoHz) / effAudioRate;

    let powerSum = 0;
    let powerCount = 0;

    for (let i = 0; i < count; i++) {
      // 4th-order Butterworth complex LPF (24 dB/oct selectivity)
      const lp2I = bq2.processI(bq1.processI(chanI[i]));
      const lp2Q = bq2.processQ(bq1.processQ(chanQ[i]));

      powerSum += lp2I * lp2I + lp2Q * lp2Q;
      powerCount++;

      let sample = 0;
      if (mode === "NFM") {
        const re = lp2I * prevI + lp2Q * prevQ;
        const im = lp2Q * prevI - lp2I * prevQ;
        prevI = lp2I;
        prevQ = lp2Q;
        const dPhase = Math.atan2(im, re);
        const devRef = bw > 20_000 ? bw * 0.45 : 5_000;
        const fmNorm = (dPhase * effAudioRate) / (twoPi * devRef);
        // Pre-de-emphasis / pre-DC-block tap keeps sub-audible CTCSS/DCS (<300 Hz)
        if (captureSub && this._subIdx < this._subBuf.length) this._subBuf[this._subIdx++] = fmNorm;
        deemph += deemphAlpha * (fmNorm - deemph);
        sample = clip(this._applyDcBlock(deemph) * 0.75);
      } else if (mode === "AM") {
        const env = Math.hypot(lp2I, lp2Q);
        sample = this._applyDcBlock(env);
      } else {
        // USB, LSB, CW: mix filtered complex baseband with BFO and take real part
        const cosB = Math.cos(bfoPhase);
        const sinB = Math.sin(bfoPhase);
        bfoPhase += bfoStep;
        if (bfoPhase > twoPi) bfoPhase -= twoPi;
        else if (bfoPhase < -twoPi) bfoPhase += twoPi;

        const mixed = lp2I * cosB - lp2Q * sinB;
        sample = this._applyDcBlock(mixed);
      }

      if (useAgc) {
        if (beforeAgc && outIdx < maxOut) beforeAgc[outIdx] = sample;
        sample = this._agc.apply(sample, this.agcMode);
      }

      if (outIdx < maxOut) {
        out[outIdx++] = sample;
      }
    }

    this._prevI = prevI;
    this._prevQ = prevQ;
    this._deemphState = deemph;
    this._bfoPhase = bfoPhase;

    const audio = out.subarray(0, outIdx);
    this._updateSquelch(powerSum, powerCount, outIdx);
    const listenAudio = this._listeningAudio(beforeAgc ? beforeAgc.subarray(0, outIdx) : audio, effAudioRate, useAgc);
    if (!this._squelchOpen && !this.squelchAuto) audio.fill(0);
    return {
      audio: Float32Array.from(audio),
      listenAudio,
      signalDb: this._signalDb,
      squelchOpen: this._squelchOpen,
      mpx: null,
      mpxRate: 0,
      audioRate: effAudioRate,
    };
  }
}

/** Continuous linear resampler; keeps fractional phase and the last sample across blocks. */
export class LinearResampler {
  constructor() {
    this.reset();
  }

  reset() {
    this._started = false;
    this._last = 0;
    this._pos = 0;
    this._inputRate = 0;
    this._outputRate = 0;
  }

  process(input, inputRate, outputRate = 48_000) {
    if (!(inputRate > 0) || Math.abs(inputRate - outputRate) < 0.5) {
      if (this._started) this.reset();
      return input;
    }
    const n = input.length;
    if (n === 0) return input;
    if (
      this._started &&
      (this._inputRate !== inputRate || this._outputRate !== outputRate)
    ) {
      this.reset();
    }

    const step = inputRate / outputRate;
    const capacity = Math.ceil((n + 2) / step) + 4;
    const out = new Float32Array(capacity);
    let k = 0;
    let pos = this._pos;
    if (!this._started) {
      this._started = true;
      this._inputRate = inputRate;
      this._outputRate = outputRate;
      pos = 0;
    }

    // Index -1 is the last sample of the previous block.
    while (pos <= n - 1 + 1e-9) {
      let idx = Math.floor(pos);
      let frac = pos - idx;
      if (frac < 1e-9) frac = 0;
      else if (frac > 1 - 1e-9) {
        idx++;
        frac = 0;
      }
      let value;
      if (frac === 0 && idx >= 0) {
        value = input[Math.min(idx, n - 1)];
      } else {
        const a = idx < 0 ? this._last : input[idx];
        const b = input[Math.min(idx + 1, n - 1)];
        value = a + (b - a) * frac;
      }
      out[k++] = value;
      pos += step;
    }
    this._pos = pos - n;
    this._last = input[n - 1];
    return k === out.length ? out : out.slice(0, k);
  }
}

export class DspEngine {
  constructor(audioSampleRate = 48_000, fftSize = 2048) {
    this.tuneSeq = 0;
    this.dcRemove = true;
    this._dcI = 0;
    this._dcQ = 0;
    this._dcReady = false;
    this._dcSampleRate = 0;
    this._dcBuffer = null;
    this.audioResampler = new LinearResampler();
    this.listenResampler = new LinearResampler();
    this.rightResampler = new LinearResampler();
    this.blanker = new ImpulseBlanker();
    this.subtoneResampler = new LinearResampler();
    this._subtoneMode = null;
    this.fft = new FFT(fftSize);
    this.noiseMeter = new NoiseMeter();
    this.demod = new SdrDemodulator(audioSampleRate);
    this.channels = new ChannelBank(() => ({
      demod: new SdrDemodulator(audioSampleRate),
      resampler: new LinearResampler(),
      tapResampler: new LinearResampler(),
      identifiers: [["P25", new P25Decoder()], ["DMR", new DmrDecoder()], ["NXDN", new NxdnDecoder()]],
    }));
    this.averaging = 0.62;
    this.peakHold = false;
    this.decoderMode = "auto"; // "auto" | "off" | one decoder: "cw", "aprs", "ais"...
    this.adsbEnabled = false;
    this.acarsEnabled = false;
    this.centerFreqHz = 0;
    this.cwDecoder = new CwDecoder({ toneHz: MODE_CONFIG.CW.bfoHz });
    this.aprsDecoder = new AprsDecoder();
    this.rdsDecoder = new RdsDecoder();
    this.adsbDecoder = new AdsbDecoder();
    this.acarsDecoder = new AcarsDecoder();
    this.aisDecoder = new AisDecoder(() => new ChannelTuner());
    this.pocsagDecoder = new PocsagDecoder();
    this.dmrDecoder = new DmrDecoder();
    this.digitalDecoders = { p25: new P25Decoder(), nxdn: new NxdnDecoder() };
    this.rs41Decoder = new Rs41Decoder();
    this.vdl2Decoder = new Vdl2Decoder(() => new ChannelTuner());
    this.ft8Decoder = new Ft8Decoder(new ChannelTuner());
    this.lrptDecoder = new LrptDecoder(new ChannelTuner());
    this.ism433Decoder = new Ism433Decoder();
    this.ismEnvelope = new EnvelopeDecimator();
    this.subtoneDetector = new SubtoneDetector();
    this.ism433Mode = "auto"; // "auto" | "on" | "off"
    this.subtoneEnabled = true;
    this.sstvDecoder = new SstvDecoder();
    this.noaaDecoder = new NoaaAptDecoder();
    this.sstvMode = "auto"; // "auto" | "on" | "off"
    this.noaaMode = "auto"; // "auto" | "on" | "off"
    this._syncCaptureMpx();
  }

  _syncCaptureMpx() {
    this.demod.captureMpx =
      this.demod.mode === "WFM" &&
      (this.decoderMode === "auto" || this.decoderMode === "rds");
  }

  resetDc() {
    this._dcI = 0;
    this._dcQ = 0;
    this._dcReady = false;
  }

  _removeIqDc(iq, sampleRate) {
    const n = iq.length >>> 1;
    if (!this.dcRemove || n === 0 || !(sampleRate > 0)) return iq;
    if (this._dcSampleRate !== sampleRate) {
      this._dcSampleRate = sampleRate;
      this.resetDc();
    }
    if (!this._dcReady) {
      // Seed from the average of the first block so the first FFT has no DC transient.
      const initCount = Math.min(n, Math.max(4096, this.fft.size));
      let sumI = 0;
      let sumQ = 0;
      for (let i = 0; i < initCount; i++) {
        sumI += iq[i * 2];
        sumQ += iq[i * 2 + 1];
      }
      this._dcI = sumI / initCount;
      this._dcQ = sumQ / initCount;
      this._dcReady = true;
    }
    if (!this._dcBuffer || this._dcBuffer.length !== iq.length) {
      this._dcBuffer = new Float32Array(iq.length);
    }
    const out = this._dcBuffer;
    // ~100 ms time constant: narrow notch around the hardware center frequency.
    const alpha = 1 - Math.exp(-1 / (sampleRate * 0.1));
    let dcI = this._dcI;
    let dcQ = this._dcQ;
    for (let i = 0; i < n * 2; i += 2) {
      const xI = iq[i];
      const xQ = iq[i + 1];
      out[i] = xI - dcI;
      out[i + 1] = xQ - dcQ;
      dcI += alpha * (xI - dcI);
      dcQ += alpha * (xQ - dcQ);
    }
    this._dcI = dcI;
    this._dcQ = dcQ;
    return out;
  }

  configure(cfg = {}) {
    if (typeof cfg.dcRemove === "boolean" && cfg.dcRemove !== this.dcRemove) {
      this.dcRemove = cfg.dcRemove;
      this.resetDc();
    }
    if (typeof cfg.centerFreqHz === "number" && cfg.centerFreqHz !== this.centerFreqHz) {
      this.resetDc();
      this.channels.reset();
      this.fft.resetSmoothing(); // another band has another noise floor
      this.audioResampler.reset();
      this.listenResampler.reset();
      this.rightResampler.reset();
      this.subtoneResampler.reset();
    }
    if (Number.isFinite(cfg.tuneSeq)) {
      if (cfg.tuneSeq !== this.tuneSeq) {
        this.tuneSeq = cfg.tuneSeq;
        this.resetSquelch();
        this.resetDc();
        this.demod.resetListening();
      }
    }
    if (cfg.resetSquelch === true) {
      this.resetSquelch();
    }
    if (cfg.fftSize && cfg.fftSize !== this.fft.size) {
      this.fft = new FFT(cfg.fftSize);
    }
    if (typeof cfg.averaging === "number") {
      this.averaging = Math.max(0, Math.min(0.95, cfg.averaging));
    }
    if (typeof cfg.peakHold === "boolean") {
      if (!cfg.peakHold && this.peakHold) {
        this.fft.resetPeakHold();
      }
      this.peakHold = cfg.peakHold;
    }
    if (cfg.mode) {
      const prevMode = this.demod.mode;
      this.demod.setMode(cfg.mode, typeof cfg.bandwidthHz === "number");
      if (prevMode !== this.demod.mode) {
        this.rdsDecoder.reset();
        this.sstvDecoder.reset();
        this.noaaDecoder.reset();
        this.resetSquelch();
      }
    }
    if (typeof cfg.bandwidthHz === "number") {
      this.demod.setBandwidthHz(cfg.bandwidthHz);
    }
    if (typeof cfg.offsetHz === "number") {
      this.demod.setOffsetHz(cfg.offsetHz);
    }
    if (typeof cfg.squelchDb === "number") {
      this.demod.setSquelchDb(cfg.squelchDb);
    }
    if (typeof cfg.squelchAuto === "boolean") this.demod.squelchAuto = cfg.squelchAuto;
    if (cfg.agcMode) {
      this.demod.setAgcMode(cfg.agcMode);
    }
    this.blanker.setLevel(cfg.blanker);
    this.demod.listening.configure(cfg);
    this.demod.listeningRight.configure(cfg);
    if (typeof cfg.stereo === "boolean") this.demod.stereo.enabled = cfg.stereo;
    if (typeof cfg.decoderMode === "string") {
      this.decoderMode = cfg.decoderMode;
    }
    if (typeof cfg.adsbEnabled === "boolean") {
      this.adsbEnabled = cfg.adsbEnabled;
    }
    if (typeof cfg.acarsEnabled === "boolean") {
      this.acarsEnabled = cfg.acarsEnabled;
    }
    if (typeof cfg.centerFreqHz === "number") {
      this.centerFreqHz = cfg.centerFreqHz;
    }
    if (Array.isArray(cfg.watch)) this.channels.configure(cfg.watch);
    if (cfg.ism433Mode === "auto" || cfg.ism433Mode === "on" || cfg.ism433Mode === "off") {
      this.ism433Mode = cfg.ism433Mode;
    }
    if (typeof cfg.ism433Enabled === "boolean") {
      this.ism433Mode = cfg.ism433Enabled ? "on" : "auto";
    }
    if (typeof cfg.subtoneEnabled === "boolean") {
      this.subtoneEnabled = cfg.subtoneEnabled;
    }
    if (cfg.sstvMode === "auto" || cfg.sstvMode === "on" || cfg.sstvMode === "off") {
      this.sstvMode = cfg.sstvMode;
    }
    if (cfg.noaaMode === "auto" || cfg.noaaMode === "on" || cfg.noaaMode === "off") {
      this.noaaMode = cfg.noaaMode;
    }
    if (typeof cfg.sstvManualMode === "string") {
      this.sstvDecoder.setManualMode(cfg.sstvManualMode);
    }
    if (typeof cfg.sstvSlantPct === "number") {
      this.sstvDecoder.setSlantPct(cfg.sstvSlantPct);
    }
    this._syncCaptureMpx();
  }

  resetPeakHold() {
    this.fft.resetPeakHold();
  }

  resetDecoders(which = "all") {
    if (which === "all" || which === "cw") this.cwDecoder.reset();
    if (which === "all" || which === "aprs") this.aprsDecoder.reset();
    if (which === "all" || which === "rds") this.rdsDecoder.reset();
    if (which === "all" || which === "adsb") this.adsbDecoder.reset();
    if (which === "all" || which === "acars") this.acarsDecoder.reset();
    if (which === "all" || which === "ais") this.aisDecoder.reset();
    if (which === "all" || which === "pocsag") this.pocsagDecoder.reset();
    if (which === "all" || which === "dmr") this.dmrDecoder.reset();
    for (const [system, decoder] of Object.entries(this.digitalDecoders)) if (which === "all" || which === system) decoder.reset();
    if (which === "all" || which === "rs41") this.rs41Decoder.reset();
    if (which === "all" || which === "vdl2") this.vdl2Decoder.reset();
    if (which === "all" || which === "ft8") this.ft8Decoder.reset();
    if (which === "all" || which === "lrpt") this.lrptDecoder.reset();
    if (which === "all" || which === "ism433") this.ism433Decoder.clear();
    if (which === "all" || which === "subtone") this.subtoneDetector.reset();
    if (which === "all" || which === "sstv") this.sstvDecoder.reset();
    if (which === "all" || which === "noaa") this.noaaDecoder.reset();
  }

  isIsm433Active() {
    if (this.ism433Mode === "on") return true;
    if (this.ism433Mode === "off") return false;
    const tuned = this.centerFreqHz + this.demod.offsetHz;
    return Math.abs(tuned - ISM_433_FREQ_HZ) <= 500_000;
  }

  /** AIS needs both of its channels inside the received band; in "auto", also one of them tuned. */
  isAisActive(sampleRate) {
    if (Math.abs(AIS_CENTER_HZ - this.centerFreqHz) + 35_000 > sampleRate * USABLE_BAND) return false;
    if (this.decoderMode === "ais") return true;
    return this.decoderMode === "auto" && Math.abs(this.centerFreqHz + this.demod.offsetHz - AIS_CENTER_HZ) <= 50_000;
  }

  /** Radiosondes: in "auto", when one of their channels is tuned. */
  isRs41Active() {
    if (this.demod.mode !== "NFM") return false;
    const tuned = this.centerFreqHz + this.demod.offsetHz;
    return this.decoderMode === "rs41" || (this.decoderMode === "auto" && tuned >= RS41_BAND_HZ[0] && tuned <= RS41_BAND_HZ[1]);
  }

  /** Digital radios ("dmr", "p25" or "nxdn"): in "auto", on any narrowband FM channel that is not of another digital signal. */
  isDigitalActive(system, sampleRate) {
    if (this.demod.mode !== "NFM") return false;
    if (this.decoderMode === system) return true;
    return this.decoderMode === "auto" && !this.isAisActive(sampleRate) && !this.isRs41Active() && !this._onLrptChannel();
  }

  /** VDL Mode 2: any of its channels inside the received band; in "auto", also one of them tuned. */
  isVdl2Active(sampleRate) {
    if (!Vdl2Decoder.channelsInside(this.centerFreqHz, sampleRate * USABLE_BAND).length) return false;
    if (this.decoderMode === "vdl2") return true;
    const tuned = this.centerFreqHz + this.demod.offsetHz;
    return this.decoderMode === "auto" && tuned > VDL2_CHANNELS_HZ[0] - VDL2_SPACING_HZ / 2 && tuned < VDL2_CHANNELS_HZ.at(-1) + VDL2_SPACING_HZ / 2;
  }

  /** FT8: in "auto", on the frequencies set aside for it. The 3 kHz above the tuned one are read. */
  isFt8Active(sampleRate) {
    if (this.demod.mode !== "USB") return false;
    if (Math.abs(this.demod.offsetHz + 1_600) + 1_600 > sampleRate / 2) return false;
    return this.decoderMode === "ft8" || (this.decoderMode === "auto" && isFt8Dial(this.centerFreqHz + this.demod.offsetHz));
  }

  /** Meteor-M images: the whole channel inside the received band; in "auto", when it is tuned. */
  isLrptActive(sampleRate) {
    if (Math.abs(this.demod.offsetHz) + LRPT_PASS_HZ > sampleRate / 2) return false;
    return this.decoderMode === "lrpt" || (this.decoderMode === "auto" && this._onLrptChannel());
  }

  _onLrptChannel() {
    return this.demod.mode === "NFM" && Math.abs(this.centerFreqHz + this.demod.offsetHz - LRPT_FREQ_HZ) <= 20_000;
  }

  isSstvActive() {
    if (this.sstvMode === "on") return true;
    if (this.sstvMode === "off") return false;
    if (this.decoderMode === "sstv") return true;
    if (this.decoderMode === "off") return false;
    if (this.sstvDecoder.manualMode !== "auto") return true;
    const mode = this.demod.mode;
    if (mode !== "NFM" && mode !== "USB" && mode !== "LSB") return false;
    const tuned = this.centerFreqHz + this.demod.offsetHz;
    return (
      SSTV_FREQS_HZ.some((hz) => Math.abs(tuned - hz) <= 60_000) ||
      Math.abs(tuned - 14_230_000) <= 30_000 ||
      Math.abs(tuned - 145_500_000) <= 50_000
    );
  }

  isNoaaActive() {
    if (this.noaaMode === "on") return true;
    if (this.noaaMode === "off") return false;
    if (this.decoderMode === "noaa") return true;
    if (this.decoderMode === "off") return false;
    if (this.demod.mode !== "NFM") return false;
    const tuned = this.centerFreqHz + this.demod.offsetHz;
    return tuned >= 136_950_000 && tuned <= 138_100_000 && !this._onLrptChannel();
  }

  /** Clear squelch hysteresis/hold so a previous channel cannot leak into the next. */
  resetSquelch() {
    this.demod._squelchOpen = false;
    this.demod._squelchHoldRemaining = 0;
    this.subtoneDetector.reset();
    this.ism433Decoder.reset();
    this.ismEnvelope.reset();
  }

  reset() {
    this.fft.resetSmoothing();
    this.fft.resetPeakHold();
    this.demod.reset();
    this.channels.reset();
    this.resetDc();
    this.audioResampler.reset();
    this.listenResampler.reset();
    this.rightResampler.reset();
    this.blanker.reset();
    this.subtoneResampler.reset();
    this.resetSquelch();
    this.resetDecoders("all");
  }

  processBlock(iqInterleaved, sampleRate, clipRatio = 0) {
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    this._syncCaptureMpx();
    const rawIq = iqInterleaved;
    iqInterleaved = this._removeIqDc(rawIq, sampleRate);
    const spec = this.fft.computeSpectrumDb(iqInterleaved, this.averaging, this.peakHold);
    // CTCSS and DCS only exist in narrowband FM: in broadcast FM, the bass of the music looks like tones
    const runSubtone = this.subtoneEnabled && this.demod.mode === "NFM";
    const runAis = this.isAisActive(sampleRate);
    const runRs41 = this.isRs41Active();
    const runPocsag = this.demod.mode === "NFM" && (this.decoderMode === "pocsag" || (this.decoderMode === "auto" && !runAis && !runRs41));
    const runDmr = this.isDigitalActive("dmr", sampleRate);
    const digitalSystems = Object.keys(this.digitalDecoders).filter((system) => this.isDigitalActive(system, sampleRate));
    const tapDiscriminator = runSubtone || runPocsag || runRs41 || runDmr || digitalSystems.length > 0;
    if (tapDiscriminator) {
      const pairs = iqInterleaved.length >>> 1;
      this.demod._subBuf = new Float32Array(pairs + 16);
      this.demod._subIdx = 0;
    } else {
      this.demod._subBuf = null;
    }
    // A manually tuned channel centered on the hardware LO can contain a real
    // AM/FM carrier at 0 Hz. Preserve that carrier for audio demodulation;
    // the spectrum still removes DC, and offset channels use corrected IQ.
    const off = this.demod.offsetHz;
    const bw = this.demod.bandwidthHz;
    let lo = off - bw / 2;
    let hi = off + bw / 2;
    if (this.demod.mode === "USB") {
      lo = off;
      hi = off + bw;
    } else if (this.demod.mode === "LSB") {
      lo = off - bw;
      hi = off;
    }
    const centeredChannel = lo <= 20 && hi >= -20;
    const channelIq = centeredChannel ? rawIq : iqInterleaved;
    // Channel power integrates noise over the demod bandwidth, while the noise
    // floor is per FFT bin, so flat noise already reads ~10*log10(bw/binHz) dB.
    const binHz = sampleRate > 0 ? sampleRate / this.fft.size : 1;
    const noiseIntegrationDb = 10 * Math.log10(Math.max(1, bw / binHz));
    const watching = this.channels.receivers.size > 0;
    const density = this.demod.squelchAuto || watching ? this.noiseMeter.measure(iqInterleaved, sampleRate) : null;
    const channels = watching ? this.channels.process(iqInterleaved, sampleRate, this.centerFreqHz, density) : [];
    if (this.demod.squelchAuto) {
      this.demod.noiseDb = density === null ? null : 10 * Math.log10(density * bw + 1e-12);
    }
    const demodulated = this.demod.process(this.blanker.process(channelIq, sampleRate), sampleRate);
    const { signalDb, squelchOpen, mpx, mpxRate, audioRate } = demodulated;
    let subBuf = this.demod._subBuf ? this.demod._subBuf.subarray(0, this.demod._subIdx) : null;
    this.demod._subBuf = null;

    const targetAudioRate = this.demod.audioSampleRate || 48_000;
    const actualAudioRate = audioRate || targetAudioRate;
    const audio = audioRate
      ? this.audioResampler.process(demodulated.audio, actualAudioRate, targetAudioRate)
      : demodulated.audio;
    const effAudioRate = targetAudioRate;
    // The filtered audio goes to the speaker and the recorder; the decoders keep the original.
    const { listenAudio, listenRight } = demodulated;
    let heard = audio;
    let heardRight = null;
    if (listenAudio && audioRate) {
      // Both channels always go through, so they stay aligned when the stereo comes and goes
      const right = this.rightResampler.process(listenRight || listenAudio, actualAudioRate, targetAudioRate);
      heard = this.listenResampler.process(listenAudio, actualAudioRate, targetAudioRate);
      if (listenRight) heardRight = right;
    }
    // The automatic squelch only silences what is heard: decoders also read weaker signals.
    const decodeOpen = squelchOpen || this.demod.squelchAuto;
    if (!squelchOpen) heard = new Float32Array(heard.length);
    if (tapDiscriminator && this.demod.mode !== this._subtoneMode) {
      this.subtoneResampler.reset();
      this._subtoneMode = this.demod.mode;
    }
    if (tapDiscriminator && subBuf && subBuf.length) {
      subBuf = this.subtoneResampler.process(subBuf, actualAudioRate, targetAudioRate);
    }
    const mode = this.demod.mode;
    const decMode = this.decoderMode;

    let cwAppended = "";
    let cwWpm = this.cwDecoder.wpm;
    let aprsPackets = [];
    let rds = null;
    let adsbFrames = [];
    let acarsMessages = [];
    let aisMessages = [];
    let pocsagMessages = [];
    let dmr = null; // null while DMR is not being looked for
    let dmrCalls = [];
    let dmrPackets = [];
    const digital = {}; // of P25 and NXDN, only while they are being looked for
    let sondeFrames = [];
    let vdl2Frames = [];
    let vdl2Unread = null; // null while VDL2 is not being looked for
    let ft8Messages = [];
    const runFt8 = this.isFt8Active(sampleRate);
    let ismPackets = [];
    let ismStats = null;
    let subtone = null;

    const tunedFreqHz = this.centerFreqHz + this.demod.offsetHz;
    const nearAdsb = Math.abs(this.centerFreqHz - 1_090_000_000) <= 1_500_000;
    const nearAcars = Math.abs(tunedFreqHz - 131_550_000) <= 500_000;

    if (decMode !== "off") {
      const runCw = decMode === "cw" || (decMode === "auto" && mode === "CW");
      const runAprs = decMode === "aprs" || (decMode === "auto" && mode === "NFM");
      const runRds = (decMode === "rds" || (decMode === "auto" && mode === "WFM")) && mpx && mpx.length > 0;
      const runAdsb = this.adsbEnabled || decMode === "adsb" || (decMode === "auto" && nearAdsb);
      const runAcars = this.acarsEnabled || decMode === "acars" || (decMode === "auto" && mode === "AM" && nearAcars);

      if (runCw && decodeOpen) {
        const cwRes = this.cwDecoder.processAudio(audio, effAudioRate);
        cwAppended = cwRes.appended;
        cwWpm = cwRes.wpm;
      }
      if (runAprs && decodeOpen) {
        aprsPackets = this.aprsDecoder.processAudio(audio, effAudioRate);
      }
      if (runRds) {
        rds = this.rdsDecoder.processMpx(mpx, mpxRate);
      }
      if (runAdsb) {
        adsbFrames = this.adsbDecoder.processIq(iqInterleaved, sampleRate);
      }
      if (runAcars && decodeOpen) {
        acarsMessages = this.acarsDecoder.processAudio(audio, effAudioRate);
      }
      if (runAis) {
        aisMessages = this.aisDecoder.processIq(iqInterleaved, sampleRate, this.centerFreqHz);
      }
      if (this.isVdl2Active(sampleRate)) {
        vdl2Frames = this.vdl2Decoder.processIq(iqInterleaved, sampleRate, this.centerFreqHz, sampleRate * USABLE_BAND);
        vdl2Unread = this.vdl2Decoder.unread;
      }
      if (runPocsag && subBuf && subBuf.length) {
        pocsagMessages = this.pocsagDecoder.process(subBuf, effAudioRate);
      }
      if (subBuf && subBuf.length) {
        // P25 goes first: it has the surest check, and while it is there the others can only be mistaken
        let isP25 = false;
        for (const system of digitalSystems) {
          const decoder = this.digitalDecoders[system];
          if (isP25) {
            decoder.reset();
            continue;
          }
          const calls = decoder.process(subBuf, tunedFreqHz);
          digital[system] = { calls, packets: decoder.packets, status: decoder.getStatus() };
          isP25 ||= system === "p25" && digital.p25.status.receiving;
        }
        if (runDmr && isP25) this.dmrDecoder.reset();
        else if (runDmr) {
          dmrCalls = this.dmrDecoder.process(subBuf, tunedFreqHz);
          dmrPackets = this.dmrDecoder.packets;
          dmr = this.dmrDecoder.getStatus();
        }
      }
      if (runRs41 && subBuf && subBuf.length) {
        sondeFrames = this.rs41Decoder.process(subBuf, effAudioRate).map((f) => ({ ...f, freqHz: tunedFreqHz }));
      }
    }

    if (runFt8) {
      ft8Messages = this.ft8Decoder.process(channelIq, sampleRate, this.demod.offsetHz, { dialHz: Math.round(tunedFreqHz) });
    }

    const runLrpt = this.isLrptActive(sampleRate);
    const lrptStrips = runLrpt ? this.lrptDecoder.processIq(iqInterleaved, sampleRate, this.centerFreqHz, this.demod.offsetHz) : [];

    if (runSubtone && subBuf && subBuf.length) {
      subtone = this.subtoneDetector.processAudio(subBuf, effAudioRate);
      if (!subtone || !subtone.type) subtone = null;
    }

    const ismActive = this.isIsm433Active();
    if (ismActive) {
      const env = this.ismEnvelope.process(channelIq, sampleRate, this.demod.offsetHz);
      ismPackets = this.ism433Decoder.processEnvelope(env.envelope, env.rate, Date.now());
    }
    ismStats = { active: ismActive, mode: this.ism433Mode, ...this.ism433Decoder.getStats() };

    let sstvRows = [];
    const sstvActive = this.isSstvActive();
    if (sstvActive && decodeOpen && audio.length) {
      const sstvRes = this.sstvDecoder.processAudio(audio, effAudioRate);
      sstvRows = sstvRes.rows;
    }
    const sstvStatus = { active: sstvActive, ...this.sstvDecoder.getStatus() };

    let noaaLines = [];
    const noaaActive = this.isNoaaActive();
    if (noaaActive && decodeOpen && audio.length) {
      const noaaRes = this.noaaDecoder.processAudio(audio, effAudioRate);
      noaaLines = noaaRes.lines;
    }
    const noaaStatus = { active: noaaActive, ...this.noaaDecoder.getStatus() };

    const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
    const snrDb = Math.max(0, signalDb - spec.noiseFloorDb);
    // Normalized so that noise-only channels read ~0-4 dB regardless of mode.
    const channelSnrDb = Math.max(0, snrDb - noiseIntegrationDb);
    const sUnits = dbfsToSUnits(signalDb);

    return {
      spectrumDb: spec.binsDb,
      peakDb: spec.peakBinsDb,
      audio: heard,
      audioRight: heardRight, // null: mono
      channels, // watched ones
      decoded: {
        cwAppended,
        cwWpm,
        aprsPackets,
        rds,
        adsbFrames,
        acarsMessages,
        aisMessages,
        pocsagMessages,
        dmr,
        dmrCalls,
        dmrPackets,
        digital,
        sondeFrames,
        vdl2Frames,
        vdl2Unread,
        ft8Messages,
        ft8Status: { active: runFt8, ...this.ft8Decoder.getStatus() },
        lrptStrips,
        lrptStatus: { active: runLrpt, ...this.lrptDecoder.getStatus() },
        ismPackets,
        ismStats,
        sstvRows,
        sstvStatus,
        noaaLines,
        noaaStatus,
      },
      metrics: {
        signalDb,
        noiseDb: spec.noiseFloorDb,
        snrDb,
        channelSnrDb,
        sUnits,
        squelchOpen,
        squelchDb: this.demod.squelchAuto ? null : this.demod.squelchDb,
        tuneSeq: this.tuneSeq || 0,
        clipPct: clipRatio * 100,
        carrierOffsetHz: demodulated.carrierOffsetHz ?? null, // WFM only
        audioRate: effAudioRate,
        stereo: heardRight !== null && squelchOpen,
        notchesHz: this.demod.listening.notch.frequencies,
        dspMs: t1 - t0,
        subtone,
      },
    };
  }
}
