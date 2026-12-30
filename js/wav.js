// WAV PCM 16-bit encoder (mono or stereo) & session recorder (manual + squelch-triggered)

function buildInfoChunk(meta) {
  if (!meta || typeof meta !== "object") return null;
  const hasFreq = Number.isFinite(meta.freqHz) && meta.freqHz > 0;
  const mode = meta.mode ? String(meta.mode) : "";
  const title = hasFreq
    ? (meta.freqHz / 1_000_000).toFixed(6) + " MHz" + (mode ? " " + mode : "")
    : "SDR Web recording" + (mode ? " " + mode : "");
  const details = [];
  if (hasFreq) details.push("freqHz=" + Math.round(meta.freqHz));
  if (mode) details.push("mode=" + mode);
  if (Number.isFinite(meta.bandwidthHz) && meta.bandwidthHz > 0) details.push("bandwidthHz=" + Math.round(meta.bandwidthHz));
  if (meta.source) details.push("source=" + String(meta.source));
  if (Number.isFinite(meta.peakSnrDb)) details.push("peakSnrDb=" + meta.peakSnrDb.toFixed(1));
  const fields = [
    ["INAM", title],
    ["ICMT", details.join("; ") || "SDR Web receive-only recording"],
    ["ISFT", "SDR Web RX-only"],
  ];
  const encoder = new TextEncoder();
  const encoded = fields.map(([id, value]) => ({
    id,
    bytes: encoder.encode(value.split(String.fromCharCode(0)).join("") + String.fromCharCode(0)),
  }));
  const bodySize = 4 + encoded.reduce((sum, f) => sum + 8 + f.bytes.length + (f.bytes.length & 1), 0);
  const chunk = new Uint8Array(8 + bodySize);
  const view = new DataView(chunk.buffer);
  const ascii = (off, str) => {
    for (let i = 0; i < 4; i++) chunk[off + i] = str.charCodeAt(i);
  };
  ascii(0, "LIST");
  view.setUint32(4, bodySize, true);
  ascii(8, "INFO");
  let off = 12;
  for (const f of encoded) {
    ascii(off, f.id);
    view.setUint32(off + 4, f.bytes.length, true);
    chunk.set(f.bytes, off + 8);
    off += 8 + f.bytes.length + (f.bytes.length & 1);
  }
  return chunk;
}

/** right is only needed for stereo. */
export function encodeWavPcm16(samples, sampleRate = 48_000, metadata = null, right = null) {
  const channels = right ? [samples, right] : [samples];
  const numSamples = samples.length;
  const frameBytes = channels.length * 2;
  const dataBytes = numSamples * frameBytes;
  const info = buildInfoChunk(metadata);
  const buffer = new ArrayBuffer(44 + dataBytes + (info ? info.length : 0));
  const view = new DataView(buffer);

  const writeAscii = (offset, str) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, buffer.byteLength - 8, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true);  // AudioFormat = 1 (PCM)
  view.setUint16(22, channels.length, true); // NumChannels
  view.setUint32(24, sampleRate >>> 0, true);
  view.setUint32(28, (sampleRate * frameBytes) >>> 0, true); // ByteRate
  view.setUint16(32, frameBytes, true);  // BlockAlign
  view.setUint16(34, 16, true); // BitsPerSample
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    for (const channel of channels) {
      let s = channel[i];
      if (s > 1) s = 1;
      else if (s < -1) s = -1;
      const int16 = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
      view.setInt16(offset, int16, true);
      offset += 2;
    }
  }

  const result = new Uint8Array(buffer);
  if (info) result.set(info, 44 + dataBytes);
  return result;
}

export class WavRecorder {
  constructor(sampleRate = 48_000, onRecordingReady = null) {
    this.sampleRate = sampleRate;
    this.onRecordingReady = onRecordingReady;
    this.recording = false;
    this.autoSquelch = false;
    this.trigger = "manual";
    this._chunks = [];
    this._totalSamples = 0;
    this._meta = null;
    this._nextId = 1;
    this._maxSamples = sampleRate * 120; // 2 min cap per clip
    this._minAutoSamples = Math.round(sampleRate * 0.6);
  }

