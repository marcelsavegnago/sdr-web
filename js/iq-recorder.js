// Raw I/Q recorder: keeps the radio's own 8-bit samples and saves them as SigMF.
import { buildArchive, encodeIq } from "./sigmf.js";

export const IQ_MAX_BYTES = 1024 * 1024 * 1024;
// Finished chunks move into a Blob, which the browser can keep outside the page's memory.
const CHUNK_BYTES = 16 * 1024 * 1024;

// Below this swing (in 8-bit steps) the converter barely sees the antenna: weak signals are lost.
const MIN_SWING = 16;

const two = (n) => String(n).padStart(2, "0");

export function captureName(freqHz, startedAt) {
  const d = new Date(startedAt);
  const date = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}`;
  return `iq_${(freqHz / 1e6).toFixed(3)}MHz_${date}_${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
}

export class IqRecorder {
  constructor({ maxBytes = IQ_MAX_BYTES, onFull = () => {} } = {}) {
    this.maxBytes = maxBytes;
    this.onFull = onFull;
    this.info = null;
    this._clear();
  }

  _clear() {
    this.bytes = 0;
    this._range = [255, -128, 255, -128]; // I min, I max, Q min, Q max
    this._parts = [];
    this._pending = [];
    this._pendingBytes = 0;
  }

  get recording() {
    return this.info !== null;
  }

  get durationSec() {
    return this.info ? this.bytes / 2 / this.info.sampleRate : 0;
  }

  /** info: freqHz (hardware center), sampleRate, datatype ("ci8" | "cu8"), source, mode... */
  start(info) {
    this._clear();
    this.info = { ...info, startedAt: Date.now(), losses: [] };
  }

  push(iq) {
    if (!this.info) return;
    const room = (this.maxBytes - this.bytes) & ~1;
    const data = encodeIq(iq.length > room ? iq.subarray(0, room) : iq, this.info.datatype);
    this._trackLevel(data);
    this._pending.push(data);
    this._pendingBytes += data.length;
    this.bytes += data.length;
    if (this._pendingBytes >= CHUNK_BYTES) this._flush();
    if (this.bytes + 1 >= this.maxBytes) this.onFull();
  }

  _trackLevel(data) {
    const r = this._range;
    const values = this.info.datatype === "cu8" ? data : new Int8Array(data.buffer);
    for (let i = 0; i < values.length; i += 2) {
      if (values[i] < r[0]) r[0] = values[i];
      if (values[i] > r[1]) r[1] = values[i];
      if (values[i + 1] < r[2]) r[2] = values[i + 1];
      if (values[i + 1] > r[3]) r[3] = values[i + 1];
    }
  }

  /** Mark in the file the point where the radio lost samples. */
  noteLoss(detail) {
    this.info?.losses.push({ sample: this.bytes / 2, detail });
  }

  _flush() {
    if (!this._pending.length) return;
    this._parts.push(new Blob(this._pending));
    this._pending = [];
    this._pendingBytes = 0;
  }

  /** Finish and return the capture, or null when nothing was received. */
  stop() {
    const { info, bytes, durationSec, _range: r } = this;
    const lowLevel = Math.max(r[1] - r[0], r[3] - r[2]) < MIN_SWING;
    if (!info) return null;
    this._flush();
    const parts = this._parts;
    this.info = null;
    this._clear();
    if (!bytes) return null;
    const name = captureName(info.freqHz, info.startedAt);
    const blob = buildArchive(name, info, parts, bytes);
    return { ...info, name, filename: `${name}.sigmf`, blob, durationSec, lowLevel, sizeBytes: blob.size };
  }
}
