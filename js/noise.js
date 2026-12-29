// Listening aids: impulse blanker (IQ), whistle notch and noise reduction (audio).
// The decoders keep receiving the untouched audio: these filters would damage data signals.

export const NR_LEVELS = Object.freeze({ off: 0, low: 10, medium: 16, high: 24 }); // maximum cut, dB
export const NOTCH_MODES = Object.freeze(["off", "auto", "manual"]);
export const BLANKER_LEVELS = Object.freeze({ off: 0, low: 7, high: 4 }); // times the average level
export const NOTCH_MIN_HZ = 100;
export const NOTCH_MAX_HZ = 6_000;

/** In-place radix-2 complex FFT. */
class ComplexFft {
  constructor(size) {
    this.size = size;
    this._rev = new Uint32Array(size);
    for (let i = 1; i < size; i++) this._rev[i] = (this._rev[i >> 1] >> 1) | (i & 1 ? size >> 1 : 0);
    this._cos = Float64Array.from({ length: size / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / size));
    this._sin = Float64Array.from({ length: size / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / size));
  }

  run(re, im) {
    const n = this.size;
    for (let i = 0; i < n; i++) {
      const j = this._rev[i];
      if (j > i) {
        [re[i], re[j]] = [re[j], re[i]];
        [im[i], im[j]] = [im[j], im[i]];
      }
    }
    for (let half = 1; half < n; half <<= 1) {
      const step = n / (half * 2);
      for (let start = 0; start < n; start += half * 2) {
        for (let k = 0; k < half; k++) {
          const c = this._cos[k * step];
          const s = this._sin[k * step];
          const a = start + k;
          const b = a + half;
          const tr = re[b] * c - im[b] * s;
          const ti = re[b] * s + im[b] * c;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
  }
}

const hann = (n) => Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));

/**
 * Cuts short pulses (ignition, electric fences, switching supplies) before the channel
 * filter, where they still last microseconds. Longer bursts are signals and pass untouched.
 */
export class ImpulseBlanker {
  constructor() {
    this.factor = 0;
    this.reset();
  }

  setLevel(level) {
    if (Object.hasOwn(BLANKER_LEVELS, level)) this.factor = BLANKER_LEVELS[level];
  }

  reset() {
    this._average = 0;
  }

  /** Returns the same array when there is nothing to cut, or a cleaned copy. */
  process(iq, sampleRate) {
    const n = iq.length >>> 1;
    if (!this.factor || !n) return iq;
    const maxRun = Math.max(2, Math.round(sampleRate * 50e-6));
    const guard = Math.max(1, Math.round(sampleRate * 1.5e-6));
    const alpha = 1 / (sampleRate * 0.002);
    if (!this._average) {
      let sum = 0;
      for (let i = 0; i < iq.length; i++) sum += Math.abs(iq[i]);
      this._average = sum / n;
    }
    let average = this._average;
    let out = iq;
    let start = -1;
    let last = 0;
    const cut = () => {
      if (last - start >= maxRun) return;
      if (out === iq) out = iq.slice();
      out.fill(0, Math.max(0, start - guard) * 2, Math.min(n, last + guard + 1) * 2);
    };
    for (let i = 0; i < n; i++) {
      const level = Math.abs(iq[i * 2]) + Math.abs(iq[i * 2 + 1]);
      const limit = average * this.factor;
      if (level > limit) {
        if (start < 0) start = i;
        last = i;
        average += alpha * (limit - average);
      } else {
        average += alpha * (level - average);
        if (start >= 0 && i - last > guard) {
          cut();
          start = -1;
        }
      }
    }
    if (start >= 0) cut();
    this._average = Math.max(average, 1e-9);
    return out;
  }
}

/** Narrow second-order notch. */
class NotchFilter {
  constructor(widthHz) {
    this.widthHz = widthHz;
    this.freqHz = 0;
    this._x1 = this._x2 = this._y1 = this._y2 = 0;
  }

