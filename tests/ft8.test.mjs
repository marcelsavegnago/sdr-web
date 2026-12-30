import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DspEngine, ChannelTuner } from "../js/dsp.js";
import { DemoSDRDevice } from "../js/demo.js";
import { DecodeEvents, EventLog } from "../js/event-log.js";
import {
  CallBook, PARITY_CHECKS, crcMatches, encodeCodeword, gridToPosition, hashCall, packMessage, unpackMessage,
} from "../js/ft8-message.js";
import { Ft8Decoder, Ft8Tracker, codewordToTones, generateFt8Phase, isFt8Dial } from "../js/ft8.js";

const DIAL_HZ = 14_074_000;
const PERIOD_START = 1_800_000_000; // in seconds, a multiple of 15

function noiseSource(seed) {
  const next = () => ((seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0) + 0.5) / 2 ** 32;
  return () => Math.sqrt(-2 * Math.log(next())) * Math.cos(2 * Math.PI * next());
}

/** I/Q of a list of { text, audioHz, startSec, snrDb } over noise of power 2. */
function receive(signals, { seconds, rate, offsetHz = 0, seed = 1 }) {
  const noise = noiseSource(seed);
  const iq = Float32Array.from({ length: 2 * Math.round(seconds * rate) }, noise);
  for (const { text, audioHz, startSec, snrDb } of signals) {
    const amplitude = Math.sqrt(((2 * 2500) / rate) * 10 ** (snrDb / 10));
    const phase = generateFt8Phase(text, audioHz + offsetHz, rate);
    const start = Math.round(startSec * rate);
    for (let k = 0; k < phase.length && start + k < iq.length / 2; k++) {
      iq[2 * (start + k)] += amplitude * Math.cos(phase[k]);
      iq[2 * (start + k) + 1] += amplitude * Math.sin(phase[k]);
    }
  }
  return iq;
}

/** clockSec: how much the clock of the computer is ahead. */
function decode(iq, rate, { offsetHz = 0, clockSec = 0 } = {}) {
  const decoder = new Ft8Decoder(new ChannelTuner());
  const out = [];
  const block = Math.round(rate / 20) * 2;
  for (let at = 0; at < iq.length; at += block) {
    const now = (PERIOD_START + clockSec + (at + block) / 2 / rate) * 1000;
    out.push(...decoder.process(iq.subarray(at, at + block), rate, offsetHz, { now, dialHz: DIAL_HZ, budgetMs: Infinity }));
  }
  return out;
}

test("Codewords pass the parity checks and the CRC, and one wrong bit does not", () => {
  const code = encodeCodeword(packMessage("CQ PY2ABC GG66"));
  assert.ok(PARITY_CHECKS.every((bits) => bits.reduce((sum, b) => sum ^ code[b], 0) === 0));
  assert.ok(crcMatches(code));
  code[5] ^= 1;
  assert.ok(!crcMatches(code));
});

test("The announcing tones are at the start, middle and end of the 79 symbols", () => {
  const tones = codewordToTones(encodeCodeword(packMessage("CQ K1ABC FN42")));
  assert.equal(tones.subarray(0, 7).join(""), "3140652");
  assert.equal(tones.subarray(36, 43).join(""), "3140652");
  assert.equal(tones.subarray(72).join(""), "3140652");
  assert.equal(tones.length, 79);
});

test("Messages survive packing: calls, grids, reports, portable and long callsigns, free text", () => {
  const same = (text, expected = {}) => {
    const got = unpackMessage(packMessage(text));
    assert.equal(got.text, text);
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(got[key], value, `${text}: ${key}`);
  };
  same("CQ PY2ABC GG66", { cq: true, from: "PY2ABC", grid: "GG66" });
  same("CQ DX EA1ABT IN73", { cq: true, from: "EA1ABT" });
  same("CQ 145 K1ABC FN42", { cq: true });
  same("PY2ABC K1JT R-12", { from: "K1JT", cq: false, calls: ["PY2ABC", "K1JT"] });
  same("PY2ABC K1JT +07");
  same("PY2ABC K1JT RR73", { grid: undefined });
  same("G3NDC/P SQ5FBI JO91", { from: "SQ5FBI" });
  same("CQ PJ4/K1ABC", { from: "PJ4/K1ABC" });
  same("TNX BOB 73 GL", { from: null, free: true });
});

