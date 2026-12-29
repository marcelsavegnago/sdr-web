// Synthetic IQ Demo Device — tests all 6 modes (WFM, NFM, AM, USB, LSB, CW) without USB hardware

const MORSE_TABLE = {
  C: "-.-.",
  Q: "--.-",
  D: "-..",
  E: ".",
  S: "...",
  R: ".-.",
  W: ".--",
  B: "-...",
  K: "-.-",
  " ": " ",
};

function buildMorseEnvelope(text) {
  // Returns array of 0/1 dit slots (1 dit = 70 ms ~ 17 WPM)
  const slots = [];
  for (const ch of text.toUpperCase()) {
    if (ch === " ") {
      slots.push(0, 0, 0, 0);
      continue;
    }
    const code = MORSE_TABLE[ch];
    if (!code) continue;
    for (const sym of code) {
      if (sym === ".") slots.push(1, 0);
      else if (sym === "-") slots.push(1, 1, 1, 0);
    }
    slots.push(0, 0);
  }
  slots.push(0, 0, 0, 0, 0, 0);
  return new Uint8Array(slots);
}

const CW_BEACON_SLOTS = buildMorseEnvelope("CQ CQ DE SDRWEB K");
const CW_DIT_SEC = 0.07;

const DEMO_SIGNALS = [
  // FM Commercial Broadcast band (~99.5 MHz)
  {
    id: "fm-995",
    freqHz: 99_500_000,
    kind: "wfm",
    amp: 0.42,
    devHz: 55_000,
    notes: [440, 554.37, 659.25, 880, 659.25, 554.37],
  },
  {
    id: "fm-999",
    freqHz: 99_900_000,
    kind: "wfm",
    amp: 0.24,
    devHz: 45_000,
    notes: [330, 392, 493.88, 587.33],
  },
  // Aviation AM (Ribeirão Preto SBRP)
  {
    id: "sbrp-app",
    freqHz: 119_750_000,
    kind: "am-voice",
    amp: 0.32,
    burstPeriod: 4.5,
    burstDuty: 0.62,
    baseTone: 520,
  },
  {
    id: "sbrp-twr",
    freqHz: 126_800_000,
    kind: "am-voice",
    amp: 0.28,
    burstPeriod: 5.2,
    burstDuty: 0.55,
    baseTone: 660,
  },
  // CW Beacon & SSB (USB/LSB) in 2m Weak-Signal sub-band (144.100 - 144.250 MHz)
  {
    id: "cw-beacon",
    freqHz: 144_100_000,
    kind: "cw",
    amp: 0.34,
  },
  {
    id: "ssb-lsb",
    freqHz: 144_160_000,
    kind: "lsb",
    amp: 0.28,
    baseTone: 620,
  },
  {
    id: "ssb-usb",
    freqHz: 144_200_000,
    kind: "usb",
    amp: 0.34,
    baseTone: 540,
  },
  // APRS 144.390 MHz (NFM AFSK bursts)
  {
    id: "aprs",
    freqHz: 144_390_000,
    kind: "nfm-afsk",
    amp: 0.36,
    devHz: 3_500,
    burstPeriod: 2.8,
    burstDuty: 0.35,
  },
  // HAM VHF 146.520 MHz (NFM)
  {
    id: "ham-vhf",
    freqHz: 146_520_000,
    kind: "nfm-voice",
    amp: 0.30,
    devHz: 3_800,
    burstPeriod: 4.0,
    burstDuty: 0.65,
    baseTone: 480,
  },
  // HAM UHF 438.950 MHz (NFM)
  {
    id: "ham-uhf",
    freqHz: 438_950_000,
    kind: "nfm-voice",
    amp: 0.30,
    devHz: 3_500,
    burstPeriod: 3.8,
    burstDuty: 0.6,
    baseTone: 590,
  },
];

export class DemoSDRDevice {
  constructor() {
    this.type = "demo";
    this.name = "Modo Demo (IQ sintético)";
    this.sampleRate = 1_024_000;
    this.frequency = 99_500_000;
    this._running = false;
    this._timer = null;
    this._sampleIndex = 0;
    this._fmPhases = new Map();
    this._rng = 0x12345678;
  }

  async open() {
    return { name: this.name, sampleRate: this.sampleRate };
  }

  async setFrequency(freqHz) {
    this.frequency = Math.max(1_000_000, Math.min(6_000_000_000, Math.round(freqHz)));
  }

  async setSampleRate(sampleRateHz) {
    this.sampleRate = Math.max(256_000, Math.min(8_000_000, Math.round(sampleRateHz)));
  }

  _randNormal() {
    let x = this._rng;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this._rng = x >>> 0;
    const u1 = ((this._rng & 0xffff) / 65536) - 0.5;
    const u2 = (((this._rng >>> 16) & 0xffff) / 65536) - 0.5;
    return (u1 + u2) * 1.4;
  }

