import test from "node:test";
import assert from "node:assert/strict";
import { DspEngine } from "../js/dsp.js";
import { DemoSDRDevice } from "../js/demo.js";
import { DecodeEvents, EventLog } from "../js/event-log.js";
import {
  Rs41Decoder, SondeTracker, blockCrc, correctFrame, ecefToGeodetic, encodeRs41Frame, generateRs41Signal,
  parseRs41Frame, reedSolomonCorrect, reedSolomonParity,
} from "../js/rs41.js";

const RATE = 48_000;
const SONDE = { serial: "T1234567", frame: 4321, batteryV: 2.8, lat: -15.5, lon: -47.25, altitudeM: 25_000, speedMs: 20, courseDeg: 250, climbMs: 5.5, satellites: 10 };

function noiseSource(seed) {
  const next = () => ((seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0) + 0.5) / 2 ** 32;
  return () => Math.sqrt(-2 * Math.log(next())) * Math.cos(2 * Math.PI * next());
}

function decode(samples, rate = RATE) {
  const decoder = new Rs41Decoder();
  const out = [];
  for (let i = 0; i < samples.length; i += 777) out.push(...decoder.process(samples.subarray(i, i + 777), rate));
  return out;
}

function assertSonde(got, sent = SONDE) {
  assert.equal(got.serial, sent.serial);
  assert.equal(got.frame, sent.frame);
  assert.equal(got.batteryV, sent.batteryV);
  assert.equal(got.satellites, sent.satellites);
  assert.ok(Math.abs(got.lat - sent.lat) < 1e-6 && Math.abs(got.lon - sent.lon) < 1e-6);
  assert.ok(Math.abs(got.altitudeM - sent.altitudeM) < 0.1);
  for (const key of ["speedMs", "courseDeg", "climbMs"]) assert.ok(Math.abs(got[key] - sent[key]) < 0.05, `${key} ${got[key]}`);
}

test("RS41 check values and coordinates match known ones", () => {
  assert.equal(blockCrc(Buffer.from("123456789")), 0x29b1); // CRC-16/CCITT-FALSE
  const pole = ecefToGeodetic(0, 0, 6_356_752.3142 + 100);
  assert.ok(Math.abs(pole.lat - 90) < 1e-9 && Math.abs(pole.altitudeM - 100) < 0.001);
  const equator = ecefToGeodetic(0, -6_378_137 - 30_000, 0);
  assert.ok(Math.abs(equator.lon + 90) < 1e-9 && Math.abs(equator.altitudeM - 30_000) < 0.001);
});

test("Reed-Solomon corrects 12 wrong bytes, or 16 when 8 of them are pointed out", () => {
  const data = Uint8Array.from({ length: 132 }, (_, i) => (i * 37) & 0xff);
  const sent = Uint8Array.of(...reedSolomonParity(data), ...data);
  const damage = (count) => {
    const word = sent.slice();
    const places = Array.from({ length: count }, (_, k) => (k * 31 + 5) % word.length);
    places.forEach((at, k) => (word[at] ^= k + 1));
    return { word, places };
  };
  const twelve = damage(12).word;
  assert.equal(reedSolomonCorrect(twelve), 12);
  assert.deepEqual(twelve, sent);
  assert.equal(reedSolomonCorrect(damage(13).word), -1);
  const { word, places } = damage(16);
  assert.equal(reedSolomonCorrect(word, places.slice(0, 8)), 16);
  assert.deepEqual(word, sent);
});

test("RS41 frames: fields, damaged blocks and sondes without position", () => {
  const frame = encodeRs41Frame(SONDE);
  assertSonde(parseRs41Frame(frame));
  assert.equal(correctFrame(frame.slice()), 0);

  const damaged = frame.slice();
  damaged[0x112 + 5] ^= 1; // inside the position block
  const partial = parseRs41Frame(damaged);
  assert.equal(partial.serial, SONDE.serial);
  assert.equal(partial.lat, undefined);
  damaged[0x3d] ^= 1; // the serial number
  assert.equal(parseRs41Frame(damaged), null);

  assert.equal(parseRs41Frame(encodeRs41Frame({ serial: "T1234567" })).lat, undefined);
});

