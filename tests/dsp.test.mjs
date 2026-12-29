import test from "node:test";
import assert from "node:assert/strict";
import { encodeAdsbDf17, generateAdsbIqBurst } from "../js/adsb.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { FFT, SdrDemodulator, DspEngine, LinearResampler, dbfsToSUnits, MODE_CONFIG, clampBandwidth } from "../js/dsp.js";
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
import { RTLSDRDevice, uint8ToFloat32IQ } from "../js/rtlsdr.js";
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

function createMockUSB({ opened = false, claimed = false, configured = true } = {}) {
  const usb = {
    opened,
    configuration: configured
      ? { interfaces: [{ interfaceNumber: 0, claimed }] }
      : null,
    log: [],
    modes: [],
    failClaim: false,
    failRelease: false,
    hangTransfer: false,
    pending: [],

    async open() {
      this.log.push("open");
      if (this.opened) throw new Error("already opened");
      this.opened = true;
    },
    async selectConfiguration(n) {
      this.log.push("selectConfiguration");
      this.configuration = { configurationValue: n, interfaces: [{ interfaceNumber: 0, claimed: false }] };
    },
    async claimInterface(n) {
      this.log.push("claim");
      if (this.failClaim) throw new Error("Unable to claim interface.");
      const iface = this.configuration.interfaces[n];
      if (iface.claimed) throw new Error("already claimed");
      iface.claimed = true;
    },
    async controlTransferOut(setup) {
      if (setup.request === HACKRF_REQUESTS.SET_TRANSCEIVER_MODE) {
        this.modes.push(setup.value);
        this.log.push(setup.value === HACKRF_TRANSCEIVER_MODE.OFF ? "OFF" : "RECEIVE");
        if (setup.value === HACKRF_TRANSCEIVER_MODE.OFF && !this.hangTransfer) {
          for (const { resolve } of this.pending.splice(0)) {
            resolve({ status: "ok", data: new DataView(new ArrayBuffer(0)) });
          }
        }
      }
      return { status: "ok" };
    },
    async controlTransferIn() {
      return { status: "ok", data: new DataView(new ArrayBuffer(2)) };
    },
    transferIn(endpoint) {
      assert.equal(endpoint, 1);
      this.log.push("transferIn");
      return new Promise((resolve, reject) => { this.pending.push({ resolve, reject }); });
    },
    async clearHalt(direction, endpoint) {
      assert.equal(direction, "in");
      assert.equal(endpoint, 1);
      this.log.push("clearHalt");
    },
    async releaseInterface(n) {
      this.log.push("release");
      if (this.failRelease) throw new Error("pending transfer");
      const iface = this.configuration?.interfaces?.[n];
      if (!iface?.claimed) throw new Error("interface not claimed");
      iface.claimed = false;
    },
    async reset() {
      this.log.push("reset");
      if (this.configuration) this.configuration.interfaces[0].claimed = false;
    },
    async close() {
      this.log.push("close");
      this.opened = false;
      if (this.configuration) this.configuration.interfaces[0].claimed = false;
    },
  };
  return usb;
}

test("HackRF stopRx sends OFF before waiting for RX and releasing the interface", async () => {
  const usb = createMockUSB({ configured: false });
  const radio = new HackRFDevice(usb);
  await radio.open();
  await radio.startRx(() => {});
  assert.equal(radio._running, true);
  usb.log.length = 0;

  const started = Date.now();
  const closing = radio.close();
  assert.equal(radio._running, false);
  assert.deepEqual(usb.log, ["OFF"]);
  await closing;

  assert.ok(Date.now() - started < 500, "OFF should end the pending transfer without timeout");
  assert.deepEqual(usb.log, ["OFF", "clearHalt", "release", "close"]);
  assert.equal(usb.opened, false);
  assert.deepEqual(usb.modes, [0, 1, 0]);
  assert.deepEqual({ ...HACKRF_TRANSCEIVER_MODE }, { OFF: 0, RECEIVE: 1 });
  await assert.rejects(() => radio.setTransceiverMode(2));
});