  start(meta, trigger = "manual") {
    if (this.recording) return;
    this.recording = true;
    this.trigger = trigger;
    this._chunks = [];
    this._totalSamples = 0;
    const m = meta || {};
    this._meta = {
      freqHz: m.freqHz || 0,
      mode: m.mode || "AM",
      startedAt: new Date(),
    };
    if (Number.isFinite(m.bandwidthHz)) this._meta.bandwidthHz = m.bandwidthHz;
    if (m.source) this._meta.source = String(m.source);
    if (Number.isFinite(m.peakSnrDb)) this._meta.peakSnrDb = m.peakSnrDb;
  }

  updateMetadata(partial = {}) {
    if (!this.recording || !this._meta || !partial) return;
    if (Number.isFinite(partial.peakSnrDb)) {
      const prev = this._meta.peakSnrDb;
      this._meta.peakSnrDb = Number.isFinite(prev)
        ? Math.max(prev, partial.peakSnrDb)
        : partial.peakSnrDb;
    }
  }

  /** right is only given while the audio is stereo. */
  push(samples, squelchOpen, meta, right = null) {
    if (this.autoSquelch) {
      if (squelchOpen && !this.recording) {
        this.start(meta, "squelch");
      } else if (!squelchOpen && this.recording && this.trigger === "squelch") {
        this.stop();
        return;
      }
    }

    if (!this.recording || !samples || samples.length === 0) return;

    this._chunks.push({ left: new Float32Array(samples), right: right && new Float32Array(right) });
    this._totalSamples += samples.length;
    if (meta && Number.isFinite(meta.peakSnrDb)) {
      this.updateMetadata({ peakSnrDb: meta.peakSnrDb });
    }

    if (this._totalSamples >= this._maxSamples) {
      this.stop();
    }
  }

  get durationSec() {
    return this._totalSamples / this.sampleRate;
  }

  /** Gives up the recording in progress. */
  discard() {
    this.recording = false;
    this._chunks = [];
    this._totalSamples = 0;
    this._meta = null;
  }

  stop() {
    if (!this.recording) return null;
    this.recording = false;
    const total = this._totalSamples;
    const chunks = this._chunks;
    const meta = this._meta;
    const trigger = this.trigger;

    this._chunks = [];
    this._totalSamples = 0;
    this._meta = null;

    if (total === 0) return null;
    if (trigger === "squelch" && total < this._minAutoSamples) {
      return null; // ignore tiny squelch pops
    }

    // A clip with any stereo is saved in stereo, with its mono parts equal on both sides
    const merged = new Float32Array(total);
    const mergedRight = chunks.some((c) => c.right) ? new Float32Array(total) : null;
    let pos = 0;
    for (const c of chunks) {
      merged.set(c.left, pos);
      mergedRight?.set(c.right || c.left, pos);
      pos += c.left.length;
    }

    const wavBytes = encodeWavPcm16(merged, this.sampleRate, meta, mergedRight);
    const blob = new Blob([wavBytes], { type: "audio/wav" });
    const url = URL.createObjectURL(blob);
    const dt = meta.startedAt;
    const pad = (n) => String(n).padStart(2, "0");
    const stamp = `${dt.getFullYear()}${pad(dt.getMonth() + 1)}${pad(dt.getDate())}_${pad(dt.getHours())}${pad(dt.getMinutes())}${pad(dt.getSeconds())}`;
    const mhz = (meta.freqHz / 1_000_000).toFixed(3);
    const filename = `sdr_${stamp}_${mhz}MHz_${meta.mode}.wav`;

    const item = {
      id: `${dt.getTime()}-${this._nextId++}`, // unique across visits
      timestamp: dt,
      freqHz: meta.freqHz,
      mode: meta.mode,
      durationSec: total / this.sampleRate,
      sizeBytes: wavBytes.byteLength,
      trigger,
      blob,
      url,
      filename,
    };

    if (this.onRecordingReady) {
      this.onRecordingReady(item);
    }
    return item;
  }
}
