import test from "node:test";
import assert from "node:assert/strict";
import {
  SstvDecoder,
  SSTV_MODES,
  encodeSstvImage,
  generateSstvTestPattern,
} from "../js/sstv.js";
import {
  NoaaAptDecoder,
  NOAA_LINE_WIDTH,
  NOAA_CH_A_START,
  NOAA_CH_B_START,
  NOAA_CH_LEN,
  encodeNoaaAptLine,
  generateNoaaDemoPassLine,
  renderNoaaLineRgba,
} from "../js/noaa.js";
import { DemoSDRDevice } from "../js/demo.js";
import { DspEngine, MODE_CONFIG } from "../js/dsp.js";
import { MemoryStore, DEFAULT_MEMORIES } from "../js/memories.js";

function pearson(a, b, offsetB = 0) {
  let ma = 0;
  let mb = 0;
  const n = a.length;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[offsetB + i];
  }
  ma /= n;
  mb /= n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma;
    const y = b[offsetB + i] - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  return num / Math.sqrt(da * db || 1);
}

test("SSTV VIS detector identifies Martin M1 (44), Scottie S1 (60), Robot 36 (8) and PD120 (95)", () => {
  const cases = [
    ["martin1", 44],
    ["martin2", 40],
    ["scottie1", 60],
    ["scottie2", 56],
    ["robot36", 8],
    ["pd120", 95],
  ];
  for (const [modeKey, expectedVis] of cases) {
    const m = SSTV_MODES[modeKey];
    const pat = generateSstvTestPattern(m.width, 6);
    const audio = encodeSstvImage(modeKey, m.width, 6, pat, 48_000);
    const dec = new SstvDecoder();
    const res = dec.processAudio(audio.subarray(0, Math.min(audio.length, 48_000 * 3)), 48_000);
    assert.equal(dec.visCode, expectedVis, `VIS mismatch for ${modeKey}`);
    assert.equal(dec.modeKey, modeKey, `Mode mismatch for ${modeKey}`);
    assert.ok(res.rows.length >= 2, `Expected >= 2 decoded rows for ${modeKey}, got ${res.rows.length}`);
  }
});

test("SSTV Martin M1 and Robot 36 encode -> decode reconstruct accurate RGB color bars", () => {
  for (const modeKey of ["martin1", "robot36"]) {
    const m = SSTV_MODES[modeKey];
    const pat = generateSstvTestPattern(m.width, m.height);
    const audio = encodeSstvImage(modeKey, m.width, m.height, pat, 48_000);
    const dec = new SstvDecoder();
    const res = dec.processAudio(audio.subarray(0, 48_000 * 4), 48_000);
    assert.ok(res.rows.length >= 4, `${modeKey} should decode >= 4 rows`);
    const row = res.rows[2];
    const samplePx = (x) => [row.rgba[x * 4], row.rgba[x * 4 + 1], row.rgba[x * 4 + 2]];

    // Expected bar colors from generateSstvTestPattern:
    // bar 1 (x=60): yellow [235, 220, 20]
    // bar 3 (x=140): green [25, 210, 45]
    // bar 5 (x=220): red [230, 30, 30]
    // bar 6 (x=260): blue [30, 60, 235]
    const checks = [
      [60, [235, 220, 20]],
      [140, [25, 210, 45]],
      [220, [230, 30, 30]],
      [260, [30, 60, 235]],
    ];
    for (const [x, exp] of checks) {
      const got = samplePx(x);
      for (let c = 0; c < 3; c++) {
        assert.ok(
          Math.abs(got[c] - exp[c]) <= 18,
          `${modeKey} px x=${x} ch=${c}: expected ~${exp[c]}, got ${got[c]}`
        );
      }
    }
  }
});

