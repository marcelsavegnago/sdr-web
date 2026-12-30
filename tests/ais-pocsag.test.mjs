import test from "node:test";
import assert from "node:assert/strict";
import { DspEngine } from "../js/dsp.js";
import { DemoSDRDevice } from "../js/demo.js";
import { DecodeEvents, EventLog } from "../js/event-log.js";
import {
  AisChannelReceiver, VesselTracker, encodeAisPosition, encodeAisStatic, generateAisSignal, parseAisMessage, toNmea,
} from "../js/ais.js";
import { POCSAG_BAUDS, PocsagDecoder, decodeCodeword, encodeCodeword, encodePocsag, generatePocsagSignal } from "../js/pocsag.js";

const RATE = 48_000;

/** Repeatable Gaussian noise. */
function noiseSource(seed) {
  const next = () => ((seed = (seed * 1_664_525 + 1_013_904_223) >>> 0) + 0.5) / 2 ** 32;
  return () => Math.sqrt(-2 * Math.log(next())) * Math.cos(2 * Math.PI * next());
}

/** Feeds the samples in blocks, as they come from the radio. */
function inBlocks(length, size, feed) {
  const out = [];
  for (let i = 0; i < length; i += size) out.push(...feed(i, Math.min(length, i + size)));
  return out;
}

function payloadBytes(sentence) {
  const [, , , , , payload, end] = sentence.split(",");
  const bits = [...payload].flatMap((ch) => {
    const v = ch.charCodeAt(0) - 48;
    const six = v > 40 ? v - 8 : v;
    return [5, 4, 3, 2, 1, 0].map((b) => (six >> b) & 1);
  });
  const bytes = new Uint8Array((bits.length - Number(end[0])) >> 3);
  bytes.forEach((_, i) => (bytes[i] = bits.slice(i * 8, i * 8 + 8).reduce((v, b) => v * 2 + b, 0)));
  return bytes;
}

test("AIS messages in the wild are read, and written back as the same NMEA sentence", () => {
  const cases = [
    ["!AIVDM,1,1,,B,15M67FC000G?ufbE`FepT@3n00Sa,0*5C", { type: 1, mmsi: "366053209", status: 3, speedKt: 0, courseDeg: 219.3, lat: 37.8021, lon: -122.3416, headingDeg: 1 }],
    ["!AIVDM,1,1,,A,403OviQuMGCqWrRO9>E6fE700@GO,0*4D", { type: 4, mmsi: "003669702", kind: "base", lat: 36.8838, lon: -76.3524 }],
    ["!AIVDM,1,1,,B,B52K>;h00Fc>jpUlNV@ikwpUoP06,0*4F", { type: 18, mmsi: "338087471", speedKt: 0.1, courseDeg: 79.6, headingDeg: undefined, lat: 40.6845, lon: -74.0721 }],
    ["!AIVDM,1,1,,B,H42O55i18tMET00000000000000,2*6E", { type: 24, mmsi: "271041815", name: "PROGUY" }],
  ];
  for (const [sentence, expected] of cases) {
    const bytes = payloadBytes(sentence);
    const msg = parseAisMessage(bytes);
    for (const [key, value] of Object.entries(expected)) {
      if (key === "lat" || key === "lon") assert.ok(Math.abs(msg[key] - value) < 1e-4, `${key} ${msg[key]}`);
      else assert.equal(msg[key], value, key);
    }
    assert.deepEqual(toNmea(bytes, sentence.split(",")[4]), [sentence]);
  }
});

