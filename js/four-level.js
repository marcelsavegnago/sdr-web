// Shared pieces of the digital voice radios (DMR, P25 and NXDN). All of them send two bits per
// symbol as one of four frequencies, and none of the decoders opens the voice.
import { SampleHistory, sampleAt } from "./fsk.js";

export const RATE = 48_000;
export const LEVELS = [1, 3, -1, -3]; // of the dibits 00, 01, 10 and 11

const SHOW_MS = 1000; // how long a short message stays on the screen
const VOICE_LOST_MS = 720; // without a sign of the voice
const MIN_CALL_SEC = 0.3; // a lone frame of voice may be a wrong reading

export const toBits = (value, size) => Array.from({ length: size }, (_, i) => Math.floor(value / 2 ** (size - 1 - i)) % 2);
export const toNumber = (bits) => bits.reduce((n, b) => n * 2 + b, 0);
export const toBytes = (bits) => Uint8Array.from({ length: bits.length / 8 }, (_, i) => toNumber(bits.slice(8 * i, 8 * i + 8)));
export const toDibits = (bits) => Array.from({ length: bits.length / 2 }, (_, i) => 2 * bits[2 * i] + bits[2 * i + 1]);
export const hexDibits = (hex) => [...hex].flatMap((ch) => [parseInt(ch, 16) >> 2, parseInt(ch, 16) & 3]);

export function countOnes(word) {
  let n = 0;
  for (let w = word; w; w &= w - 1) n++;
  return n;
}

/** CRC of up to 16 bits, before the final inversion that some systems make. */
export function crcOf(bits, size, polynomial, start) {
  let crc = start;
  for (const b of bits) crc = ((crc << 1) ^ (((crc >> (size - 1)) & 1) ^ b ? polynomial : 0)) & ((1 << size) - 1);
  return crc;
}

/** Root raised cosine, 4 symbols to each side, one at its center. */
export function rootRaisedCosine(samplesPerSymbol, rollOff = 0.2) {
  const half = 4 * samplesPerSymbol;
  const a = rollOff;
  return Float32Array.from({ length: 2 * half + 1 }, (_, i) => {
    const x = (i - half) / samplesPerSymbol;
    if (x === 0) return 1 - a + (4 * a) / Math.PI;
    if (Math.abs(Math.abs(4 * a * x) - 1) < 1e-9) {
      const q = Math.PI / (4 * a);
      return (a / Math.SQRT2) * ((1 + 2 / Math.PI) * Math.sin(q) + (1 - 2 / Math.PI) * Math.cos(q));
    }
    return (Math.sin(Math.PI * x * (1 - a)) + 4 * a * x * Math.cos(Math.PI * x * (1 + a))) / (Math.PI * x * (1 - (4 * a * x) ** 2));
  });
}

/** Averages one symbol: what P25 and NXDN receivers do after the FM discriminator. */
export const symbolAverage = (samplesPerSymbol) => Float32Array.from({ length: samplesPerSymbol + 1 }, (_, i) => (i && i < samplesPerSymbol ? 1 : 0.5));

export function convolve(a, b) {
  const out = new Float32Array(a.length + b.length - 1);
  a.forEach((x, i) => b.forEach((y, k) => (out[i + k] += x * y)));
  return out;
}

export class PulseFilter {
  constructor(taps) {
    this.taps = taps;
    this.reset();
  }

  reset() {
    this.tail = new Float32Array(this.taps.length - 1);
  }

  process(samples) {
    const { taps } = this;
    const n = taps.length - 1;
    const all = new Float32Array(n + samples.length);
    all.set(this.tail);
    all.set(samples, n);
    const out = new Float32Array(samples.length);
    for (let i = 0; i < out.length; i++) {
      let sum = 0;
      for (let k = 0; k <= n; k++) sum += taps[k] * all[i + k];
      out[i] = sum;
    }
    this.tail = all.slice(all.length - n);
    return out;
  }
}

/**
 * What P25 and NXDN have in common: one conversation at a time, a number that marks the network
 * and has to repeat before anything is shown, and the count of voice and data. Each system adds
 * _advance(), which reads the next frame from this.history and returns false when it needs more.
 */
export class DigitalRadioDecoder {
  /** pulse: taps of the receiving filter. keep: samples needed to read the longest frame. */
  constructor(pulse, keep) {
    this.filter = new PulseFilter(pulse);
    this.history = new SampleHistory(keep);
  }

  reset() {
    this.history.reset();
    this.filter.reset();
    this.freqHz = null;
    this.calls = [];
    this.packets = []; // the data heard in the last call of process: { kind, freqHz, timestamp }
    this.receiving = false;
    this.code = null;
    this.votes = 0;
    this._forgetNetwork();
    this._quiet();
  }

  _forgetNetwork() {
    this.network = null;
  }