test("HackRF reuses an already opened and claimed device and reconnects after closing", async () => {
  const usb = createMockUSB({ opened: true, claimed: true });
  const radio = new HackRFDevice(usb);
  await radio.open();
  assert.ok(!usb.log.includes("open"));
  assert.ok(!usb.log.includes("claim"));
  assert.ok(!usb.log.includes("selectConfiguration"));
  await radio.close();
  assert.equal(usb.opened, false);

  usb.log.length = 0;
  const again = new HackRFDevice(usb);
  await again.open();
  assert.deepEqual(usb.log.slice(0, 2), ["open", "claim"]);
  await again.startRx(() => {});
  await again.close();
  assert.equal(usb.opened, false);
  assert.equal(usb.configuration.interfaces[0].claimed, false);
});

test("HackRF resets after a failed release and reports a friendly claim error", async () => {
  const usb = createMockUSB();
  usb.hangTransfer = true;
  const radio = new HackRFDevice(usb);
  await radio.open();
  await radio.startRx(() => {});
  usb.failRelease = true;
  usb.log.length = 0;
  await Promise.all([radio.close(), radio.close()]);
  assert.deepEqual(usb.log, ["OFF", "clearHalt", "release", "reset", "close"]);
  assert.equal(usb.opened, false);

  const busy = createMockUSB();
  busy.failClaim = true;
  const blocked = new HackRFDevice(busy);
  await assert.rejects(
    () => blocked.open(),
    /Não foi possível assumir a interface USB do HackRF\. Feche\/pare outros programas usando o rádio/
  );
  await blocked.close();
  assert.equal(busy.opened, false);
  assert.ok(!busy.log.includes("reset"), "must not reset a radio held by another program");
  assert.deepEqual(busy.modes, []);
});

test("RTL-SDR reuses an opened device, clears halt before release and handles claim errors", async () => {
  const usb = createMockUSB({ opened: true, claimed: true });
  const radio = new RTLSDRDevice(usb);
  radio._initBaseband = async () => {};
  await radio.open();
  assert.ok(!usb.log.includes("open"));
  assert.ok(!usb.log.includes("claim"));

  usb.log.length = 0;
  await radio.close();
  assert.deepEqual(usb.log, ["clearHalt", "release", "close"]);
  assert.equal(usb.opened, false);

  const busy = createMockUSB();
  busy.failClaim = true;
  const blocked = new RTLSDRDevice(busy);
  await assert.rejects(() => blocked.open(), /Não foi possível assumir a interface USB do RTL-SDR/);
  await blocked.close();
  assert.equal(busy.opened, false);
  assert.ok(!busy.log.includes("reset"));
});


test("FFT supports 1024, 2048, and 4096 points with Peak Hold and reset", () => {
  const fs = 2_048_000;
  for (const N of [1024, 2048, 4096]) {
    const toneHz = fs / 8; // +Fs/8 -> bin N/2 + N/8
    const expectedBin = (N >>> 1) + (N >>> 3);
    const iq = new Float32Array(N * 2);
    for (let i = 0; i < N; i++) {
      const ph = (2 * Math.PI * toneHz * i) / fs;
      iq[i * 2] = Math.cos(ph);
      iq[i * 2 + 1] = Math.sin(ph);
    }
    const fft = new FFT(N);
    const s1 = fft.computeSpectrumDb(iq, 0, true);
    assert.equal(s1.binsDb.length, N);
    assert.equal(s1.peakBinsDb.length, N);
    assert.equal(s1.peakBin, expectedBin);

    // Silence block: peak hold must retain previous peak
    const quiet = new Float32Array(N * 2);
    const s2 = fft.computeSpectrumDb(quiet, 0, true);
    assert.ok(s2.peakBinsDb[expectedBin] > -5, "Peak hold should retain previous tone peak");
    assert.ok(s2.binsDb[expectedBin] < -80, "Live spectrum should drop on silence");

    fft.resetPeakHold();
    const s3 = fft.computeSpectrumDb(quiet, 0, true);
    assert.ok(s3.peakBinsDb[expectedBin] < -80, "Peak hold should clear after reset");
  }
});