test("AIS receiver reads weak bursts with frequency error, and refuses damaged ones", () => {
  const ship = { mmsi: "710000001", speedKt: 12.3, lat: -23.98, lon: -46.29, courseDeg: 123.4 };
  const messages = [encodeAisPosition(ship), encodeAisStatic({ mmsi: ship.mmsi, name: "NAVIO DEMO", shipType: 70, destination: "SANTOS" })];
  const noise = noiseSource(5);

  function receive(bytes, { offsetHz, noiseLevel, damage = false }) {
    const signal = generateAisSignal(bytes, RATE);
    const n = signal.length + 3000;
    const i = new Float32Array(n);
    const q = new Float32Array(n);
    let phase = 1;
    for (let k = 0; k < n; k++) {
      const at = k - 1500;
      const on = at >= 0 && at < signal.length;
      if (on) phase += (2 * Math.PI * (2400 * (damage && at > 600 && at < 640 ? -1 : 1) * signal[at] + offsetHz)) / RATE;
      i[k] = (on ? Math.cos(phase) : 0) + noiseLevel * noise();
      q[k] = (on ? Math.sin(phase) : 0) + noiseLevel * noise();
    }
    const rx = new AisChannelReceiver();
    return inBlocks(n, 400, (a, b) => rx.process(i.subarray(a, b), q.subarray(a, b)));
  }

  for (const offsetHz of [0, 900, -1500]) {
    let got = 0;
    for (let k = 0; k < 10; k++) {
      const bytes = messages[k % 2];
      const out = receive(bytes, { offsetHz, noiseLevel: 0.3 });
      assert.ok(out.length <= 1);
      if (out.length && Buffer.from(out[0]).equals(Buffer.from(bytes))) got++;
    }
    assert.ok(got >= 9, `${got} of 10 with ${offsetHz} Hz of error`);
  }
  assert.equal(receive(messages[0], { offsetHz: 0, noiseLevel: 0, damage: true }).length, 0);

  const [bytes] = receive(messages[1], { offsetHz: 0, noiseLevel: 0 });
  const { name, shipType, destination } = parseAisMessage(bytes);
  assert.deepEqual({ name, shipType, destination }, { name: "NAVIO DEMO", shipType: 70, destination: "SANTOS" });
});

test("VesselTracker joins position and name, and forgets ships not heard for long", () => {
  const tracker = new VesselTracker({ ttlMs: 60_000 });
  const mmsi = "710000001";
  tracker.update(parseAisMessage(encodeAisPosition({ mmsi, speedKt: 5, lat: -24, lon: -46, courseDeg: 10 })), 1000);
  tracker.update(parseAisMessage(encodeAisStatic({ mmsi, name: "NAVIO" })), 2000);
  const [ship] = tracker.getVessels(3000);
  assert.equal(ship.name, "NAVIO");
  assert.equal(ship.speedKt, 5);
  assert.ok(Math.abs(ship.lat + 24) < 1e-5);
  assert.equal(tracker.getVessels(70_000).length, 0);
});

test("POCSAG codewords: known values, and up to two wrong bits corrected", () => {
  assert.equal(encodeCodeword(0x7a89c197 >>> 11), 0x7a89c197); // idle
  assert.equal(encodeCodeword(0x7cd215d8 >>> 11), 0x7cd215d8); // sync
  const word = encodeCodeword(0x155aa3);
  for (let a = 0; a < 32; a++) {
    for (let b = 0; b < 32; b++) {
      const damaged = (word ^ ((1 << a) | (1 << b))) >>> 0;
      assert.deepEqual(decodeCodeword(damaged), { data: 0x155aa3, errors: a === b ? 1 : 2 });
    }
  }
  assert.equal(decodeCodeword((word ^ 0b111) >>> 0), null);
  assert.equal(decodeCodeword(0), null); // a carrier without data
});

test("POCSAG is read at every speed, in either polarity, with noise and frequency error", () => {
  const long = "Teste de mensagem longa, que ocupa mais de um lote de palavras: 0123456789 ABCDEFGHIJ abcdefghij.";
  const sent = [
    { address: 1234567, type: "alpha", text: long },
    { address: 200, type: "numeric", text: "16 3333-0000" },
    { address: 2097151, type: "tone", func: 1, text: "" },
  ];
  const noise = noiseSource(9);
  for (const baud of POCSAG_BAUDS) {
    for (const polarity of [1, -1]) {
      const signal = generatePocsagSignal(encodePocsag(sent), baud, RATE);
      const samples = Float32Array.from({ length: signal.length + RATE }, (_, i) => (signal[i - 5000] ?? 0) * polarity * 0.9 + 0.3 + 0.7 * noise());
      const decoder = new PocsagDecoder();
      const got = inBlocks(samples.length, 777, (a, b) => decoder.process(samples.subarray(a, b), RATE));
      assert.deepEqual(got.map(({ address, type, text }) => ({ address, type, text })), sent.map(({ address, type, text }) => ({ address, type, text })), `${baud} baud`);
      assert.ok(got.every((m) => m.baud === baud));
    }
  }
});

