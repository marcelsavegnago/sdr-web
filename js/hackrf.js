// HackRF One WebUSB driver — STRICTLY RX-ONLY (OFF = 0, RECEIVE = 1)
// Receive-only module: only OFF (0) and RECEIVE (1) transceiver modes are implemented.

import { t } from "./i18n.js";
import { correctedHz } from "./ppm.js";
import { blocksFor, streamBulkIn } from "./usb-stream.js";

const RX_QUEUE_MIN = 16; // 16 x 64 KiB = 1 MiB in flight, the same total as libhackrf
const RX_QUEUE_SEC = 0.25; // of signal: 4 MiB at 8 MSPS, within the 16 MiB that Linux allows

export const HACKRF_USB_FILTERS = Object.freeze([
  Object.freeze({ vendorId: 0x1d50, productId: 0x6089 }),
]);

export const HACKRF_REQUESTS = Object.freeze({
  SET_TRANSCEIVER_MODE: 1,
  SAMPLE_RATE_SET: 6,
  BASEBAND_FILTER_BANDWIDTH_SET: 7,
  BOARD_ID_READ: 14,
  VERSION_STRING_READ: 15,
  SET_FREQ: 16,
  AMP_ENABLE: 17,
  SET_LNA_GAIN: 19,
  SET_VGA_GAIN: 20,
  ANTENNA_ENABLE: 23, // 3.3 V (50 mA at most) on the antenna port
  GET_M0_STATE: 41, // read-only: buffer health of the current reception
});

export const HACKRF_TRANSCEIVER_MODE = Object.freeze({
  OFF: 0,
  RECEIVE: 1,
});

export const BASEBAND_FILTER_BW_TABLE = Object.freeze([
  1750000, 2500000, 3500000, 5000000, 5500000, 6000000, 7000000, 8000000,
  9000000, 10000000, 12000000, 14000000, 15000000, 20000000, 24000000, 28000000,
]);

export const HACKRF_MIN_FREQ_HZ = 1_000_000;
export const HACKRF_MAX_FREQ_HZ = 6_000_000_000;
export const HACKRF_DEFAULT_SAMPLE_RATE = 2_000_000;

/** Parse the firmware's streaming state (struct m0_state, 40 bytes little-endian). */
export function parseM0State(bytes) {
  if (bytes.byteLength < 40) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { overruns: view.getUint32(16, true), longestBytes: view.getUint32(20, true) };
}

export function encodeSetFreqPayload(freqHz) {
  const clamped = Math.max(HACKRF_MIN_FREQ_HZ, Math.min(HACKRF_MAX_FREQ_HZ, Math.round(freqHz)));
  const freqMHz = Math.floor(clamped / 1_000_000);
  const freqHzRest = clamped - freqMHz * 1_000_000;
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  view.setUint32(0, freqMHz >>> 0, true);
  view.setUint32(4, freqHzRest >>> 0, true);
  return new Uint8Array(buf);
}

export function encodeSampleRatePayload(sampleRateHz, divider = 1) {
  const rate = Math.max(1_000_000, Math.min(20_000_000, Math.round(sampleRateHz)));
  const div = Math.max(1, Math.round(divider));
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  view.setUint32(0, rate >>> 0, true);
  view.setUint32(4, div >>> 0, true);
  return new Uint8Array(buf);
}

export function computeBasebandFilterBw(sampleRateHz) {
  const target = sampleRateHz * 0.75;
  for (const bw of BASEBAND_FILTER_BW_TABLE) {
    if (bw >= target) return bw;
  }
  return BASEBAND_FILTER_BW_TABLE[BASEBAND_FILTER_BW_TABLE.length - 1];
}

export function encodeBasebandFilterBwParams(bwHz) {
  const bw = Math.round(bwHz) >>> 0;
  return {
    value: bw & 0xffff,
    index: (bw >>> 16) & 0xffff,
  };
}

export function clampLnaGain(gainDb) {
  const g = Math.max(0, Math.min(40, Math.round(gainDb / 8) * 8));
  return g;
}

export function clampVgaGain(gainDb) {
  const g = Math.max(0, Math.min(62, Math.round(gainDb / 2) * 2));
  return g;
}

export function int8ToFloat32IQ(bytes) {
  const len = bytes.length & ~1;
  const iq = new Float32Array(len);
  let clipped = 0;
  for (let i = 0; i < len; i++) {
    const v = bytes[i] > 127 ? bytes[i] - 256 : bytes[i];
    if (v >= 127 || v <= -127) clipped++;
    iq[i] = v / 128;
  }
  return { iq, clipRatio: len > 0 ? clipped / len : 0 };
}

