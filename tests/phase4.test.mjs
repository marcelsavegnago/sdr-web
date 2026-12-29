import test from "node:test";
import assert from "node:assert/strict";

import {
  encodeNexusFrame,
  encodePrologueFrame,
  decodeNexusBits,
  decodePrologueBits,
  renderPpmEnvelope,
  Ism433Decoder,
  EnvelopeDecimator,
} from "../js/ism433.js";
import {
  CTCSS_TONES,
  DCS_CODES,
  encodeDcsCodeword,
  generateDcsBaseband,
  SubtoneDetector,
} from "../js/ctcss.js";
import { DspEngine } from "../js/dsp.js";
import { DemoSDRDevice } from "../js/demo.js";
import { DEFAULT_MEMORIES, MemoryStore, MEMORIES_STORAGE_KEY } from "../js/memories.js";

test("encodeNexusFrame -> Ism433Decoder decodes temperature, humidity, battery and channel 1-3", () => {
  const cases = [
    { id: 0x2a, batteryOk: true, channel: 1, tempC: 24.8, humidity: 62 },
    { id: 0x3b, batteryOk: true, channel: 2, tempC: 22.5, humidity: 55 },
    { id: 0x4c, batteryOk: false, channel: 3, tempC: -5.2, humidity: 49 },
    { id: 200, batteryOk: false, channel: 1, tempC: -0.7, humidity: 100 },
  ];
  for (const c of cases) {
    const bits = encodeNexusFrame(c);
    assert.equal(bits.length, 36);
    const direct = decodeNexusBits(bits);
    assert.equal(direct.protocol, "Nexus");
    assert.equal(direct.id, c.id);
    assert.equal(direct.channel, c.channel);
    assert.equal(direct.batteryOk, c.batteryOk);
    assert.equal(direct.tempC, c.tempC);
    assert.equal(direct.humidity, c.humidity);

    const env = renderPpmEnvelope(bits, { protocol: "Nexus", repeats: 5, sampleRate: 40_000 });
    const dec = new Ism433Decoder();
    dec.processEnvelope(env, 40_000, 1_000);
    const sensors = dec.getSensors();
    assert.equal(sensors.length, 1, JSON.stringify(c));
    const s = sensors[0];
    assert.equal(s.id, c.id);
    assert.equal(s.channel, c.channel);
    assert.equal(s.batteryOk, c.batteryOk);
    assert.equal(s.tempC, c.tempC);
    assert.equal(s.humidity, c.humidity);
    assert.ok(s.packets >= 2, "repeated frames update packet count");
    assert.equal(dec.getStats().otherBursts, 0);
  }
});

test("Ism433Decoder decodes Prologue-style weather frames and deduplicates by protocol+id+channel", () => {
  const c = { id: 0x4c, batteryOk: false, channel: 3, tempC: 27.3, humidity: 49 };
  const bits = encodePrologueFrame(c);
  const direct = decodePrologueBits(bits);
  assert.equal(direct.protocol, "Prologue");
  assert.equal(direct.tempC, 27.3);
  assert.equal(direct.batteryOk, false);
  const dec = new Ism433Decoder();
  dec.processEnvelope(renderPpmEnvelope(bits, { protocol: "Prologue", repeats: 6 }), 40_000, 5_000);
  dec.processEnvelope(renderPpmEnvelope(encodeNexusFrame({ id: 0x2a, channel: 1, tempC: 24.8, humidity: 62 }), { repeats: 6 }), 40_000, 6_000);
  const sensors = dec.getSensors();
  assert.equal(sensors.length, 2);
  const p = sensors.find((s) => s.protocol === "Prologue");
  assert.equal(p.id, 0x4c);
  assert.equal(p.channel, 3);
  assert.equal(p.humidity, 49);
  assert.ok(p.packets >= 2);
});

