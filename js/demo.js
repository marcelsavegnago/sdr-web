// Modo Demo SDR — gera I/Q sintético realista em tempo real sem hardware

export const DEMO_DEFAULT_SAMPLE_RATE = 1_024_000;

export class DemoSDRDevice {
  constructor() {
    this.type = "demo";
    this.name = "Modo Demo (Simulador RF)";
    this.sampleRate = DEMO_DEFAULT_SAMPLE_RATE;
    this.frequency = 99_500_000;
    this.gainDb = 24;
    this._running = false;
    this._timer = null;
    this._sampleIndex = 0;
    this._fmPhases = new Map();
  }

  async open() {
    this._sampleIndex = 0;
    this._fmPhases.clear();
  }

  async setFrequency(freqHz) {
    this.frequency = Math.max(1_000_000, Math.min(6_000_000_000, Math.round(freqHz)));
  }

  async setSampleRate(sampleRateHz) {
    this.sampleRate = Math.max(256_000, Math.min(2_048_000, Math.round(sampleRateHz)));
  }

  async setGain(gainDb) {
    this.gainDb = Math.max(0, Math.min(60, Number(gainDb) || 0));
  }

  _getBandSignals() {
    const f = this.frequency;
    const halfSpan = this.sampleRate * 0.48;
    const list = [];

    const addIfVisible = (sig) => {
      const offset = sig.freqHz - f;
      if (Math.abs(offset) <= halfSpan) {
        list.push({ ...sig, offset });
      }
    };

    // Aviação (118–137 MHz)
    addIfVisible({ id: "atc1", freqHz: 119_750_000, kind: "am-voice", amp: 0.22, baseTone: 410, burstPeriod: 7.5, burstDuty: 0.58 });
    addIfVisible({ id: "atc2", freqHz: 126_800_000, kind: "am-voice", amp: 0.20, baseTone: 520, burstPeriod: 6.2, burstDuty: 0.62 });
    addIfVisible({ id: "atis", freqHz: 119_900_000, kind: "am-voice", amp: 0.11, baseTone: 330, burstPeriod: 12.0, burstDuty: 0.85 });

    // Rádio FM (88–108 MHz)
    addIfVisible({ id: "fm1", freqHz: 99_500_000, kind: "wfm", amp: 0.34, chord: [261.63, 329.63, 392.0, 523.25], tempo: 2.2 });
    addIfVisible({ id: "fm2", freqHz: 99_100_000, kind: "wfm", amp: 0.20, chord: [293.66, 369.99, 440.0, 587.33], tempo: 1.7 });
    addIfVisible({ id: "fm3", freqHz: 99_800_000, kind: "wfm", amp: 0.16, chord: [220.0, 277.18, 329.63, 440.0], tempo: 2.8 });

    // APRS & HAM VHF (144–148 MHz)
    addIfVisible({ id: "aprs", freqHz: 144_390_000, kind: "nfm-afsk", amp: 0.24, burstPeriod: 4.5, burstDuty: 0.28 });
    addIfVisible({ id: "ham2m", freqHz: 146_520_000, kind: "nfm-voice", amp: 0.25, baseTone: 460, burstPeriod: 8.0, burstDuty: 0.65 });
    addIfVisible({ id: "ham2m_aux", freqHz: 146_640_000, kind: "nfm-voice", amp: 0.13, baseTone: 610, burstPeriod: 9.5, burstDuty: 0.50 });

    // HAM UHF (430–440 MHz)
    addIfVisible({ id: "ham70", freqHz: 438_950_000, kind: "nfm-voice", amp: 0.23, baseTone: 490, burstPeriod: 7.0, burstDuty: 0.60 });
    addIfVisible({ id: "ham70_b", freqHz: 438_800_000, kind: "nfm-afsk", amp: 0.14, burstPeriod: 5.5, burstDuty: 0.30 });

    // Fallback test beacon if tuned outside known presets
    if (list.length === 0) {
      list.push({
        id: "beacon",
        freqHz: f + 45_000,
        offset: 45_000,
        kind: "nfm-voice",
        amp: 0.20,
        baseTone: 550,
        burstPeriod: 6.0,
        burstDuty: 0.70,
      });
    }

    return list;
  }