  tune(freqHz, rate) {
    if (freqHz === this.freqHz && rate === this._rate) return;
    this.freqHz = freqHz;
    this._rate = rate;
    const w = (2 * Math.PI * freqHz) / rate;
    const alpha = Math.tan((Math.PI * this.widthHz) / rate);
    this._b = 1 / (1 + alpha);
    this._c = -2 * Math.cos(w) * this._b;
    this._a2 = (1 - alpha) * this._b;
  }

  process(audio) {
    const { _b: b, _c: c, _a2: a2 } = this;
    let { _x1: x1, _x2: x2, _y1: y1, _y2: y2 } = this;
    for (let i = 0; i < audio.length; i++) {
      const x = audio[i];
      const y = b * x + c * x1 + b * x2 - c * y1 - a2 * y2;
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = Math.abs(y) < 1e-20 ? 0 : y;
      audio[i] = y;
    }
    this._x1 = x1;
    this._x2 = x2;
    this._y1 = y1;
    this._y2 = y2;
  }
}

const TONE_FFT = 8192;
const TONE_HOP = 4096;
const MAX_TONES = 4;
const TONE_PEAK_RATIO = 30; // 15 dB above its neighborhood
const TONE_CONFIRM = 10; // consecutive looks (~0.9 s): speech and music rarely hold a pitch that long
const TONE_RELEASE = 8;

/** Finds steady whistles (another carrier beating with the tuned one). */
export class ToneFinder {
  constructor() {
    this._fft = new ComplexFft(TONE_FFT);
    this._window = hann(TONE_FFT);
    this._ring = new Float32Array(TONE_FFT);
    this._re = new Float64Array(TONE_FFT);
    this._im = new Float64Array(TONE_FFT);
    this._power = new Float64Array(TONE_FFT / 2);
    this.reset();
  }

  reset() {
    this._ring.fill(0);
    this._pos = 0;
    this._pending = 0;
    this._tracks = [];
  }

  /** Frequencies confirmed so far, strongest first. */
  get tones() {
    return this._tracks
      .filter((t) => t.confirmed)
      .sort((a, b) => b.power - a.power)
      .slice(0, MAX_TONES)
      .map((t) => t.hz);
  }

  push(audio, rate) {
    for (let i = 0; i < audio.length; i++) {
      this._ring[this._pos] = audio[i];
      this._pos = (this._pos + 1) % TONE_FFT;
      if (++this._pending >= TONE_HOP) {
        this._pending = 0;
        this._look(rate);
      }
    }
  }

  _look(rate) {
    const { _re: re, _im: im, _power: power } = this;
    for (let i = 0; i < TONE_FFT; i++) re[i] = this._ring[(this._pos + i) % TONE_FFT] * this._window[i];
    im.fill(0);
    this._fft.run(re, im);
    for (let k = 0; k < power.length; k++) power[k] = re[k] * re[k] + im[k] * im[k];

    const binHz = rate / TONE_FFT;
    const first = Math.max(45, Math.ceil(NOTCH_MIN_HZ / binHz));
    const lastBin = Math.min(power.length - 45, Math.floor(NOTCH_MAX_HZ / binHz));
    const peaks = [];
    for (let k = first; k <= lastBin; k++) {
      const p = power[k];
      if (p <= power[k - 1] || p < power[k + 1] || p < 1e-9) continue;
      // Narrow: already far down 5 bins (~30 Hz) away on both sides
      if (power[k - 5] * 16 > p || power[k + 5] * 16 > p) continue;
      let around = 0;
      for (let d = 5; d <= 44; d++) around += power[k - d] + power[k + d];
      if (p < (around / 80) * TONE_PEAK_RATIO) continue;
      const [l, c, r] = [power[k - 1], p, power[k + 1]].map((v) => Math.log(v + 1e-30));
      peaks.push({ hz: (k + (0.5 * (l - r)) / (l - 2 * c + r || -1)) * binHz, power: p });
    }

    for (const t of this._tracks) {
      const i = peaks.findIndex((p) => Math.abs(p.hz - t.hz) < binHz);
      if (i >= 0) {
        const [peak] = peaks.splice(i, 1);
        t.hz += 0.3 * (peak.hz - t.hz);
        t.power = peak.power;
        t.missed = 0;
        if (++t.seen >= TONE_CONFIRM) t.confirmed = true;
      } else {
        t.missed++;
      }
    }
    this._tracks = this._tracks.filter((t) => t.missed <= (t.confirmed ? TONE_RELEASE : 0));
    peaks.sort((a, b) => b.power - a.power);
    for (const p of peaks.slice(0, 24)) this._tracks.push({ ...p, seen: 1, missed: 0, confirmed: false });
  }
}

export class WhistleNotch {
  constructor() {
    this.mode = "off";
    this.manualHz = 1_000;
    this._finder = new ToneFinder();
    this._filters = [];
  }

