import assert from "node:assert/strict";
import test from "node:test";
import { ChannelTuner, DspEngine } from "../js/dsp.js";
import { LRPT_FREQ_HZ, LRPT_STRIP_WIDTH, LrptDecoder, LrptEncoder, LrptFramer, LrptImage, LrptModulator, LrptPackets, Viterbi, convolve, correctLrptFrame, decodeStrip, encodeLrptFrame, encodeStrip } from "../js/lrpt.js";

const RATE = 288_000;
const hex = (bytes) => Buffer.from(bytes).toString("hex");
const toBits = (bytes) => [...bytes].flatMap((b) => [7, 6, 5, 4, 3, 2, 1, 0].map((n) => (b >> n) & 1));
const pixelAt = (apid, x, y) => 128 + 60 * Math.sin(x / 40 + apid) + 3 * y;

function noise(seed = 1) {
  let s = seed;
  const next = () => (s = (s * 48271) % 2147483647) / 2147483647;
  return () => Math.sqrt(-2 * Math.log(next())) * Math.cos(2 * Math.PI * next());
}

function signal(rows, { rate = RATE, ebn0 = 30, offsetHz = 0, driftHz = 0, ppm = 0 } = {}) {
  const encoder = new LrptEncoder();
  const bits = [];
  for (let r = 0; r < rows; r++) for (const b of encoder.row(pixelAt)) bits.push(b);
  const iq = new LrptModulator(rate * (1 + ppm * 1e-6)).modulate(bits);
  const random = noise();
  const sigma = Math.sqrt(rate / 72_000 / 10 ** (ebn0 / 10) / 2);
  for (let k = 0; k < iq.length / 2; k++) {
    const t = k / rate;
    const a = 2 * Math.PI * (offsetHz * t + (driftHz * t * t) / 2) + 1;
    const [i, q] = [iq[2 * k], iq[2 * k + 1]];
    iq[2 * k] = i * Math.cos(a) - q * Math.sin(a) + sigma * random();
    iq[2 * k + 1] = i * Math.sin(a) + q * Math.cos(a) + sigma * random();
  }
  return { iq, frames: Math.floor(bits.length / 16_384) };
}

function decode(iq, { rate = RATE, block = 32_768, tuneAt = () => 0 } = {}) {
  const decoder = new LrptDecoder(new ChannelTuner());
  const strips = [];
  for (let i = 0; i < iq.length; i += block) strips.push(...decoder.processIq(iq.subarray(i, i + block), rate, LRPT_FREQ_HZ, tuneAt(i)));
  return { decoder, strips };
}

test("the convolutional code gives the published sync word, and Viterbi repairs it", () => {
  const { bits } = convolve(toBits([0x1a, 0xcf, 0xfc, 0x1d]));
  // The satellite sends it inverted, which changes nothing in the reception
  const bytes = Array.from({ length: 8 }, (_, n) => 0xff ^ parseInt(bits.slice(8 * n, 8 * n + 8).join(""), 2));
  assert.equal(hex(bytes), "fca2b63db00d9794");

  const data = Array.from({ length: 600 }, (_, n) => (n * n * 7 + (n >> 3)) & 1);
  const soft = Float32Array.from(convolve(data).bits, (b) => (b ? 1 : -1));
  for (let n = 0; n < soft.length; n += 19) soft[n] *= -1;
  const got = new Viterbi().decode(soft).bits;
  assert.deepEqual([...got], data.slice(0, got.length));
});

test("a frame is scrambled as in the standard, and up to 16 wrong bytes per word are fixed", () => {
  assert.equal(hex(encodeLrptFrame(new Uint8Array(892)).slice(0, 12)), "1acffc1dff480ec09a0d70bc");
  const data = Uint8Array.from({ length: 892 }, (_, n) => n * 31);
  const frame = encodeLrptFrame(data).slice(4);
  for (let n = 0; n < 64; n++) frame[n * 15] ^= 0x5a; // 16 in each of the four words
  const fixed = correctLrptFrame(frame);
  assert.equal(fixed.corrected, 64);
  assert.deepEqual(fixed.data, data);
  for (let n = 0; n < 80; n++) frame[n * 4] ^= 0xff;
  assert.equal(correctLrptFrame(frame), null);
});

test("an inverted signal gives the same frames", () => {
  const bytes = encodeLrptFrame(new Uint8Array(892).fill(9));
  let last = 0;
  const bits = [...toBits(bytes), 0].map((b) => (last ^= b));
  assert.equal(new LrptFramer().process(bits).length, 1);
  assert.deepEqual(new LrptFramer().process([1, ...bits.map((b) => b ^ 1)]), new LrptFramer().process([0, ...bits]));
});

test("strips survive the compression, and broken data are refused", () => {
  const pixels = Uint8Array.from({ length: LRPT_STRIP_WIDTH * 8 }, (_, i) => 40 + (i % LRPT_STRIP_WIDTH) + 5 * Math.floor(i / LRPT_STRIP_WIDTH));
  const data = encodeStrip(pixels, 90);
  const back = decodeStrip(data, 90);
  assert.ok(back.every((v, i) => Math.abs(v - pixels[i]) <= 6));
  assert.equal(decodeStrip(data.subarray(0, 10), 90), null);
  assert.equal(decodeStrip(new Uint8Array(60).fill(0xff), 90), null);
});