  _quiet() {
    this.activity = "idle";
    this.activeAt = -Infinity;
    this.voiceAt = null;
    this.voiceEnd = null;
    this._forgetCall();
  }

  _forgetCall() {
    this.call = null;
    this.emergency = false;
    this.encryption = null;
  }

  /**
   * FM discriminator output at 48 kHz. Returns the transmissions of voice that ended:
   * { seconds, call, emergency, encryption, code, freqHz, timestamp }. getStatus() and
   * `packets` have the rest.
   */
  process(samples, freqHz = null, now = Date.now()) {
    if (freqHz !== this.freqHz) {
      this.reset();
      this.freqHz = freqHz;
    }
    this.now = now;
    this.packets = [];
    this.history.push(this.filter.process(samples));
    while (this._advance());
    return this.calls.splice(0);
  }

  get known() {
    return this.votes >= 2;
  }

  getStatus() {
    const { known, receiving, freqHz, code, network, activity, call, emergency, encryption } = this;
    if (!known) return { receiving: false, freqHz, code: null, network: null, activity: "idle", call: null, emergency: false, encryption: null };
    return { receiving, freqHz, code, network, activity: receiving ? activity : "idle", call, emergency, encryption };
  }

  /** Returns whether the frame belongs to the station being followed. */
  _vote(code) {
    if (code === this.code) this.votes = Math.min(8, this.votes + 1);
    else if (--this.votes < 0) {
      this.code = code;
      this.votes = 1;
      this._forgetNetwork();
    }
    return code === this.code;
  }

  /** The levels of `count` symbols from the one centered on `at`: about 3, 1, -1 and -3. */
  _symbols(at, count, samplesPerSymbol, { mean, level }) {
    const { data, start } = this.history;
    return Float32Array.from({ length: count }, (_, i) => (sampleAt(data, at - start + i * samplesPerSymbol) - mean) / level);
  }

  _voice(from, to) {
    this.voiceAt ??= from;
    this.voiceEnd = to;
    this.activity = "voice";
  }

  _active(activity, at) {
    this._endVoice();
    this.activity = activity;
    this.activeAt = at;
  }

  _expire(at) {
    if (this.voiceAt !== null) {
      if (at - this.voiceEnd <= (VOICE_LOST_MS * RATE) / 1000) return;
      this._endVoice();
    } else if (at - this.activeAt > (SHOW_MS * RATE) / 1000) this.activity = "idle";
  }

  _endVoice() {
    const seconds = this.voiceAt === null ? 0 : (this.voiceEnd - this.voiceAt) / RATE;
    if (seconds >= MIN_CALL_SEC && this.known) {
      const { call, emergency, encryption, code, freqHz, now } = this;
      this.calls.push({ seconds, call, emergency, encryption, code, freqHz, timestamp: now });
    }
    this.voiceAt = null;
    this.activity = "idle";
    this._forgetCall();
  }

  _countPacket(kind) {
    if (this.known) this.packets.push({ kind, freqHz: this.freqHz, timestamp: this.now });
  }
}

// --- Encoder, only for the simulated signals and the tests ---

/** Bits that only fill the frames: there is no voice nor message in the simulated signals. */
export function filler(size, seed) {
  let x = (seed * 2654435761 + 1) >>> 0;
  return Array.from({ length: size }, () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x & 1;
  });
}

/**
 * Raised cosine of roll-off 0.2, or its root, with the high frequencies reinforced to make up
 * for the average that the receiver takes over each symbol.
 */
export function transmitPulse(samplesPerSymbol, root) {
  const half = 4 * samplesPerSymbol;
  const steps = 600;
  const spectrum = Array.from({ length: steps }, (_, i) => {
    const f = (0.6 * (i + 0.5)) / steps; // in cycles per symbol
    const slope = f < 0.4 ? 1 : (1 + Math.cos((Math.PI * (f - 0.4)) / 0.2)) / 2;
    return [f, ((root ? Math.sqrt(slope) : slope) * Math.PI * f) / Math.sin(Math.PI * f)];
  });
  return Float32Array.from({ length: 2 * half + 1 }, (_, i) =>
    spectrum.reduce((sum, [f, gain]) => sum + gain * Math.cos((2 * Math.PI * f * (i - half)) / samplesPerSymbol), 0) * ((2 * 0.6) / steps)
  );
}

/** Transmitted frequency, 1 for the highest symbol. The end of the signal meets its start. */
export function shapeDibits(dibits, pulse, samplesPerSymbol) {
  const out = new Float32Array(dibits.length * samplesPerSymbol);
  const half = (pulse.length - 1) / 2;
  dibits.forEach((dibit, i) => {
    const level = LEVELS[dibit] / 3;
    for (let k = 0; k < pulse.length; k++) out[(i * samplesPerSymbol + samplesPerSymbol / 2 + k - half + out.length) % out.length] += level * pulse[k];
  });
  return out;
}
