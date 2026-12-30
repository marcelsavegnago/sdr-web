// SigMF captures: raw I/Q plus its description in one .sigmf file (an uncompressed tar),
// the open format also read by GNU Radio, inspectrum and SDRangel. https://sigmf.org
import { t } from "./i18n.js";
import { MAX_TUNE_HZ, MIN_TUNE_HZ } from "./tuning.js";
import { int8ToFloat32IQ } from "./hackrf.js";
import { uint8ToFloat32IQ } from "./rtlsdr.js";

const BLOCK = 512;

/** Sample formats that can be played back. */
export const DATATYPES = Object.freeze({
  ci8: { bytesPerPair: 2, toFloat: int8ToFloat32IQ },
  cu8: { bytesPerPair: 2, toFloat: uint8ToFloat32IQ },
  ci16_le: { bytesPerPair: 4, toFloat: int16ToFloat32IQ },
  cf32_le: { bytesPerPair: 8, toFloat: float32ToFloat32IQ },
});

function int16ToFloat32IQ(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = (bytes.byteLength >> 2) * 2;
  const iq = new Float32Array(len);
  let clipped = 0;
  for (let i = 0; i < len; i++) {
    const v = view.getInt16(i * 2, true);
    if (v >= 32767 || v <= -32767) clipped++;
    iq[i] = v / 32768;
  }
  return { iq, clipRatio: len ? clipped / len : 0 };
}

function float32ToFloat32IQ(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = (bytes.byteLength >> 3) * 2;
  const iq = new Float32Array(len);
  let clipped = 0;
  for (let i = 0; i < len; i++) {
    const v = view.getFloat32(i * 4, true);
    if (Math.abs(v) >= 1) clipped++;
    iq[i] = Number.isFinite(v) ? v : 0;
  }
  return { iq, clipRatio: len ? clipped / len : 0 };
}

/** Exact inverse of the drivers' conversion, so a recording keeps the radio's own samples. */
export function encodeIq(iq, datatype) {
  const out = new Uint8Array(iq.length);
  if (datatype === "cu8") {
    for (let i = 0; i < iq.length; i++) out[i] = Math.max(0, Math.min(255, Math.round(iq[i] * 127.5 + 127.5)));
  } else {
    for (let i = 0; i < iq.length; i++) out[i] = Math.max(-128, Math.min(127, Math.round(iq[i] * 128)));
  }
  return out;
}

// --- tar ---------------------------------------------------------------------

function tarHeader(name, size, mtimeSec) {
  const buf = new Uint8Array(BLOCK);
  const enc = new TextEncoder();
  const put = (offset, str) => buf.set(enc.encode(str), offset);
  const octal = (offset, len, value) => put(offset, value.toString(8).padStart(len - 1, "0"));
  put(0, name);
  octal(100, 8, 0o644);
  octal(108, 8, 0);
  octal(116, 8, 0);
  octal(124, 12, size);
  octal(136, 12, mtimeSec);
  put(148, "        "); // the checksum counts its own field as spaces
  put(156, "0");
  put(257, "ustar\u000000");
  const sum = buf.reduce((a, b) => a + b, 0);
  put(148, sum.toString(8).padStart(6, "0") + "\0 ");
  return buf;
}

const padding = (size) => new Uint8Array((BLOCK - (size % BLOCK)) % BLOCK);

async function readTar(blob) {
  const entries = [];
  const dec = new TextDecoder();
  const str = (buf, from, len) => dec.decode(buf.subarray(from, from + len)).split("\0")[0];
  let pos = 0;
  while (pos + BLOCK <= blob.size) {
    const head = new Uint8Array(await blob.slice(pos, pos + BLOCK).arrayBuffer());
    if (head.every((b) => b === 0)) break;
    if (str(head, 257, 5) !== "ustar") throw new Error(t("o arquivo não é um SigMF válido."));
    let size = 0;
    if (head[124] & 0x80) for (let i = 125; i < 136; i++) size = size * 256 + head[i]; // GNU, over 8 GiB
    else size = parseInt(str(head, 124, 12).trim() || "0", 8);
    if (!Number.isSafeInteger(size) || size < 0) throw new Error(t("o arquivo está corrompido."));
    pos += BLOCK;
    if (pos + size > blob.size) throw new Error(t("o arquivo está incompleto."));
    const type = String.fromCharCode(head[156] || 48);
    if (type === "0") entries.push({ name: str(head, 0, 100), blob: blob.slice(pos, pos + size) });
    pos += Math.ceil(size / BLOCK) * BLOCK;
  }
  return entries;
}

// --- metadata ------------------------------------------------------------------

