import test from "node:test";
import assert from "node:assert/strict";
import { DspEngine, FirDecimator, chooseDecimation } from "../js/dsp.js";

/** Output level, in dB, of a unit tone delivered in uneven blocks. */
function toneDb(dec, inputRate, freqHz) {
  dec.reset();
  let n = 0;
  let sum = 0;
  let count = 0;
  for (const size of [5000, 7, 12_001, 1, 16_384]) {
    const { i, q, offset } = dec.begin(size);
    for (let k = 0; k < size; k++, n++) {
      const phase = (2 * Math.PI * freqHz * n) / inputRate;
      i[offset + k] = Math.cos(phase);
      q[offset + k] = Math.sin(phase);
    }
    const out = dec.finish(size);
    if (n < 15_000) continue; // filters still filling up
    for (let k = 0; k < out; k++) sum += dec.outI[k] ** 2 + dec.outQ[k] ** 2;
    count += out;
  }
  return 10 * Math.log10(sum / count + 1e-20);
}

test("Splitting the decimation keeps the channel flat and the neighbors out", () => {
  for (const [inputRate, target, pass, stop] of [
    [2_000_000, 243_000, 90_000, 135_000],
    [8_000_000, 243_000, 90_000, 135_000],
    [8_000_000, 48_000, 6_250, 41_000],
  ]) {
    const factor = chooseDecimation(inputRate, target);
    const dec = new FirDecimator();
    dec.configure(factor, inputRate, pass, stop);
    assert.ok(dec._first, `${inputRate}: two stages`);
    for (const f of [0, pass / 2, -pass]) assert.ok(Math.abs(toneDb(dec, inputRate, f)) < 0.05, `${inputRate}: ${f} Hz passes`);
    // What would fold onto the channel, in either stage, included
    const middle = inputRate / dec._first.factor;
    const output = inputRate / factor;
    for (const f of [stop, -stop, output, middle, middle - pass, -middle + pass, 3 * output + pass]) {
      if (Math.abs(f) > inputRate / 2) continue;
      const db = toneDb(dec, inputRate, f);
      assert.ok(db < -65, `${inputRate}: ${f} Hz at ${db.toFixed(1)} dB`);
    }
  }
});

test("Decimation factors can always be split when large", () => {
  assert.equal(chooseDecimation(8_000_000, 48_000), 168); // 167 is prime
  assert.equal(chooseDecimation(2_000_000, 48_000), 42);
  assert.equal(chooseDecimation(1_024_000, 243_000), 4);
  assert.equal(chooseDecimation(100_000, 243_000), 1);
});

test("The tuner stays exact over many blocks", () => {
  // A carrier 30 Hz from the tuned offset must keep reading 30 Hz
  const engine = new DspEngine(48_000, 2048);
  const rate = 2_000_000;
  const offsetHz = 312_345;
  engine.configure({ mode: "WFM", offsetHz, squelchDb: -120 });
  let n = 0;
  let last = 0;
  for (let b = 0; b < 40; b++) {
    const iq = new Float32Array(65_536);
    for (let k = 0; k < iq.length; k += 2, n++) {
      const phase = 2 * Math.PI * (((offsetHz + 30) * n) / rate % 1);
      iq[k] = 0.5 * Math.cos(phase);
      iq[k + 1] = 0.5 * Math.sin(phase);
    }
    last = engine.processBlock(iq, rate).metrics.carrierOffsetHz;
  }
  assert.ok(Math.abs(last - 30) < 1, `${last} Hz`);
});