test("USB demodulator recovers 1 kHz upper-sideband tone and rejects lower sideband", () => {
  const fs = 1_024_000;
  const audioRate = 48_000;
  const offsetHz = 20_000;
  const toneHz = 1_000;
  const numSamples = 131_072;
  const iq = new Float32Array(numSamples * 2);

  for (let i = 0; i < numSamples; i++) {
    const t = i / fs;
    // Upper sideband tone at offset + 1000 Hz
    const ph = 2 * Math.PI * (offsetHz + toneHz) * t;
    iq[i * 2] = 0.4 * Math.cos(ph);
    iq[i * 2 + 1] = 0.4 * Math.sin(ph);
  }

  const demod = new SdrDemodulator(audioRate);
  demod.setMode("USB");
  demod.setBandwidthHz(2_700);
  demod.setOffsetHz(offsetHz);
  demod.setSquelchDb(-95);

  const { audio, squelchOpen } = demod.process(iq, fs);
  assert.equal(squelchOpen, true);
  const steady = audio.subarray(2000);
  const pTarget = tonePowerAt(steady, audioRate, toneHz);
  const pOther = tonePowerAt(steady, audioRate, 2_200);
  assert.ok(pTarget > pOther * 8, `USB tone power ${pTarget} should dominate ${pOther}`);

  // Same signal demodulated as LSB should be strongly attenuated in channel power (> 15 dB)
  const demodLsb = new SdrDemodulator(audioRate);
  demodLsb.setMode("LSB");
  demodLsb.setBandwidthHz(2_700);
  demodLsb.setOffsetHz(offsetHz);
  demodLsb.setSquelchDb(-95);
  demodLsb.setAgcMode("off");
  const usbNoAgc = new SdrDemodulator(audioRate);
  usbNoAgc.setMode("USB");
  usbNoAgc.setBandwidthHz(2_700);
  usbNoAgc.setOffsetHz(offsetHz);
  usbNoAgc.setSquelchDb(-95);
  usbNoAgc.setAgcMode("off");
  const usbRes2 = usbNoAgc.process(iq, fs);
  const lsbRes = demodLsb.process(iq, fs);
  assert.ok(
    usbRes2.signalDb - lsbRes.signalDb > 15,
    `USB should reject opposite sideband by >15 dB (USB=${usbRes2.signalDb.toFixed(1)} dB, LSB=${lsbRes.signalDb.toFixed(1)} dB)`
  );
});

test("LSB demodulator recovers 1 kHz lower-sideband tone", () => {
  const fs = 1_024_000;
  const audioRate = 48_000;
  const offsetHz = -15_000;
  const toneHz = 1_000;
  const numSamples = 131_072;
  const iq = new Float32Array(numSamples * 2);

  for (let i = 0; i < numSamples; i++) {
    const t = i / fs;
    // Lower sideband tone at offset - 1000 Hz
    const ph = 2 * Math.PI * (offsetHz - toneHz) * t;
    iq[i * 2] = 0.4 * Math.cos(ph);
    iq[i * 2 + 1] = 0.4 * Math.sin(ph);
  }

  const demod = new SdrDemodulator(audioRate);
  demod.setMode("LSB");
  demod.setBandwidthHz(2_700);
  demod.setOffsetHz(offsetHz);
  demod.setSquelchDb(-95);

  const { audio, squelchOpen } = demod.process(iq, fs);
  assert.equal(squelchOpen, true);
  const steady = audio.subarray(2000);
  const pTarget = tonePowerAt(steady, audioRate, toneHz);
  const pOther = tonePowerAt(steady, audioRate, 2_300);
  assert.ok(pTarget > pOther * 8, `LSB tone power ${pTarget} should dominate ${pOther}`);
});

test("CW demodulator produces 700 Hz BFO audio tone from carrier at offset", () => {
  const fs = 1_024_000;
  const audioRate = 48_000;
  const offsetHz = 12_000;
  const numSamples = 131_072;
  const iq = new Float32Array(numSamples * 2);

  for (let i = 0; i < numSamples; i++) {
    const t = i / fs;
    const ph = 2 * Math.PI * offsetHz * t;
    iq[i * 2] = 0.4 * Math.cos(ph);
    iq[i * 2 + 1] = 0.4 * Math.sin(ph);
  }

  const demod = new SdrDemodulator(audioRate);
  demod.setMode("CW");
  demod.setBandwidthHz(600);
  demod.setOffsetHz(offsetHz);
  demod.setSquelchDb(-95);

  const { audio, squelchOpen } = demod.process(iq, fs);
  assert.equal(squelchOpen, true);
  const steady = audio.subarray(2000);
  const pBfo = tonePowerAt(steady, audioRate, 700);
  const pOther = tonePowerAt(steady, audioRate, 1_900);
  assert.ok(pBfo > pOther * 8, `CW 700 Hz BFO power ${pBfo} should dominate ${pOther}`);
});