  _generateBlock(numSamples) {
    const fs = this.sampleRate;
    const iq = new Float32Array(numSamples * 2);
    const gainScale = Math.pow(10, (this.gainDb - 24) / 25);
    const noiseAmp = 0.012 * gainScale;
    const signals = this._getBandSignals();
    const twoPi = Math.PI * 2;
    const startIdx = this._sampleIndex;

    // Fast pseudo-random Gaussian-like noise (sum of 3 uniforms)
    let seed = (startIdx * 1664525 + 1013904223) >>> 0;
    const nextRand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed / 4294967296) - 0.5;
    };

    for (let i = 0; i < numSamples; i++) {
      const nI = (nextRand() + nextRand() + nextRand()) * noiseAmp;
      const nQ = (nextRand() + nextRand() + nextRand()) * noiseAmp;
      iq[i * 2] = nI;
      iq[i * 2 + 1] = nQ;
    }

    for (const sig of signals) {
      const amp = sig.amp * gainScale;
      const omega = (twoPi * sig.offset) / fs;

      if (sig.kind === "am-voice") {
        for (let i = 0; i < numSamples; i++) {
          const n = startIdx + i;
          const t = n / fs;
          const cycle = (t % sig.burstPeriod) / sig.burstPeriod;
          if (cycle > sig.burstDuty) continue;

          // Speech-like syllabic modulation
          const syllable = 0.5 + 0.5 * Math.sin(twoPi * 4.2 * t) * Math.sin(twoPi * 1.15 * t + 0.4);
          const audio =
            (0.55 * Math.sin(twoPi * sig.baseTone * t) +
              0.30 * Math.sin(twoPi * (sig.baseTone * 1.85) * t) +
              0.15 * Math.sin(twoPi * (sig.baseTone * 2.75) * t)) *
            syllable;
          const env = amp * (1 + 0.72 * audio);
          const ph = omega * n;
          iq[i * 2] += env * Math.cos(ph);
          iq[i * 2 + 1] += env * Math.sin(ph);
        }
      } else if (sig.kind === "wfm") {
        let fmPhase = this._fmPhases.get(sig.id) || 0;
        const dev = 60_000; // 60 kHz FM deviation
        const devRad = (twoPi * dev) / fs;
        for (let i = 0; i < numSamples; i++) {
          const n = startIdx + i;
          const t = n / fs;
          const noteIdx = Math.floor(t * sig.tempo) % sig.chord.length;
          const noteFreq = sig.chord[noteIdx];
          const env = 0.7 + 0.3 * Math.sin(twoPi * (sig.tempo * 0.5) * t);
          const audio =
            (0.65 * Math.sin(twoPi * noteFreq * t) +
              0.25 * Math.sin(twoPi * noteFreq * 2 * t) +
              0.10 * Math.sin(twoPi * 19_000 * t)) *
            env;
          fmPhase += devRad * audio;
          if (fmPhase > twoPi) fmPhase -= twoPi;
          else if (fmPhase < -twoPi) fmPhase += twoPi;
          const ph = omega * n + fmPhase;
          iq[i * 2] += amp * Math.cos(ph);
          iq[i * 2 + 1] += amp * Math.sin(ph);
        }
        this._fmPhases.set(sig.id, fmPhase);
      } else if (sig.kind === "nfm-voice" || sig.kind === "nfm-afsk") {
        let fmPhase = this._fmPhases.get(sig.id) || 0;
        const dev = 3_500; // 3.5 kHz NFM deviation
        const devRad = (twoPi * dev) / fs;
        for (let i = 0; i < numSamples; i++) {
          const n = startIdx + i;
          const t = n / fs;
          const cycle = (t % sig.burstPeriod) / sig.burstPeriod;
          if (cycle > sig.burstDuty) continue;

          let audio;
          if (sig.kind === "nfm-afsk") {
            const bit = (Math.floor(t * 1200) * 1103515245) & 1;
            const tone = bit ? 2200 : 1200;
            audio = Math.sin(twoPi * tone * t);
          } else {
            const syllable = 0.55 + 0.45 * Math.sin(twoPi * 3.6 * t);
            audio =
              (0.6 * Math.sin(twoPi * sig.baseTone * t) +
                0.3 * Math.sin(twoPi * (sig.baseTone * 1.5) * t)) *
              syllable;
          }
          fmPhase += devRad * audio;
          if (fmPhase > twoPi) fmPhase -= twoPi;
          else if (fmPhase < -twoPi) fmPhase += twoPi;
          const ph = omega * n + fmPhase;
          iq[i * 2] += amp * Math.cos(ph);
          iq[i * 2 + 1] += amp * Math.sin(ph);
        }
        this._fmPhases.set(sig.id, fmPhase);
      }
    }

    // Clip to [-1, 1] and compute clip ratio
    let clipped = 0;
    for (let i = 0; i < iq.length; i++) {
      if (iq[i] >= 0.995) {
        iq[i] = 1;
        clipped++;
      } else if (iq[i] <= -0.995) {
        iq[i] = -1;
        clipped++;
      }
    }

    this._sampleIndex += numSamples;
    return { iq, clipRatio: clipped / iq.length };
  }

  async startRx(onSamples) {
    if (this._running) return;
    this._running = true;
    const blockSamples = 32768; // ~32 ms @ 1.024 MSPS
    const tickMs = Math.max(16, Math.round((blockSamples / this.sampleRate) * 1000));

    const emit = () => {
      if (!this._running) return;
      const { iq, clipRatio } = this._generateBlock(blockSamples);
      onSamples(iq, this.sampleRate, clipRatio);
    };

    emit();
    this._timer = setInterval(emit, tickMs);
  }

  async stopRx() {
    this._running = false;
    if (this._timer !== null) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  async close() {
    await this.stopRx();
  }
}
