import test from "node:test";
import assert from "node:assert/strict";

import {
  CwDecoder,
  AprsDecoder,
  RdsDecoder,
  encodeAx25AprsFrame,
  generateAfsk1200Audio,
  Rds57kModulator,
} from "../js/decoders.js";
import { MemoryStore, DEFAULT_MEMORIES } from "../js/memories.js";
import { ScannerController } from "../js/scanner.js";

function synthesizeMorseAudio(text, sampleRate = 48_000, toneHz = 700, ditSec = 0.065) {
  const table = {
    C: "-.-.", Q: "--.-", D: "-..", E: ".", S: "...", R: ".-.",
    W: ".--", B: "-...", K: "-.-", " ": " ",
  };
  const slots = [0, 0, 0, 0];
  for (const ch of text.toUpperCase()) {
    if (ch === " ") {
      slots.push(0, 0, 0, 0);
      continue;
    }
    const code = table[ch];
    if (!code) continue;
    for (const sym of code) {
      if (sym === ".") slots.push(1, 0);
      else slots.push(1, 1, 1, 0);
    }
    slots.push(0, 0);
  }
  slots.push(0, 0, 0, 0, 0, 0, 0, 0);

  const samplesPerSlot = Math.round(sampleRate * ditSec);
  const out = new Float32Array(slots.length * samplesPerSlot);
  const twoPi = Math.PI * 2;
  for (let s = 0; s < slots.length; s++) {
    if (!slots[s]) continue;
    for (let i = 0; i < samplesPerSlot; i++) {
      const idx = s * samplesPerSlot + i;
      out[idx] = 0.6 * Math.sin((twoPi * toneHz * idx) / sampleRate);
    }
  }
  return out;
}

test("CwDecoder decodes synthetic ITU Morse 'CQ CQ DE SDRWEB K' and estimates WPM", () => {
  const dec = new CwDecoder({ toneHz: 700 });
  const audio = synthesizeMorseAudio("CQ CQ DE SDRWEB K", 48_000, 700, 0.065);
  // Feed in realistic chunks
  for (let i = 0; i < audio.length; i += 2048) {
    dec.processAudio(audio.subarray(i, Math.min(audio.length, i + 2048)), 48_000);
  }
  const normalized = dec.text.replace(/\s+/g, " ").trim();
  assert.ok(
    normalized.includes("CQ CQ DE SDRWEB K"),
    `Expected 'CQ CQ DE SDRWEB K', got '${normalized}'`
  );
  assert.ok(dec.wpm >= 14 && dec.wpm <= 23, `Expected ~18 WPM, got ${dec.wpm}`);
});

test("AprsDecoder decodes valid Bell 202 AFSK 1200 AX.25 packet and rejects corrupted CRC", () => {
  const dec = new AprsDecoder();
  const validFrame = encodeAx25AprsFrame({
    src: "PU2LAB-9",
    dst: "APRS",
    path: ["WIDE1-1"],
    info: "!2110.50S/04746.50W-SDR Web Demo APRS",
  });
  const audio = generateAfsk1200Audio(validFrame, 48_000, 0.7);
  // Pad with silence
  const padded = new Float32Array(audio.length + 4000);
  padded.set(audio, 2000);

  const decoded = [];
  for (let i = 0; i < padded.length; i += 1024) {
    const pkts = dec.processAudio(padded.subarray(i, Math.min(padded.length, i + 1024)), 48_000);
    decoded.push(...pkts);
  }

  assert.equal(decoded.length, 1, `Expected 1 valid packet, got ${decoded.length}`);
  assert.equal(decoded[0].src, "PU2LAB-9");
  assert.equal(decoded[0].dst, "APRS");
  assert.deepEqual(decoded[0].path, ["WIDE1-1"]);
  assert.equal(decoded[0].info, "!2110.50S/04746.50W-SDR Web Demo APRS");

  // Now corrupt a byte so CRC-16 fails
  const badFrame = Uint8Array.from(validFrame);
  badFrame[badFrame.length - 5] ^= 0xff;
  const badAudio = generateAfsk1200Audio(badFrame, 48_000, 0.7);
  const dec2 = new AprsDecoder();
  const badDecoded = dec2.processAudio(badAudio, 48_000);
  assert.equal(badDecoded.length, 0, "Corrupted CRC packet must be rejected");
});