test("Bandwidth clamping, S-meter conversion, and DspEngine integration", () => {
  assert.equal(clampBandwidth("WFM", 50_000), MODE_CONFIG.WFM.minBw);
  assert.equal(clampBandwidth("WFM", 400_000), MODE_CONFIG.WFM.maxBw);
  assert.equal(clampBandwidth("CW", 100), MODE_CONFIG.CW.minBw);
  assert.equal(clampBandwidth("USB", 3_200), 3_200);

  const s1 = dbfsToSUnits(-110);
  assert.equal(s1.label, "S1");
  const s9 = dbfsToSUnits(-55);
  assert.equal(s9.label, "S9");
  const s9p20 = dbfsToSUnits(-35);
  assert.equal(s9p20.label, "S9+20");
  assert.ok(s9p20.normalized > s9.normalized && s9.normalized > s1.normalized);

  const engine = new DspEngine(48_000, 2048);
  engine.configure({ mode: "AM", bandwidthHz: 8_000, agcMode: "fast", peakHold: true, squelchDb: -95 });
  const iq = new Float32Array(16384 * 2);
  for (let i = 0; i < 16384; i++) {
    iq[i * 2] = 0.25;
    iq[i * 2 + 1] = 0;
  }
  // Use an off-center carrier so the default DC blocker does not remove the test signal.
  engine.configure({ mode: "AM", bandwidthHz: 8_000, offsetHz: 100_000 });
  for (let i = 0; i < 16384; i++) {
    const ph = (2 * Math.PI * 100_000 * i) / 1_024_000;
    iq[i * 2] = 0.25 * Math.cos(ph);
    iq[i * 2 + 1] = 0.25 * Math.sin(ph);
  }
  const res = engine.processBlock(iq, 1_024_000, 0.01);
  assert.equal(res.spectrumDb.length, 2048);
  assert.equal(res.peakDb.length, 2048);
  assert.ok(res.audio.length > 500);
  assert.equal(typeof res.metrics.dspMs, "number");
  assert.equal(res.metrics.sUnits.sValue, 9);
  assert.ok(Math.abs(res.metrics.clipPct - 1.0) < 0.001);
});