export class HackRFDevice {
  constructor(usbDevice) {
    this.device = usbDevice;
    this.type = "hackrf";
    this.name = "HackRF One";
    this.sampleRate = HACKRF_DEFAULT_SAMPLE_RATE;
    this.frequency = 99_500_000;
    this.ppm = 0;
    this.lnaGain = 24;
    this.vgaGain = 20;
    this.ampEnabled = false;
    this.antennaPower = false; // never on by itself: it can damage what is connected
    this.boardId = null;
    this.version = "";
    this._running = false;
    this._loopPromise = null;
    this._opened = false;
  }

  static async requestDevice() {
    if (!("usb" in navigator)) {
      throw new Error(t("WebUSB não disponível neste navegador."));
    }
    const usbDevice = await navigator.usb.requestDevice({
      filters: HACKRF_USB_FILTERS,
    });
    return new HackRFDevice(usbDevice);
  }

  async _controlOut(request, value = 0, index = 0, data = undefined) {
    const res = await this.device.controlTransferOut(
      {
        requestType: "vendor",
        recipient: "device",
        request,
        value,
        index,
      },
      data
    );
    if (res.status !== "ok") {
      throw new Error(t("{command} falhou (req={request}, status={status})", { command: "HackRF controlTransferOut", request, status: res.status }));
    }
    return res;
  }

  async _controlIn(request, length, value = 0, index = 0) {
    const res = await this.device.controlTransferIn(
      {
        requestType: "vendor",
        recipient: "device",
        request,
        value,
        index,
      },
      length
    );
    if (res.status !== "ok" || !res.data) {
      throw new Error(t("{command} falhou (req={request}, status={status})", { command: "HackRF controlTransferIn", request, status: res.status }));
    }
    return new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
  }

  async open() {
    if (this._closePromise) {
      await this._closePromise;
    }
    if (!this.device.opened) {
      await this.device.open();
    }
    if (!this.device.configuration) {
      await this.device.selectConfiguration(1);
    }
    if (!this.device.configuration?.interfaces?.[0]?.claimed) {
      try {
        await this.device.claimInterface(0);
      } catch (cause) {
        throw new Error(t("Não foi possível assumir a interface USB do HackRF. Feche/pare outros programas usando o rádio ou reconecte o cabo USB e tente novamente."), { cause });
      }
    }
    this._opened = true;

    try {
      const boardBytes = await this._controlIn(HACKRF_REQUESTS.BOARD_ID_READ, 1);
      this.boardId = boardBytes[0];
    } catch {
      this.boardId = null;
    }

    try {
      const verBytes = await this._controlIn(HACKRF_REQUESTS.VERSION_STRING_READ, 255);
      this.version = new TextDecoder().decode(verBytes).replace(/\0+$/g, "").trim();
    } catch {
      this.version = "";
    }

    await this.setTransceiverMode(HACKRF_TRANSCEIVER_MODE.OFF);
    await this.setSampleRate(this.sampleRate);
    await this.setAmpEnable(this.ampEnabled);
    await this.setLnaGain(this.lnaGain);
    await this.setVgaGain(this.vgaGain);
    await this.setFrequency(this.frequency);
  }

  async setTransceiverMode(mode) {
    if (mode !== HACKRF_TRANSCEIVER_MODE.OFF && mode !== HACKRF_TRANSCEIVER_MODE.RECEIVE) {
      throw new Error(t("Modo não permitido: este receptor é estritamente RX-only (OFF ou RECEIVE)."));
    }
    await this._controlOut(HACKRF_REQUESTS.SET_TRANSCEIVER_MODE, mode, 0);
  }

  async setSampleRate(sampleRateHz) {
    const rate = Math.max(1_000_000, Math.min(20_000_000, Math.round(sampleRateHz)));
    const payload = encodeSampleRatePayload(rate, 1);
    await this._controlOut(HACKRF_REQUESTS.SAMPLE_RATE_SET, 0, 0, payload);
    this.sampleRate = rate;

    const bw = computeBasebandFilterBw(rate);
    const { value, index } = encodeBasebandFilterBwParams(bw);
    await this._controlOut(HACKRF_REQUESTS.BASEBAND_FILTER_BANDWIDTH_SET, value, index);
  }

  async setFrequency(freqHz) {
    const clamped = Math.max(HACKRF_MIN_FREQ_HZ, Math.min(HACKRF_MAX_FREQ_HZ, Math.round(freqHz)));
    const payload = encodeSetFreqPayload(correctedHz(clamped, this.ppm));
    await this._controlOut(HACKRF_REQUESTS.SET_FREQ, 0, 0, payload);
    this.frequency = clamped;
  }