test("RdsDecoder decodes PI, PS ('SDR WEB ') and RT from synthetic 57 kHz FM MPX", () => {
  const mpxRate = 256_000;
  const mod = new Rds57kModulator({
    pi: 0x4b1a,
    ps: "SDR WEB ",
    rt: "SDR Web RX-Only WebUSB Receiver",
    amplitude: 0.1,
  });
  const dec = new RdsDecoder();

  // Generate ~2.2 seconds of MPX (audio L+R + 19 kHz pilot + 57 kHz RDS)
  const totalSamples = Math.round(mpxRate * 2.2);
  const chunk = new Float32Array(8192);
  const twoPi = Math.PI * 2;
  for (let offset = 0; offset < totalSamples; offset += chunk.length) {
    const len = Math.min(chunk.length, totalSamples - offset);
    for (let i = 0; i < len; i++) {
      const t = (offset + i) / mpxRate;
      const monoAudio = 0.35 * Math.sin(twoPi * 660 * t);
      const pilot19k = 0.09 * Math.sin(twoPi * 19_000 * t);
      const rds57k = mod.nextSample(mpxRate);
      chunk[i] = monoAudio + pilot19k + rds57k;
    }
    dec.processMpx(chunk.subarray(0, len), mpxRate);
  }

  const st = dec.getState();
  assert.equal(st.synced, true, "RDS decoder should be synced");
  assert.equal(st.pi, "4B1A", `Expected PI 4B1A, got ${st.pi}`);
  assert.equal(st.ps, "SDR WEB ", `Expected PS 'SDR WEB ', got '${st.ps}'`);
  assert.equal(
    st.rt,
    "SDR Web RX-Only WebUSB Receiver",
    `Expected RT match, got '${st.rt}'`
  );
});

test("MemoryStore supports CRUD, filtering, and JSON/CSV export+import with deduplication", () => {
  const memMap = new Map();
  const fakeStorage = {
    getItem: (k) => (memMap.has(k) ? memMap.get(k) : null),
    setItem: (k, v) => memMap.set(k, String(v)),
  };

  const store = new MemoryStore({ storage: fakeStorage });
  assert.equal(store.getAll().length, DEFAULT_MEMORIES.length);

  // Add
  const added = store.add({
    name: "Repeater Teste",
    freqHz: 147_000_000,
    mode: "NFM",
    bandwidthHz: 12_500,
    group: "HAM",
    scan: true,
    notes: "Teste, com vírgula",
  });
  assert.ok(added.id);
  assert.equal(store.getAll().length, DEFAULT_MEMORIES.length + 1);

  // Filter
  const hamScan = store.filter({ group: "HAM", scanOnly: true });
  assert.ok(hamScan.some((m) => m.id === added.id));
  const search = store.filter({ query: "repeater" });
  assert.equal(search.length, 1);

  // Update & toggleScan
  const upd = store.update(added.id, { name: "Repeater Editado" });
  assert.equal(upd.name, "Repeater Editado");
  const toggled = store.toggleScan(added.id);
  assert.equal(toggled.scan, false);

  // Export JSON & re-import with deduplication
  const json = store.exportJson();
  const csv = store.exportCsv();
  assert.ok(csv.includes('"Teste, com vírgula"'), "CSV must quote fields containing commas");

  // Remove and re-import from CSV
  assert.equal(store.remove(added.id), true);
  const csvRes = store.importCsv(csv, { merge: true });
  assert.equal(csvRes.added, 1);
  assert.equal(csvRes.skipped, DEFAULT_MEMORIES.length);

  // Re-import JSON (all duplicates -> 0 added)
  const jsonRes = store.importJson(json, { merge: true });
  assert.equal(jsonRes.added, 0);
});

