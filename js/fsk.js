// Shared pieces of the direct FSK decoders (POCSAG, AIS and digital voice radios), which read the FM
// discriminator output: a tone above the center gives positive samples, below, negative.

/**
 * Finds a known bit pattern in the discriminator output, whatever its level and
 * frequency error.
 */
export class PatternFinder {
  /** signs: +1 / -1 for each bit of the pattern, or the levels when there are more than two. */
  constructor(signs) {
    const n = signs.length;
    this.signs = Float64Array.from(signs);
    this.balance = this.signs.reduce((a, s) => a + s, 0) / n;
    this._energy = this.signs.reduce((a, s) => a + s * s, 0) - n * this.balance ** 2;
  }

  /** Samples between the centers of the first and the last bit. */
  span(samplesPerBit) {
    return (this.signs.length - 1) * samplesPerBit;
  }

  /**
   * Compares the bits whose last center falls on sample `at`.
   * score: 1 = the pattern, -1 = the pattern inverted. mean: level between one and zero.
   */
  match(samples, at, samplesPerBit) {
    const { signs, balance } = this;
    const n = signs.length;
    let corr = 0;
    let sum = 0;
    let energy = 0;
    let pos = at - (n - 1) * samplesPerBit;
    for (let k = 0; k < n; k++, pos += samplesPerBit) {
      const x = sampleAt(samples, pos);
      corr += (signs[k] - balance) * x;
      sum += x;
      energy += x * x;
    }
    const mean = sum / n;
    const spread = Math.sqrt(Math.max(0, energy - n * mean * mean) * this._energy);
    const level = corr / this._energy;
    return { score: spread > 1e-9 ? corr / spread : 0, mean: mean - level * balance };
  }

  /** Best position around `at`, to a fraction of a sample. */
  refine(samples, at, samplesPerBit, reach, step) {
    let best = null;
    for (let d = -reach; d <= reach + 1e-9; d += step) {
      const m = this.match(samples, at + d, samplesPerBit);
      if (!best || Math.abs(m.score) > Math.abs(best.score)) best = { ...m, at: at + d };
    }
    return best;
  }
}

/** Value between two samples. */
export function sampleAt(samples, pos) {
  const i = Math.floor(pos);
  const frac = pos - i;
  return frac === 0 ? samples[i] : samples[i] + (samples[i + 1] - samples[i]) * frac;
}

/** The last samples of a stream, addressed by their position since the start. */
export class SampleHistory {
  constructor(keep) {
    this.keep = keep;
    this.reset();
  }

  reset() {
    this.start = 0; // position of data[0]
    this.data = new Float32Array(0);
  }

  get end() {
    return this.start + this.data.length;
  }

  push(samples) {
    const old = this.data.length > this.keep ? this.data.subarray(this.data.length - this.keep) : this.data;
    const data = new Float32Array(old.length + samples.length);
    data.set(old);
    data.set(samples, old.length);
    this.start += this.data.length - old.length;
    this.data = data;
  }
}
