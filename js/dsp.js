// Pure-JS SDR DSP Engine: Radix-2 FFT, Frequency Shifter, AM/NFM/WFM Demodulators, Squelch

export const MODE_BANDWIDTH_HZ = Object.freeze({
  AM: 10_000,
  NFM: 15_000,
  WFM: 180_000,
});

export class FFT {
  constructor(size = 1024) {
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
    this._hasSmooth = false;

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

  // Computes FFT-shifted magnitude spectrum in dBFS from interleaved Float32 I/Q
  computeSpectrumDb(iqInterleaved, smoothing = 0.65) {
    const N = this.size;
    const re = this._re;
    const im = this._im;
    const win = this._window;
    const bitRev = this._bitRev;

    const availablePairs = Math.floor(iqInterleaved.length / 2);
    const count = Math.min(N, availablePairs);

    // Apply Hann window and bit-reversal copy
    for (let i = 0; i < N; i++) {
      const j = bitRev[i];
      if (i < count) {
        const w = win[i];
        re[j] = iqInterleaved[i * 2] * w;
        im[j] = iqInterleaved[i * 2 + 1] * w;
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

    const halfN = N >>> 1;
    const invNorm = this._invNorm;
    const binsDb = new Float32Array(N);
    const smooth = this._smooth;
    const alpha = Math.max(0, Math.min(0.95, smoothing));

    let peakDb = -140;
    let peakBin = halfN;

    for (let i = 0; i < N; i++) {
      // FFT-shift: negative frequencies first, DC at halfN, positive frequencies right
      const src = (i + halfN) & (N - 1);
      const mag = Math.hypot(re[src], im[src]) * invNorm;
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
    }
    this._hasSmooth = true;

    // Estimate noise floor using 30th percentile
    const sorted = Float32Array.from(binsDb).sort();
    const noiseFloorDb = sorted[Math.floor(N * 0.30)];
    const snrDb = Math.max(0, peakDb - noiseFloorDb);

    return {
      binsDb,
      noiseFloorDb,
      peakDb,
      peakBin,
      snrDb,
    };
  }
}

class ComplexBiquadLPF {
  constructor() {
    this.b0 = 1;
    this.b1 = 0;
    this.b2 = 0;
    this.a1 = 0;
    this.a2 = 0;
    this.reset();
  }

  configure(sampleRate, cutoffHz, q = 0.7071) {
    const fc = Math.max(100, Math.min(sampleRate * 0.45, cutoffHz));
    const w0 = (2 * Math.PI * fc) / sampleRate;
    const cosW = Math.cos(w0);
    const sinW = Math.sin(w0);
    const alpha = sinW / (2 * q);
    const a0 = 1 + alpha;
    this.b0 = ((1 - cosW) / 2) / a0;
    this.b1 = (1 - cosW) / a0;
    this.b2 = ((1 - cosW) / 2) / a0;
    this.a1 = (-2 * cosW) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  reset() {
    this.x1r = 0; this.x2r = 0; this.y1r = 0; this.y2r = 0;
    this.x1i = 0; this.x2i = 0; this.y1i = 0; this.y2i = 0;
  }

  processSample(re, im) {
    const yr = this.b0 * re + this.b1 * this.x1r + this.b2 * this.x2r - this.a1 * this.y1r - this.a2 * this.y2r;
    this.x2r = this.x1r; this.x1r = re;
    this.y2r = this.y1r; this.y1r = yr;

    const yi = this.b0 * im + this.b1 * this.x1i + this.b2 * this.x2i - this.a1 * this.y1i - this.a2 * this.y2i;
    this.x2i = this.x1i; this.x1i = im;
    this.y2i = this.y1i; this.y1i = yi;

    return [yr, yi];
  }
}

export class SdrDemodulator {
  constructor(audioRate = 48_000) {
    this.audioRate = audioRate;
    this.mode = "WFM";
    this.offsetHz = 0;
    this.squelchDb = -65;

    // Oscillator state for frequency shifting
    this._oscRe = 1;
    this._oscIm = 0;
    this._oscCount = 0;

    // Channel filter
    this._lpf = new ComplexBiquadLPF();
    this._configuredRate = 0;
    this._configuredMode = "";

    // FM discriminator previous IQ sample
    this._prevRe = 1;
    this._prevIm = 0;

    // De-emphasis & audio filters
    this._deemph = 0;
    this._dcPrevIn = 0;
    this._dcPrevOut = 0;
    this._agcGain = 2.0;

    // Resampler phase accumulator
    this._resampPhase = 0;
    this._lastSample = 0;
    this._lastI = 0;
    this._lastQ = 0;

    // Squelch state
    this._powerEma = 1e-8;
    this._squelchOpen = false;
    this._squelchHoldSamples = 0;
    this._squelchGain = 0;
    this.signalDb = -100;
  }

  setMode(mode) {
    if (mode !== "AM" && mode !== "NFM" && mode !== "WFM") return;
    if (this.mode !== mode) {
      this.mode = mode;
      this.reset();
    }
  }

  setOffsetHz(offsetHz) {
    this.offsetHz = Number(offsetHz) || 0;
  }

  setSquelchDb(db) {
    this.squelchDb = Math.max(-120, Math.min(0, Number(db)));
  }

  reset() {
    this._oscRe = 1;
    this._oscIm = 0;
    this._oscCount = 0;
    this._lpf.reset();
    this._prevRe = 1;
    this._prevIm = 0;
    this._deemph = 0;
    this._dcPrevIn = 0;
    this._dcPrevOut = 0;
    this._agcGain = 2.0;
    this._resampPhase = 0;
    this._lastSample = 0;
    this._lastI = 0;
    this._lastQ = 0;
    this._configuredRate = 0;
  }

  process(iqInterleaved, sampleRate) {
    const numPairs = iqInterleaved.length >>> 1;
    if (numPairs === 0) {
      return { audio: new Float32Array(0), squelchOpen: this._squelchOpen, signalDb: this.signalDb };
    }

    // Stage 1: Mix by -offsetHz and decimate to intermediate rate (~200-256 kHz)
    const decim1 = Math.max(1, Math.floor(sampleRate / 220_000));
    const interRate = sampleRate / decim1;

    if (this._configuredRate !== interRate || this._configuredMode !== this.mode) {
      const cutoff =
        this.mode === "WFM" ? 95_000 : this.mode === "NFM" ? 7_500 : 5_000;
      this._lpf.configure(interRate, cutoff, 0.7071);
      this._configuredRate = interRate;
      this._configuredMode = this.mode;
    }

    const dAngle = (-2 * Math.PI * this.offsetHz) / sampleRate;
    const stepRe = Math.cos(dAngle);
    const stepIm = Math.sin(dAngle);
    let oscRe = this._oscRe;
    let oscIm = this._oscIm;

    const interLen = Math.floor(numPairs / decim1);
    const interI = new Float32Array(interLen);
    const interQ = new Float32Array(interLen);
    const invDecim1 = 1 / decim1;

    let idx = 0;
    for (let out = 0; out < interLen; out++) {
      let sumI = 0;
      let sumQ = 0;
      for (let k = 0; k < decim1; k++) {
        const sI = iqInterleaved[idx];
        const sQ = iqInterleaved[idx + 1];
        idx += 2;

        // Complex multiply (sI + j*sQ) * (oscRe + j*oscIm)
        sumI += sI * oscRe - sQ * oscIm;
        sumQ += sI * oscIm + sQ * oscRe;

        const nextRe = oscRe * stepRe - oscIm * stepIm;
        const nextIm = oscRe * stepIm + oscIm * stepRe;
        oscRe = nextRe;
        oscIm = nextIm;
      }

      // Periodic oscillator renormalization to prevent floating-point drift
      if ((++this._oscCount & 255) === 0) {
        const invMag = 1 / Math.hypot(oscRe, oscIm);
        oscRe *= invMag;
        oscIm *= invMag;
      }

      const [fi, fq] = this._lpf.processSample(sumI * invDecim1, sumQ * invDecim1);
      interI[out] = fi;
      interQ[out] = fq;
    }
    this._oscRe = oscRe;
    this._oscIm = oscIm;

    // Measure channel power for squelch
    let blockPower = 0;
    for (let i = 0; i < interLen; i++) {
      blockPower += interI[i] * interI[i] + interQ[i] * interQ[i];
    }
    blockPower = interLen > 0 ? blockPower / interLen : 1e-12;
    this._powerEma = 0.72 * this._powerEma + 0.28 * blockPower;
    this.signalDb = Math.max(-120, Math.min(5, 10 * Math.log10(this._powerEma + 1e-12)));

    // Stage 2: Demodulate & resample to audioRate (48 kHz)
    const ratio = interRate / this.audioRate;
    const expectedOut = Math.ceil((interLen + 1) / ratio);
    const outBuf = new Float32Array(expectedOut);
    let outCount = 0;

    if (this.mode === "WFM") {
      // Discriminator at intermediate rate, de-emphasis 75 us, then average+resample to 48 kHz
      const tau = 75e-6;
      const dt = 1 / interRate;
      const deAlpha = dt / (tau + dt);
      const fmGain = interRate / (2 * Math.PI * 75_000);

      let prevRe = this._prevRe;
      let prevIm = this._prevIm;
      let deemph = this._deemph;

      const demod = new Float32Array(interLen);
      for (let i = 0; i < interLen; i++) {
        const re = interI[i];
        const im = interQ[i];
        const cross = im * prevRe - re * prevIm;
        const dot = re * prevRe + im * prevIm;
        prevRe = re;
        prevIm = im;
        const inst = Math.atan2(cross, dot) * fmGain;
        deemph += deAlpha * (inst - deemph);
        demod[i] = deemph;
      }
      this._prevRe = prevRe;
      this._prevIm = prevIm;
      this._deemph = deemph;

      // Resample with boxcar anti-aliasing over ratio window
      let phase = this._resampPhase;
      while (phase < interLen) {
        const i0 = Math.floor(phase);
        const i1 = Math.min(interLen - 1, i0 + 1);
        const frac = phase - i0;
        const s0 = i0 >= 0 ? demod[i0] : this._lastSample;
        const s1 = demod[i1];
        const sample = s0 + frac * (s1 - s0);
        outBuf[outCount++] = Math.tanh(sample * 0.85);
        phase += ratio;
      }
      this._resampPhase = phase - interLen;
      if (interLen > 0) this._lastSample = demod[interLen - 1];
    } else if (this.mode === "AM") {
      // Resample filtered baseband I/Q to 48 kHz, then envelope + DC blocker + AGC
      let phase = this._resampPhase;
      let dcPrevIn = this._dcPrevIn;
      let dcPrevOut = this._dcPrevOut;
      let agcGain = this._agcGain;

      while (phase < interLen) {
        const i0 = Math.floor(phase);
        const i1 = Math.min(interLen - 1, i0 + 1);
        const frac = phase - i0;
        const r0 = i0 >= 0 ? interI[i0] : this._lastI;
        const q0 = i0 >= 0 ? interQ[i0] : this._lastQ;
        const re = r0 + frac * (interI[i1] - r0);
        const im = q0 + frac * (interQ[i1] - q0);

        const env = Math.hypot(re, im);
        // DC blocker (removes AM carrier DC component)
        const ac = env - dcPrevIn + 0.994 * dcPrevOut;
        dcPrevIn = env;
        dcPrevOut = ac;

        // Smooth AGC
        const level = Math.abs(ac * agcGain);
        if (level > 0.35) {
          agcGain *= 0.997;
        } else if (level < 0.18) {
          agcGain *= 1.0004;
        }
        if (agcGain < 0.25) agcGain = 0.25;
        if (agcGain > 20) agcGain = 20;

        outBuf[outCount++] = Math.tanh(ac * agcGain);
        phase += ratio;
      }
      this._resampPhase = phase - interLen;
      this._dcPrevIn = dcPrevIn;
      this._dcPrevOut = dcPrevOut;
      this._agcGain = agcGain;
      if (interLen > 0) {
        this._lastI = interI[interLen - 1];
        this._lastQ = interQ[interLen - 1];
      }
    } else {
      // NFM: Resample filtered baseband I/Q to 48 kHz, then conjugate FM discriminator + de-emphasis
      let phase = this._resampPhase;
      let prevRe = this._prevRe;
      let prevIm = this._prevIm;
      let deemph = this._deemph;
      let dcPrevIn = this._dcPrevIn;
      let dcPrevOut = this._dcPrevOut;

      const fmGain = this.audioRate / (2 * Math.PI * 5_000);
      const tau = 300e-6;
      const dt = 1 / this.audioRate;
      const deAlpha = dt / (tau + dt);

      while (phase < interLen) {
        const i0 = Math.floor(phase);
        const i1 = Math.min(interLen - 1, i0 + 1);
        const frac = phase - i0;
        const r0 = i0 >= 0 ? interI[i0] : this._lastI;
        const q0 = i0 >= 0 ? interQ[i0] : this._lastQ;
        const re = r0 + frac * (interI[i1] - r0);
        const im = q0 + frac * (interQ[i1] - q0);

        const cross = im * prevRe - re * prevIm;
        const dot = re * prevRe + im * prevIm;
        prevRe = re;
        prevIm = im;

        const inst = Math.atan2(cross, dot) * fmGain;
        deemph += deAlpha * (inst - deemph);

        // Gentle DC / sub-audible tone blocker
        const hp = deemph - dcPrevIn + 0.985 * dcPrevOut;
        dcPrevIn = deemph;
        dcPrevOut = hp;

        outBuf[outCount++] = Math.tanh(hp * 0.75);
        phase += ratio;
      }
      this._resampPhase = phase - interLen;
      this._prevRe = prevRe;
      this._prevIm = prevIm;
      this._deemph = deemph;
      this._dcPrevIn = dcPrevIn;
      this._dcPrevOut = dcPrevOut;
      if (interLen > 0) {
        this._lastI = interI[interLen - 1];
        this._lastQ = interQ[interLen - 1];
      }
    }

    const audio = outBuf.subarray(0, outCount);

    // Squelch with 2 dB hysteresis & 350 ms hold
    const holdSamples = Math.round(this.audioRate * 0.35);
    if (this.signalDb >= this.squelchDb) {
      this._squelchOpen = true;
      this._squelchHoldSamples = holdSamples;
    } else if (this.signalDb < this.squelchDb - 2) {
      if (this._squelchHoldSamples > 0) {
        this._squelchHoldSamples = Math.max(0, this._squelchHoldSamples - outCount);
      } else {
        this._squelchOpen = false;
      }
    }

    // Smooth squelch gating to prevent clicks
    const targetGain = this._squelchOpen ? 1.0 : 0.0;
    let g = this._squelchGain;
    const ramp = 0.01;
    for (let i = 0; i < outCount; i++) {
      if (g < targetGain) g = Math.min(targetGain, g + ramp);
      else if (g > targetGain) g = Math.max(targetGain, g - ramp);
      audio[i] *= g;
    }
    this._squelchGain = g;

    return {
      audio,
      squelchOpen: this._squelchOpen,
      signalDb: this.signalDb,
    };
  }
}