test("ScannerController cycles memories, holds on squelch open, logs hit, and skips channel", () => {
  let now = 1_000;
  const tuned = [];
  const hits = [];
  let recStarts = 0;
  let recStops = 0;

  const scanner = new ScannerController({
    nowFn: () => now,
    onTune: (ch) => tuned.push(ch.freqHz),
    onHit: (h) => hits.push(h),
    onRecordStart: () => recStarts++,
    onRecordStop: () => recStops++,
  });

  const mems = [
    { name: "Ch1", freqHz: 119_750_000, mode: "AM", bandwidthHz: 8000, group: "Aviação", scan: true },
    { name: "Ch2", freqHz: 126_800_000, mode: "AM", bandwidthHz: 8000, group: "Aviação", scan: true },
    { name: "Ch3", freqHz: 146_520_000, mode: "NFM", bandwidthHz: 12500, group: "HAM", scan: true },
  ];

  scanner.configure({ mode: "memories", dwellMs: 500, holdMs: 2000, autoRecord: true });
  const res = scanner.start(mems);
  assert.equal(res.ok, true);
  assert.equal(tuned[0], 119_750_000);

  // Dwell expires with squelch closed -> advance to Ch2
  now += 600;
  scanner.tick({ squelchOpen: false, snrDb: 2 });
  assert.equal(tuned[1], 126_800_000);

  // Squelch opens on Ch2 -> holding + autoRecord starts
  now += 100;
  scanner.tick({ squelchOpen: true, snrDb: 18.5 });
  assert.equal(scanner.state, "holding");
  assert.equal(recStarts, 1);

  // Squelch closes, wait < holdMs -> still holding on Ch2
  now += 1_000;
  scanner.tick({ squelchOpen: false, snrDb: 1 });
  now += 1_000;
  scanner.tick({ squelchOpen: false, snrDb: 1 });
  assert.equal(tuned.length, 2);

  // Wait >= holdMs -> finalize hit, stop record, advance to Ch3
  now += 1_200;
  scanner.tick({ squelchOpen: false, snrDb: 1 });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].freqHz, 126_800_000);
  assert.equal(hits[0].peakSnrDb, 18.5);
  assert.equal(recStops, 1);
  assert.equal(tuned[2], 146_520_000);

  // Skip Ch3 -> advances to Ch1 and never revisits Ch3
  scanner.skipCurrent();
  assert.equal(tuned[3], 119_750_000);
  assert.equal(scanner.getSkipped().length, 1);
  now += 600;
  scanner.tick({ squelchOpen: false, snrDb: 0 });
  assert.equal(tuned[4], 126_800_000);
  now += 600;
  scanner.tick({ squelchOpen: false, snrDb: 0 });
  assert.equal(tuned[5], 119_750_000, "Skipped channel Ch3 must not be visited");

  scanner.stop();
  assert.equal(scanner.running, false);
});

// ---------------------------------------------------------------------------
// Scanner fixes: SNR threshold, stale tuneSeq / settle, max-hold, range validation
// ---------------------------------------------------------------------------
import { validateScanRange, parseStrictDecimal } from "../js/scanner.js";
import { DspEngine } from "../js/dsp.js";

const scanMems = [
  { name: "Ch1", freqHz: 119_750_000, mode: "AM", bandwidthHz: 8000, group: "Aviação", scan: true },
  { name: "Ch2", freqHz: 126_800_000, mode: "AM", bandwidthHz: 8000, group: "Aviação", scan: true },
  { name: "Ch3", freqHz: 146_520_000, mode: "NFM", bandwidthHz: 12500, group: "HAM", scan: true },
];