test("RS41 is read in either polarity, off frequency, with noise, and in long frames", () => {
  const noise = noiseSource(11);
  for (const polarity of [1, -1]) {
    for (const long of [false, true]) {
      const signal = generateRs41Signal(encodeRs41Frame({ ...SONDE, long }), RATE);
      const samples = Float32Array.from({ length: 3 * RATE }, (_, i) => polarity * (signal[i % (1.2 * RATE)] ?? 0) + 0.5 + 1.1 * noise());
      const got = decode(samples);
      assert.equal(got.length, 2, `${got.length} frames, polarity ${polarity}, long ${long}`);
      got.forEach((g) => assertSonde(g));
      assert.ok(got.some((g) => g.corrected > 0)); // the noise did cause errors
    }
  }
});

test("RS41 gives nothing from noise or from an empty carrier", () => {
  const noise = noiseSource(3);
  assert.equal(decode(Float32Array.from({ length: RATE * 20 }, noise)).length, 0);
  assert.equal(decode(new Float32Array(RATE * 5).fill(0.4)).length, 0);
});

test("SondeTracker follows the climb, the burst and the fall, and forgets old sondes", () => {
  const tracker = new SondeTracker({ ttlMs: 60_000 });
  const at = (altitudeM, climbMs, lat, time) => tracker.update({ serial: "T1234567", lat, lon: -47, altitudeM, climbMs, timestamp: time });
  assert.equal(at(29_000, 5, -15, 1000).descending, false);
  assert.equal(at(30_000, 5, -15.1, 2000).descending, false);
  const falling = at(29_000, -20, -15.2, 3000);
  assert.equal(falling.descending, true);
  assert.equal(falling.maxAltitudeM, 30_000);
  assert.equal(falling.trail.length, 3);
  tracker.update({ serial: "T1234567", timestamp: 4000 }); // a frame without position keeps the last one
  assert.equal(tracker.getSondes(5000)[0].lat, -15.2);
  assert.equal(tracker.getSondes(70_000).length, 0);
});

test("Engine decodes the Demo radiosonde in NFM, only inside its band in auto", async () => {
  const receive = async (config, sampleRate = 1_024_000) => {
    const demo = new DemoSDRDevice();
    demo.sampleRate = sampleRate;
    await demo.setFrequency(403_200_000);
    const engine = new DspEngine(48_000, 2048);
    engine.configure({ centerFreqHz: 403_200_000, offsetHz: -200_000, mode: "NFM", bandwidthHz: 12_500, squelchAuto: true, subtoneEnabled: false, ...config });
    const got = [];
    for (let n = 0; n < 3 * sampleRate; n += 32768) got.push(...engine.processBlock(demo._generateBlock(32768).iq, sampleRate).decoded.sondeFrames);
    return got;
  };
  const got = await receive({});
  assert.ok(got.length >= 2, `${got.length} frames`);
  assert.equal(got[0].serial, "X0000001");
  assert.equal(got[0].freqHz, 403_000_000);
  assert.equal(got[1].frame, got[0].frame + 1);
  assert.equal((await receive({ decoderMode: "off" })).length, 0);
  assert.equal((await receive({ decoderMode: "aprs" })).length, 0);
});

test("The log names each radiosonde once per visit", () => {
  const log = new EventLog();
  const events = new DecodeEvents(log);
  const ctx = { freqHz: 403_000_000, mode: "NFM", source: "HackRF One", keep: false };
  events.decoded({ sondeFrames: [{ serial: "T1234567", altitudeM: 1200.4 }, { serial: "T1234567", altitudeM: 1205 }] }, ctx);
  assert.equal(log.items.length, 1);
  assert.equal(log.items[0].type, "sonde");
  assert.equal(log.items[0].text, "T1234567");
});