test("A long callsign sent as a number gets its name once it was heard", () => {
  const book = new CallBook();
  const bits = packMessage("K1ABC PJ4/K1ABC RR73");
  assert.equal(unpackMessage(bits, book).text, "<...> PJ4/K1ABC RR73");
  book.add("K1ABC");
  assert.equal(unpackMessage(bits, book).text, "<K1ABC> PJ4/K1ABC RR73");
  assert.equal(book.find(hashCall("K1ABC"), 22), "<K1ABC>");
});

test("Grid squares become positions, and only the usual frequencies are FT8 dials", () => {
  assert.deepEqual(gridToPosition("GG66"), { lat: -23.5, lon: -47 });
  assert.deepEqual(gridToPosition("JO22"), { lat: 52.5, lon: 5 });
  assert.equal(gridToPosition("ZZ99"), null);
  assert.ok(isFt8Dial(14_074_000) && isFt8Dial(50_313_000) && isFt8Dial(7_074_050));
  assert.ok(!isFt8Dial(14_230_000));
});

test("Weak stations are read out of noise, with their frequency, strength and delay", () => {
  const sent = [
    { text: "CQ PY2ABC GG66", audioHz: 512, startSec: 0.5, snrDb: -10 },
    { text: "PY2ABC K1JT FN20", audioHz: 1200, startSec: 0.9, snrDb: -17 },
    { text: "CQ EA1ABT IN73", audioHz: 1209, startSec: 0.3, snrDb: 3 }, // over the one before
    { text: "K1JT PY2ABC -12", audioHz: 2650, startSec: 1.3, snrDb: -5 },
  ];
  const got = decode(receive(sent, { seconds: 16, rate: 12_000 }), 12_000);
  assert.deepEqual(got.map((m) => m.text).sort(), sent.map((s) => s.text).sort());
  for (const { text, audioHz, startSec, snrDb } of sent) {
    const m = got.find((x) => x.text === text);
    assert.ok(Math.abs(m.audioHz - audioHz) <= 1, `${text}: ${m.audioHz} Hz`);
    assert.ok(Math.abs(m.snrDb - snrDb) <= 3, `${text}: ${m.snrDb} dB`);
    assert.ok(Math.abs(m.delaySec - (startSec - 0.5)) < 0.1, `${text}: ${m.delaySec} s`);
    assert.equal(m.timestamp, PERIOD_START * 1000);
    assert.equal(m.dialHz, DIAL_HZ);
  }
});

test("A clock several seconds wrong only delays the messages, and its error is measured", () => {
  const sent = Array.from({ length: 9 }, (_, k) => ({ text: `CQ PY${k + 1}ABC GG66`, audioHz: 300 + 290 * k, startSec: 0.5, snrDb: 0 }));
  const got = decode(receive(sent, { seconds: 32, rate: 12_000 }), 12_000, { clockSec: 6 });
  assert.equal(got.length, 9); // once each
  const tracker = new Ft8Tracker();
  for (const m of got) tracker.update(m);
  assert.ok(Math.abs(tracker.getClockError() - 6) < 0.2, String(tracker.getClockError()));
});

test("Nothing is read from noise or from a steady carrier", () => {
  const iq = receive([], { seconds: 46, rate: 12_000, seed: 7 });
  for (let k = 0; k < iq.length / 2; k++) iq[2 * k] += Math.cos((2 * Math.PI * 1000 * k) / 12_000);
  assert.deepEqual(decode(iq, 12_000), []);
});