test("Scanner SNR threshold ignores flat noise floor even when radio squelch is open", () => {
  let now = 0;
  const tuned = [];
  let recStarts = 0;
  const scanner = new ScannerController({
    nowFn: () => now,
    onTune: (ch) => tuned.push(ch.freqHz),
    onRecordStart: () => recStarts++,
  });
  scanner.configure({ mode: "memories", dwellMs: 500, autoRecord: true });
  assert.equal(scanner.config.minSnrDb, 12, "default SNR threshold is 12 dB");
  scanner.start(scanMems);
  // Default radio squelch (-70 dBFS) is open on noise at ~-59 dBFS, but SNR is ~0-4 dB.
  for (let i = 0; i < 12; i++) {
    now += 300;
    scanner.processMetrics({ squelchOpen: true, squelchDb: -70, snrDb: i % 2 ? 3.5 : 0.5 });
    assert.equal(scanner.state, "scanning", "noise must not lock the scanner");
  }
  assert.ok(tuned.length >= 4, "scanner keeps stepping through channels");
  assert.equal(recStarts, 0, "no recording on noise");
  assert.equal(scanner.hits.length, 0);

  // Real signal with SNR >= 12 dB locks.
  now += 200;
  scanner.processMetrics({ squelchOpen: true, squelchDb: -70, snrDb: 15 });
  assert.equal(scanner.state, "holding");
  assert.equal(recStarts, 1);

  // User-raised radio squelch still vetoes.
  scanner.stop();
  scanner.start(scanMems);
  now += 200;
  scanner.processMetrics({ squelchOpen: false, squelchDb: -30, snrDb: 20 });
  assert.equal(scanner.state, "scanning", "closed user squelch above default vetoes lock");
});

test("Scanner ignores stale metrics (tuneSeq) and settles after a channel hop / skip", () => {
  let now = 0;
  const tuned = [];
  let recStarts = 0;
  const scanner = new ScannerController({
    nowFn: () => now,
    onTune: (ch) => tuned.push(ch.freqHz),
    onRecordStart: () => recStarts++,
  });
  scanner.configure({ mode: "memories", dwellMs: 500, holdMs: 1000, autoRecord: true });
  scanner.start(scanMems);
  scanner.expectTuneSeq(5);
  now += 200;
  scanner.processMetrics({ squelchOpen: true, snrDb: 25, tuneSeq: 5 });
  assert.equal(scanner.state, "holding");
  assert.equal(recStarts, 1);

  // Skip from active channel to the next (empty) channel.
  scanner.skipCurrent();
  assert.equal(tuned[tuned.length - 1], 126_800_000);
  scanner.expectTuneSeq(7);

  // Stale block from the previous active channel (old tuneSeq) must be ignored.
  now += 150;
  scanner.processMetrics({ squelchOpen: true, snrDb: 25, tuneSeq: 5 });
  assert.equal(scanner.state, "scanning", "stale tuneSeq must not cause a false lock");

  // Even with the right seq, metrics inside the settle window are ignored.
  now = scanner._enteredAt + 40;
  scanner.processMetrics({ squelchOpen: true, snrDb: 25, tuneSeq: 7 });
  assert.equal(scanner.state, "scanning", "settle window must not lock");

  // After settling, empty channel noise does not lock and dwell advances.
  now = scanner._enteredAt + 120;
  scanner.processMetrics({ squelchOpen: true, snrDb: 2, tuneSeq: 7 });
  assert.equal(scanner.state, "scanning");
  now = scanner._enteredAt + 600;
  scanner.processMetrics({ squelchOpen: true, snrDb: 2, tuneSeq: 7 });
  assert.equal(tuned[tuned.length - 1], 146_520_000);
  assert.equal(recStarts, 1, "no false WAV recording after skip");
  assert.equal(scanner.hits.length, 1, "only the real hit on the skipped channel is logged");
  scanner.stop();
});

