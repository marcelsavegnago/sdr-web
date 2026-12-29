// Frequency planning: pure decisions about hardware center and digital offset
import { USABLE_BAND } from "./channels.js";
import { HACKRF_MAX_FREQ_HZ } from "./hackrf.js";
import { RTLSDR_MAX_FREQ_HZ } from "./rtlsdr.js";

export const MIN_TUNE_HZ = 1_000_000;
export const MAX_TUNE_HZ = 6_000_000_000;
export const ADSB_FREQ_HZ = 1_090_000_000;
// Tune the hardware LO 200 kHz above the channel, to keep the DC spike out of it.
export const LO_OFFSET_HZ = 200_000;
// Distance from the DC spike: the tuned channel may be broadcast FM, the watched ones are narrow
const TUNED_GUARD_HZ = 150_000;
const WATCHED_GUARD_HZ = 30_000;

export function isAdsbFrequency(freqHz) {
  return Math.abs(freqHz - ADSB_FREQ_HZ) <= 500_000;
}

/**
 * Center that receives every watched channel along with freqHz, or null when they do not
 * fit. The current one is kept when it serves, so that recordings are not interrupted.
 */
function sharedCenter({ freqHz, centerFreqHz, sampleRate, watch, deviceMaxHz }) {
  const freqs = [freqHz, ...watch.map((c) => c.freqHz)];
  const low = Math.min(...freqs);
  const high = Math.max(...freqs);
  const reach = sampleRate * USABLE_BAND - 15_000;
  const serves = (center) =>
    center > 0 &&
    center <= deviceMaxHz &&
    center - low <= reach &&
    high - center <= reach &&
    Math.abs(freqHz - center) >= TUNED_GUARD_HZ &&
    watch.every((c) => Math.abs(c.freqHz - center) >= WATCHED_GUARD_HZ);
  if (serves(centerFreqHz)) return centerFreqHz;
  const middle = Math.round((low + high) / 2);
  for (let shift = 0; shift <= reach; shift += 25_000) {
    if (serves(middle + shift)) return middle + shift;
    if (serves(middle - shift)) return middle - shift;
  }
  return null;
}

/**
 * Decide how to reach targetHz from the current tuning.
 * keepCenter is true when only the digital offset changes and the radio stays put.
 * The HackRF, and any radio while scanning, is tuned beside the channel.
 * With watched channels, the center is chosen to receive all of them, when they fit.
 * A capture has a fixed center: outOfBand is true when the target was not recorded.
 */
export function planTuning({ targetHz, centerFreqHz, sampleRate, deviceType, keepOffset = false, fromScanner = false, watch = [] }) {
  const freqHz = Math.max(MIN_TUNE_HZ, Math.min(MAX_TUNE_HZ, Math.round(targetHz)));
  if (deviceType === "replay") {
    const offsetHz = freqHz - centerFreqHz;
    return { freqHz, centerFreqHz, offsetHz, keepCenter: true, outOfBand: Math.abs(offsetHz) > sampleRate / 2 };
  }
  const deviceMaxHz =
    deviceType === "rtlsdr" ? RTLSDR_MAX_FREQ_HZ : deviceType === "hackrf" ? HACKRF_MAX_FREQ_HZ : MAX_TUNE_HZ;
  const keepCenter = keepOffset && Math.abs(freqHz - centerFreqHz) <= sampleRate * 0.44;
  if (keepCenter) return { freqHz, centerFreqHz, offsetHz: freqHz - centerFreqHz, keepCenter };
  if (watch.length && !fromScanner && !isAdsbFrequency(freqHz)) {
    // Those too far away are left out, the farthest first
    const near = [...watch].sort((a, b) => Math.abs(a.freqHz - freqHz) - Math.abs(b.freqHz - freqHz));
    for (; near.length; near.pop()) {
      const center = sharedCenter({ freqHz, centerFreqHz, sampleRate, watch: near, deviceMaxHz });
      if (center !== null) return { freqHz, centerFreqHz: center, offsetHz: freqHz - center, keepCenter: center === centerFreqHz };
    }
  }
  const besideChannel =
    (fromScanner || deviceType === "hackrf") &&
    sampleRate >= 1_000_000 &&
    !isAdsbFrequency(freqHz) &&
    freqHz + LO_OFFSET_HZ <= deviceMaxHz;
  if (besideChannel) {
    return { freqHz, centerFreqHz: freqHz + LO_OFFSET_HZ, offsetHz: -LO_OFFSET_HZ, keepCenter };
  }
  return { freqHz, centerFreqHz: freqHz, offsetHz: 0, keepCenter };
}
