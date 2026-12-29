// FM broadcast audio: left and right channels from the discriminator output (MPX).
// The MPX carries L+R up to 15 kHz, a 19 kHz pilot and L-R around 38 kHz, twice the pilot.

const PILOT_HZ = 19_000;
const AUDIO_HZ = 15_000;
const CHUNK_SEC = 0.002; // weighted by a Hann window, which rejects the program 4 kHz away
const PILOT_MIN = 0.025; // of full deviation; stations send 0.08 to 0.10
// Pilot over the noise next to it, in dB: mono below MONO_DB, full separation above FULL_DB.
// L-R is noisier than L+R, so a weak station sounds better in mono.
// Clean local stations read about 21 dB on a HackRF.
const MONO_DB = 10;
const FULL_DB = 20;

const DEEMPHASIS_SEC = 75e-6;

export class StereoDecoder {
  /** decimator: FIR decimator that filters two channels at once. */
  constructor(decimator) {
    this._decimator = decimator;
    this.enabled = true;
    this.reset();
  }

  reset() {
    this._decimator.reset();
    this._phase = 0;
    this._freqError = 0; // rad per chunk
    this._sumI = this._sumQ = this._count = 0;
    this._pilotI = this._pilotQ = this._noise = 0;
    this._chunks = 0;
    this._left = this._right = 0;
    this.blend = 0; // 0 = mono, 1 = full separation
  }

  /** Whether the station is being heard in stereo. */
  get active() {
    return this.blend > 0;
  }

  get pilotSnrDb() {
    return 10 * Math.log10((this._pilotI ** 2 + this._pilotQ ** 2 + 1e-12) / (this._noise + 1e-12));
  }

  _track() {
    const i = this._sumI / this._count;
    const q = this._sumQ / this._count;
    this._sumI = this._sumQ = this._count = 0;
    this._chunks++;
    const a = Math.max(0.03, 1 / this._chunks); // ~65 ms
    this._pilotI += a * (i - this._pilotI);
    this._pilotQ += a * (q - this._pilotQ);
    const spread = (i - this._pilotI) ** 2 + (q - this._pilotQ) ** 2;
    this._noise += a * (spread - this._noise);

    // Phase lock: the pilot should be all in I
    const error = Math.atan2(q, i);
    this._phase += 0.1 * error;
    this._freqError = Math.max(-0.5, Math.min(0.5, this._freqError + 0.004 * error));

    let target = 0;
    if (this.enabled && this._chunks > 60 && 2 * this._pilotI > PILOT_MIN) {
      target = Math.max(0, Math.min(1, (this.pilotSnrDb - MONO_DB) / (FULL_DB - MONO_DB)));
    }
    this.blend += 0.02 * (target - this.blend); // ~100 ms, without clicks
    if (target === 0 && this.blend < 0.01) this.blend = 0;
  }

  /**
   * mpx at `rate`, 1.0 = 75 kHz deviation; the output rate is rate / factor.
   * Returns { left, right }, the same array twice when there is no stereo.
   */
  process(mpx, rate, factor) {
    this._decimator.configure(factor, rate, AUDIO_HZ, PILOT_HZ);
    const { i: sum, q: diff, offset } = this._decimator.begin(mpx.length);
    const chunk = Math.round(rate * CHUNK_SEC);
    if (this._window?.length !== chunk) {
      this._window = Float32Array.from({ length: chunk }, (_, i) => 1 - Math.cos((2 * Math.PI * (i + 0.5)) / chunk));
      this._sumI = this._sumQ = this._count = 0;
    }
    const twoPi = 2 * Math.PI;
    const step = (twoPi * PILOT_HZ) / rate;
    const wasActive = this.active;
    for (let n = 0; n < mpx.length; n++) {
      const x = mpx[n];
      const s = Math.sin(this._phase);
      const c = Math.cos(this._phase);
      const w = this._window[this._count] * x;
      this._sumI += w * s;
      this._sumQ += w * c;
      sum[offset + n] = x;
      diff[offset + n] = 4 * x * s * c * this.blend; // 2 sin(2 phase)
      this._phase += step + this._freqError / chunk;
      if (this._phase > twoPi) this._phase -= twoPi;
      if (++this._count >= chunk) this._track();
    }

    const count = this._decimator.finish(mpx.length);
    const { outI, outQ } = this._decimator;
    const alpha = 1 - Math.exp(-factor / (rate * DEEMPHASIS_SEC));
    const left = new Float32Array(count);
    const stereo = wasActive || this.active;
    const right = stereo ? new Float32Array(count) : left;
    for (let k = 0; k < count; k++) {
      this._left += alpha * (outI[k] + outQ[k] - this._left);
      this._right += alpha * (outI[k] - outQ[k] - this._right);
      left[k] = this._left;
      if (stereo) right[k] = this._right;
    }
    return { left, right };
  }
}
