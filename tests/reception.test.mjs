// Raw I/Q recording and playback, loss accounting and frequency correction
import test from "node:test";
import assert from "node:assert/strict";
import { AdsbDecoder, encodeAdsbDf17, generateAdsbIqBurst } from "../js/adsb.js";
import { RxMonitor, summaryText } from "../js/diagnostics.js";
import { DspEngine } from "../js/dsp.js";
import { HackRFDevice, int8ToFloat32IQ, parseM0State } from "../js/hackrf.js";
import { RTLSDRDevice, uint8ToFloat32IQ } from "../js/rtlsdr.js";
import { IqRecorder } from "../js/iq-recorder.js";
import { CarrierMeter, clampPpm, correctedHz, isFmReference, ppmFromOffset } from "../js/ppm.js";
import { ReplayDevice } from "../js/replay.js";
import { encodeIq, openCapture, parseMeta } from "../js/sigmf.js";
import { sanitizeSettings } from "../js/settings.js";
import { planTuning } from "../js/tuning.js";

const allBytes = Uint8Array.from({ length: 256 }, (_, i) => i);
const INFO = { freqHz: 100_000_000, sampleRate: 2_000_000, datatype: "ci8", source: "HackRF One", mode: "NFM", bandwidthHz: 12_500, offsetHz: 25_000 };

function record(bytes, info = {}) {
  const rec = new IqRecorder();
  rec.start({ ...INFO, ...info });
  rec.push(int8ToFloat32IQ(bytes).iq);
  return rec;
}

test("Recording keeps the exact bytes delivered by each radio", () => {
  assert.deepEqual(encodeIq(int8ToFloat32IQ(allBytes).iq, "ci8"), allBytes);
  assert.deepEqual(encodeIq(uint8ToFloat32IQ(allBytes).iq, "cu8"), allBytes);
});

test("A capture survives saving and reopening, with its tuning and loss marks", async () => {
  const rec = record(allBytes);
  rec.noteLoss("teste");
  const out = rec.stop();
  assert.equal(out.blob.size % 512, 0);
  const cap = await openCapture([new File([out.blob], out.filename)]);
  assert.deepEqual(new Uint8Array(await cap.blob.arrayBuffer()), allBytes);
  assert.equal(cap.pairs, 128);
  assert.equal(cap.name, out.name);
  assert.deepEqual(
    [cap.freqHz, cap.sampleRate, cap.datatype, cap.mode, cap.bandwidthHz, cap.offsetHz, cap.losses],
    [100_000_000, 2_000_000, "ci8", "NFM", 12_500, 25_000, 1]
  );
  assert.equal(rec.recording, false);
  assert.equal(rec.stop(), null);
});

test("Recording stops at its size limit without exceeding it", () => {
  let full = 0;
  const rec = new IqRecorder({ maxBytes: 300, onFull: () => full++ });
  rec.start(INFO);
  rec.push(new Float32Array(256));
  assert.equal(full, 0);
  rec.push(new Float32Array(256));
  assert.equal(full, 1);
  assert.equal(rec.bytes, 300);
});

test("Bad captures are refused with a reason", async () => {
  const { blob, filename } = record(allBytes).stop();
  await assert.rejects(openCapture([new File([blob.slice(0, blob.size - 1400)], filename)]), /incompleto/);
  await assert.rejects(openCapture([new File([new Uint8Array(2048).fill(7)], "x.sigmf")]), /não é um SigMF/);
  await assert.rejects(openCapture([new File(["{}"], "a.sigmf-meta")]), /faltam as amostras/);
  await assert.rejects(openCapture([new File(["x"], "a.sigmf-data")]), /falta a descrição/);
  const meta = (g, c = {}) => ({
    global: { "core:datatype": "ci8", "core:sample_rate": 2e6, ...g },
    captures: [{ "core:sample_start": 0, "core:frequency": 1e8, ...c }],
  });
  assert.throws(() => parseMeta(meta({ "core:datatype": "rf64_le" }), 100), /não suportado/);
  assert.throws(() => parseMeta(meta({ "core:sample_rate": 48_000 }), 100), /taxa/);
  assert.throws(() => parseMeta(meta({}, { "core:frequency": undefined }), 100), /frequência/);
  assert.throws(() => parseMeta(meta({}), 0), /não tem amostras/);
  const two = meta({});
  two.captures.push({ "core:sample_start": 10, "core:frequency": 2e8 });
  assert.equal(parseMeta(two, 100).pairs, 10);
  assert.equal(parseMeta(two, 100).truncated, true);
});

