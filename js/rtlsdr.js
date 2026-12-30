// RTL-SDR (RTL2832U + R820T/R820T2) WebUSB driver — RX-only

import { t } from "./i18n.js";
import { correctedHz } from "./ppm.js";
import { streamBulkIn } from "./usb-stream.js";

const RX_QUEUE_DEPTH = 12; // 12 x 64 KiB in flight (~380 ms @ 1.024 MSPS)

export const RTLSDR_USB_FILTERS = Object.freeze([
  Object.freeze({ vendorId: 0x0bda, productId: 0x2838 }),
  Object.freeze({ vendorId: 0x0bda, productId: 0x2832 }),
]);

export const RTLSDR_MIN_FREQ_HZ = 24_000_000;
export const RTLSDR_MAX_FREQ_HZ = 1_766_000_000;
export const RTLSDR_DEFAULT_SAMPLE_RATE = 1_024_000;

const XTAL_FREQ = 28_800_000;
const R820T_IF_FREQ = 3_570_000;
const R820T_I2C_ADDR = 0x34;

// Register blocks
const DEMOD_BLOCK = 0;
const USB_BLOCK = 1;
const SYS_BLOCK = 2;
const I2C_BLOCK = 6;

const USB_SYSCTL = 0x2000;
const USB_EPA_CTL = 0x2148;
const USB_EPA_MAXPKT = 0x2158;
const SYS_DEMOD_CTL = 0x3000;
const SYS_DEMOD_CTL_1 = 0x300b;

const R820T_INIT_REGS = new Uint8Array([
  0x83, 0x32, 0x75, 0xc0, 0x40, 0xd6, 0x6c, 0xf5, 0x63, 0x75, 0x68, 0x6c,
  0x83, 0x80, 0x00, 0x0f, 0x00, 0xc0, 0x30, 0x48, 0xcc, 0x60, 0x00, 0x54,
  0xae, 0x4a, 0xc0,
]);

// R820T/R820T2 gain steps in tenths of dB
export const R820T_GAINS_DB = Object.freeze([
  0.0, 0.9, 1.4, 2.7, 3.7, 7.7, 8.7, 12.5, 14.4, 15.7, 16.6, 19.7, 20.7, 22.9,
  25.4, 28.0, 29.7, 32.8, 33.8, 36.4, 37.2, 38.6, 40.2, 42.1, 43.4, 43.9, 44.5,
  48.0, 49.6,
]);

const R820T_LNA_GAIN_STEPS = [0, 9, 13, 40, 38, 13, 31, 22, 26, 31, 26, 14, 19, 5, 35, 13];
const R820T_MIXER_GAIN_STEPS = [0, 5, 10, 10, 19, 9, 10, 25, 17, 10, 8, 16, 13, 6, 3, -8];

// R820T RF input filter per LO frequency, from librtlsdr's r82xx freq_ranges:
// [start MHz, open drain (R23), RF mux/polyphase (R26), tracking filter band (R27)]
const R820T_RF_BANDS = [
  [0, 0x08, 0x02, 0xdf],
  [50, 0x08, 0x02, 0xbe],
  [55, 0x08, 0x02, 0x8b],
  [60, 0x08, 0x02, 0x7b],
  [65, 0x08, 0x02, 0x69],
  [70, 0x08, 0x02, 0x58],
  [75, 0x00, 0x02, 0x44],
  [90, 0x00, 0x02, 0x34],
  [110, 0x00, 0x02, 0x24],
  [140, 0x00, 0x02, 0x14],
  [180, 0x00, 0x02, 0x13],
  [250, 0x00, 0x02, 0x11],
  [280, 0x00, 0x02, 0x00],
  [310, 0x00, 0x41, 0x00],
  [588, 0x00, 0x40, 0x00],
];

export function r820tRfBand(loFreqHz) {
  const mhz = Math.floor(loFreqHz / 1_000_000);
  let band = R820T_RF_BANDS[0];
  for (const b of R820T_RF_BANDS) {
    if (mhz >= b[0]) band = b;
  }
  return { openDrain: band[1], rfMux: band[2], trackingFilter: band[3] };
}

// Default RTL2832U FIR coefficients
const FIR_DEFAULT = [
  -54, -36, -41, -40, -32, -14, 14, 53,
  101, 156, 215, 273, 327, 372, 404, 421,
];

function bitReverse8(x) {
  let r = 0;
  for (let i = 0; i < 8; i++) {
    r = (r << 1) | ((x >> i) & 1);
  }
  return r & 0xff;
}

