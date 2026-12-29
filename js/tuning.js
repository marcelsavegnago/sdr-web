// Frequency planning: pure decisions about hardware center and digital offset
import { HACKRF_MAX_FREQ_HZ } from "./hackrf.js";
import { RTLSDR_MAX_FREQ_HZ } from "./rtlsdr.js";

export const MIN_TUNE_HZ = 1_000_000;
export const MAX_TUNE_HZ = 6_000_000_000;
export const ADSB_FREQ_HZ = 1_090_000_000;
// Tune the hardware LO 200 kHz above the channel, to keep the DC spike out of it.
export const LO_OFFSET_HZ = 200_000;

export function isAdsbFrequency(freqHz) {
  return Math.abs(freqHz - ADSB_FREQ_HZ) <= 500_000;
}

/**
 * Decide how to reach targetHz from the current tuning.
 * keepCenter is true when only the digital offset changes and the radio stays put.
 * The HackRF, and any radio while scanning, is tuned beside the channel.
 * A capture has a fixed center: outOfBand is true when the target was not recorded.
 */
export function planTuning({ targetHz, centerFreqHz, sampleRate, deviceType, keepOffset = false, fromScanner = false }) {
  const freqHz = Math.max(MIN_TUNE_HZ, Math.min(MAX_TUNE_HZ, Math.round(targetHz)));
  if (deviceType === "replay") {
    const offsetHz = freqHz - centerFreqHz;
    return { freqHz, centerFreqHz, offsetHz, keepCenter: true, outOfBand: Math.abs(offsetHz) > sampleRate / 2 };
  }
  const deviceMaxHz =
    deviceType === "rtlsdr" ? RTLSDR_MAX_FREQ_HZ : deviceType === "hackrf" ? HACKRF_MAX_FREQ_HZ : MAX_TUNE_HZ;
  const keepCenter = keepOffset && Math.abs(freqHz - centerFreqHz) <= sampleRate * 0.44;
  if (keepCenter) return { freqHz, centerFreqHz, offsetHz: freqHz - centerFreqHz, keepCenter };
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
