import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { FFT, SdrDemodulator } from "../js/dsp.js";
import {
  HACKRF_REQUESTS,
  HACKRF_TRANSCEIVER_MODE,
  HackRFDevice,
  encodeSetFreqPayload,
  encodeSampleRatePayload,
  computeBasebandFilterBw,
  encodeBasebandFilterBwParams,
  clampLnaGain,
  clampVgaGain,
  int8ToFloat32IQ,
} from "../js/hackrf.js";
import { uint8ToFloat32IQ } from "../js/rtlsdr.js";
import { encodeWavPcm16Mono } from "../js/wav.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

// Helper: measure dominant audio tone frequency via DFT around target bins
function tonePowerAt(samples, sampleRate, freqHz) {
  let re = 0;
  let im = 0;
  const N = samples.length;
  const w = (-2 * Math.PI * freqHz) / sampleRate;
  for (let i = 0; i < N; i++) {
    re += samples[i] * Math.cos(w * i);
    im += samples[i] * Math.sin(w * i);
  }
  return Math.hypot(re, im) / N;
}

test("FFT detects pure complex sinusoid at expected bin", () => {
  const N = 1024;
  const fs = 1_024_000;
  const toneHz = 128_000; // +Fs/8 -> bin 512 + 128 = 640
  const iq = new Float32Array(N * 2);
  for (let i = 0; i < N; i++) {
    const ph = (2 * Math.PI * toneHz * i) / fs;
    iq[i * 2] = Math.cos(ph);
    iq[i * 2 + 1] = Math.sin(ph);
  }

  const fft = new FFT(N);
  const spec = fft.computeSpectrumDb(iq, 0);
  assert.equal(spec.peakBin, 640, `Expected peak at bin 640, got ${spec.peakBin}`);
  assert.ok(spec.peakDb > -2 && spec.peakDb < 1, `Expected peak ~0 dBFS, got ${spec.peakDb}`);
  assert.ok(spec.snrDb > 50, `Expected SNR > 50 dB, got ${spec.snrDb}`);
});

test("AM demodulator recovers 1 kHz tone from offset AM carrier", () => {
  const fs = 1_024_000;
  const audioRate = 48_000;
  const offsetHz = 50_000;
  const toneHz = 1_000;
  const numSamples = 131_072; // ~128 ms
  const iq = new Float32Array(numSamples * 2);

  for (let i = 0; i < numSamples; i++) {
    const t = i / fs;
    const env = 0.5 * (1 + 0.7 * Math.sin(2 * Math.PI * toneHz * t));
    const ph = 2 * Math.PI * offsetHz * t;
    iq[i * 2] = env * Math.cos(ph);
    iq[i * 2 + 1] = env * Math.sin(ph);
  }

  const demod = new SdrDemodulator(audioRate);
  demod.setMode("AM");
  demod.setOffsetHz(offsetHz);
  demod.setSquelchDb(-90);

  const { audio, squelchOpen } = demod.process(iq, fs);
  assert.equal(squelchOpen, true);
  assert.ok(audio.length > 5000);

  // Skip initial transient
  const steady = audio.subarray(1500);
  const pTarget = tonePowerAt(steady, audioRate, toneHz);
  const pOther = tonePowerAt(steady, audioRate, 2_500);
  assert.ok(pTarget > pOther * 8, `AM tone power ${pTarget} should dominate ${pOther}`);
});

test("NFM demodulator recovers 1 kHz tone from synthetic NFM signal", () => {
  const fs = 1_024_000;
  const audioRate = 48_000;
  const offsetHz = -30_000;
  const toneHz = 1_000;
  const devHz = 3_500;
  const numSamples = 131_072;
  const iq = new Float32Array(numSamples * 2);

  let fmPhase = 0;
  for (let i = 0; i < numSamples; i++) {
    const t = i / fs;
    const msg = Math.sin(2 * Math.PI * toneHz * t);
    fmPhase += (2 * Math.PI * devHz * msg) / fs;
    const ph = 2 * Math.PI * offsetHz * t + fmPhase;
    iq[i * 2] = 0.5 * Math.cos(ph);
    iq[i * 2 + 1] = 0.5 * Math.sin(ph);
  }

  const demod = new SdrDemodulator(audioRate);
  demod.setMode("NFM");
  demod.setOffsetHz(offsetHz);
  demod.setSquelchDb(-90);

  const { audio, squelchOpen } = demod.process(iq, fs);
  assert.equal(squelchOpen, true);
  const steady = audio.subarray(1500);
  const pTarget = tonePowerAt(steady, audioRate, toneHz);
  const pOther = tonePowerAt(steady, audioRate, 2_700);
  assert.ok(pTarget > pOther * 8, `NFM tone power ${pTarget} should dominate ${pOther}`);
});