test("A real recording gives nearly all the messages that WSJT-X reads in it", () => {
  const wav = readFileSync(new URL("./ft8/20m.wav", import.meta.url));
  const samples = new Int16Array(wav.buffer.slice(wav.byteOffset + 44, wav.byteOffset + 44 + 15 * 12_000 * 2));
  const iq = new Float32Array(2 * 31 * 12_000);
  // The audio of a receiver, so the imaginary part is zero. It goes on after the period, as a band does.
  for (let k = 0; k < iq.length / 2; k++) iq[2 * k] = samples[k % samples.length] / 32768;
  const plain = (text) => text.replace(/<[^>]*>/g, "<>");
  const expected = readFileSync(new URL("./ft8/20m.txt", import.meta.url), "utf8")
    .split("\n")
    .filter((line) => line.includes("~"))
    .map((line) => plain(line.split("~")[1].trim().split(/\s{2,}/)[0]));
  const got = new Set(decode(iq, 12_000).map((m) => plain(m.text)));
  const read = expected.filter((text) => got.has(text));
  assert.ok(read.length >= Math.ceil(expected.length * 0.8), `${read.length} of ${expected.length}`);
});

test("The engine reads FT8 beside the tuned center, only in USB and on its frequencies", () => {
  const rate = 256_000;
  const engine = new DspEngine();
  const config = { mode: "USB", bandwidthHz: 3_000, centerFreqHz: DIAL_HZ + 50_000, offsetHz: -50_000, decoderMode: "auto" };
  engine.configure(config);
  assert.ok(engine.isFt8Active(rate));
  engine.configure({ mode: "LSB" });
  assert.ok(!engine.isFt8Active(rate));
  engine.configure({ mode: "USB", offsetHz: -20_000 });
  assert.ok(!engine.isFt8Active(rate));
  engine.configure({ decoderMode: "ft8" });
  assert.ok(engine.isFt8Active(rate));
  engine.configure(config);
  const { decoded } = engine.processBlock(new Float32Array(2 * 8192), rate);
  assert.equal(decoded.ft8Status.active, true);
  assert.deepEqual(decoded.ft8Messages, []);
});

test("The Demo stations are decoded, at the rate of the interface", () => {
  const device = new DemoSDRDevice();
  device.sampleRate = 256_000;
  device.frequency = DIAL_HZ + 40_000;
  device._clockSec = PERIOD_START;
  const decoder = new Ft8Decoder(new ChannelTuner());
  const got = [];
  for (let n = 0; n < 16 * 256_000; n += 32_768) {
    const now = (PERIOD_START + (n + 32_768) / 256_000) * 1000;
    got.push(...decoder.process(device._generateBlock(32_768).iq, 256_000, -40_000, { now, dialHz: DIAL_HZ, budgetMs: Infinity }));
  }
  assert.equal(got.length, 4);
  assert.ok(got.every((m) => /Q[1-7][A-Z]+/.test(m.text)));
});

test("Stations keep their grid and last message, leave after a while, and enter the event log once", () => {
  const tracker = new Ft8Tracker({ ttlMs: 60_000 });
  const message = { from: "PY2ABC", text: "CQ PY2ABC GG66", grid: "GG66", snrDb: -8, dialHz: DIAL_HZ, audioHz: 900, delaySec: 0.1, timestamp: 1_000 };
  const later = { ...message, text: "K1JT PY2ABC -12", grid: undefined, snrDb: -11, timestamp: 31_000 };
  tracker.update(message);
  tracker.update(later);
  tracker.update({ ...message, from: null, text: "TNX BOB 73 GL" });
  const [station, ...others] = tracker.getStations(40_000);
  assert.deepEqual(others, []);
  assert.equal(station.text, "K1JT PY2ABC -12");
  assert.equal(station.grid, "GG66");
  assert.equal(station.lat, -23.5);
  assert.equal(station.count, 2);
  assert.deepEqual(tracker.getStations(100_000), []);

  const log = new EventLog({ now: () => 5_000 });
  const events = new DecodeEvents(log);
  events.decoded({ ft8Messages: [message, later] }, { freqHz: DIAL_HZ, mode: "USB", source: "HackRF", keep: true });
  assert.equal(log.items.length, 1);
  assert.equal(log.items[0].type, "ft8");
  assert.equal(log.items[0].text, "PY2ABC");
});