  _generateBlock(numSamples) {
    const iq = new Float32Array(numSamples * 2);
    const fs = this.sampleRate;
    const halfFs = fs * 0.46;
    const twoPi = Math.PI * 2;
    const startIdx = this._sampleIndex;

    // Background thermal noise floor (~ -68 dBFS)
    const noiseAmp = 0.008;
    for (let i = 0; i < numSamples * 2; i++) {
      iq[i] = this._randNormal() * noiseAmp;
    }

    for (const sig of DEMO_SIGNALS) {
      const df = sig.freqHz - this.frequency;
      if (Math.abs(df) > halfFs) continue;

      const omega = (twoPi * df) / fs;
      const amp = sig.amp;

      if (sig.kind === "wfm") {
        let fmPhase = this._fmPhases.get(sig.id) || 0;
        const devRad = (twoPi * sig.devHz) / fs;
        const notes = sig.notes;
        for (let i = 0; i < numSamples; i++) {
          const n = startIdx + i;
          const t = n / fs;
          const noteIdx = Math.floor(t * 2.2) % notes.length;
          const fNote = notes[noteIdx];
          const env = 0.65 + 0.35 * Math.sin(twoPi * 2.2 * t);
          const audio =
            (0.65 * Math.sin(twoPi * fNote * t) +
              0.25 * Math.sin(twoPi * fNote * 0.5 * t) +
              0.1 * Math.sin(twoPi * fNote * 2 * t)) *
            env;
          fmPhase += devRad * audio;
          if (fmPhase > twoPi) fmPhase -= twoPi;
          else if (fmPhase < -twoPi) fmPhase += twoPi;
          const ph = omega * n + fmPhase;
          iq[i * 2] += amp * Math.cos(ph);
          iq[i * 2 + 1] += amp * Math.sin(ph);
        }
        this._fmPhases.set(sig.id, fmPhase);
      } else if (sig.kind === "am-voice") {
        for (let i = 0; i < numSamples; i++) {
          const n = startIdx + i;
          const t = n / fs;
          const cycle = (t % sig.burstPeriod) / sig.burstPeriod;
          if (cycle > sig.burstDuty) continue;
          const syllable = 0.55 + 0.45 * Math.sin(twoPi * 4.2 * t);
          const audio =
            (0.55 * Math.sin(twoPi * sig.baseTone * t) +
              0.3 * Math.sin(twoPi * (sig.baseTone * 1.48) * t) +
              0.15 * Math.sin(twoPi * (sig.baseTone * 2.1) * t)) *
            syllable;
          const env = amp * (1 + 0.65 * audio);
          const ph = omega * n;
          iq[i * 2] += env * Math.cos(ph);
          iq[i * 2 + 1] += env * Math.sin(ph);
        }
      } else if (sig.kind === "cw") {
        const totalSlots = CW_BEACON_SLOTS.length;
        for (let i = 0; i < numSamples; i++) {
          const n = startIdx + i;
          const t = n / fs;
          const slotFloat = (t / CW_DIT_SEC) % totalSlots;
          const slotIdx = Math.floor(slotFloat);
          if (!CW_BEACON_SLOTS[slotIdx]) continue;
          // Soft edge shaping to avoid key clicks
          const frac = slotFloat - slotIdx;
          let env = 1;
          if (frac < 0.08) env = frac / 0.08;
          else if (frac > 0.92) env = (1 - frac) / 0.08;
          const ph = omega * n;
          iq[i * 2] += amp * env * Math.cos(ph);
          iq[i * 2 + 1] += amp * env * Math.sin(ph);
        }
      } else if (sig.kind === "usb" || sig.kind === "lsb") {
        const sign = sig.kind === "usb" ? 1 : -1;
        for (let i = 0; i < numSamples; i++) {
          const n = startIdx + i;
          const t = n / fs;
          const syllable = 0.5 + 0.5 * Math.sin(twoPi * 3.1 * t);
          const base = sig.baseTone;
          // Analytic single-sideband signal: sum of complex exponentials strictly above (USB) or below (LSB) carrier
          const ph1 = omega * n + sign * twoPi * base * t;
          const ph2 = omega * n + sign * twoPi * (base * 1.65) * t;
          const ph3 = omega * n + sign * twoPi * (base * 2.35) * t;
          const scale = amp * syllable;
          iq[i * 2] += scale * (0.55 * Math.cos(ph1) + 0.3 * Math.cos(ph2) + 0.15 * Math.cos(ph3));
          iq[i * 2 + 1] += scale * (0.55 * Math.sin(ph1) + 0.3 * Math.sin(ph2) + 0.15 * Math.sin(ph3));
        }
      } else if (sig.kind === "nfm-afsk" || sig.kind === "nfm-voice") {
        let fmPhase = this._fmPhases.get(sig.id) || 0;
        const devRad = (twoPi * sig.devHz) / fs;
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
    const blockSamples = 32768;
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