export function uint8ToFloat32IQ(bytes) {
  const len = bytes.length & ~1;
  const iq = new Float32Array(len);
  let clipped = 0;
  for (let i = 0; i < len; i++) {
    const u = bytes[i];
    if (u === 0 || u === 255) clipped++;
    iq[i] = (u - 127.5) / 127.5;
  }
  return { iq, clipRatio: len > 0 ? clipped / len : 0 };
}

export class RTLSDRDevice {
  constructor(usbDevice) {
    this.device = usbDevice;
    this.type = "rtlsdr";
    this.name = "RTL-SDR (R820T/T2)";
    this.sampleRate = RTLSDR_DEFAULT_SAMPLE_RATE;
    this.frequency = 99_500_000;
    this.ppm = 0;
    this.autoGain = true;
    this.gainDb = 28.0;
    this._r820tRegs = new Uint8Array(32);
    this._running = false;
    this._loopPromise = null;
    this._opened = false;
  }

  static async requestDevice() {
    if (!("usb" in navigator)) {
      throw new Error(t("WebUSB não disponível neste navegador."));
    }
    const usbDevice = await navigator.usb.requestDevice({
      filters: RTLSDR_USB_FILTERS,
    });
    return new RTLSDRDevice(usbDevice);
  }

  async _writeReg(block, addr, val, len = 1) {
    const data = new Uint8Array(len);
    if (len === 1) {
      data[0] = val & 0xff;
    } else {
      data[0] = (val >> 8) & 0xff;
      data[1] = val & 0xff;
    }
    await this.device.controlTransferOut(
      {
        requestType: "vendor",
        recipient: "device",
        request: 0x00,
        value: addr,
        index: (block << 8) | 0x10,
      },
      data
    );
  }

  async _readReg(block, addr, len = 1) {
    const res = await this.device.controlTransferIn(
      {
        requestType: "vendor",
        recipient: "device",
        request: 0x00,
        value: addr,
        index: block << 8,
      },
      len
    );
    if (!res.data) return 0;
    const view = new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
    if (len === 1) return view[0];
    return (view[0] << 8) | view[1];
  }

  async _writeDemodReg(page, addr, val, len = 1) {
    const data = new Uint8Array(len);
    if (len === 1) {
      data[0] = val & 0xff;
    } else {
      data[0] = (val >> 8) & 0xff;
      data[1] = val & 0xff;
    }
    await this.device.controlTransferOut(
      {
        requestType: "vendor",
        recipient: "device",
        request: 0x00,
        value: (addr << 8) | 0x20,
        index: 0x10 | page,
      },
      data
    );
    await this._readDemodReg(0x0a, 0x01, 1);
  }

  async _readDemodReg(page, addr, len = 1) {
    const res = await this.device.controlTransferIn(
      {
        requestType: "vendor",
        recipient: "device",
        request: 0x00,
        value: (addr << 8) | 0x20,
        index: page,
      },
      len
    );
    if (!res.data) return 0;
    const view = new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
    return len === 1 ? view[0] : (view[0] << 8) | view[1];
  }

  async _setI2CRepeater(on) {
    await this._writeDemodReg(1, 0x01, on ? 0x18 : 0x10, 1);
  }

  async _i2cWrite(addr, bytes) {
    await this.device.controlTransferOut(
      {
        requestType: "vendor",
        recipient: "device",
        request: 0x00,
        value: addr,
        index: (I2C_BLOCK << 8) | 0x10,
      },
      bytes
    );
  }

  async _i2cRead(addr, len) {
    const res = await this.device.controlTransferIn(
      {
        requestType: "vendor",
        recipient: "device",
        request: 0x00,
        value: addr,
        index: I2C_BLOCK << 8,
      },
      len
    );
    if (!res.data) return new Uint8Array(len);
    return new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
  }

  async _r820tWriteReg(reg, val) {
    this._r820tRegs[reg] = val & 0xff;
    await this._i2cWrite(R820T_I2C_ADDR, new Uint8Array([reg, val & 0xff]));
  }

  async _r820tWriteRegMask(reg, val, mask) {
    const cur = this._r820tRegs[reg] || 0;
    const next = (cur & ~mask) | (val & mask);
    await this._r820tWriteReg(reg, next);
  }

