import test from "node:test";
import assert from "node:assert/strict";
import { ChannelMixer, MAX_CHANNELS, sanitizeChannels } from "../js/channels.js";
import { DspEngine } from "../js/dsp.js";
import { DemoSDRDevice } from "../js/demo.js";
import { planTuning } from "../js/tuning.js";

const RATE = 2_000_000;
const CENTER = 119_000_000;

/** AM or NFM carriers with a tone each, over noise. */
function makeBand(signals) {
  let n = 0;
  const phases = signals.map(() => 0);
  return (pairs) => {
    const iq = new Float32Array(pairs * 2);
    for (let k = 0; k < pairs; k++, n++) {
      let re = (Math.random() - 0.5) * 0.02;
      let im = (Math.random() - 0.5) * 0.02;
      signals.forEach((s, i) => {
        if (s.on && !s.on(n / RATE)) return;
        const tone = Math.sin((2 * Math.PI * s.toneHz * n) / RATE);
        phases[i] += (2 * Math.PI * (s.freqHz - CENTER + (s.mode === "NFM" ? 3000 * tone : 0))) / RATE;
        const a = 0.1 * (s.mode === "AM" ? 1 + 0.7 * tone : 1);
        re += a * Math.cos(phases[i]);
        im += a * Math.sin(phases[i]);
      });
      iq[2 * k] = re;
      iq[2 * k + 1] = im;
    }
    return iq;
  };
}

/** Share of the audio power at one frequency. */
function toneShare(audio, hz) {
  let c = 0;
  let s = 0;
  let total = 0;
  for (let i = 0; i < audio.length; i++) {
    c += audio[i] * Math.cos((2 * Math.PI * hz * i) / 48_000);
    s += audio[i] * Math.sin((2 * Math.PI * hz * i) / 48_000);
    total += audio[i] ** 2;
  }
  return (2 * (c * c + s * s)) / audio.length / total;
}

test("Watched channels are demodulated together with the tuned one", () => {
  const signals = [
    { freqHz: 119_300_000, mode: "AM", toneHz: 700 },
    { freqHz: 118_500_000, mode: "AM", toneHz: 1100 },
    { freqHz: 119_600_000, mode: "NFM", toneHz: 1900, on: (t) => t < 0.8 },
  ];
  const engine = new DspEngine(48_000, 2048);
  engine.configure({
    centerFreqHz: CENTER,
    offsetHz: 300_000,
    mode: "AM",
    bandwidthHz: 8000,
    squelchAuto: true,
    watch: [
      { freqHz: 118_500_000, mode: "AM", bandwidthHz: 8000 },
      { freqHz: 119_600_000, mode: "NFM", bandwidthHz: 12_500 },
      { freqHz: 118_800_000, mode: "AM", bandwidthHz: 8000 }, // nobody there
      { freqHz: 120_500_000, mode: "AM", bandwidthHz: 8000 }, // outside the band
    ],
  });
  const band = makeBand(signals);
  const audio = { tuned: [], 118_500_000: [], 119_600_000: [] };
  let last;
  for (let b = 0; b < 100; b++) {
    const res = engine.processBlock(band(32_768), RATE);
    if (b > 10) {
      audio.tuned.push(...res.audio);
      for (const ch of res.channels) if (ch.audio) audio[ch.freqHz].push(...ch.audio);
    }
    last = res.channels;
  }
  assert.ok(toneShare(audio.tuned, 700) > 0.9);
  assert.ok(toneShare(audio[118_500_000], 1100) > 0.9);
  assert.ok(toneShare(audio[119_600_000].slice(0, 20_000), 1900) > 0.9);
  assert.deepEqual(last.map((c) => [c.inBand, c.open]), [[true, true], [true, false], [true, false], [false, false]]);
});