  reset() {
    this._finder.reset();
    this._filters = [];
  }

  configure(mode, manualHz) {
    if (NOTCH_MODES.includes(mode) && mode !== this.mode) {
      this.mode = mode;
      this.reset();
    }
    if (manualHz >= NOTCH_MIN_HZ && manualHz <= NOTCH_MAX_HZ) this.manualHz = manualHz;
  }

  get frequencies() {
    return this._filters.map((f) => Math.round(f.freqHz));
  }

  /** Filters in place. allowAuto is false where a steady tone is the signal (CW, music). */
  process(audio, rate, allowAuto) {
    let tones = [];
    if (this.mode === "manual") tones = [this.manualHz];
    else if (this.mode === "auto" && allowAuto) {
      this._finder.push(audio, rate);
      tones = this._finder.tones;
    }
    // Keep the state of a filter that is only following a small drift
    const old = this._filters;
    this._filters = tones.map((hz) => {
      const i = old.findIndex((f) => Math.abs(f.freqHz - hz) < 15);
      const filter = i >= 0 ? old.splice(i, 1)[0] : new NotchFilter(this.mode === "manual" ? 100 : 50);
      if (this.mode === "manual" || Math.abs(filter.freqHz - hz) > 0.5) filter.tune(hz, rate);
      return filter;
    });
    for (const f of this._filters) f.process(audio);
  }
}

const NR_SIZE = 1024;
const NR_HOP = 256;
const SPEECH_XI = 10 ** 1.5; // SNR expected where there is speech (15 dB)

/**
 * Spectral noise reduction: follows the noise of each frequency (speech presence
 * probability) and attenuates what does not rise above it (decision-directed Wiener gain).
 */
export class NoiseReducer {
  constructor() {
    this.latency = NR_SIZE;
    this.maxCutDb = 0;
    this._fft = new ComplexFft(NR_SIZE);
    this._window = hann(NR_SIZE).map(Math.sqrt);
    this._re = new Float64Array(NR_SIZE);
    this._im = new Float64Array(NR_SIZE);
    const bins = NR_SIZE / 2 + 1;
    this._noise = new Float64Array(bins);
    this._presence = new Float64Array(bins);
    this._clean = new Float64Array(bins); // speech power estimated in the previous frame
    this._gain = new Float64Array(bins);
    this._in = new Float64Array(NR_SIZE);
    this._out = new Float64Array(NR_SIZE);
    this.reset();
  }

  setLevel(level) {
    if (Object.hasOwn(NR_LEVELS, level)) this.maxCutDb = NR_LEVELS[level];
  }

  reset() {
    this._in.fill(0);
    this._out.fill(0);
    this._clean.fill(0);
    this._presence.fill(0);
    this._noise.fill(0);
    this._pos = 0;
    this._frames = 0;
  }

  /** Same length as the input, delayed by `latency` samples. */
  process(audio) {
    const out = new Float32Array(audio.length);
    for (let i = 0; i < audio.length; i++) {
      this._in[NR_SIZE - NR_HOP + this._pos] = audio[i];
      out[i] = this._out[this._pos];
      if (++this._pos === NR_HOP) {
        this._pos = 0;
        this._frame();
      }
    }
    return out;
  }