export function buildMeta(info) {
  const extra = {};
  for (const key of ["mode", "bandwidthHz", "offsetHz", "ppm", "gains", "firmware"]) {
    if (info[key] !== undefined && info[key] !== null) extra[`sdrweb:${key}`] = info[key];
  }
  return {
    global: {
      "core:datatype": info.datatype,
      "core:sample_rate": info.sampleRate,
      "core:version": "1.0.0",
      "core:num_channels": 1,
      "core:hw": info.source || "SDR",
      "core:recorder": "SDR Web",
      "core:extensions": [{ name: "sdrweb", version: "1.0.0", optional: true }],
      ...extra,
    },
    captures: [
      {
        "core:sample_start": 0,
        "core:frequency": info.freqHz,
        "core:datetime": new Date(info.startedAt).toISOString(),
      },
    ],
    annotations: (info.losses || []).map((l) => ({
      "core:sample_start": l.sample,
      "core:label": "perda",
      "core:comment": l.detail,
    })),
  };
}

export function buildArchive(name, info, dataParts, dataBytes) {
  const meta = new TextEncoder().encode(JSON.stringify(buildMeta(info), null, 2));
  const mtime = Math.floor(info.startedAt / 1000);
  return new Blob(
    [
      tarHeader(`${name}/${name}.sigmf-meta`, meta.length, mtime),
      meta,
      padding(meta.length),
      tarHeader(`${name}/${name}.sigmf-data`, dataBytes, mtime),
      ...dataParts,
      padding(dataBytes),
      new Uint8Array(BLOCK * 2),
    ],
    { type: "application/octet-stream" }
  );
}

/** Validate a SigMF description and return what playback needs. */
export function parseMeta(meta, dataBytes) {
  const g = meta?.global;
  if (!g || typeof g !== "object") throw new Error(t("a descrição SigMF está incompleta."));
  const datatype = g["core:datatype"];
  if (!Object.hasOwn(DATATYPES, String(datatype))) {
    throw new Error(t("formato de amostra não suportado ({datatype}). Use {supported}.", { datatype, supported: Object.keys(DATATYPES).join(", ") }));
  }
  if ((g["core:num_channels"] ?? 1) !== 1) throw new Error(t("só há suporte a capturas de um canal."));
  const sampleRate = g["core:sample_rate"];
  if (!(typeof sampleRate === "number" && sampleRate >= 200_000 && sampleRate <= 20_000_000)) {
    throw new Error(t("a taxa de amostragem precisa estar entre 0,2 e 20 MSPS."));
  }
  const captures = Array.isArray(meta.captures) ? meta.captures : [];
  const freqHz = captures[0]?.["core:frequency"];
  if (!(typeof freqHz === "number" && freqHz >= MIN_TUNE_HZ && freqHz <= MAX_TUNE_HZ)) {
    throw new Error(t("a frequência da captura não foi informada ou está fora de 1 a 6000 MHz."));
  }
  let pairs = Math.floor(dataBytes / DATATYPES[datatype].bytesPerPair);
  // Later segments may be on another frequency: play only the part that matches the first.
  const next = captures.slice(1).find((c) => c["core:frequency"] !== undefined && c["core:frequency"] !== freqHz);
  const truncated = Boolean(next && next["core:sample_start"] < pairs);
  if (truncated) pairs = Math.max(0, Math.floor(next["core:sample_start"]));
  if (pairs === 0) throw new Error(t("a captura não tem amostras."));
  return {
    datatype,
    sampleRate,
    freqHz: Math.round(freqHz),
    pairs,
    truncated,
    durationSec: pairs / sampleRate,
    mode: g["sdrweb:mode"],
    bandwidthHz: g["sdrweb:bandwidthHz"],
    offsetHz: g["sdrweb:offsetHz"],
    losses: Array.isArray(meta.annotations)
      ? meta.annotations.filter((a) => a?.["core:label"] === "perda").length
      : 0,
  };
}

/** Open one .sigmf archive, or a .sigmf-meta and .sigmf-data pair. */
export async function openCapture(files) {
  const list = Array.from(files);
  const isArchive = list.length === 1 && !/\.sigmf-(meta|data)$/i.test(list[0].name);
  const entries = isArchive ? await readTar(list[0]) : list.map((f) => ({ name: f.name, blob: f }));
  const metaEntry = entries.find((e) => e.name.toLowerCase().endsWith(".sigmf-meta"));
  if (!metaEntry) throw new Error(t("falta a descrição (.sigmf-meta). Selecione os dois arquivos juntos."));
  const base = metaEntry.name.slice(0, -"meta".length);
  const dataEntry = entries.find((e) => e.name === `${base}data`);
  if (!dataEntry) throw new Error(t("faltam as amostras (.sigmf-data). Selecione os dois arquivos juntos."));
  let meta;
  try {
    meta = JSON.parse(await metaEntry.blob.text());
  } catch {
    throw new Error(t("a descrição SigMF não é um JSON válido."));
  }
  const name = base.split("/").pop().replace(/\.sigmf-$/, "");
  return { name, blob: dataEntry.blob, ...parseMeta(meta, dataEntry.blob.size) };
}