test("Scanner max-hold timeout releases a continuous carrier", () => {
  let now = 0;
  const tuned = [];
  let recStops = 0;
  const scanner = new ScannerController({
    nowFn: () => now,
    onTune: (ch) => tuned.push(ch.freqHz),
    onRecordStop: () => recStops++,
  });
  scanner.configure({ mode: "memories", dwellMs: 500, autoRecord: true, maxHoldSec: 15 });
  assert.equal(scanner.config.maxHoldSec, 15);
  scanner.start(scanMems);
  now += 200;
  scanner.processMetrics({ squelchOpen: true, snrDb: 30 });
  assert.equal(scanner.state, "holding");
  for (let t = 0; t < 14; t++) {
    now += 1000;
    scanner.processMetrics({ squelchOpen: true, snrDb: 30 });
    assert.equal(scanner.state, "holding");
  }
  now += 1000;
  scanner.processMetrics({ squelchOpen: true, snrDb: 30 });
  assert.equal(scanner.hits.length, 1, "hit finalized at max hold");
  assert.equal(recStops, 1, "recording stopped at max hold");
  assert.equal(tuned[tuned.length - 1], 126_800_000, "advanced to next channel");

  // maxHoldSec = 0 means no limit.
  scanner.stop();
  scanner.configure({ maxHoldSec: 0 });
  scanner.start(scanMems);
  now += 200;
  scanner.processMetrics({ squelchOpen: true, snrDb: 30 });
  now += 120_000;
  scanner.processMetrics({ squelchOpen: true, snrDb: 30 });
  assert.equal(scanner.state, "holding", "0 = sem limite");
  scanner.stop();
});

test("Range scan validation rejects invalid input with Portuguese errors", () => {
  assert.equal(parseStrictDecimal("144,5"), 144.5);
  assert.equal(parseStrictDecimal("144.5"), 144.5);
  for (const bad of ["abc", "118.0.5", "", "  ", "1e3", "12,3,4"]) {
    assert.equal(parseStrictDecimal(bad), null, `should reject ${JSON.stringify(bad)}`);
  }
  assert.equal(validateScanRange("abc", "148", "25000").ok, false);
  assert.match(validateScanRange("abc", "148", "25000").error, /Faixa inválida/);
  assert.equal(validateScanRange("144", "", "25000").ok, false);
  assert.equal(validateScanRange("118.0.5", "120", "25000").ok, false);
  assert.match(validateScanRange("120", "119", "25000").error, /início deve ser menor/);
  assert.equal(validateScanRange("120", "120", "25000").ok, false);
  assert.match(validateScanRange("0.5", "2", "25000").error, /entre 1 e 6000/);
  assert.match(validateScanRange("100", "6001", "25000").error, /entre 1 e 6000/);
  assert.equal(validateScanRange("144", "148", "0").ok, false);
  assert.equal(validateScanRange("144", "148", "-5").ok, false);
  const ok = validateScanRange("144,000", "148.000", "25000");
  assert.equal(ok.ok, true);
  assert.equal(ok.startHz, 144_000_000);
  assert.equal(ok.endHz, 148_000_000);
  assert.equal(ok.channelCount, 161);
  const big = validateScanRange("144", "148", "1000");
  assert.equal(big.ok, false);
  assert.match(big.error, /máximo 2\.000/);
});

test("DspEngine resetSquelch clears squelch hold and tuneSeq change resets squelch", () => {
  const eng = new DspEngine(48_000, 2048);
  eng.demod._squelchOpen = true;
  eng.demod._squelchHoldRemaining = 1000;
  eng.resetSquelch();
  assert.equal(eng.demod._squelchOpen, false);
  assert.equal(eng.demod._squelchHoldRemaining, 0);

  eng.demod._squelchOpen = true;
  eng.configure({ tuneSeq: 3 });
  assert.equal(eng.tuneSeq, 3);
  assert.equal(eng.demod._squelchOpen, false, "new tuneSeq resets squelch");

  eng.demod._squelchOpen = true;
  eng.configure({ tuneSeq: 3, squelchDb: -60 });
  assert.equal(eng.demod._squelchOpen, true, "same tuneSeq keeps squelch state");

  const iq = new Float32Array(4096);
  const res = eng.processBlock(iq, 1_024_000, 0);
  assert.equal(res.metrics.tuneSeq, 3);
  assert.equal(res.metrics.squelchDb, -60);
});