test("NOAA APT encodeNoaaAptLine -> NoaaAptDecoder locks Sync A/B and preserves Ch A & Ch B", () => {
  const dec = new NoaaAptDecoder();
  const encState = { phase: 0, lineIndex: 0 };
  const decoded = [];
  let refA = null;
  let refB = null;

  for (let i = 0; i < 6; i++) {
    const { chA, chB } = generateNoaaDemoPassLine(i);
    if (i === 2) {
      refA = chA;
      refB = chB;
    }
    const audio = encodeNoaaAptLine(chA, chB, 48_000, encState);
    const res = dec.processAudio(audio, 48_000);
    decoded.push(...res.lines);
  }

  assert.equal(dec.synced, true, "NOAA decoder should lock Sync A/B");
  assert.ok(decoded.length >= 4, `Expected >= 4 NOAA lines, got ${decoded.length}`);
  assert.ok(dec.lastCorr >= 0.8, `Expected high Sync correlation, got ${dec.lastCorr}`);

  const gotLine = decoded[2].line;
  assert.equal(gotLine.length, NOAA_LINE_WIDTH);
  const corrA = pearson(refA, gotLine, NOAA_CH_A_START);
  const corrB = pearson(refB, gotLine, NOAA_CH_B_START);
  assert.ok(corrA > 0.95, `Channel A correlation too low: ${corrA}`);
  assert.ok(corrB > 0.95, `Channel B correlation too low: ${corrB}`);

  // Verify all 3 palettes render distinct valid RGBA output
  const bw = renderNoaaLineRgba(gotLine, "bw");
  const msa = renderNoaaLineRgba(gotLine, "msa");
  const thermal = renderNoaaLineRgba(gotLine, "thermal");
  assert.equal(bw.length, NOAA_LINE_WIDTH * 4);
  assert.equal(msa.length, NOAA_LINE_WIDTH * 4);
  assert.equal(thermal.length, NOAA_LINE_WIDTH * 4);

  // MSA should color ocean blue (B > R) in Ch A, and thermal should produce non-gray colors in Ch B
  let msaColorDiff = 0;
  for (let x = NOAA_CH_A_START; x < NOAA_CH_A_START + NOAA_CH_LEN; x++) {
    msaColorDiff += Math.abs(msa[x * 4] - msa[x * 4 + 2]);
  }
  assert.ok(msaColorDiff > 2000, "MSA palette should produce colorized Channel A");

  let thermalColorDiff = 0;
  for (let x = NOAA_CH_B_START; x < NOAA_CH_B_START + NOAA_CH_LEN; x++) {
    thermalColorDiff += Math.abs(thermal[x * 4] - thermal[x * 4 + 2]);
  }
  assert.ok(thermalColorDiff > 2000, "Thermal palette should produce colorized Channel B");
});

test("End-to-end Demo -> DspEngine decodes ISS SSTV at 145.800 MHz and NOAA APT at 137.100 MHz", async () => {
  assert.ok(MODE_CONFIG.NFM.maxBw >= 38_000, "NFM maxBw should support 38-40 kHz for NOAA APT");

  // 1. ISS SSTV 145.800 MHz
  const devSstv = new DemoSDRDevice();
  await devSstv.setFrequency(145_800_000);
  const engSstv = new DspEngine(48_000, 2048);
  engSstv.configure({
    centerFreqHz: 145_800_000,
    mode: "NFM",
    bandwidthHz: 12_500,
    offsetHz: 0,
    squelchDb: -80,
  });

  let sstvRows = 0;
  let lastSstv = null;
  for (let b = 0; b < 80; b++) {
    const { iq, clipRatio } = devSstv._generateBlock(32768);
    const res = engSstv.processBlock(iq, devSstv.sampleRate, clipRatio);
    sstvRows += res.decoded.sstvRows.length;
    lastSstv = res.decoded.sstvStatus;
  }
  assert.equal(lastSstv.active, true);
  assert.equal(lastSstv.visCode, 8);
  assert.equal(lastSstv.modeKey, "robot36");
  assert.ok(sstvRows >= 6, `Expected >= 6 SSTV rows from Demo->DSP, got ${sstvRows}`);

  // 2. NOAA 19 APT 137.100 MHz
  const devNoaa = new DemoSDRDevice();
  await devNoaa.setFrequency(137_100_000);
  const engNoaa = new DspEngine(48_000, 2048);
  engNoaa.configure({
    centerFreqHz: 137_100_000,
    mode: "NFM",
    bandwidthHz: 38_000,
    offsetHz: 0,
    squelchDb: -80,
  });

  let noaaLines = 0;
  let lastNoaa = null;
  for (let b = 0; b < 95; b++) {
    const { iq, clipRatio } = devNoaa._generateBlock(32768);
    const res = engNoaa.processBlock(iq, devNoaa.sampleRate, clipRatio);
    noaaLines += res.decoded.noaaLines.length;
    lastNoaa = res.decoded.noaaStatus;
  }
  assert.equal(lastNoaa.active, true);
  assert.equal(lastNoaa.synced, true);
  assert.ok(noaaLines >= 4, `Expected >= 4 NOAA lines from Demo->DSP, got ${noaaLines}`);
});

test("Memory migration merges mem-iss-sstv and mem-noaa-19 into older stored memory lists", () => {
  assert.ok(DEFAULT_MEMORIES.some((m) => m.id === "mem-iss-sstv" && m.freqHz === 145_800_000));
  assert.ok(DEFAULT_MEMORIES.some((m) => m.id === "mem-noaa-19" && m.freqHz === 137_100_000));

  const map = new Map();
  const fakeStorage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, v),
  };
  fakeStorage.setItem(
    "sdr-web-memories-v1",
    JSON.stringify([
      { id: "mem-fm-995", name: "Rádio FM 99.5", freqHz: 99_500_000, mode: "WFM", bandwidthHz: 180_000, group: "FM", scan: false },
    ])
  );
  const store = new MemoryStore({ storage: fakeStorage });
  const all = store.getAll();
  assert.ok(all.some((m) => m.id === "mem-iss-sstv"), "mem-iss-sstv should be merged");
  assert.ok(all.some((m) => m.id === "mem-noaa-19"), "mem-noaa-19 should be merged");
});