test("WFM demodulator recovers 1 kHz tone from synthetic WFM signal", () => {
  const fs = 1_024_000;
  const audioRate = 48_000;
  const offsetHz = 80_000;
  const toneHz = 1_000;
  const devHz = 50_000;
  const numSamples = 131_072;
  const iq = new Float32Array(numSamples * 2);

  let fmPhase = 0;
  for (let i = 0; i < numSamples; i++) {
    const t = i / fs;
    const msg = Math.sin(2 * Math.PI * toneHz * t);
    fmPhase += (2 * Math.PI * devHz * msg) / fs;
    const ph = 2 * Math.PI * offsetHz * t + fmPhase;
    iq[i * 2] = 0.5 * Math.cos(ph);
    iq[i * 2 + 1] = 0.5 * Math.sin(ph);
  }

  const demod = new SdrDemodulator(audioRate);
  demod.setMode("WFM");
  demod.setOffsetHz(offsetHz);
  demod.setSquelchDb(-90);

  const { audio, squelchOpen } = demod.process(iq, fs);
  assert.equal(squelchOpen, true);
  const steady = audio.subarray(1500);
  const pTarget = tonePowerAt(steady, audioRate, toneHz);
  const pOther = tonePowerAt(steady, audioRate, 3_200);
  assert.ok(pTarget > pOther * 8, `WFM tone power ${pTarget} should dominate ${pOther}`);
});

test("Squelch stays closed on weak noise below threshold", () => {
  const fs = 1_024_000;
  const iq = new Float32Array(32768 * 2);
  for (let i = 0; i < iq.length; i++) {
    iq[i] = ((i % 7) - 3) * 1e-4;
  }
  const demod = new SdrDemodulator(48_000);
  demod.setMode("AM");
  demod.setSquelchDb(-40);
  const { audio, squelchOpen } = demod.process(iq, fs);
  assert.equal(squelchOpen, false);
  let maxAbs = 0;
  for (let i = 0; i < audio.length; i++) {
    maxAbs = Math.max(maxAbs, Math.abs(audio[i]));
  }
  assert.ok(maxAbs < 1e-5, `Expected muted audio when squelch closed, got maxAbs=${maxAbs}`);
});