test("Playback delivers every sample in order, waits for a busy DSP and ends once", async () => {
  const bytes = new Uint8Array(32768 * 2 * 3 + 100).map((_, i) => i * 7);
  const { blob, filename } = record(bytes, { sampleRate: 20_000_000 }).stop();
  const cap = await openCapture([new File([blob], filename)]);
  const got = [];
  let refusals = 3;
  let ends = 0;
  await new Promise((resolve, reject) => {
    const dev = new ReplayDevice(cap, { onEnd: () => (ends++, resolve()) });
    dev.startRx((iq) => {
      if (refusals-- > 0) return false;
      got.push(...encodeIq(iq, "ci8"));
      return true;
    }, reject);
  });
  assert.equal(got.length, bytes.length);
  assert.ok(got.every((b, i) => b === bytes[i]));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ends, 1);
});

test("A capture can only be tuned inside the recorded band", () => {
  const base = { centerFreqHz: 100e6, sampleRate: 2e6, deviceType: "replay" };
  assert.deepEqual(planTuning({ ...base, targetHz: 100.6e6 }), {
    freqHz: 100.6e6, centerFreqHz: 100e6, offsetHz: 600_000, keepCenter: true, outOfBand: false,
  });
  assert.equal(planTuning({ ...base, targetHz: 102e6 }).outOfBand, true);
});

// Drives the monitor with blocks of 16.384 ms, as the HackRF at 2 MSPS
function simulate({ seconds, clockPpm = 0, lose = () => false, jitter = () => 0 }) {
  let now = 0;
  const losses = [];
  const m = new RxMonitor({ now: () => now, onLoss: (d) => losses.push(d) });
  m.reset(2_000_000, true);
  const blockMs = 16.384 * (1 + clockPpm * 1e-6);
  for (let i = 1; i * blockMs < seconds * 1000; i++) {
    const t = i * blockMs;
    now = Math.max(now, t + jitter(t));
    if (!lose(t)) m.addBlock(32768);
  }
  return { m, losses, s: m.snapshot() };
}

test("The monitor stays silent for an hour with clock drift and USB jitter", () => {
  const { s, losses } = simulate({
    seconds: 3600,
    clockPpm: 60,
    jitter: (t) => (Math.floor(t / 1000) % 7 === 0 ? 200 : Math.random() * 20),
  });
  assert.equal(s.events, 0);
  assert.equal(losses.length, 0);
  assert.ok(Math.abs(s.measuredRate - 2e6) < 500);
});

test("The monitor notices one long gap and slow continuous losses", () => {
  const gap = simulate({ seconds: 60, lose: (t) => t > 20_000 && t < 21_000 });
  assert.equal(gap.s.lateEvents, 1);
  assert.ok(Math.abs(gap.s.latePairs - 2e6) < 100_000, `${gap.s.latePairs}`);
  assert.equal(gap.losses.length, 1);
  const slow = simulate({ seconds: 300, lose: (t) => Math.round(t / 16.384) % 100 === 0 });
  assert.ok(slow.s.lossPct > 0.7 && slow.s.lossPct < 1.1, `${slow.s.lossPct}`);
});

