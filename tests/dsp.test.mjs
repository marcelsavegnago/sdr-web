import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { FFT, SdrDemodulator, DspEngine, dbfsToSUnits, MODE_CONFIG, clampBandwidth } from "../js/dsp.js";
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
    pending: null,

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
        if (setup.value === HACKRF_TRANSCEIVER_MODE.OFF && this.pending && !this.hangTransfer) {
          const resolve = this.pending;
          this.pending = null;
          resolve({ status: "ok", data: new DataView(new ArrayBuffer(0)) });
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
      return new Promise((resolve) => { this.pending = resolve; });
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
  const res = engine.processBlock(iq, 1_024_000, 0.01);
  assert.equal(res.spectrumDb.length, 2048);
  assert.equal(res.peakDb.length, 2048);
  assert.ok(res.audio.length > 500);
  assert.equal(typeof res.metrics.dspMs, "number");
  assert.equal(res.metrics.sUnits.sValue, 9);
  assert.ok(Math.abs(res.metrics.clipPct - 1.0) < 0.001);
});