test("HackRF USB payload encodings match libhackrf protocol", () => {
  // SET_FREQ: 119.750 MHz -> freqMHz = 119, freqHzRest = 750000
  const freqBuf = encodeSetFreqPayload(119_750_000);
  assert.equal(freqBuf.byteLength, 8);
  const freqView = new DataView(freqBuf.buffer);
  assert.equal(freqView.getUint32(0, true), 119);
  assert.equal(freqView.getUint32(4, true), 750_000);

  // SAMPLE_RATE_SET: 2 MSPS, divider 1
  const rateBuf = encodeSampleRatePayload(2_000_000, 1);
  assert.equal(rateBuf.byteLength, 8);
  const rateView = new DataView(rateBuf.buffer);
  assert.equal(rateView.getUint32(0, true), 2_000_000);
  assert.equal(rateView.getUint32(4, true), 1);

  // BASEBAND_FILTER_BANDWIDTH_SET: 2 MSPS * 0.75 = 1.5 MHz -> smallest >= 1.5M is 1.75 MHz
  const bw = computeBasebandFilterBw(2_000_000);
  assert.equal(bw, 1_750_000);
  const bwParams = encodeBasebandFilterBwParams(bw);
  assert.equal(bwParams.value, 1_750_000 & 0xffff);
  assert.equal(bwParams.index, (1_750_000 >>> 16) & 0xffff);

  // Gains clamping
  assert.equal(clampLnaGain(25), 24);
  assert.equal(clampLnaGain(99), 40);
  assert.equal(clampVgaGain(21), 22);
  assert.equal(clampVgaGain(-5), 0);

  // Int8 IQ conversion + clip ratio
  const { iq, clipRatio } = int8ToFloat32IQ(new Uint8Array([0, 127, 128, 255]));
  assert.equal(iq[0], 0);
  assert.ok(Math.abs(iq[1] - 127 / 128) < 1e-6);
  assert.equal(iq[2], -1);
  assert.ok(Math.abs(iq[3] - (-1 / 128)) < 1e-6);
  assert.equal(clipRatio, 0.5);

  // RTL-SDR Uint8 IQ conversion
  const rtl = uint8ToFloat32IQ(new Uint8Array([0, 255, 128, 127]));
  assert.equal(rtl.clipRatio, 0.5);
  assert.ok(rtl.iq[0] < -0.99 && rtl.iq[1] > 0.99);
});

test("HackRF driver is strictly RX-only (static + runtime checks)", async () => {
  const src = fs.readFileSync(path.join(rootDir, "js", "hackrf.js"), "utf8");

  // No TX constants or commands allowed in source
  assert.equal(/\bTRANSMIT\b/i.test(src), false, "js/hackrf.js must not contain TRANSMIT");
  assert.equal(/TXVGA/i.test(src), false, "js/hackrf.js must not contain TXVGA");
  assert.equal(/SET_TX/i.test(src), false, "js/hackrf.js must not contain SET_TX");
  assert.equal("TRANSMIT" in HACKRF_TRANSCEIVER_MODE, false);
  assert.deepEqual(Object.keys(HACKRF_TRANSCEIVER_MODE).sort(), ["OFF", "RECEIVE"]);
  assert.equal(HACKRF_TRANSCEIVER_MODE.OFF, 0);
  assert.equal(HACKRF_TRANSCEIVER_MODE.RECEIVE, 1);

  // No request code 21 (TXVGA) in HACKRF_REQUESTS
  assert.equal(Object.values(HACKRF_REQUESTS).includes(21), false);

  // Runtime guard rejects mode 2
  const fakeDev = new HackRFDevice({});
  await assert.rejects(() => fakeDev.setTransceiverMode(2), /RX-only/);
});

test("WAV encoder produces valid 44-byte RIFF/WAVE PCM 16-bit mono header", () => {
  const samples = new Float32Array([0, 0.5, -0.5, 1.0, -1.0]);
  const wav = encodeWavPcm16Mono(samples, 48_000);
  assert.equal(wav.byteLength, 44 + samples.length * 2);

  const ascii = (start, len) => String.fromCharCode(...wav.subarray(start, start + len));
  const view = new DataView(wav.buffer);

  assert.equal(ascii(0, 4), "RIFF");
  assert.equal(view.getUint32(4, true), 36 + samples.length * 2);
  assert.equal(ascii(8, 4), "WAVE");
  assert.equal(ascii(12, 4), "fmt ");
  assert.equal(view.getUint32(16, true), 16);
  assert.equal(view.getUint16(20, true), 1); // PCM
  assert.equal(view.getUint16(22, true), 1); // Mono
  assert.equal(view.getUint32(24, true), 48_000);
  assert.equal(view.getUint32(28, true), 96_000);
  assert.equal(view.getUint16(32, true), 2);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(ascii(36, 4), "data");
  assert.equal(view.getUint32(40, true), samples.length * 2);

  // Verify PCM sample values
  assert.equal(view.getInt16(44, true), 0);
  assert.equal(view.getInt16(46, true), Math.round(0.5 * 32767));
  assert.equal(view.getInt16(48, true), Math.round(-0.5 * 32768));
  assert.equal(view.getInt16(50, true), 32767);
  assert.equal(view.getInt16(52, true), -32768);
});
