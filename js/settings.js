// Radio and display settings remembered between visits, persisted in this browser only
import { MODE_CONFIG, clampBandwidth } from "./dsp.js";
import { sanitizeChannels } from "./channels.js";
import { BLANKER_LEVELS, NOTCH_MAX_HZ, NOTCH_MIN_HZ, NOTCH_MODES, NR_LEVELS } from "./noise.js";
import { PPM_LIMIT } from "./ppm.js";
import { MAX_TUNE_HZ, MIN_TUNE_HZ } from "./tuning.js";

export const SETTINGS_STORAGE_KEY = "sdr-web-settings-v1";

const num = (min, max) => (v) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const oneOf = (...list) => (v) => list.includes(v);

const RULES = {
  freqHz: num(MIN_TUNE_HZ, MAX_TUNE_HZ),
  mode: (v) => typeof v === "string" && Object.hasOwn(MODE_CONFIG, v),
  bandwidthHz: num(1, 1_000_000),
  volume: num(0, 100),
  squelchDb: num(-110, -15),
  squelchAuto: (v) => typeof v === "boolean",
  agcMode: oneOf("fast", "medium", "slow", "off"),
  stereo: (v) => typeof v === "boolean",
  keepAwake: (v) => typeof v === "boolean",
  noiseReduction: oneOf(...Object.keys(NR_LEVELS)),
  notchMode: oneOf(...NOTCH_MODES),
  notchHz: num(NOTCH_MIN_HZ, NOTCH_MAX_HZ),
  blanker: oneOf(...Object.keys(BLANKER_LEVELS)),
  palette: oneOf("classic", "viridis", "turbo", "magma"),
  fftSize: oneOf(1024, 2048, 4096),
  averaging: num(0, 0.9),
  minDb: num(-130, -50),
  maxDb: num(-60, 5),
  watchRecord: (v) => typeof v === "boolean",
  ppmHackrf: num(-PPM_LIMIT, PPM_LIMIT),
  ppmRtlsdr: num(-PPM_LIMIT, PPM_LIMIT),
};

/** Keep only the known, valid entries of a saved object. */
export function sanitizeSettings(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [key, valid] of Object.entries(RULES)) {
    if (valid(raw[key])) out[key] = raw[key];
  }
  const watch = sanitizeChannels(raw.watch);
  if (watch.length) out.watch = watch;
  // These only make sense in pairs
  if (!out.mode) delete out.bandwidthHz;
  else if (out.bandwidthHz) out.bandwidthHz = clampBandwidth(out.mode, out.bandwidthHz);
  if (!(out.maxDb - out.minDb >= 10)) {
    delete out.minDb;
    delete out.maxDb;
  }
  return out;
}

export function loadSettings(storage) {
  try {
    return sanitizeSettings(JSON.parse(storage.getItem(SETTINGS_STORAGE_KEY)));
  } catch {
    return {}; // Missing, blocked or corrupted storage: use the defaults
  }
}

export function saveSettings(storage, settings) {
  try {
    storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(sanitizeSettings(settings)));
  } catch {
    // Storage blocked: the settings last until the page is closed
  }
}