  async _r820tInit() {
    await this._setI2CRepeater(true);
    // Write initial registers 0x05..0x1f
    for (let i = 0; i < R820T_INIT_REGS.length; i++) {
      this._r820tRegs[i + 5] = R820T_INIT_REGS[i];
    }
    const payload = new Uint8Array(R820T_INIT_REGS.length + 1);
    payload[0] = 0x05;
    payload.set(R820T_INIT_REGS, 1);
    await this._i2cWrite(R820T_I2C_ADDR, payload);

    // Set standard TV/SDR mode & IF filter
    await this._r820tWriteRegMask(0x0c, 0x00, 0x0f);
    await this._r820tWriteRegMask(0x13, 49, 0x3f); // 8 MHz default filter
    await this._r820tWriteRegMask(0x0a, 0x10, 0x10);
    await this._r820tWriteRegMask(0x0b, 0x6b, 0xef);
    await this._r820tWriteRegMask(0x07, 0x00, 0x10);
    await this._r820tWriteRegMask(0x06, 0x10, 0x30);
    await this._r820tWriteRegMask(0x1e, 0x40, 0x60);
    await this._r820tWriteRegMask(0x05, 0x00, 0x80);
    await this._r820tWriteRegMask(0x1f, 0x00, 0x80);
    await this._r820tWriteRegMask(0x0f, 0x00, 0x80);
    await this._r820tWriteRegMask(0x19, 0x60, 0x60);
    await this._r820tWriteRegMask(0x1d, 0xe5, 0xc7);
    await this._r820tWriteRegMask(0x1c, 0x24, 0xf8);
    await this._r820tWriteRegMask(0x0d, 0x53, 0xff);
    await this._r820tWriteRegMask(0x0e, 0x75, 0xff);
    await this._r820tWriteRegMask(0x05, 0x00, 0x60);
    await this._r820tWriteRegMask(0x06, 0x00, 0x08);
    await this._r820tWriteRegMask(0x11, 0x38, 0x08);
    await this._r820tWriteRegMask(0x17, 0x30, 0x30);
    await this._r820tWriteRegMask(0x0a, 0x40, 0x60);
    await this._r820tWriteRegMask(0x1d, 0x00, 0x38);
    await this._r820tWriteRegMask(0x1c, 0x00, 0x04);
    await this._r820tWriteRegMask(0x06, 0x00, 0x40);
    await this._r820tWriteRegMask(0x1a, 0x30, 0x30);
    await this._r820tWriteRegMask(0x1d, 0x18, 0x38);
    await this._r820tWriteRegMask(0x1c, 0x24, 0x04);
    await this._r820tWriteRegMask(0x1e, 0x0d, 0x1f);
    await this._r820tWriteRegMask(0x1a, 0x20, 0x30);
    await this._setI2CRepeater(false);
  }

  // Select the RF input filter for the LO frequency (r82xx_set_mux in librtlsdr).
  async _r820tSetMux(loFreqHz) {
    const { openDrain, rfMux, trackingFilter } = r820tRfBand(loFreqHz);
    await this._r820tWriteRegMask(0x17, openDrain, 0x08);
    await this._r820tWriteRegMask(0x1a, rfMux, 0xc3);
    await this._r820tWriteReg(0x1b, trackingFilter);
    await this._r820tWriteRegMask(0x10, 0x00, 0x0b); // crystal: high drive, 0 pF
    await this._r820tWriteRegMask(0x08, 0x00, 0x3f);
    await this._r820tWriteRegMask(0x09, 0x00, 0x3f);
  }

  async _r820tSetPll(freqHz) {
    const loFreq = freqHz + R820T_IF_FREQ;
    const pllRef = XTAL_FREQ;
    const vcoMin = 1_770_000_000;
    const vcoMax = vcoMin * 2;

    let mixDiv = 2;
    let divNum = 0;
    while (mixDiv <= 64) {
      if (loFreq * mixDiv >= vcoMin && loFreq * mixDiv < vcoMax) {
        let divBuf = mixDiv;
        while (divBuf > 2) {
          divBuf >>= 1;
          divNum++;
        }
        break;
      }
      mixDiv <<= 1;
    }

    await this._r820tWriteRegMask(0x10, (divNum << 5) & 0xe0, 0xe0);

    const vcoFreq = loFreq * mixDiv;
    const nint = Math.floor(vcoFreq / (2 * pllRef));
    const vcoFra = vcoFreq - 2 * pllRef * nint;

    const ni = Math.floor((nint - 13) / 4);
    const si = (nint - 13) - 4 * ni;
    await this._r820tWriteReg(0x14, (ni + (si << 6)) & 0xff);

    if (vcoFra === 0) {
      await this._r820tWriteRegMask(0x12, 0x08, 0x08);
    } else {
      await this._r820tWriteRegMask(0x12, 0x00, 0x08);
    }

    const sdm = Math.round((vcoFra * 65536) / (2 * pllRef)) & 0xffff;
    await this._r820tWriteReg(0x16, (sdm >> 8) & 0xff);
    await this._r820tWriteReg(0x15, sdm & 0xff);

    // Enable PLL auto-tune
    await this._r820tWriteRegMask(0x1a, 0x08, 0x08);
    await this._r820tWriteRegMask(0x12, 0x80, 0xe0);

    // Wait briefly for PLL lock
    for (let i = 0; i < 6; i++) {
      const data = await this._i2cRead(R820T_I2C_ADDR, 3);
      if ((bitReverse8(data[2]) & 0x40) !== 0) break;
      await new Promise((r) => setTimeout(r, 5));
    }
    await this._r820tWriteRegMask(0x1a, 0x00, 0x08);
  }