// ---------------------------------------------------------------------------
// Real-hardware fixes: exact audio rate, DC removal, WAV metadata
// ---------------------------------------------------------------------------
test("DspEngine resamples 2 MSPS audio to exact 48 kHz for playback and all audio decoders", () => {
  const fsIn = 2_000_000;
  const cases = [
    { decoder: "cw", mode: "CW", center: 14_060_000 },
    { decoder: "aprs", mode: "NFM", center: 144_390_000 },
    { decoder: "sstv", mode: "NFM", center: 145_800_000 },
    { decoder: "noaa", mode: "NFM", center: 137_100_000 },
  ];

  // USB tone at 1 kHz, with hardware tuned 200 kHz above the channel.
  const engine = new DspEngine(48_000, 2048);
  engine.configure({ mode: "USB", bandwidthHz: 2_700, offsetHz: -200_000, squelchDb: -120, agcMode: "off", decoderMode: "off" });
  const chunks = [];
  const block = 32_768;
  for (let start = 0; start < fsIn; start += block) {
    const n = Math.min(block, fsIn - start);
    const iq = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const ph = (2 * Math.PI * -199_000 * (start + i)) / fsIn;
      iq[2 * i] = 0.3 * Math.cos(ph);
      iq[2 * i + 1] = 0.3 * Math.sin(ph);
    }
    const res = engine.processBlock(iq, fsIn);
    assert.equal(res.metrics.audioRate, 48_000);
    chunks.push(res.audio);
  }
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  assert.ok(Math.abs(total - 48_000) <= 2, "sample count: " + total);
  const audio = new Float32Array(total);
  let pos = 0;
  for (const c of chunks) {
    audio.set(c, pos);
    pos += c.length;
  }
  // Measure frequency from rising zero crossings after filter startup.
  let first = -1;
  let last = -1;
  let cycles = 0;
  for (let i = 4801; i < audio.length; i++) {
    if (audio[i - 1] < 0 && audio[i] >= 0) {
      const at = i - 1 + -audio[i - 1] / (audio[i] - audio[i - 1]);
      if (first < 0) first = at;
      else cycles++;
      last = at;
    }
  }
  const measured = (cycles * 48_000) / (last - first);
  assert.ok(Math.abs(measured - 1000) <= 2, "measured tone: " + measured);

  for (const c of cases) {
    const e = new DspEngine(48_000, 2048);
    e.configure({
      mode: c.mode,
      centerFreqHz: c.center + 200_000,
      offsetHz: -200_000,
      squelchDb: -120,
      decoderMode: c.decoder,
      sstvMode: c.decoder === "sstv" ? "on" : "off",
      noaaMode: c.decoder === "noaa" ? "on" : "off",
    });
    const seen = {};
    const targets = {
      cw: e.cwDecoder,
      aprs: e.aprsDecoder,
      sstv: e.sstvDecoder,
      noaa: e.noaaDecoder,
      subtone: e.subtoneDetector,
    };
    for (const [name, target] of Object.entries(targets)) {
      const original = target.processAudio.bind(target);
      target.processAudio = (samples, rate) => {
        seen[name] = { rate, length: samples.length };
        return original(samples, rate);
      };
    }
    const iq = new Float32Array(32768 * 2);
    for (let i = 0; i < 32768; i++) {
      const ph = (2 * Math.PI * -200_000 * i) / fsIn;
      iq[2 * i] = 0.3 * Math.cos(ph);
      iq[2 * i + 1] = 0.3 * Math.sin(ph);
    }
    e.processBlock(iq, fsIn);
    assert.equal(seen[c.decoder]?.rate, 48_000, c.decoder + " receives 48 kHz");
    if (c.mode === "NFM") assert.equal(seen.subtone?.rate, 48_000, "CTCSS receives 48 kHz");
  }

  // WFM audio is resampled too, while its multiplex tap remains at the IF rate.
  const wfm = new DspEngine();
  wfm.configure({ mode: "WFM", decoderMode: "off", squelchDb: -120 });
  let wfmCount = 0;
  for (let b = 0; b < 10; b++) {
    const iq = new Float32Array(200_000 * 2);
    for (let i = 0; i < 200_000; i++) iq[2 * i] = 0.2;
    // Centered WFM preserves the stationary demodulation carrier.
    wfmCount += wfm.processBlock(iq, fsIn).audio.length;
  }
  assert.ok(Math.abs(wfmCount - 48_000) <= 2, "WFM sample count: " + wfmCount);

  const r = new LinearResampler();
  const same = new Float32Array([0, 0.1, 0.2]);
  assert.equal(r.process(same, 48_000, 48_000), same, "exact rate bypasses resampling");

  const signal = new Float32Array(4000);
  for (let i = 0; i < signal.length; i++) signal[i] = Math.sin((2 * Math.PI * 1000 * i) / (2_000_000 / 42));
  const whole = new LinearResampler().process(signal, 2_000_000 / 42, 48_000);
  const split = new LinearResampler();
  const joined = [];
  for (let i = 0; i < signal.length; ) {
    const n = Math.min(signal.length - i, 1 + (i % 97));
    joined.push(...split.process(signal.subarray(i, i + n), 2_000_000 / 42, 48_000));
    i += n;
  }
  assert.equal(joined.length, whole.length);
  for (let i = 0; i < whole.length; i++) {
    assert.ok(Math.abs(joined[i] - whole[i]) < 1e-5, "block continuity at " + i);
  }
});

