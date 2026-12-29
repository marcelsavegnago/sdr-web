// Frequency correction. ppm is the error of the radio's crystal: with +10 ppm, asking
// for 100 MHz tunes 100.001 MHz, so the drivers ask for proportionally less.

export const PPM_LIMIT = 200;
const MEASURE_SEC = 10;
const MIN_SNR_DB = 20;

export function clampPpm(value) {
  const v = Number(value);
  if (!Number.isFinite(v)) return 0;
  return Math.max(-PPM_LIMIT, Math.min(PPM_LIMIT, Math.round(v * 10) / 10));
}

export function correctedHz(freqHz, ppm) {
  return freqHz / (1 + (ppm || 0) * 1e-6);
}

/** New correction for a carrier seen offsetHz away from where it should be. */
export function ppmFromOffset(offsetHz, freqHz, currentPpm = 0) {
  return currentPpm - (offsetHz / freqHz) * 1e6;
}

/** FM broadcast channels usable as a reference: 100 kHz raster. */
export function isFmReference(freqHz, mode) {
  return mode === "WFM" && freqHz >= 76e6 && freqHz <= 108e6 && freqHz % 100_000 === 0;
}

/** Averages the carrier offset of an FM station: its modulation averages out to zero. */
export class CarrierMeter {
  constructor({ seconds = MEASURE_SEC } = {}) {
    this.seconds = seconds;
    this.sec = 0;
    this._offset = 0;
    this._snr = 0;
  }

  /** Returns null while measuring, then { offsetHz } or { weak: true }. */
  add(offsetHz, snrDb, blockSec) {
    this.sec += blockSec;
    this._offset += offsetHz * blockSec;
    this._snr += snrDb * blockSec;
    if (this.sec < this.seconds) return null;
    if (this._snr / this.sec < MIN_SNR_DB) return { weak: true };
    return { offsetHz: this._offset / this.sec };
  }
}
