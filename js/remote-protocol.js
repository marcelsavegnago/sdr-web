// Remote access: what travels between the owner's browser and the visitor's.
// Both sides treat what arrives as untrusted: everything goes through the functions below.
import { sanitizeSettings } from "./settings.js";

export const REMOTE_PROTOCOL = 1;
const MAX_CODE_CHARS = 20_000;
const MAX_CODE_BYTES = 64_000;
const MAX_MESSAGE_CHARS = 4_000;
const MAX_BINS = 2048;
const LINK_KEY = "#remote=";

// ---- Connection codes ----

async function pipe(bytes, transform, limit = Infinity) {
  const reader = new Blob([bytes]).stream().pipeThrough(transform).getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      reader.cancel().catch(() => {});
      throw new Error("code too long");
    }
    chunks.push(value);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

/** type: "offer" (the invitation) or "answer". The id ties an answer to its invitation. wan: not only the local network. */
export async function encodeCode({ type, id, sdp, wan = false }) {
  const json = new TextEncoder().encode(JSON.stringify({ v: REMOTE_PROTOCOL, type, id, sdp, wan }));
  const bytes = await pipe(json, new CompressionStream("deflate-raw"));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/** Accepts the code or a link with it. Returns null when it is not a valid code of that type. */
export async function decodeCode(text, type) {
  const compact = String(text).replace(/\s+/g, "");
  const code = compact.slice(compact.indexOf(LINK_KEY) < 0 ? 0 : compact.indexOf(LINK_KEY) + LINK_KEY.length);
  if (!code || code.length > MAX_CODE_CHARS || !/^[\w-]+$/.test(code)) return null;
  try {
    const bytes = Uint8Array.from(atob(code.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
    const json = await pipe(bytes, new DecompressionStream("deflate-raw"), MAX_CODE_BYTES);
    const msg = JSON.parse(new TextDecoder().decode(json));
    if (msg?.type !== type || typeof msg.id !== "string" || typeof msg.sdp !== "string") return null;
    return { type, id: msg.id, sdp: msg.sdp, wan: msg.wan === true, compatible: msg.v === REMOTE_PROTOCOL };
  } catch {
    return null;
  }
}

export const inviteLink = (pageUrl, code) => `${pageUrl.split("#")[0]}${LINK_KEY}${code}`;
export const hasInvite = (hash) => hash.startsWith(LINK_KEY);

// ---- Radio settings ----

// The only settings a visitor may change. The RF amplifier and the antenna power are left out
// on purpose: they can damage equipment, so only someone at the radio may switch them on.
export const REMOTE_SETTINGS = Object.freeze([
  "mode", "bandwidthHz", "squelchDb", "squelchAuto", "agcMode", "stereo",
  "noiseReduction", "notchMode", "notchHz", "blanker",
]);
const GAIN_RULES = {
  lnaGain: (v) => Number.isInteger(v) && v >= 0 && v <= 40 && v % 8 === 0,
  vgaGain: (v) => Number.isInteger(v) && v >= 0 && v <= 62 && v % 2 === 0,
  rtlAgc: (v) => typeof v === "boolean",
  rtlGain: (v) => Number.isInteger(v) && v >= 0 && v <= 28, // position in R820T_GAINS_DB
};
export const REMOTE_GAINS = Object.freeze(Object.keys(GAIN_RULES));

function pickSettings(raw) {
  const valid = sanitizeSettings(raw);
  const out = {};
  for (const key of ["freqHz", ...REMOTE_SETTINGS]) if (valid[key] !== undefined) out[key] = valid[key];
  for (const key of REMOTE_GAINS) if (GAIN_RULES[key](raw[key])) out[key] = raw[key];
  return out;
}

function parse(text) {
  if (typeof text !== "string" || text.length > MAX_MESSAGE_CHARS) return null;
  try {
    const msg = JSON.parse(text);
    return msg && typeof msg === "object" ? msg : null;
  } catch {
    return null;
  }
}

/** What the visitor asked for: { seq, set, keepOffset }, or null. */
export function parseCommand(text) {
  const msg = parse(text);
  if (msg?.type !== "set" || !Number.isSafeInteger(msg.seq) || !msg.set || typeof msg.set !== "object") return null;
  return { seq: msg.seq, set: pickSettings(msg.set), keepOffset: msg.keepOffset === true };
}

/** What changed from one snapshot of the settings to the other, or null. */
export function changedSettings(from, to) {
  const out = {};
  for (const key of ["freqHz", ...REMOTE_SETTINGS, ...REMOTE_GAINS]) {
    if (to[key] !== undefined && to[key] !== from[key]) out[key] = to[key];
  }
  if (out.mode || out.bandwidthHz) Object.assign(out, { mode: to.mode, bandwidthHz: to.bandwidthHz }); // only valid together
  return Object.keys(out).length ? out : null;
}

const finite = (v, min, max) => typeof v === "number" && v >= min && v <= max;
const shortText = (v) => (typeof v === "string" ? v.slice(0, 40) : "");

/** State of the owner's radio, or null. */
export function parseState(text) {
  const msg = parse(text);
  if (msg?.type !== "state" || !Number.isSafeInteger(msg.ack) || !msg.set || typeof msg.set !== "object") return null;
  if (!finite(msg.centerFreqHz, 0, 7e9) || !finite(msg.offsetHz, -2e7, 2e7) || !finite(msg.sampleRate, 1e5, 4e7)) return null;
  return {
    ack: msg.ack,
    set: pickSettings(msg.set),
    centerFreqHz: msg.centerFreqHz,
    offsetHz: msg.offsetHz,
    sampleRate: msg.sampleRate,
    radio: shortText(msg.radio),
    gains: ["hackrf", "rtlsdr"].includes(msg.gains) ? msg.gains : null,
    canControl: msg.canControl === true,
    station: shortText(msg.station),
  };
}

// ---- Spectrum and meters, about ten times a second ----

const DB_MIN = -130;
const DB_RANGE = 140;
const HEADER_BYTES = 40;

/** One byte per bin; above MAX_BINS, neighbours are joined and the strongest stays. */
export function packLive(spectrumDb, { centerFreqHz, sampleRate, metrics }) {
  const join = Math.ceil(spectrumDb.length / MAX_BINS);
  const bins = Math.floor(spectrumDb.length / join);
  const buffer = new ArrayBuffer(HEADER_BYTES + bins);
  const view = new DataView(buffer);
  view.setUint8(0, REMOTE_PROTOCOL);
  view.setUint8(1, (metrics.squelchOpen ? 1 : 0) | (metrics.stereo ? 2 : 0));
  view.setFloat64(8, centerFreqHz);
  view.setFloat64(16, sampleRate);
  view.setFloat32(24, metrics.signalDb);
  view.setFloat32(28, metrics.snrDb);
  view.setFloat32(32, metrics.clipPct);
  const out = new Uint8Array(buffer, HEADER_BYTES);
  for (let i = 0; i < bins; i++) {
    let db = -Infinity;
    for (let j = 0; j < join; j++) db = Math.max(db, spectrumDb[i * join + j]);
    out[i] = Math.round((Math.max(0, Math.min(DB_RANGE, db - DB_MIN)) / DB_RANGE) * 255);
  }
  return buffer;
}

export function unpackLive(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength <= HEADER_BYTES || buffer.byteLength > HEADER_BYTES + MAX_BINS) return null;
  const view = new DataView(buffer);
  if (view.getUint8(0) !== REMOTE_PROTOCOL) return null;
  const [signalDb, snrDb, clipPct] = [24, 28, 32].map((at) => view.getFloat32(at));
  if (![signalDb, snrDb, clipPct].every(Number.isFinite)) return null;
  const flags = view.getUint8(1);
  return {
    centerFreqHz: view.getFloat64(8),
    sampleRate: view.getFloat64(16),
    metrics: { signalDb, snrDb, clipPct, squelchOpen: Boolean(flags & 1), stereo: Boolean(flags & 2) },
    spectrumDb: Float32Array.from(new Uint8Array(buffer, HEADER_BYTES), (b) => DB_MIN + (b / 255) * DB_RANGE),
  };
}