test("Tuning keeps every watched channel in the band when they fit", () => {
  const base = { centerFreqHz: 119_000_000, sampleRate: RATE, deviceType: "hackrf" };
  const watch = [{ freqHz: 118_500_000 }, { freqHz: 119_600_000 }];
  // Already served: the radio does not move
  assert.deepEqual(planTuning({ ...base, targetHz: 119_300_000, watch }), {
    freqHz: 119_300_000, centerFreqHz: 119_000_000, offsetHz: 300_000, keepCenter: true,
  });
  for (const targetHz of [119_050_000, 118_500_000, 119_950_000, 118_100_000]) {
    const plan = planTuning({ ...base, centerFreqHz: 100_000_000, targetHz, watch });
    assert.equal(plan.centerFreqHz + plan.offsetHz, targetHz);
    for (const f of [targetHz, ...watch.map((c) => c.freqHz)]) {
      const d = Math.abs(f - plan.centerFreqHz);
      assert.ok(d <= RATE * 0.44 && d >= 30_000, `${targetHz}: ${f} is ${d} Hz from the center`);
    }
  }
  // One out of reach does not leave the others out
  const partial = planTuning({ ...base, centerFreqHz: 100e6, targetHz: 118_100_000, watch: [{ freqHz: 160e6 }, ...watch] });
  assert.ok(Math.abs(partial.centerFreqHz - 119_600_000) <= RATE * 0.44);
  // Too far apart: the tuned channel wins
  assert.equal(planTuning({ ...base, targetHz: 145_000_000, watch }).offsetHz, -200_000);
  assert.equal(planTuning({ ...base, targetHz: 1_090_000_000, watch }).offsetHz, 0);
});

test("The mixer joins blocks of slightly different lengths without gaps", () => {
  const mixer = new ChannelMixer();
  const heard = [];
  let n = 0;
  for (let b = 0; b < 50; b++) {
    const size = 100 + (b % 2 ? 1 : -1);
    mixer.add(1, Float32Array.from({ length: size }, () => ++n));
    heard.push(...mixer.mix(new Float32Array(100)).left);
  }
  const played = heard.filter((v) => v > 0);
  assert.ok(played.every((v, i) => i === 0 || v === played[i - 1] + 1), "in order, nothing lost");
  assert.ok(heard.length - played.length <= 1, "one sample of silence at the start at most");
  const { left, right } = new ChannelMixer().mix(new Float32Array(3), null);
  assert.equal(left.length, 3);
  assert.equal(right, null);
});

test("Saved channels are validated", () => {
  const ok = { freqHz: 119e6, mode: "AM", bandwidthHz: 8000 };
  assert.deepEqual(sanitizeChannels("x"), []);
  assert.deepEqual(sanitizeChannels([null, { ...ok, mode: "WFM" }, { ...ok, freqHz: "1" }, ok, ok]), [{ ...ok, name: "", listen: false }]);
  assert.equal(sanitizeChannels(Array.from({ length: 9 }, (_, i) => ({ ...ok, freqHz: 119e6 + i * 25_000 }))).length, MAX_CHANNELS);
});

test("Watched digital channels are recognized, and an analog one is not", async () => {
  const run = async (freqHz) => {
    const demo = new DemoSDRDevice();
    demo.sampleRate = 1_024_000;
    await demo.setFrequency(438_600_000);
    const engine = new DspEngine(48_000, 2048);
    engine.configure({ centerFreqHz: 438_600_000, offsetHz: 0, mode: "NFM", bandwidthHz: 12_500, watch: [{ freqHz, mode: "NFM", bandwidthHz: 12_500 }] });
    return Array.from({ length: 60 }, () => engine.processBlock(demo._generateBlock(32_768).iq, 1_024_000).channels[0]);
  };
  for (const [name, freqHz] of [["DMR", 438_500_000], ["P25", 438_200_000], ["NXDN", 438_300_000]]) {
    const channel = await run(freqHz);
    assert.ok(channel.slice(20).every((c) => c.open && c.digital === name), `${name}: recognized within 0.64 s, and it stays so`);
  }
  const analog = await run(438_950_000);
  assert.ok(analog.some((c) => c.open) && analog.every((c) => !c.digital));
});