test("The monitor notices a radio that goes silent, and counts discarded blocks by event", () => {
  let now = 0;
  const m = new RxMonitor({ now: () => now });
  m.reset(2_000_000, true);
  for (; now < 11_000; now += 16.384) m.addBlock(32768);
  for (; now < 23_000; now += 1000) m.tick();
  assert.equal(m.lateEvents, 1);
  m.dropped(10);
  m.dropped(10);
  m.accepted();
  m.dropped(10);
  assert.deepEqual([m.dropEvents, m.droppedPairs, m.events], [2, 30, 3]);
});

test("HackRF overrun counters are read only from firmware that has them", async () => {
  const state = new Uint8Array(40);
  new DataView(state.buffer).setUint32(16, 3, true);
  new DataView(state.buffer).setUint32(20, 4096, true);
  assert.deepEqual(parseM0State(state), { overruns: 3, longestBytes: 4096 });
  assert.equal(parseM0State(new Uint8Array(8)), null);

  const requests = [];
  const usb = (sub) => ({
    deviceVersionMajor: 1, deviceVersionMinor: 0, deviceVersionSubminor: sub,
    async controlTransferIn(setup) {
      requests.push(setup.request);
      return { status: "ok", data: new DataView(state.buffer) };
    },
  });
  assert.equal(await new HackRFDevice(usb(4)).readRxHealth(), null);
  assert.deepEqual(requests, []);
  assert.deepEqual(await new HackRFDevice(usb(6)).readRxHealth(), { overruns: 3, longestBytes: 4096 });
  assert.deepEqual(requests, [41]);

  const m = new RxMonitor({ now: () => 0 });
  m.firmware({ overruns: 3, longestBytes: 4096 });
  m.firmware({ overruns: 3, longestBytes: 4096 });
  m.firmware({ overruns: 5, longestBytes: 100 });
  assert.deepEqual([m.overruns, m.longestOverrunBytes, m.events], [5, 4096, 5]);
});

test("ppm correction reaches the hardware while the nominal frequency stays", async () => {
  const writes = [];
  const hackrf = new HackRFDevice({
    async controlTransferOut(setup, data) {
      writes.push(new DataView(data.buffer));
      return { status: "ok" };
    },
  });
  hackrf.frequency = 1_000_000_000;
  await hackrf.setPpm(10);
  const hz = writes[0].getUint32(0, true) * 1e6 + writes[0].getUint32(4, true);
  assert.equal(hz, 999_990_000);
  assert.equal(hackrf.frequency, 1_000_000_000);

  const pll = [];
  const rtl = new RTLSDRDevice({});
  rtl._setI2CRepeater = rtl._r820tSetMux = async () => {};
  rtl._r820tSetPll = async (f) => pll.push(f);
  rtl.ppm = -20;
  await rtl.setFrequency(100_000_000);
  assert.deepEqual([pll[0], rtl.frequency], [100_002_000, 100_000_000]);

  assert.equal(correctedHz(5e6, 0), 5e6);
  assert.deepEqual([clampPpm("12.34"), clampPpm(900), clampPpm("x")], [12.3, 200, 0]);
  assert.deepEqual(sanitizeSettings({ ppmHackrf: 5.5, ppmRtlsdr: 999 }), { ppmHackrf: 5.5 });
});

