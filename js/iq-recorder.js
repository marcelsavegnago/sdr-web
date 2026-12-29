// Raw I/Q recorder: keeps the radio's own 8-bit samples and saves them as SigMF.
import { buildArchive, encodeIq } from "./sigmf.js";

export const IQ_MAX_BYTES = 1024 * 1024 * 1024;
// Finished chunks move into a Blob, which the browser can keep outside the page's memory.
const CHUNK_BYTES = 16 * 1024 * 1024;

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
    this._pending.push(data);
    this._pendingBytes += data.length;
    this.bytes += data.length;
    if (this._pendingBytes >= CHUNK_BYTES) this._flush();
    if (this.bytes + 1 >= this.maxBytes) this.onFull();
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
    const { info, bytes, durationSec } = this;
    if (!info) return null;
    this._flush();
    const parts = this._parts;
    this.info = null;
    this._clear();
    if (!bytes) return null;
    const name = captureName(info.freqHz, info.startedAt);
    const blob = buildArchive(name, info, parts, bytes);
    return { ...info, name, filename: `${name}.sigmf`, blob, durationSec, sizeBytes: blob.size };
  }
}