  async _setIfFreq(ifFreq) {
    const freq = -Math.round((ifFreq * (1 << 22)) / XTAL_FREQ);
    await this._writeDemodReg(1, 0x19, (freq >> 16) & 0x3f, 1);
    await this._writeDemodReg(1, 0x1a, (freq >> 8) & 0xff, 1);
    await this._writeDemodReg(1, 0x1b, freq & 0xff, 1);
  }

  async _initBaseband() {
    await this._writeReg(USB_BLOCK, USB_SYSCTL, 0x09, 1);
    await this._writeReg(USB_BLOCK, USB_EPA_MAXPKT, 0x0002, 2);
    await this._writeReg(USB_BLOCK, USB_EPA_CTL, 0x1002, 2);

    await this._writeReg(SYS_BLOCK, SYS_DEMOD_CTL_1, 0x22, 1);
    await this._writeReg(SYS_BLOCK, SYS_DEMOD_CTL, 0xe8, 1);

    // Reset demod
    await this._writeDemodReg(1, 0x01, 0x14, 1);
    await this._writeDemodReg(1, 0x01, 0x10, 1);

    // Disable spectrum inversion & adjacent channel rejection
    await this._writeDemodReg(1, 0x15, 0x00, 1);
    await this._writeDemodReg(1, 0x16, 0x0000, 2);

    // Clear DDC shift registers
    for (let i = 0; i < 6; i++) {
      await this._writeDemodReg(1, 0x16 + i, 0x00, 1);
    }

    // Set default FIR coefficients
    const fir = new Uint8Array(20);
    for (let i = 0; i < 8; i++) {
      fir[i] = FIR_DEFAULT[i] & 0xff;
    }
    for (let i = 0; i < 8; i += 2) {
      const val0 = FIR_DEFAULT[8 + i];
      const val1 = FIR_DEFAULT[8 + i + 1];
      fir[8 + (i * 3) / 2] = (val0 >> 4) & 0xff;
      fir[8 + (i * 3) / 2 + 1] = ((val0 << 4) & 0xf0) | ((val1 >> 8) & 0x0f);
      fir[8 + (i * 3) / 2 + 2] = val1 & 0xff;
    }
    for (let i = 0; i < fir.length; i++) {
      await this._writeDemodReg(1, 0x1c + i, fir[i], 1);
    }

    // Enable SDR mode, disable DAGC
    await this._writeDemodReg(0, 0x19, 0x05, 1);
    await this._writeDemodReg(1, 0x93, 0xf0, 1);
    await this._writeDemodReg(1, 0x94, 0x0f, 1);
    await this._writeDemodReg(1, 0x11, 0x00, 1);
    await this._writeDemodReg(1, 0x04, 0x00, 1);
    await this._writeDemodReg(0, 0x61, 0x60, 1);
    await this._writeDemodReg(0, 0x06, 0x80, 1);
    await this._writeDemodReg(1, 0xb1, 0x1b, 1);
    await this._writeDemodReg(0, 0x0d, 0x83, 1);

    // Enable zero-IF / R820T IF mode
    await this._writeDemodReg(1, 0xb1, 0x1a, 1);
    await this._writeDemodReg(0, 0x08, 0x4d, 1);
    await this._setIfFreq(R820T_IF_FREQ);
    await this._writeDemodReg(1, 0x15, 0x01, 1);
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
        throw new Error(t("Não foi possível assumir a interface USB do RTL-SDR. Feche/pare outros programas usando o rádio ou reconecte o cabo USB e tente novamente."), { cause });
      }
    }
    this._opened = true;

    await this._initBaseband();
    await this._r820tInit();
    await this.setSampleRate(this.sampleRate);
    await this.setAutoGain(this.autoGain);
    if (!this.autoGain) {
      await this.setGain(this.gainDb);
    }
    await this.setFrequency(this.frequency);
  }

  async setSampleRate(sampleRateHz) {
    const rate = Math.max(225_001, Math.min(3_200_000, Math.round(sampleRateHz)));
    const rsampRatio = Math.floor((XTAL_FREQ * (1 << 22)) / rate) & 0x0ffffffc;
    const realRate = (XTAL_FREQ * (1 << 22)) / rsampRatio;

    await this._writeDemodReg(1, 0x9f, (rsampRatio >> 16) & 0xffff, 2);
    await this._writeDemodReg(1, 0xa1, rsampRatio & 0xffff, 2);
    await this._writeDemodReg(1, 0x01, 0x14, 1);
    await this._writeDemodReg(1, 0x01, 0x10, 1);
    this.sampleRate = Math.round(realRate);
  }

  async setFrequency(freqHz) {
    const clamped = Math.max(RTLSDR_MIN_FREQ_HZ, Math.min(RTLSDR_MAX_FREQ_HZ, Math.round(freqHz)));
    const hw = Math.round(correctedHz(clamped, this.ppm));
    await this._setI2CRepeater(true);
    await this._r820tSetMux(hw + R820T_IF_FREQ);
    await this._r820tSetPll(hw);
    await this._setI2CRepeater(false);
    this.frequency = clamped;
  }

  async setPpm(ppm) {
    this.ppm = ppm;
    await this.setFrequency(this.frequency);
  }

  async setAutoGain(enabled) {
    this.autoGain = Boolean(enabled);
    await this._setI2CRepeater(true);
    if (this.autoGain) {
      await this._r820tWriteRegMask(0x05, 0x00, 0x10); // LNA auto
      await this._r820tWriteRegMask(0x07, 0x10, 0x10); // Mixer auto
      await this._r820tWriteRegMask(0x0c, 0x0b, 0x9f); // VGA default
    } else {
      await this._r820tWriteRegMask(0x05, 0x10, 0x10); // LNA manual
      await this._r820tWriteRegMask(0x07, 0x00, 0x10); // Mixer manual
      await this._r820tWriteRegMask(0x0c, 0x08, 0x9f); // VGA fixed
    }
    await this._setI2CRepeater(false);
  }

  async setGainMode(manual) {
    await this.setAutoGain(!manual);
  }

  async setGain(gainDb) {
    this.gainDb = Math.max(0, Math.min(49.6, Number(gainDb) || 0));
    if (this.autoGain) return;
    const targetTenths = Math.round(this.gainDb * 10);
    let total = 0;
    let lnaIdx = 0;
    let mixIdx = 0;
    for (let i = 0; i < 15; i++) {
      if (total >= targetTenths) break;
      total += R820T_LNA_GAIN_STEPS[++lnaIdx];
      if (total >= targetTenths) break;
      total += R820T_MIXER_GAIN_STEPS[++mixIdx];
    }
    await this._setI2CRepeater(true);
    await this._r820tWriteRegMask(0x05, lnaIdx & 0x0f, 0x0f);
    await this._r820tWriteRegMask(0x07, mixIdx & 0x0f, 0x0f);
    await this._setI2CRepeater(false);
  }

  async startRx(onSamples, onError) {
    if (this._running) return;
    // Reset USB endpoint buffer
    await this._writeReg(USB_BLOCK, USB_EPA_CTL, 0x1002, 2);
    await this._writeReg(USB_BLOCK, USB_EPA_CTL, 0x0000, 2);

    this._running = true;
    const transferBytes = 65536; // 32768 I/Q pairs (~32 ms @ 1.024 MSPS)
    const session = (this._rxSession = {});
    this._loopPromise = streamBulkIn({
      device: this.device,
      endpoint: 1,
      transferBytes,
      queueDepth: () => RX_QUEUE_DEPTH,
      isActive: () => this._running && this._rxSession === session,
      onData: (bytes) => {
        const { iq, clipRatio } = uint8ToFloat32IQ(bytes);
        onSamples(iq, this.sampleRate, clipRatio);
      },
      onError,
    });
  }

  async stopRx() {
    this._running = false;
    if (this._loopPromise) {
      let timer;
      try {
        await Promise.race([
          this._loopPromise,
          new Promise((r) => { timer = setTimeout(r, 800); }),
        ]);
      } catch {
        // ignore
      } finally {
        clearTimeout(timer);
      }
      this._loopPromise = null;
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
        if (this._opened) {
          try { await this.device.clearHalt("in", 1); } catch {}
        }
        try {
          await this.device.releaseInterface(0);
        } catch {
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