test("An FM station reveals the crystal error, with its sign", () => {
  const fs = 2_000_000;
  const stationHz = 100_000_000;
  for (const [crystalPpm, currentPpm] of [[12, 0], [-7, 0], [12, 10]]) {
    // Real tuned frequency of a radio with this crystal error and correction
    const loHz = correctedHz(stationHz, currentPpm) * (1 + crystalPpm * 1e-6);
    const engine = new DspEngine(48_000, 2048);
    engine.configure({ mode: "WFM", squelchDb: -110 });
    const meter = new CarrierMeter({ seconds: 2 });
    let phase = 0;
    let n = 0;
    let res = null;
    while (!res) {
      const iq = new Float32Array(32768 * 2);
      for (let i = 0; i < 32768; i++, n++) {
        const audio = 0.6 * Math.sin((2 * Math.PI * 440 * n) / fs) + 0.3 * Math.sin((2 * Math.PI * 97 * n) / fs);
        phase += (2 * Math.PI * (stationHz - loHz + 75_000 * audio)) / fs;
        iq[i * 2] = 0.5 * Math.cos(phase) + (Math.random() - 0.5) * 0.01;
        iq[i * 2 + 1] = 0.5 * Math.sin(phase) + (Math.random() - 0.5) * 0.01;
      }
      const { metrics } = engine.processBlock(iq, fs);
      res = meter.add(metrics.carrierOffsetHz, metrics.snrDb, 32768 / fs);
    }
    assert.ok(!res.weak);
    const ppm = ppmFromOffset(res.offsetHz, stationHz, currentPpm);
    assert.ok(Math.abs(ppm - crystalPpm) < 1, `${ppm} vs ${crystalPpm}`);
  }
  assert.equal(isFmReference(99_500_000, "WFM"), true);
  assert.equal(isFmReference(99_512_500, "WFM"), false);
  assert.equal(isFmReference(145_000_000, "NFM"), false);
});

test("A capture made with too little gain is flagged", () => {
  const capture = (swing) => {
    const rec = new IqRecorder();
    rec.start(INFO);
    rec.push(Float32Array.from({ length: 2000 }, (_, i) => ((i % 7) * swing) / 6 / 128 - 3 / 128));
    return rec.stop().lowLevel;
  };
  assert.equal(capture(3), true); // one or two steps of noise over the DC offset
  assert.equal(capture(40), false);
});

test("ADS-B decodes pulses that fall anywhere between two samples", () => {
  const bytes = encodeAdsbDf17({ icao: 0xe48abc, kind: "identification", callsign: "TAM1234" });
  const ideal = generateAdsbIqBurst(bytes, { amp: 1, carrierOffsetRad: 0 });
  const chip = (n) => (ideal[n * 2] ? 1 : 0);
  let seed = 7;
  const noise = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32 - 0.5) * 0.02;
  // Pulses shared between neighbouring samples, as the radio's limited bandwidth delivers them
  for (let late = 0; late < 1; late += 0.1) {
    const iq = new Float32Array(2 * 1000);
    for (let n = 0; n < 1000; n++) {
      const m = n - 300;
      const a = m >= 0 && m <= 240 ? 0.2 * ((1 - late) * (m < 240 ? chip(m) : 0) + late * (m ? chip(m - 1) : 0)) : 0;
      iq[n * 2] = a * Math.cos(0.02 * n) + noise();
      iq[n * 2 + 1] = a * Math.sin(0.02 * n) + noise();
    }
    // Split in two blocks, with the frame across the boundary
    const dec = new AdsbDecoder();
    const got = [...dec.processIq(iq.slice(0, 800)), ...dec.processIq(iq.slice(800))];
    assert.deepEqual(got.map((f) => f.callsign), ["TAM1234"], `late ${late.toFixed(1)}`);
  }
});

test("A stretch of reception is summed up in one line", () => {
  let now = 0;
  const m = new RxMonitor({ now: () => now });
  m.reset(2_000_000, true);
  assert.equal(summaryText(m.snapshot()), "0 s de recepção, sem perdas");
  for (let i = 0; i <= 6 * 3600 + 33 * 60; i++, now += 1000) m.addBlock(2_000_000);
  assert.equal(summaryText(m.snapshot()), "6 h 33 min de recepção, a 2,000 MSPS, sem perdas");
  m.dropped(32_768);
  m.firmware({ overruns: 2, longestBytes: 100 });
  assert.match(summaryText(m.snapshot()), /, 16 ms descartados no computador em 1 falha\(s\), 2 estouro\(s\) no HackRF$/);
});
