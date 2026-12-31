import test from "node:test";
import assert from "node:assert/strict";
import { SWEEP_RATES, SweepAnalyzer, SweepController, buildSignalList, fftSizeFor, planSweep, suggestMode } from "../js/sweep.js";

const RATE = 2_400_000;
const BLOCK = 32_768;

// Deterministic noise
function noiseSource(seed = 1) {
  let s = seed;
  const uniform = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s + 1) / 4294967297;
  };
  return () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
}

/**
 * Sweeps an invented spectrum. signals: { hz, amp, on(t), fm: { devHz, toneHz }, widthHz (noise) }.
 */
function sweep(signals, { startHz, endHz, rate = RATE, dwellMs = 200, thresholdDb = 8, spike = 0, image = 0, clockHz = 0, clicks = 0, wavy = null }) {
  const analyzer = new SweepAnalyzer();
  const noise = noiseSource(7);
  const results = [];
  const steps = planSweep({ startHz, endHz, sampleRate: rate });
  let t0 = 0;
  steps.forEach((step, index) => {
    let result = null;
    const wide = signals.filter((s) => s.widthHz).map((s) => ({ ...s, re: 0, im: 0 }));
    for (let guard = 0; !result; guard++) {
      assert.ok(guard < 100, "the step never ended");
      const iq = new Float32Array(BLOCK * 2);
      const level = 0.002 * (wavy ? 10 ** (wavy(step.centerHz) / 20) : 1);
      for (let i = 0; i < iq.length; i++) iq[i] = level * noise();
      for (let c = 0; c < clicks; c++) for (let i = 0; i < 600; i++) iq[c * 9_001 + 500 + i] += 0.1 * noise();
      for (const s of signals) {
        const df = s.hz - step.centerHz;
        if (s.widthHz || Math.abs(df) > rate / 2) continue;
        for (let n = 0; n < BLOCK; n++) {
          const t = t0 + n / rate;
          if (s.on && !s.on(t)) continue;
          const mod = s.fm ? (s.fm.devHz / s.fm.toneHz) * Math.sin(2 * Math.PI * s.fm.toneHz * t) + 3 * Math.sin(2 * Math.PI * 170 * t) : 0;
          const ph = 2 * Math.PI * ((df * t) % 1) + mod;
          const re = s.amp * Math.cos(ph);
          const im = s.amp * Math.sin(ph);
          iq[2 * n] += re + image * re;
          iq[2 * n + 1] += im - image * im;
        }
      }
      for (const s of wide) {
        if (Math.abs(s.hz - step.centerHz) > rate / 2 + s.widthHz / 2) continue;
        for (let i = 0; i < iq.length; i++) iq[i] += s.amp * noise(); // fills the whole step
      }
      for (let n = 0; n < BLOCK; n++) iq[2 * n] += spike;
      t0 += BLOCK / rate;
      result = analyzer.push(iq, rate, 0, { ...step, seq: index, dwellMs, thresholdDb });
    }
    results.push(result);
  });
  return { list: buildSignalList(results, { clockHz }), results };
}

const near = (list, hz, tol = 2_000) => list.filter((s) => Math.abs(s.freqHz - hz) <= tol);

test("The plan covers the whole range once, within what the radio tunes", () => {
  const steps = planSweep({ startHz: 25e6, endHz: 1_800e6, sampleRate: SWEEP_RATES.hackrf });
  assert.equal(steps.length, 2 * 296);
  assert.equal(steps[0].lowHz, 25e6);
  assert.equal(steps.at(-1).highHz, 1_800e6);
  steps.forEach((s, i) => assert.equal(s.lowHz, i < 2 ? 25e6 : steps[i - 2].highHz));
  assert.ok(steps.every((s) => s.lowHz > s.centerHz - 3.2e6 && s.highHz < s.centerHz + 3.2e6));
  const rtl = planSweep({ startHz: 1e6, endHz: 2_000e6, sampleRate: SWEEP_RATES.rtlsdr, minHz: 24e6, maxHz: 1_766e6 });
  assert.equal(rtl[0].lowHz, 24e6);
  assert.equal(rtl.at(-1).highHz, 1_766e6);
  assert.deepEqual(planSweep({ startHz: 1e6, endHz: 5e6, sampleRate: RATE, minHz: 24e6 }), []);
  for (let i = 0; i < rtl.length; i += 2) assert.ok(rtl[i + 1].centerHz - rtl[i].centerHz >= 100_000);
  assert.equal(fftSizeFor(SWEEP_RATES.hackrf), 8192);
});

test("Nothing hides under the spike at the center of a step", () => {
  for (const step of planSweep({ startHz: 145e6, endHz: 146.8e6, sampleRate: RATE })) {
    const { list } = sweep([{ hz: step.centerHz, amp: 0.02 }], { startHz: 145e6, endHz: 146.8e6, spike: 0.05 });
    assert.equal(list.length, 1, JSON.stringify(list));
    assert.ok(Math.abs(list[0].freqHz - step.centerHz) < 300);
  }
});