test("Unrecognized OOK bursts only produce aggregate metrics (no raw payload)", () => {
  const rate = 40_000;
  const env = [];
  for (let i = 0; i < rate * 0.05; i++) env.push(0.005);
  let seed = 7;
  for (let k = 0; k < 30; k++) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    const high = 12 + (seed % 10);
    const low = 20 + ((seed >> 8) % 60);
    for (let i = 0; i < high; i++) env.push(0.5);
    for (let i = 0; i < low; i++) env.push(0.005);
  }
  for (let i = 0; i < rate * 0.1; i++) env.push(0.005);
  const dec = new Ism433Decoder();
  const packets = dec.processEnvelope(Float32Array.from(env), rate, 1);
  assert.equal(packets.length, 0);
  assert.equal(dec.getSensors().length, 0);
  const stats = dec.getStats();
  assert.ok(stats.otherBursts >= 1);
  assert.ok(stats.otherPulseWidthUs > 0);
  assert.equal("bits" in stats, false);
  assert.equal("payload" in stats, false);
});

function synthTone(freq, seconds, { amp = 0.1, voice = 0, noise = 0, sr = 48_000 } = {}) {
  const n = Math.round(sr * seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const syllable = 0.55 + 0.45 * Math.sin(2 * Math.PI * 3.6 * t);
    out[i] =
      amp * Math.sin(2 * Math.PI * freq * t) +
      voice * (0.6 * Math.sin(2 * Math.PI * 480 * t) + 0.3 * Math.sin(2 * Math.PI * 720 * t)) * syllable +
      noise * (Math.random() * 2 - 1);
  }
  return out;
}

function runSubtone(sig, sr = 48_000, chunk = 2048) {
  const det = new SubtoneDetector();
  let res = det.result;
  for (let i = 0; i < sig.length; i += chunk) res = det.processAudio(sig.subarray(i, i + chunk), sr);
  return res;
}

test("CTCSS_TONES has the 50 EIA tones and SubtoneDetector detects 67.0, 88.5, 123.0 and 250.3 Hz", () => {
  assert.equal(CTCSS_TONES.length, 50);
  assert.equal(CTCSS_TONES[0], 67.0);
  assert.equal(CTCSS_TONES[49], 254.1);
  for (const f of [67.0, 88.5, 123.0, 250.3]) {
    const pure = runSubtone(synthTone(f, 2));
    assert.equal(pure.type, "CTCSS", "pure " + f);
    assert.equal(pure.toneHz, f);
    assert.equal(pure.label, "CTCSS " + f.toFixed(1) + " Hz");
    assert.equal(pure.stable, true);
    const mixed = runSubtone(synthTone(f, 2.5, { voice: 0.6, noise: 0.02 }));
    assert.equal(mixed.type, "CTCSS", "mixed " + f);
    assert.equal(mixed.toneHz, f);
  }
});

test("SubtoneDetector rejects white noise and voice without subtone", () => {
  for (let k = 0; k < 3; k++) {
    const noise = runSubtone(synthTone(0, 3, { amp: 0, noise: 0.3 }));
    assert.equal(noise.type, null);
  }
  const voice = runSubtone(synthTone(0, 3, { amp: 0, voice: 0.6, noise: 0.02 }));
  assert.equal(voice.type, null);
});

test("DCS codes list has 104 entries and encodeDcsCodeword builds 23-bit Golay words", () => {
  assert.equal(DCS_CODES.length, 104);
  assert.equal(new Set(DCS_CODES).size, 104);
  const w = encodeDcsCodeword("023", false);
  assert.equal(w.length, 23);
  // 023 octal = 000010011, LSB first = 110010000, marker 100
  assert.equal(w.slice(0, 12).join(""), "110010000100");
  const inv = encodeDcsCodeword("023", true);
  assert.deepEqual(inv, w.map((b) => b ^ 1));
});

