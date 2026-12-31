// Watched channels: received at the same time as the tuned one, inside the same band.

export const MAX_CHANNELS = 4;
export const CHANNEL_MODES = Object.freeze(["NFM", "AM"]); // the squelch tells when these have a signal
export const USABLE_BAND = 0.44; // of the sample rate, each side: the radio's filter rolls off beyond

/** Valid, distinct channels, at most MAX_CHANNELS. */
export function sanitizeChannels(raw) {
  const out = [];
  for (const c of Array.isArray(raw) ? raw : []) {
    if (!c || !Number.isFinite(c.freqHz) || c.freqHz <= 0 || !CHANNEL_MODES.includes(c.mode)) continue;
    if (!Number.isFinite(c.bandwidthHz) || c.bandwidthHz <= 0) continue;
    const freqHz = Math.round(c.freqHz);
    if (out.length < MAX_CHANNELS && !out.some((o) => o.freqHz === freqHz)) {
      out.push({ freqHz, mode: c.mode, bandwidthHz: c.bandwidthHz, name: String(c.name || "").slice(0, 60), listen: c.listen === true });
    }
  }
  return out;
}

/** Runs in the DSP worker: one demodulator per watched channel. */
export class ChannelBank {
  constructor(createReceiver) {
    this.createReceiver = createReceiver; // () => { demod, resampler, tapResampler, identifiers }
    this.receivers = new Map(); // freqHz -> receiver
  }

  configure(channels) {
    const kept = new Map();
    for (const { freqHz, mode, bandwidthHz } of channels) {
      const rx = this.receivers.get(freqHz) || this.createReceiver();
      rx.demod.squelchAuto = true;
      rx.demod.setMode(mode, true);
      rx.demod.setBandwidthHz(bandwidthHz);
      kept.set(freqHz, rx);
    }
    this.receivers = kept;
  }

  /** The radio moved, or another one was connected. */
  reset() {
    for (const rx of this.receivers.values()) {
      const { demod, resampler } = rx;
      this._closed(rx);
      demod.reset();
      demod._squelchOpen = false;
      demod._squelchHoldRemaining = 0;
      resampler.reset();
    }
  }

  _closed(rx) {
    rx.tapResampler.reset();
    for (const [, decoder] of rx.identifiers) decoder.reset();
    rx.digital = null;
  }

  /** Name of the digital radio system, which is only noise to the ear, or null. Known after a fraction of a second. */
  _digitalSystem(rx, audioRate, open) {
    const { demod, tapResampler, identifiers } = rx;
    const tap = demod._subBuf?.subarray(0, demod._subIdx);
    demod._subBuf = null;
    if (!open || !tap) {
      if (rx.open) this._closed(rx);
    } else if (!rx.digital) {
      const samples = tapResampler.process(tap, audioRate, demod.audioSampleRate);
      for (const [, decoder] of identifiers) decoder.process(samples);
      rx.digital = identifiers.find(([, decoder]) => decoder.getStatus().receiving)?.[0] ?? null;
    }
    rx.open = open;
    return rx.digital ?? null;
  }

  /** noiseDensity: noise power per Hz. Returns one result per channel; audio is null when closed. */
  process(iq, sampleRate, centerFreqHz, noiseDensity) {
    const results = [];
    for (const [freqHz, rx] of this.receivers) {
      const { demod, resampler } = rx;
      const offsetHz = freqHz - centerFreqHz;
      if (Math.abs(offsetHz) + demod.bandwidthHz / 2 > sampleRate * USABLE_BAND || noiseDensity === null) {
        results.push({ freqHz, inBand: false, open: false, digital: null, snrDb: 0, audio: null });
        continue;
      }
      demod.setOffsetHz(offsetHz);
      demod.noiseDb = 10 * Math.log10(noiseDensity * demod.bandwidthHz + 1e-12);
      if (demod.mode === "NFM") {
        demod._subBuf = new Float32Array((iq.length >>> 1) + 16);
        demod._subIdx = 0;
      }
      const res = demod.process(iq, sampleRate);
      const audio = resampler.process(res.audio, res.audioRate, demod.audioSampleRate);
      results.push({
        freqHz,
        inBand: true,
        open: res.squelchOpen,
        digital: this._digitalSystem(rx, res.audioRate, res.squelchOpen),
        snrDb: Math.max(0, res.signalDb - demod.noiseDb),
        audio: res.squelchOpen ? audio : null,
      });
    }
    return results;
  }
}

/** Adds the watched channels being listened to to the audio of the tuned one. */
export class ChannelMixer {
  constructor() {
    this._queues = new Map(); // freqHz -> samples not yet played
  }

  add(freqHz, audio) {
    const queue = this._queues.get(freqHz);
    if (!queue) this._queues.set(freqHz, audio);
    else {
      const joined = new Float32Array(queue.length + audio.length);
      joined.set(queue);
      joined.set(audio, queue.length);
      this._queues.set(freqHz, joined.length > 9600 ? joined.slice(-9600) : joined); // 200 ms at most
    }
  }

  /** Blocks of different channels differ by a sample or so: what is left waits for the next one. */
  mix(left, right = null) {
    if (!this._queues.size) return { left, right };
    const outL = Float32Array.from(left);
    const outR = right && Float32Array.from(right);
    for (const [freqHz, queue] of this._queues) {
      const n = Math.min(queue.length, outL.length);
      for (let i = 0; i < n; i++) {
        outL[i] += queue[i];
        if (outR) outR[i] += queue[i];
      }
      if (n < queue.length) this._queues.set(freqHz, queue.subarray(n));
      else this._queues.delete(freqHz);
    }
    return { left: outL, right: outR };
  }
}