test("IQ DC removal suppresses a large center DC spike and preserves off-center signals and weak ADS-B", () => {
  const fsIn = 2_000_000;
  let seed = 12345;
  const noise = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed / 4294967296 - 0.5) * 0.02;
  };
  const makeBlock = (tone = false) => {
    const iq = new Float32Array(16384 * 2);
    for (let i = 0; i < 16384; i++) {
      const ph = (2 * Math.PI * -200_000 * i) / fsIn;
      iq[2 * i] = 0.25 + noise() + (tone ? 0.2 * Math.cos(ph) : 0);
      iq[2 * i + 1] = 0.25 + noise() + (tone ? 0.2 * Math.sin(ph) : 0);
    }
    return iq;
  };

  for (const offsetHz of [-200_000]) {
    const enabled = new DspEngine();
    const disabled = new DspEngine();
    enabled.configure({ mode: "NFM", offsetHz });
    disabled.configure({ mode: "NFM", offsetHz, dcRemove: false });
    assert.equal(enabled.dcRemove, true);
    let on;
    let off;
    for (let b = 0; b < 4; b++) {
      const iq = makeBlock();
      on = enabled.processBlock(iq, fsIn);
      off = disabled.processBlock(iq, fsIn);
      assert.ok(on.metrics.channelSnrDb < 6, "empty channel SNR " + on.metrics.channelSnrDb);
    }
    const center = 1024;
    assert.ok(off.spectrumDb[center] - on.spectrumDb[center] > 30, "center DC spike suppressed in spectrum");

    const signal = enabled.processBlock(makeBlock(true), fsIn);
    assert.ok(signal.metrics.channelSnrDb > 20, "off-center signal preserved: " + signal.metrics.channelSnrDb);
  }

  // A residual DC spike centered on the channel is removed from the spectrum.
  const centered = new DspEngine();
  centered.configure({ mode: "AM" });
  const dcBlock = makeBlock();
  const original = Float32Array.from(dcBlock);
  centered.processBlock(dcBlock, fsIn);
  assert.deepEqual(dcBlock, original, "caller IQ buffer is not mutated");

  centered.configure({ tuneSeq: 1, centerFreqHz: 120_000_000 });
  assert.equal(centered._dcReady, false);
  centered.processBlock(dcBlock, fsIn);
  assert.equal(centered._dcReady, true);
  centered.reset();
  assert.equal(centered._dcReady, false);

  const adsb = new DspEngine();
  adsb.configure({ mode: "AM", centerFreqHz: 1_090_000_000, adsbEnabled: true });
  const burst = generateAdsbIqBurst(encodeAdsbDf17({ icao: 0xe48abc, kind: "identification", callsign: "TAM1234" }), { amp: 0.1 });
  const block = makeBlock(); // the DC offset is over three times the pulse height
  for (let i = 0; i < burst.length; i++) block[8000 + i] += burst[i];
  assert.equal(adsb.processBlock(block, fsIn).decoded.adsbFrames.length, 1);
});

test("Strong stations next to the tuned channel do not leak into NFM or WFM", () => {
  const level = (mode, bandwidthHz, sampleRate, deltaHz) => {
    const demod = new SdrDemodulator(48_000);
    demod.setMode(mode);
    demod.setBandwidthHz(bandwidthHz);
    demod.setOffsetHz(100_000);
    demod.setSquelchDb(-140);
    const step = (2 * Math.PI * (100_000 + deltaHz)) / sampleRate;
    let phase = 0;
    let signalDb = 0;
    for (let block = 0; block < 4; block++) {
      const iq = new Float32Array(32_768);
      for (let i = 0; i < iq.length; i += 2) {
        iq[i] = 0.3 * Math.cos(phase);
        iq[i + 1] = 0.3 * Math.sin(phase);
        phase += step;
      }
      signalDb = demod.process(iq, sampleRate).signalDb;
    }
    return signalDb;
  };
  for (const [mode, bw, rate, neighbors] of [
    ["NFM", 12_500, 2_000_000, [25_000, 47_619, 52_000, 95_238]],
    ["NFM", 12_500, 1_024_000, [25_000, 48_762, 97_524]],
    ["WFM", 180_000, 2_000_000, [200_000, 250_000, 400_000]],
    ["WFM", 180_000, 1_024_000, [200_000, 256_000, 400_000]],
  ]) {
    const tuned = level(mode, bw, rate, 0);
    assert.ok(Math.abs(tuned - 20 * Math.log10(0.3)) < 0.5, `${mode} passband ${tuned}`);
    for (const d of neighbors) {
      const rejection = tuned - level(mode, bw, rate, d);
      assert.ok(rejection > 60, `${mode} @ ${rate}: ${d} Hz away only ${rejection.toFixed(1)} dB down`);
    }
  }
});

test("Decimating filter output does not depend on how the input is split into blocks", () => {
  const iq = new Float32Array(40_000);
  for (let i = 0; i < iq.length; i++) iq[i] = Math.sin(i * i * 1e-5) * 0.4;
  const run = (sizes) => {
    const demod = new SdrDemodulator(48_000);
    demod.setMode("AM");
    demod.setSquelchDb(-140);
    const out = [];
    let pos = 0;
    for (let k = 0; pos < iq.length; k++) {
      const n = Math.min(iq.length - pos, sizes[k % sizes.length]);
      out.push(...demod.process(iq.subarray(pos, pos + n), 2_000_000).audio);
      pos += n;
    }
    return out;
  };
  assert.deepEqual(run([40_000]), run([10, 3_000, 82, 7_778]));
});