test("SubtoneDetector detects DCS normal and inverted codes (023N, 023I, 114N)", () => {
  for (const [code, inverted, label] of [
    ["023", false, "DCS D023N"],
    ["023", true, "DCS D023I"],
    ["114", false, "DCS D114N"],
    ["114", true, "DCS D114I"],
  ]) {
    const res = runSubtone(generateDcsBaseband(code, inverted, 48_000, 3, 0.1));
    assert.equal(res.type, "DCS", label);
    assert.equal(res.code, code);
    assert.equal(res.inverted, inverted);
    assert.equal(res.label, label);
  }
});

test("Demo device + DspEngine decode ISM weather sensors at 433.920 MHz and CTCSS on NFM demo channels", async () => {
  async function sim(freq, mode, seconds) {
    const dev = new DemoSDRDevice();
    await dev.setFrequency(freq);
    const eng = new DspEngine(48_000, 2048);
    eng.configure({ mode, centerFreqHz: freq });
    const sr = dev.sampleRate;
    const blocks = Math.ceil((seconds * sr) / 32768);
    const sensors = new Map();
    let sub = null;
    for (let b = 0; b < blocks; b++) {
      const { iq, clipRatio } = dev._generateBlock(32768);
      const res = eng.processBlock(iq, sr, clipRatio);
      for (const p of res.decoded.ismPackets) sensors.set(p.key, p);
      if (res.metrics.subtone) sub = res.metrics.subtone;
    }
    return { sensors, sub, eng };
  }
  const ism = await sim(433_920_000, "AM", 6);
  assert.ok(ism.sensors.size >= 2, "decoded " + ism.sensors.size);
  for (const s of ism.sensors.values()) {
    assert.ok(Number.isFinite(s.tempC));
    assert.ok(s.humidity >= 0 && s.humidity <= 100);
  }
  const uhf = await sim(438_950_000, "NFM", 3);
  assert.equal(uhf.sub && uhf.sub.label, "CTCSS 123.0 Hz");
  const vhf = await sim(146_520_000, "NFM", 3);
  // Same tone in broadcast FM: there it can only be music
  assert.equal((await sim(146_520_000, "WFM", 3)).sub, null);
  assert.equal(vhf.sub && vhf.sub.label, "CTCSS 88.5 Hz");

  uhf.eng.resetSquelch();
  assert.equal(uhf.eng.subtoneDetector.result.type, null);
});

test("EnvelopeDecimator produces ~40 kHz envelope", () => {
  const d = new EnvelopeDecimator();
  const iq = new Float32Array(10240 * 2);
  for (let i = 0; i < 10240; i++) {
    iq[i * 2] = 0.5;
    iq[i * 2 + 1] = 0;
  }
  const { envelope, rate } = d.process(iq, 1_024_000, 0);
  assert.ok(Math.abs(rate - 40_000) < 2_000);
  assert.ok(Math.abs(envelope.length - 10240 / 26) < 3);
});

test("Memory migration merges mem-ism-43392 into older stored memory lists", () => {
  const preset = DEFAULT_MEMORIES.find((m) => m.id === "mem-ism-43392");
  assert.ok(preset);
  assert.equal(preset.name, "ISM 433.92 MHz (Sensores)");
  assert.equal(preset.freqHz, 433_920_000);
  assert.equal(preset.mode, "AM");
  assert.equal(preset.group, "ISM");
  assert.equal(preset.scan, false);

  const data = new Map();
  const storage = {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
  };
  const old = DEFAULT_MEMORIES.filter((m) => m.id !== "mem-ism-43392").map((m) => ({ ...m }));
  data.set(MEMORIES_STORAGE_KEY, JSON.stringify(old));
  const store = new MemoryStore({ storage });
  const loaded = store.getAll();
  assert.equal(loaded.length, old.length + 1);
  assert.equal(loaded.filter((m) => m.id === "mem-ism-43392").length, 1);
  const reloaded = new MemoryStore({ storage });
  assert.equal(reloaded.getAll().filter((m) => m.id === "mem-ism-43392").length, 1);
});