test("POCSAG gives nothing from noise or from an empty carrier", () => {
  const noise = noiseSource(3);
  const decoder = new PocsagDecoder();
  assert.equal(inBlocks(RATE * 20, 4096, (a, b) => decoder.process(Float32Array.from({ length: b - a }, noise), RATE)).length, 0);
  assert.equal(inBlocks(RATE * 5, 4096, (a, b) => decoder.process(new Float32Array(b - a).fill(0.4), RATE)).length, 0);
});

/** Runs the Demo signals through the whole receiver. */
async function receiveDemo({ centerFreqHz, offsetHz, sampleRate, seconds, ...config }) {
  const demo = new DemoSDRDevice();
  demo.sampleRate = sampleRate;
  await demo.setFrequency(centerFreqHz);
  const engine = new DspEngine(48_000, 2048);
  engine.configure({ centerFreqHz, offsetHz, mode: "NFM", bandwidthHz: 12_500, squelchAuto: true, ...config });
  const got = { ais: [], pocsag: [] };
  for (let n = 0; n < seconds * sampleRate; n += 32768) {
    const { decoded } = engine.processBlock(demo._generateBlock(32768).iq, sampleRate);
    got.ais.push(...decoded.aisMessages);
    got.pocsag.push(...decoded.pocsagMessages);
  }
  return got;
}

test("Engine decodes both AIS channels at once, with the radio tuned away from them", async () => {
  const setup = { centerFreqHz: 162_175_000, offsetHz: -200_000, sampleRate: 2_000_000, seconds: 2 };
  const { ais } = await receiveDemo(setup);
  assert.deepEqual([...new Set(ais.map((m) => m.channel))].sort(), ["A", "B"]);
  assert.ok(ais.length >= 5, `${ais.length} messages`);
  assert.equal((await receiveDemo({ ...setup, decoderMode: "off" })).ais.length, 0);
  assert.equal((await receiveDemo({ ...setup, centerFreqHz: 150_000_000, decoderMode: "ais" })).ais.length, 0);
});

test("Engine decodes POCSAG in NFM, also with the subtone detector off", async () => {
  const setup = { centerFreqHz: 439_987_500, offsetHz: 0, sampleRate: 1_024_000, seconds: 3.5, subtoneEnabled: false };
  const { pocsag } = await receiveDemo(setup);
  assert.deepEqual(pocsag.map((m) => m.text), ["SDR Web Demo: mensagem simulada de pager", "16 3333-0000"]);
  assert.equal((await receiveDemo({ ...setup, decoderMode: "aprs" })).pocsag.length, 0);
});

test("The log names ships once and leaves out the text of pager messages", () => {
  const log = new EventLog();
  const events = new DecodeEvents(log);
  const ctx = { freqHz: 161_975_000, mode: "NFM", source: "HackRF One", keep: false };
  events.decoded({ aisMessages: [{ mmsi: "710000001" }, { mmsi: "710000001", name: "NAVIO" }, { mmsi: "710000001" }] }, ctx);
  events.decoded({ pocsagMessages: [{ address: 200, type: "alpha", baud: 1200, text: "segredo" }] }, ctx);
  const items = log.search ? log.search({}) : log.items;
  assert.equal(items.length, 2);
  assert.ok(items.some((e) => e.type === "ship" && e.text === "NAVIO" && e.detail === "MMSI 710000001"));
  assert.ok(!JSON.stringify(items).includes("segredo"));
});