test("Noise alone lists nothing", () => {
  assert.deepEqual(sweep([], { startHz: 140e6, endHz: 158e6, spike: 0.05 }).list, []);
  assert.deepEqual(sweep([], { startHz: 140e6, endHz: 146e6, dwellMs: 1000 }).list, []);
});

test("Clicks that fill the whole spectrum are not brief signals, and do not hide one", () => {
  const range = { startHz: 140e6, endHz: 146e6, clicks: 3 };
  assert.deepEqual(sweep([], range).list, []);
  const { list } = sweep([{ hz: 142.1e6, amp: 0.05, on: (t) => t % 0.1 < 0.006 }], range);
  assert.equal(list.length, 1, JSON.stringify(list));
  assert.ok(Math.abs(list[0].freqHz - 142.1e6) < 2_000);
});

test("Noise that rises little by little is not a broad signal", () => {
  const wavy = (hz) => 10 * Math.exp(-(((hz - 150e6) / 14e6) ** 2));
  const { list } = sweep([], { startHz: 110e6, endHz: 190e6, wavy });
  assert.deepEqual(list, []);
});

test("Steady signals are found with their frequency, width and strength", () => {
  const { list } = sweep(
    [
      { hz: 145.3125e6, amp: 0.02 },
      { hz: 146.52e6, amp: 0.05, fm: { devHz: 3_000, toneHz: 700 } },
      { hz: 99.5e6 + 48e6, amp: 0.2, fm: { devHz: 60_000, toneHz: 1_000 } },
      { hz: 147.9e6, amp: 0.15, fm: { devHz: 60_000, toneHz: 1_000 } },
    ],
    { startHz: 144e6, endHz: 149e6 }
  );
  assert.equal(list.length, 4, JSON.stringify(list));
  assert.ok(list.every((s) => s.kind === "signal" && !s.brief));
  assert.ok(Math.abs(list[0].freqHz - 145.3125e6) < 300);
  assert.ok(Math.abs(list[1].freqHz - 146.52e6) < 1_500);
  const width = (s) => s.highHz - s.lowHz;
  assert.ok(width(list[0]) < 8_000, `${width(list[0])}`);
  assert.ok(width(list[1]) > 4_000 && width(list[1]) < 16_000, `${width(list[1])}`);
  assert.ok(width(list[2]) > 80_000 && width(list[2]) < 200_000, `${width(list[2])}`);
  assert.ok(list[2].aboveDb > 20);
});

test("A signal on the border of two steps appears once, and whole", () => {
  const [first] = planSweep({ startHz: 144e6, endHz: 148e6, sampleRate: RATE });
  const { list } = sweep([{ hz: first.highHz + 1_000, amp: 0.2, fm: { devHz: 60_000, toneHz: 1_000 } }], { startHz: 144e6, endHz: 148e6 });
  assert.equal(list.length, 1, JSON.stringify(list));
  assert.ok(list[0].highHz - list[0].lowHz > 80_000);
});

test("A short transmission is listed as brief", () => {
  const { list } = sweep([{ hz: 146.1e6, amp: 0.05, on: (t) => t % 0.15 < 0.004 }], { startHz: 145e6, endHz: 147.5e6 });
  assert.equal(list.length, 1, JSON.stringify(list));
  assert.equal(list[0].brief, true);
  assert.ok(Math.abs(list[0].freqHz - 146.1e6) < 2_000);
});

test("Many short transmissions side by side become one group", () => {
  const signals = Array.from({ length: 12 }, (_, i) => ({ hz: 903.2e6 + i * 610_000, amp: 0.05, on: (t) => (t + i * 0.013) % 0.15 < 0.004 }));
  const { list } = sweep(signals, { startHz: 902e6, endHz: 912e6 });
  const group = list.find((s) => s.kind === "group");
  assert.ok(group?.count >= 10, JSON.stringify(list));
  assert.ok(group.lowHz < 903.3e6 && group.highHz > 909.5e6);
});

test("The mirror of a strong signal is not listed", () => {
  const [step] = planSweep({ startHz: 145e6, endHz: 146.8e6, sampleRate: RATE });
  const { list } = sweep([{ hz: step.centerHz + 300_000, amp: 0.5 }], { startHz: 145e6, endHz: 146.8e6, image: 0.01 });
  assert.equal(list.length, 1, JSON.stringify(list));
  assert.ok(Math.abs(list[0].freqHz - step.centerHz - 300_000) < 500);
});

test("The clicks of a strong transmitter that keys on and off are not listed", () => {
  const { list } = sweep([{ hz: 146.1e6, amp: 0.4, on: (t) => t % 0.05 < 0.025 }], { startHz: 145.4e6, endHz: 147.2e6 });
  assert.equal(list.length, 1, JSON.stringify(list));
  assert.ok(Math.abs(list[0].freqHz - 146.1e6) < 1_000);
});