  _frame() {
    const { _re: re, _im: im, _noise: noise, _gain: gain, _window: win } = this;
    for (let i = 0; i < NR_SIZE; i++) re[i] = this._in[i] * win[i];
    im.fill(0);
    this._in.copyWithin(0, NR_HOP);
    this._fft.run(re, im);

    const floor = 10 ** (-this.maxCutDb / 20);
    const starting = this._frames < 20; // ~0.1 s: plain average until there is an estimate
    this._frames++;
    for (let k = 0; k < gain.length; k++) {
      const power = re[k] * re[k] + im[k] * im[k] + 1e-12;
      if (starting) {
        noise[k] += (power - noise[k]) / this._frames;
      } else {
        const post = Math.min(power / noise[k], 200);
        const p = 1 / (1 + (1 + SPEECH_XI) * Math.exp((-post * SPEECH_XI) / (1 + SPEECH_XI)));
        this._presence[k] = 0.96 * this._presence[k] + 0.04 * p;
        // Stuck on "speech" for long: the noise itself went up
        const presence = this._presence[k] > 0.99 ? Math.min(p, 0.99) : p;
        noise[k] += 0.07 * (1 - presence) * (power - noise[k]);
      }
      const post = power / noise[k];
      const prior = 0.98 * (this._clean[k] / noise[k]) + 0.02 * Math.max(post - 1, 0);
      const g = prior / (1 + prior);
      this._clean[k] = g * g * power;
      gain[k] = Math.max(floor, g);
    }

    const half = NR_SIZE / 2;
    for (let k = 0; k <= half; k++) {
      re[k] *= gain[k];
      im[k] *= gain[k];
      if (k > 0 && k < half) {
        re[NR_SIZE - k] *= gain[k];
        im[NR_SIZE - k] *= gain[k];
      }
    }
    // Inverse transform: the real part of FFT(conj(X)) / N
    for (let i = 0; i < NR_SIZE; i++) im[i] = -im[i];
    this._fft.run(re, im);
    this._out.copyWithin(0, NR_HOP);
    this._out.fill(0, NR_SIZE - NR_HOP);
    // Four overlapping squared windows add up to 2
    for (let i = 0; i < NR_SIZE; i++) this._out[i] += (re[i] * win[i]) / (NR_SIZE * 2);
  }
}

/** Audio chain for listening: notch, then noise reduction. */
export class ListeningFilter {
  constructor() {
    this.notch = new WhistleNotch();
    this.reducer = new NoiseReducer();
    this._delay = new Float32Array(this.reducer.latency);
  }

  configure({ notchMode, notchHz, noiseReduction }) {
    const wasReducing = this.reducer.maxCutDb > 0;
    this.notch.configure(notchMode, notchHz);
    this.reducer.setLevel(noiseReduction);
    if (this.reducer.maxCutDb > 0 && !wasReducing) {
      this.reducer.reset(); // what it held is from when it was last on
      this._delay.fill(0);
    }
  }

  get active() {
    return this.notch.mode !== "off" || this.reducer.maxCutDb > 0;
  }

  reset() {
    this.notch.reset();
    this.reducer.reset();
    this._delay.fill(0);
  }

  /**
   * Returns the clean audio and the level reference for the AGC: the audio before the noise
   * reduction, aligned with it. An AGC fed with clean audio would raise the noise in pauses.
   */
  process(audio, rate, allowAutoNotch) {
    const input = Float32Array.from(audio);
    this.notch.process(input, rate, allowAutoNotch);
    if (!this.reducer.maxCutDb) return { clean: input, reference: input };
    const clean = this.reducer.process(input);
    const joined = new Float32Array(this._delay.length + input.length);
    joined.set(this._delay);
    joined.set(input, this._delay.length);
    this._delay = joined.slice(input.length);
    return { clean, reference: joined.subarray(0, input.length) };
  }
}