  async setPpm(ppm) {
    this.ppm = ppm;
    await this.setFrequency(this.frequency);
  }

  /** USB API version in BCD, as in 0x0107. */
  get apiVersion() {
    const d = this.device;
    return ((d.deviceVersionMajor || 0) << 8) | ((d.deviceVersionMinor || 0) << 4) | (d.deviceVersionSubminor || 0);
  }

  /** Overruns counted by the firmware since reception started, or null on older firmware. */
  async readRxHealth() {
    if (this.apiVersion < 0x0106) return null;
    return parseM0State(await this._controlIn(HACKRF_REQUESTS.GET_M0_STATE, 40));
  }

  async setAmpEnable(enabled) {
    const val = enabled ? 1 : 0;
    await this._controlOut(HACKRF_REQUESTS.AMP_ENABLE, val, 0);
    this.ampEnabled = Boolean(enabled);
  }

  /** Power for an active antenna. The firmware itself turns it off when reception stops. */
  async setAntennaPower(enabled) {
    if (enabled && !this._running) throw new Error(t("A alimentação de antena só pode ser ligada durante a recepção."));
    await this._controlOut(HACKRF_REQUESTS.ANTENNA_ENABLE, enabled ? 1 : 0, 0);
    this.antennaPower = Boolean(enabled);
  }

  async setLnaGain(gainDb) {
    const g = clampLnaGain(gainDb);
    await this._controlIn(HACKRF_REQUESTS.SET_LNA_GAIN, 1, 0, g);
    this.lnaGain = g;
  }

  async setVgaGain(gainDb) {
    const g = clampVgaGain(gainDb);
    await this._controlIn(HACKRF_REQUESTS.SET_VGA_GAIN, 1, 0, g);
    this.vgaGain = g;
  }

  async startRx(onSamples, onError) {
    if (this._running) return;
    const stopCount = this._stopCount || 0;
    await this.setTransceiverMode(HACKRF_TRANSCEIVER_MODE.RECEIVE);
    if ((this._stopCount || 0) !== stopCount) {
      // A stop was requested while the RECEIVE command was in flight.
      if (this.device?.opened) {
        try { await this.setTransceiverMode(HACKRF_TRANSCEIVER_MODE.OFF); } catch {}
      }
      return;
    }
    this._running = true;

    const transferBytes = 65536; // 32768 I/Q pairs (~16.4 ms @ 2 MSPS)
    const session = (this._rxSession = {});
    this._loopPromise = streamBulkIn({
      device: this.device,
      endpoint: 1,
      transferBytes,
      queueDepth: () => blocksFor(RX_QUEUE_SEC, this.sampleRate, transferBytes / 2, RX_QUEUE_MIN),
      isActive: () => this._running && this._rxSession === session,
      onData: (bytes) => {
        const { iq, clipRatio } = int8ToFloat32IQ(bytes);
        onSamples(iq, this.sampleRate, clipRatio);
      },
      onError,
    });
  }

  async stopRx() {
    this._running = false;
    this._stopCount = (this._stopCount || 0) + 1;

    // Stop the radio first so pending bulk IN transfers can finish.
    if (this._opened && this.device?.opened) {
      if (this.antennaPower) {
        try { await this.setAntennaPower(false); } catch {}
      }
      try {
        await this.setTransceiverMode(HACKRF_TRANSCEIVER_MODE.OFF);
      } catch {
        // ignore during disconnect
      }
    }

    if (this._loopPromise) {
      let timer;
      try {
        await Promise.race([
          this._loopPromise,
          new Promise((r) => { timer = setTimeout(r, 500); }),
        ]);
      } catch {
        // ignore
      } finally {
        clearTimeout(timer);
      }
      this._loopPromise = null;
    }

    if (this._opened && this.device?.opened) {
      try { await this.device.clearHalt("in", 1); } catch {}
    }
  }

  close() {
    if (!this._closePromise) {
      const closing = this._close().finally(() => {
        if (this._closePromise === closing) this._closePromise = null;
      });
      this._closePromise = closing;
    }
    return this._closePromise;
  }

  async _close() {
    try {
      await this.stopRx();
    } catch {
      // continue releasing the device
    }
    try {
      if (this.device && this.device.opened) {
        try {
          await this.device.releaseInterface(0);
        } catch {
          // Reset only if this receiver claimed the interface; never reset a
          // radio held by another program after a failed claim.
          if (this._opened) {
            try { await this.device.reset(); } catch {}
          }
        }
        try {
          await this.device.close();
        } catch {
          // ignore
        }
      }
    } finally {
      this._opened = false;
    }
  }
}