test("Broad signals, which raise the noise itself, are listed as a stretch", () => {
  const { list } = sweep([{ hz: 780e6, widthHz: 6e6, amp: 0.02 }], { startHz: 760e6, endHz: 800e6 });
  const wide = list.filter((s) => s.kind === "wide");
  assert.equal(wide.length, 1, JSON.stringify(list));
  assert.ok(wide[0].lowHz > 772e6 && wide[0].highHz < 788e6);
  assert.ok(wide[0].aboveDb > 10);
  assert.equal(list.length, 1, JSON.stringify(list));
});

test("Evenly spaced lines and multiples of the radio's clock are told apart", () => {
  const comb = Array.from({ length: 9 }, (_, i) => ({ hz: 145.12e6 + i * 66_300, amp: 0.01 }));
  const { list } = sweep([...comb, { hz: 152e6, amp: 0.02 }, { hz: 146.52e6, amp: 0.05, fm: { devHz: 3_000, toneHz: 700 } }], {
    startHz: 144e6,
    endHz: 153e6,
    clockHz: 8e6,
  });
  assert.deepEqual(list.map((s) => s.kind), ["comb", "signal", "line"], JSON.stringify(list));
  assert.equal(list[0].count, 9);
  assert.ok(Math.abs(list[0].spacingHz - 66_300) < 200);
});

test("Fixed lines at whole MHz and multiples of 6.144 MHz are probable interference, except in aviation", () => {
  const line = (hz, more) => ({ freqHz: hz, lowHz: hz - 600, highHz: hz + 600, aboveDb: 20, levelDb: -60, line: true, brief: false, ...more });
  const signals = [
    line(55_000_300),
    line(61_440_200),
    line(125_000_000),
    line(145_312_500),
    line(150_000_000, { line: false, lowHz: 149_995_000, highHz: 150_005_000 }),
    line(170_000_000, { brief: true }),
  ];
  const kinds = buildSignalList([{ signals, chunks: [] }]).map((s) => s.kind);
  assert.deepEqual(kinds, ["line", "line", "signal", "signal", "signal", "signal"]);
  // The lines of the radio's own clock may be wider; at other whole MHz, that is a channel
  const wide = (hz) => line(hz, { line: false, lowHz: hz - 4_000, highHz: hz + 4_000 });
  const own = buildSignalList([{ signals: [wide(240_000_000), wide(241_000_000)], chunks: [] }], { clockHz: 8_000_000 });
  assert.deepEqual(own.map((s) => s.kind), ["line", "signal"]);
});

test("The suggested mode follows the band and the width", () => {
  const at = (mhz, khz) => suggestMode({ freqHz: mhz * 1e6, lowHz: mhz * 1e6 - khz * 500, highHz: mhz * 1e6 + khz * 500 });
  assert.equal(at(99.5, 150), "WFM");
  assert.equal(at(119.75, 6), "AM");
  assert.equal(at(169.59, 10), "NFM");
  assert.equal(at(7.2, 6), "AM");
});

const steps = [1, 2, 3].map((i) => ({ centerHz: i * 1e6, lowHz: 0, highHz: 0 }));
const options = { dwellMs: 100, thresholdDb: 8 };
const settle = () => new Promise((r) => setTimeout(r));

test("The controller visits every step and gives the radio back", async () => {
  const calls = [];
  const c = new SweepController({
    radio: { begin: async () => calls.push("begin"), tune: async (hz) => calls.push(hz), end: async () => calls.push("end") },
  });
  await c.start(steps, options);
  assert.equal(await c.start(steps, options), false);
  while (c.running) {
    assert.equal(c.handle({ seq: c.current.seq - 1 }), false); // from the previous step
    c.handle({ seq: c.current.seq });
    await settle();
  }
  await c.stop();
  assert.deepEqual(calls, ["begin", 1e6, 2e6, 3e6, "end"]);
  assert.equal(c.completed, true);
  assert.equal(c.active, false);
});

test("Stopping waits for the command on its way before restoring the radio", async () => {
  const calls = [];
  let arrive;
  const c = new SweepController({
    radio: {
      begin: async () => {},
      tune: () => new Promise((r) => (arrive = () => (calls.push("tuned"), r()))),
      end: async () => calls.push("end"),
    },
  });
  c.start(steps, options);
  await settle();
  const stopped = c.stop();
  await settle();
  assert.deepEqual(calls, []);
  assert.equal(c.active, true);
  arrive();
  await stopped;
  assert.deepEqual(calls, ["tuned", "end"]);
  assert.equal(c.current, null);
});

test("An error from the radio ends the sweep and is reported once", async () => {
  const errors = [];
  let ended = 0;
  const c = new SweepController({
    radio: { begin: async () => {}, tune: async () => { throw new Error("usb"); }, end: async () => ended++ },
    onError: (e) => errors.push(e.message),
  });
  await c.start(steps, options);
  assert.deepEqual([errors, ended, c.active], [["usb"], 1, false]);
});
