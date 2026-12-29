import test from "node:test";
import assert from "node:assert/strict";
import { DspEngine } from "../js/dsp.js";
import { WavRecorder } from "../js/wav.js";

const RATE = 1_000_000;
const BLOCK = 32_768;

/** FM station with 1 kHz on the left and 3 kHz on the right. */
function station(seconds, { pilot = 0.09, noise = 0, clockPpm = 0 } = {}) {
  let seed = 7;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const iq = new Float32Array(Math.round(seconds * RATE) * 2);
  const w = 2 * Math.PI * 19_000 * (1 + clockPpm * 1e-6);
  let phase = 0;
  for (let i = 0; i < iq.length / 2; i++) {
    const t = i / RATE;
    const left = 0.4 * Math.sin(2 * Math.PI * 1_000 * t);
    const right = 0.4 * Math.sin(2 * Math.PI * 3_000 * t);
    const side = pilot ? ((left - right) / 2) * Math.sin(2 * w * t + 0.6) : 0;
    phase += (2 * Math.PI * 75_000 * ((left + right) / 2 + side + pilot * Math.sin(w * t + 0.3))) / RATE;
    iq[i * 2] = 0.3 * Math.cos(phase) + noise * (rnd() + rnd() - 1);
    iq[i * 2 + 1] = 0.3 * Math.sin(phase) + noise * (rnd() + rnd() - 1);
  }
  return iq;
}

function listen(iq, config = {}) {
  const engine = new DspEngine(48_000, 1024);
  engine.configure({ centerFreqHz: 100e6, mode: "WFM", bandwidthHz: 200_000, squelchDb: -110, ...config });
  const left = [];
  const right = [];
  let metrics;
  for (let p = 0; p < iq.length; p += BLOCK * 2) {
    const res = engine.processBlock(iq.subarray(p, p + BLOCK * 2), RATE);
    if (res.audioRight) assert.equal(res.audioRight.length, res.audio.length);
    left.push(...res.audio);
    right.push(...(res.audioRight || res.audio));
    metrics = res.metrics;
  }
  return { left, right, stereo: metrics.stereo };
}

function toneDb(audio, hz) {
  let re = 0;
  let im = 0;
  const from = audio.length >> 1;
  for (let i = from; i < audio.length; i++) {
    re += audio[i] * Math.cos((2 * Math.PI * hz * i) / 48_000);
    im += audio[i] * Math.sin((2 * Math.PI * hz * i) / 48_000);
  }
  return 20 * Math.log10((2 * Math.hypot(re, im)) / (audio.length - from) + 1e-9);
}

test("FM stereo separates left and right, even with a clock error", () => {
  for (const clockPpm of [0, 50, -50]) {
    const { left, right, stereo } = listen(station(2, { clockPpm }));
    assert.equal(stereo, true);
    const l = toneDb(left, 1_000) - toneDb(right, 1_000);
    const r = toneDb(right, 3_000) - toneDb(left, 3_000);
    assert.ok(l > 30 && r > 30, `${clockPpm} ppm: ${l.toFixed(0)} and ${r.toFixed(0)} dB`);
    assert.ok(toneDb(left, 19_000) < -60, "the pilot is not heard");
  }
});

test("A station without pilot, a very noisy one and the user's choice play in mono", () => {
  assert.equal(listen(station(1, { pilot: 0 })).stereo, false);
  assert.equal(listen(station(1, { noise: 0.8 })).stereo, false);
  const { left, right, stereo } = listen(station(1), { stereo: false });
  assert.equal(stereo, false);
  assert.deepEqual(left, right);
  assert.ok(Math.abs(toneDb(left, 1_000) - 20 * Math.log10(0.2 * 0.75 * 0.904)) < 0.5, "same level as L+R");
});

test("Noise reduction works on both channels", () => {
  const { left, right, stereo } = listen(station(2), { noiseReduction: "low" });
  assert.equal(stereo, true);
  assert.ok(toneDb(left, 1_000) - toneDb(right, 1_000) > 15);
});

test("A recording with a stereo part is saved in stereo, otherwise in mono", async () => {
  const record = async (...rights) => {
    const rec = new WavRecorder(48_000);
    rec.start({ freqHz: 100e6, mode: "WFM" });
    for (const right of rights) rec.push(new Float32Array([0.5, 0.5]), true, null, right);
    const item = rec.stop();
    URL.revokeObjectURL(item.url);
    assert.equal(item.durationSec, (rights.length * 2) / 48_000);
    return new DataView(await item.blob.arrayBuffer());
  };
  const mono = await record(null, null);
  assert.deepEqual([mono.getUint16(22, true), mono.getUint32(40, true)], [1, 8]);

  const stereo = await record(null, new Float32Array([-0.5, -0.5]));
  assert.deepEqual([22, 32].map((o) => stereo.getUint16(o, true)), [2, 4]);
  assert.deepEqual([28, 40].map((o) => stereo.getUint32(o, true)), [192_000, 16]);
  const samples = Array.from({ length: 8 }, (_, i) => Math.sign(stereo.getInt16(44 + i * 2, true)));
  assert.deepEqual(samples, [1, 1, 1, 1, 1, -1, 1, -1]);
});