test("lost packets leave a gap of the right size, and another pass starts another image", () => {
  const strip = [...encodeStrip(new Uint8Array(896).fill(100), 50)];
  const packet = (apid, count, mcu, timeMs = 1000) => ({ apid, count: count % 16_384, body: Uint8Array.from([0, 0, timeMs >>> 24, timeMs >> 16, timeMs >> 8, timeMs, 0, 0, mcu, 0, 0, 0xff, 0xf0, 50, ...strip]) });
  const image = new LrptImage();
  const base = 16_360; // the counter goes back to zero in the middle
  const at = (row, channel, n) => base + row * 43 + channel * 14 + n;
  const place = (row, channel, n) => {
    const s = image.place(packet([64, 65, 67][channel], at(row, channel, n), n * 14));
    return s && [s.x, s.y / 8, s.apid];
  };
  assert.deepEqual(place(0, 1, 3), [336, 0, 65]);
  assert.deepEqual(place(0, 2, 13), [1456, 0, 67]);
  assert.deepEqual(place(1, 0, 0), [0, 1, 64]);
  assert.deepEqual(place(9, 2, 1), [112, 9, 67]);
  assert.deepEqual(place(9, 0, 1), [112, 9, 64], "late, but in its row");
  const first = image.image;
  const other = image.place(packet(64, at(10, 0, 0), 0, 6_000_000));
  assert.equal(other.y, 0);
  assert.notEqual(other.image, first);
});

test("packets are found again after a lost frame", () => {
  const encoder = new LrptEncoder();
  const seen = [];
  const make = encoder._frame.bind(encoder);
  const frames = [];
  encoder._frame = () => {
    const f = make();
    frames.push(correctLrptFrame(f.slice(4)).data);
    return f;
  };
  for (let r = 0; r < 4; r++) encoder.row(pixelAt);
  const packets = new LrptPackets();
  frames.forEach((data, n) => n !== 5 && seen.push(...packets.process(data).map((p) => p.count)));
  const gaps = seen.slice(1).filter((c, i) => c !== seen[i] + 1);
  assert.equal(seen[0], 0);
  assert.equal(gaps.length, 1);
});

test("the image arrives with a weak signal, a wrong frequency and a Doppler shift that changes", () => {
  const { iq, frames } = signal(8, { ebn0: 3, offsetHz: -5_200, driftHz: 40, ppm: 30 });
  const { decoder, strips } = decode(iq);
  assert.ok(decoder.frames >= frames - 3, `${decoder.frames} of ${frames}`);
  assert.equal(decoder.lost, 0);
  assert.ok(decoder.corrected > 0 || decoder.fit < 0.99, "the noise was there");
  let error = 0;
  for (const s of strips) s.pixels.forEach((v, i) => (error += Math.abs(v - pixelAt(s.apid, s.x + (i % 112), Math.floor(i / 112)))));
  assert.ok(error / strips.length / 896 < 4);
});

test("following the satellite moves the tuning without losing frames", () => {
  const step = 25; // Hz, twice a second
  const blocks = (n) => Math.floor(n / (RATE * 2) / 0.5);
  const { iq, frames } = signal(6, { ebn0: 8, driftHz: 50 });
  const { decoder } = decode(iq, { block: RATE, tuneAt: (n) => blocks(n) * step });
  assert.ok(decoder.frames >= frames - 3 && decoder.lost === 0, `${decoder.frames} of ${frames}, ${decoder.lost} lost`);
});

test("noise and an FM carrier give no image", () => {
  const random = noise(7);
  const iq = Float32Array.from({ length: RATE * 4 }, random);
  let phase = 0;
  for (let k = RATE; k < iq.length / 2; k++) {
    phase += (2 * Math.PI * 5_000 * Math.sin(k / 40)) / RATE;
    iq[2 * k] += 5 * Math.cos(phase);
    iq[2 * k + 1] += 5 * Math.sin(phase);
  }
  const { decoder, strips } = decode(iq);
  assert.equal(strips.length + decoder.frames, 0);
});

test("the engine decodes the channel in auto, instead of NOAA APT", () => {
  const rate = 1_024_000;
  const { iq } = signal(3, { rate });
  const engine = new DspEngine(48_000, 2048);
  engine.configure({ mode: "NFM", bandwidthHz: 38_000, offsetHz: 0, centerFreqHz: LRPT_FREQ_HZ, decoderMode: "auto" });
  let strips = 0;
  let last;
  for (let i = 0; i < iq.length; i += 65_536) {
    last = engine.processBlock(iq.subarray(i, i + 65_536), rate, 0).decoded;
    strips += last.lrptStrips.length;
  }
  assert.ok(strips > 60, `${strips} strips`);
  assert.ok(last.lrptStatus.active && last.lrptStatus.synced);
  assert.equal(last.noaaStatus.active, false);
  engine.configure({ centerFreqHz: 137_100_000 });
  assert.equal(engine.isLrptActive(rate), false);
  assert.equal(engine.isNoaaActive(), true);
});
