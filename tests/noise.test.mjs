import test from "node:test";
import assert from "node:assert/strict";
import { DspEngine } from "../js/dsp.js";
import { ImpulseBlanker } from "../js/noise.js";

const RATE = 960_000;
const BLOCK = 32_768;

function random(seed = 1) {
  return () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
}

/** AM channel with "syllables" of a 500 Hz voice, noise and optional whistle or pulses. */
function amSignal(seconds, { noise = 0, whistleHz = 0, pulsesPerSec = 0, voice = 0.6 } = {}) {
  const rnd = random();
  const iq = new Float32Array(Math.round(seconds * RATE) * 2);
  const every = pulsesPerSec ? Math.round(RATE / pulsesPerSec) : 0;
  for (let i = 0; i < iq.length / 2; i++) {
    const t = i / RATE;
    const speaking = t % 1 < 0.5;
    const env = 0.05 * (1 + (speaking ? voice * Math.sin(2 * Math.PI * 500 * t) : 0));
    const w = 2 * Math.PI * 100_000 * t;
    iq[i * 2] = env * Math.cos(w) + noise * (rnd() + rnd() - 1);
    iq[i * 2 + 1] = env * Math.sin(w) + noise * (rnd() + rnd() - 1);
    if (whistleHz) {
      iq[i * 2] += 0.02 * Math.cos(w + 2 * Math.PI * whistleHz * t);
      iq[i * 2 + 1] += 0.02 * Math.sin(w + 2 * Math.PI * whistleHz * t);
    }
    if (every && i % every < 2) iq[i * 2] += 3;
  }
  return iq;
}

function listen(iq, config = {}) {
  const engine = new DspEngine(48_000, 1024);
  engine.configure({
    centerFreqHz: 10_000_000, mode: "AM", bandwidthHz: 8_000, offsetHz: 100_000,
    squelchDb: -130, agcMode: "off", decoderMode: "off", ...config,
  });
  const audio = [];
  let metrics;
  for (let p = 0; p < iq.length; p += BLOCK * 2) {
    const res = engine.processBlock(iq.subarray(p, p + BLOCK * 2), RATE);
    audio.push(...res.audio);
    metrics = res.metrics;
  }
  return { audio, notches: metrics.notchesHz };
}

function rms(audio, from, to) {
  let sum = 0;
  for (let i = from; i < to; i++) sum += audio[i] ** 2;
  return Math.sqrt(sum / (to - from));
}

/** Amplitude of one tone between two instants, in seconds. */
function tone(audio, hz, from, to) {
  let re = 0;
  let im = 0;
  const [a, b] = [Math.round(from * 48_000), Math.round(to * 48_000)];
  for (let i = a; i < b; i++) {
    re += audio[i] * Math.cos((2 * Math.PI * hz * i) / 48_000);
    im += audio[i] * Math.sin((2 * Math.PI * hz * i) / 48_000);
  }
  return (2 * Math.hypot(re, im)) / (b - a);
}

const db = (a, b) => 20 * Math.log10(a / b);
const pause = (audio) => rms(audio, 2.65 * 48_000, 2.95 * 48_000);

test("Noise reduction lowers the noise in pauses and keeps the voice", () => {
  const iq = amSignal(4, { noise: 0.05 });
  const off = listen(iq).audio;
  let previous = 0;
  for (const [level, minCut] of [["low", 7], ["medium", 12], ["high", 16]]) {
    const { audio } = listen(iq, { noiseReduction: level });
    const cut = db(pause(off), pause(audio));
    assert.ok(cut > minCut && cut > previous, `${level}: ${cut.toFixed(1)} dB`);
    previous = cut;
    const voice = db(tone(audio, 500, 3.1, 3.4), tone(off, 500, 3.1, 3.4));
    assert.ok(Math.abs(voice) < 1.5, `${level}: voice changed ${voice.toFixed(1)} dB`);
  }
});

test("With the AGC on, noise reduction does not bring the noise back in pauses", () => {
  const iq = amSignal(4, { noise: 0.05 });
  const cut = db(pause(listen(iq, { agcMode: "fast" }).audio), pause(listen(iq, { agcMode: "fast", noiseReduction: "medium" }).audio));
  assert.ok(cut > 11, `${cut.toFixed(1)} dB`);
});

test("The automatic notch finds a whistle, removes it and leaves the voice alone", () => {
  const iq = amSignal(4, { noise: 0.01, whistleHz: 1_730 });
  const off = listen(iq).audio;
  const { audio, notches } = listen(iq, { notchMode: "auto" });
  assert.ok(notches.some((hz) => Math.abs(hz - 1_730) <= 3), `found ${notches}`);
  assert.ok(db(tone(off, 1_730, 2.6, 2.9), tone(audio, 1_730, 2.6, 2.9)) > 25);
  assert.ok(Math.abs(db(tone(audio, 500, 3.1, 3.4), tone(off, 500, 3.1, 3.4))) < 1);
  assert.deepEqual(listen(amSignal(4, { noise: 0.01 }), { notchMode: "auto" }).notches, [], "voice is not a whistle");

  const manual = listen(iq, { notchMode: "manual", notchHz: 1_730 }).audio;
  assert.ok(db(tone(off, 1_730, 2.6, 2.9), tone(manual, 1_730, 2.6, 2.9)) > 25);
});

test("The automatic notch spares the tone of CW", () => {
  const iq = new Float32Array(RATE * 3 * 2);
  for (let i = 0; i < iq.length / 2; i++) {
    iq[i * 2] = 0.05 * Math.cos((2 * Math.PI * 100_000 * i) / RATE);
    iq[i * 2 + 1] = 0.05 * Math.sin((2 * Math.PI * 100_000 * i) / RATE);
  }
  assert.deepEqual(listen(iq, { mode: "CW", bandwidthHz: 500, notchMode: "auto" }).notches, []);
});

test("The blanker removes pulses, not longer bursts", () => {
  const iq = amSignal(3, { noise: 0.002, pulsesPerSec: 300 });
  const dirty = pause(listen(iq).audio);
  for (const blanker of ["low", "high"]) {
    const level = pause(listen(iq, { blanker }).audio);
    assert.ok(db(dirty, level) > 20, `${blanker}: ${db(dirty, level).toFixed(1)} dB`);
  }

  const burst = new Float32Array(BLOCK * 2).fill(0.01);
  burst.fill(0.5, 20_000, 24_000); // 2 ms at 1 MSPS
  const filter = new ImpulseBlanker();
  filter.setLevel("high");
  assert.equal(filter.process(burst, 1_000_000), burst);
});

test("Decoders receive the same audio with the listening filters on", () => {
  const decode = (config) => {
    const engine = new DspEngine(48_000, 1024);
    engine.configure({
      centerFreqHz: 131_550_000, mode: "AM", bandwidthHz: 8_000, offsetHz: 100_000, squelchDb: -130, ...config,
    });
    const seen = [];
    engine.acarsDecoder.processAudio = (audio) => (seen.push(...audio), []);
    const iq = amSignal(1, { noise: 0.05 });
    for (let p = 0; p < iq.length; p += BLOCK * 2) engine.processBlock(iq.subarray(p, p + BLOCK * 2), RATE);
    return seen;
  };
  const plain = decode({ acarsEnabled: true });
  assert.ok(plain.length > 40_000);
  const filtered = decode({ acarsEnabled: true, noiseReduction: "high", notchMode: "manual" });
  assert.ok(plain.length === filtered.length && plain.every((v, i) => v === filtered[i]));
});
