// Synthetic IQ Demo Device — tests all 6 modes (WFM+RDS, NFM+APRS, AM, USB, LSB, CW) without USB hardware
import {
  encodeAx25AprsFrame,
  generateAfsk1200Audio,
  Rds57kModulator,
} from "./decoders.js";
import { encodeAdsbDf17, generateAdsbIqBurst, DEFAULT_RADAR_REF } from "./adsb.js";
import { encodeAcarsFrame, generateAcarsAudio } from "./acars.js";
import { AIS_CHANNELS, encodeAisPosition, encodeAisStatic, generateAisSignal } from "./ais.js";
import { encodeRs41Frame, generateRs41Signal } from "./rs41.js";
import { VDL2_COMMON_HZ, encodeStationExchange, encodeVdl2Frame, generateVdl2Signal } from "./vdl2.js";
import { generateFt8Phase, PERIOD_SEC } from "./ft8.js";
import { generateNxdnSignal, nxdnCall, nxdnLocation } from "./nxdn.js";
import { generateP25Signal, p25Call } from "./p25.js";
import { encodeRepeater, generateDmrSignal, voiceBursts } from "./dmr.js";
import { encodePocsag, generatePocsagSignal } from "./pocsag.js";
import { encodeNexusFrame, encodePrologueFrame } from "./ism433.js";
import { encodeSstvImage, generateSstvTestPattern } from "./sstv.js";
import { LRPT_FREQ_HZ, LRPT_LINE_WIDTH, LRPT_SYMBOL_RATE, LrptEncoder, LrptModulator } from "./lrpt.js";
import { encodeNoaaAptLine, generateNoaaDemoPassLine } from "./noaa.js";

const SSTV_DEMO_RATE = 48_000;
let _cachedSstvDemoAudio = null;
function getSstvDemoAudio() {
  if (!_cachedSstvDemoAudio) {
    const pattern = generateSstvTestPattern(320, 240);
    _cachedSstvDemoAudio = encodeSstvImage("robot36", 320, 240, pattern, SSTV_DEMO_RATE);
  }
  return _cachedSstvDemoAudio;
}

const NOAA_DEMO_RATE = 48_000;

const MORSE_TABLE = {
  C: "-.-.",
  Q: "--.-",
  D: "-..",
  E: ".",
  S: "...",
  R: ".-.",
  W: ".--",
  B: "-...",
  K: "-.-",
  " ": " ",
};

function buildMorseEnvelope(text) {
  // Returns array of 0/1 dit slots (1 dit = 70 ms ~ 17 WPM)
  const slots = [];
  for (const ch of text.toUpperCase()) {
    if (ch === " ") {
      slots.push(0, 0, 0, 0);
      continue;
    }
    const code = MORSE_TABLE[ch];
    if (!code) continue;
    for (const sym of code) {
      if (sym === ".") slots.push(1, 0);
      else if (sym === "-") slots.push(1, 1, 1, 0);
    }
    slots.push(0, 0);
  }
  slots.push(0, 0, 0, 0, 0, 0);
  return new Uint8Array(slots);
}

const CW_BEACON_SLOTS = buildMorseEnvelope("CQ CQ DE SDRWEB K");
const CW_DIT_SEC = 0.07;

// Pre-build a genuine Bell 202 AFSK 1200 AX.25 APRS burst (generic public SBRP coordinates)
const APRS_AUDIO_RATE = 48_000;
const APRS_DEMO_FRAME = encodeAx25AprsFrame({
  src: "PU2LAB-9",
  dst: "APRS",
  path: ["WIDE1-1"],
  info: "!2110.50S/04746.50W-SDR Web Demo APRS",
});
const APRS_DEMO_AUDIO = generateAfsk1200Audio(APRS_DEMO_FRAME, APRS_AUDIO_RATE, 0.85);
const APRS_BURST_SEC = APRS_DEMO_AUDIO.length / APRS_AUDIO_RATE;


// Pre-build genuine ACARS MSK 2400 baud audio bursts (131.550 MHz AM Demo)
const ACARS_AUDIO_RATE = 48_000;
const ACARS_DEMO_BURSTS = [
  generateAcarsAudio(
    encodeAcarsFrame({
      mode: "2",
      registration: "PR-GXA",
      label: "H1",
      blockId: "1",
      msgNo: "M01A",
      flight: "GL1420",
      text: "POS SBRP FL145 ETA 1425Z",
    }),
    ACARS_AUDIO_RATE,
    0.78
  ),
  generateAcarsAudio(
    encodeAcarsFrame({
      mode: "2",
      registration: "PR-YRA",
      label: "Q0",
      blockId: "2",
      msgNo: "M02B",
      flight: "AD2841",
      text: "SBRP METAR CAVOK 24C",
    }),
    ACARS_AUDIO_RATE,
    0.78
  ),
];

// POCSAG, 1200 baud: one text and one numeric message
const FSK_RATE = 48_000;
// A short notice without text, from radio 1 to group 1
const DMR_DEMO_STATUS = [0x8e, 0xa0, 0, 0, 1, 0, 0, 1, 0, 1];
const DMR_DEMO_NETWORK = { model: "small", net: 42, site: 3 };
const POCSAG_DEMO_SIGNAL = generatePocsagSignal(
  encodePocsag([
    { address: 1234567, type: "alpha", text: "SDR Web Demo: mensagem simulada de pager" },
    { address: 200, type: "numeric", text: "16 3333-0000" },
  ]),
  1200,
  FSK_RATE
);

const DMR_DEMO_SECONDS = 12;
let _cachedDmrDemoSignal = null;
function getDmrDemoSignal() {
  if (!_cachedDmrDemoSignal) {
    const idle = (n) => Array.from({ length: n }, () => ({ kind: "idle" }));
    const aloha = { kind: "aloha", network: DMR_DEMO_NETWORK };
    const bursts = DMR_DEMO_SECONDS / 0.06;
    _cachedDmrDemoSignal = generateDmrSignal(
      encodeRepeater({
        colorCode: 5,
        network: DMR_DEMO_NETWORK,
        controlChannel: true,
        slots: [
          Array(bursts).fill(aloha),
          [...idle(20), ...voiceBursts(8), ...idle(20), { kind: "dataHeader", bytes: DMR_DEMO_STATUS }, ...idle(19), ...voiceBursts(5, "individual", "arc4"), ...idle(57)],
        ],
      })
    );
  }
  return _cachedDmrDemoSignal;
}

// Invented networks: a P25 repeater and an NXDN one, always on the air
const P25_DEMO_NETWORK = { wacn: 0xabcde, system: 0x123, rfss: 1, site: 4 };
const NXDN_DEMO_NETWORK = { system: 42, site: 3 };
const repeated = (n, frame) => Array(n).fill(frame);
let _cachedP25DemoSignal = null;
function getP25DemoSignal() {
  const free = (n) => Array.from({ length: n }, (_, i) => ({ kind: "endWithLink", network: P25_DEMO_NETWORK, wide: i % 2 === 1 }));
  _cachedP25DemoSignal ??= generateP25Signal(0x5a1, [
    ...free(40),
    ...p25Call(8),
    ...free(20),
    { kind: "data", header: [0x20, 0x30, 0, 0, 0, 1, 2, 0, 0, 0] },
    ...free(20),
    ...p25Call(5, { call: "individual", encryption: "aes256" }),
    ...free(10),
  ]);
  return _cachedP25DemoSignal;
}
let _cachedNxdnDemoSignal = null;
function getNxdnDemoSignal() {
  const free = { kind: "idle", channel: 1 };
  const site = { kind: "data", channel: 1, message: [0x18, ...nxdnLocation(NXDN_DEMO_NETWORK), 0, 0, 0, 0, 0] };
  _cachedNxdnDemoSignal ??= generateNxdnSignal(7, [
    ...repeated(12, free),
    site,
    ...nxdnCall(9, { channel: 1 }),
    ...repeated(12, free),
    { kind: "data", channel: 1, message: [0x38, 0, 0x20, 0, 1, 0, 2, 0, 0] },
    ...repeated(12, free),
    ...nxdnCall(6, { channel: 1, call: "individual", encryption: "aes" }),
    ...repeated(12, free),
  ]);
  return _cachedNxdnDemoSignal;
}

// Simulated ships off Santos. They go back and forth, faster than real ones.
const AIS_DEMO_SHIPS = [
  { mmsi: "710000001", name: "SDRWEB CARGA", callsign: "PPAA", shipType: 70, dimensions: [150, 40, 15, 15], draughtM: 9.5, destination: "SANTOS", lat0: -24.12, lon0: -46.28, speedKt: 11.4, courseDeg: 320 },
  { mmsi: "710000002", name: "SDRWEB PETROLEO", callsign: "PPBB", shipType: 80, dimensions: [200, 50, 20, 20], draughtM: 14, destination: "SAO SEBASTIAO", lat0: -24.16, lon0: -46.42, speedKt: 0, courseDeg: 45, status: 1 },
  { mmsi: "710000003", name: "SDRWEB PESCA", callsign: "PPCC", shipType: 30, dimensions: [12, 10, 3, 3], draughtM: 3, destination: "GUARUJA", lat0: -24.1, lon0: -46.1, speedKt: 7.2, courseDeg: 70, status: 7 },
];
const AIS_DEMO_SPEEDUP = 20;
const AIS_DEMO_LEG_KM = 8;

function aisDemoMessage(slot, seconds) {
  const ship = AIS_DEMO_SHIPS[slot % AIS_DEMO_SHIPS.length];
  if (Math.floor(slot / AIS_DEMO_SHIPS.length) % 2) return encodeAisStatic(ship);
  const gone = ((ship.speedKt * 1.852) / 3600) * seconds * AIS_DEMO_SPEEDUP;
  const returning = Math.floor(gone / AIS_DEMO_LEG_KM) % 2 === 1;
  const km = returning ? AIS_DEMO_LEG_KM - (gone % AIS_DEMO_LEG_KM) : gone % AIS_DEMO_LEG_KM;
  const course = (ship.courseDeg * Math.PI) / 180;
  const courseDeg = (ship.courseDeg + (returning ? 180 : 0)) % 360;
  return encodeAisPosition({
    ...ship,
    lat: ship.lat0 + (km * Math.cos(course)) / 111.32,
    lon: ship.lon0 + (km * Math.sin(course)) / (111.32 * Math.cos((ship.lat0 * Math.PI) / 180)),
    courseDeg,
    headingDeg: courseDeg,
  });
}

// Simulated weather balloon: it rises, bursts and comes down, faster than a real one
const SONDE_DEMO_SPEEDUP = 20;
const SONDE_DEMO = { startM: 600, burstM: 30_000, climbMs: 5, fallMs: 12, windMs: 14, courseDeg: 110 };

function sondeDemoFrame(number) {
  const { startM, burstM, climbMs, fallMs, windMs, courseDeg } = SONDE_DEMO;
  const riseTime = (burstM - startM) / climbMs;
  const flown = (number * SONDE_DEMO_SPEEDUP) % (riseTime + (burstM - startM) / fallMs);
  const falling = flown > riseTime;
  const km = (windMs * flown) / 1000;
  const course = (courseDeg * Math.PI) / 180;
  const lat0 = DEFAULT_RADAR_REF.lat + 0.1;
  return encodeRs41Frame({
    serial: "X0000001",
    frame: number & 0xffff,
    lat: lat0 + (km * Math.cos(course)) / 111.32,
    lon: DEFAULT_RADAR_REF.lon - 0.2 + (km * Math.sin(course)) / (111.32 * Math.cos((lat0 * Math.PI) / 180)),
    altitudeM: falling ? burstM - (flown - riseTime) * fallMs : startM + flown * climbMs,
    speedMs: windMs,
    courseDeg,
    climbMs: falling ? -fallMs : climbMs,
  });
}

// VDL Mode 2: two simulated aircraft and a ground station that presents itself
const VDL2_RATE = 84_000;
const VDL2_DEMO_STATION = "2A0001";
const VDL2_DEMO_SIGNALS = [
  { from: "E48C10", to: VDL2_DEMO_STATION, acars: { registration: "PR-GXA", flight: "GL1420", label: "H1", blockId: "4", msgNo: "D01A", text: "SDR WEB DEMO POS FL145" } },
  { from: VDL2_DEMO_STATION, fromKind: "ground", to: "FFFFFF", toKind: "all", type: "XID", info: encodeStationExchange({ airports: ["SBRP", "SBSR"], location: DEFAULT_RADAR_REF }) },
  { from: "E47F05", to: VDL2_DEMO_STATION, onGround: true, acars: { registration: "PR-TYB", flight: "JJ3510", label: "Q0", blockId: "7", msgNo: "S12A", text: "SDR WEB DEMO LINK TEST" } },
].map((frame) => generateVdl2Signal([encodeVdl2Frame(frame)], VDL2_RATE));
// Simulated FT8 stations: no country uses callsigns that start with Q
const FT8_RATE = 12_000;
const FT8_START_SEC = 0.5;
const FT8_DEMO_PERIODS = [
  [
    { text: "CQ Q1SDR GG66", audioHz: 620, amp: 0.004 },
    { text: "CQ Q2WEB JN58", audioHz: 1105, amp: 0.0012 },
    { text: "Q1SDR Q3ABC FN31", audioHz: 1560, amp: 0.002 },
    { text: "CQ DX Q4XYZ PM95", audioHz: 2210, amp: 0.0007 },
  ],
  [
    { text: "Q2WEB Q5RIO GF05", audioHz: 840, amp: 0.003 },
    { text: "CQ Q6OZ QF56", audioHz: 1330, amp: 0.0006 },
    { text: "Q3ABC Q1SDR -07", audioHz: 1880, amp: 0.004 },
    { text: "CQ Q7AF KG33", audioHz: 2480, amp: 0.001 },
  ],
];

// Simulated ADS-B aircraft flying around SBRP (-21.1364, -47.7767)
const DEMO_ADSB_AIRCRAFT = [
  {
    icao: "E48C10",
    callsign: "GLO1420",
    lat0: DEFAULT_RADAR_REF.lat + 0.22,
    lon0: DEFAULT_RADAR_REF.lon - 0.28,
    altitudeFt: 14_500,
    speedKt: 285,
    headingDeg: 45,
    vrateFpm: 640,
  },
  {
    icao: "E4912A",
    callsign: "AZU2841",
    lat0: DEFAULT_RADAR_REF.lat - 0.34,
    lon0: DEFAULT_RADAR_REF.lon + 0.31,
    altitudeFt: 24_000,
    speedKt: 390,
    headingDeg: 310,
    vrateFpm: 0,
  },
  {
    icao: "E47F05",
    callsign: "TAM3510",
    lat0: DEFAULT_RADAR_REF.lat + 0.48,
    lon0: DEFAULT_RADAR_REF.lon + 0.14,
    altitudeFt: 33_000,
    speedKt: 445,
    headingDeg: 165,
    vrateFpm: -512,
  },
];

const DEMO_SIGNALS = [
  // FM Commercial Broadcast band (~99.5 MHz) with real 57 kHz RDS subcarrier
  {
    id: "fm-995",
    freqHz: 99_500_000,
    kind: "wfm",
    amp: 0.42,
    devHz: 55_000,
    hasRds: true,
    notes: [440, 554.37, 659.25, 880, 659.25, 554.37],
  },
  {
    id: "fm-999",
    freqHz: 99_900_000,
    kind: "wfm",
    amp: 0.24,
    devHz: 45_000,
    hasRds: false,
    notes: [330, 392, 493.88, 587.33],
  },
  // Aviation AM (Ribeirão Preto SBRP)
  {
    id: "sbrp-app",
    freqHz: 119_750_000,
    kind: "am-voice",
    amp: 0.32,
    burstPeriod: 4.5,
    burstDuty: 0.62,
    baseTone: 520,
  },
  {
    id: "sbrp-twr",
    freqHz: 126_800_000,
    kind: "am-voice",
    amp: 0.28,
    burstPeriod: 5.2,
    burstDuty: 0.55,
    baseTone: 660,
  },
  // ACARS 131.550 MHz AM (real MSK 2400 baud burst every 2.0 s)
  {
    id: "acars-br",
    freqHz: 131_550_000,
    kind: "am-acars",
    amp: 0.38,
    burstPeriod: 2.0,
  },
  // CW Beacon & SSB (USB/LSB) in 2m Weak-Signal sub-band (144.100 - 144.250 MHz)
  {
    id: "cw-beacon",
    freqHz: 144_100_000,
    kind: "cw",
    amp: 0.34,
  },
  {
    id: "ssb-lsb",
    freqHz: 144_160_000,
    kind: "lsb",
    amp: 0.28,
    baseTone: 620,
  },
  {
    id: "ssb-usb",
    freqHz: 144_200_000,
    kind: "usb",
    amp: 0.34,
    baseTone: 540,
  },
  // APRS 144.390 MHz (real Bell 202 AFSK 1200 AX.25 packet burst every 2.0 s)
  {
    id: "aprs",
    freqHz: 144_390_000,
    kind: "nfm-afsk",
    amp: 0.38,
    devHz: 3_500,
    burstPeriod: 2.0,
  },
  // AIS: one burst every 0.6 s on each channel
  ...AIS_CHANNELS.map((ch, i) => ({
    id: `ais-${ch.name}`,
    freqHz: ch.freqHz,
    kind: "fsk",
    amp: 0.34,
    devHz: 2_400,
    burstPeriod: 0.6,
    burstDelay: 0.1 + 0.3 * i,
    burst: (n, seconds) => generateAisSignal(aisDemoMessage(2 * n + i, seconds), FSK_RATE),
  })),
  // POCSAG 439.9875 MHz, the frequency of the amateur paging network
  {
    id: "pocsag",
    freqHz: 439_987_500,
    kind: "fsk",
    amp: 0.32,
    devHz: 4_500,
    burstPeriod: 5,
    burstDelay: 0.2,
    burst: () => POCSAG_DEMO_SIGNAL,
  },
  // DMR repeater of an invented network, always on the air: the end of the loop meets its start
  {
    id: "dmr",
    freqHz: 438_500_000,
    kind: "fsk",
    amp: 0.32,
    devHz: 1_944,
    burstPeriod: DMR_DEMO_SECONDS,
    burstDelay: 0,
    burst: getDmrDemoSignal,
  },
  {
    id: "p25",
    freqHz: 438_200_000,
    kind: "fsk",
    amp: 0.32,
    devHz: 1_800,
    burstDelay: 0,
    burst: getP25DemoSignal,
  },
  {
    id: "nxdn",
    freqHz: 438_300_000,
    kind: "fsk",
    amp: 0.32,
    devHz: 1_050,
    burstDelay: 0,
    burst: getNxdnDemoSignal,
  },
  // RS41 radiosonde, one frame per second
  {
    id: "rs41",
    freqHz: 403_000_000,
    kind: "fsk",
    amp: 0.32,
    devHz: 2_400,
    burstPeriod: 1,
    burstDelay: 0.1,
    burst: (n) => generateRs41Signal(sondeDemoFrame(n), FSK_RATE),
  },
  // VDL Mode 2, on the channel that is the same in the whole world
  {
    id: "vdl2",
    freqHz: VDL2_COMMON_HZ,
    kind: "iq",
    amp: 0.32,
    burstPeriod: 1,
    burstDelay: 0.2,
    rate: VDL2_RATE,
    burst: (n) => VDL2_DEMO_SIGNALS[n % VDL2_DEMO_SIGNALS.length],
  },
  // FT8 on 14.074 MHz: several stations in one voice channel, in periods of 15 seconds
  {
    id: "ft8",
    freqHz: 14_074_000,
    kind: "ft8",
  },
  // HAM VHF 146.520 MHz (NFM)
  {
    id: "ham-vhf",
    freqHz: 146_520_000,
    kind: "nfm-voice",
    amp: 0.30,
    devHz: 3_800,
    burstPeriod: 4.0,
    burstDuty: 0.65,
    baseTone: 480,
    ctcssHz: 88.5,
    ctcssLevel: 0.13,
  },
  // HAM UHF 438.950 MHz (NFM repeater with CTCSS 123.0 Hz)
  {
    id: "ham-uhf",
    freqHz: 438_950_000,
    kind: "nfm-voice",
    amp: 0.30,
    devHz: 3_500,
    burstPeriod: 3.8,
    burstDuty: 0.6,
    baseTone: 590,
    ctcssHz: 123.0,
    ctcssLevel: 0.13,
  },
  // ISM 433.920 MHz OOK weather sensors (Nexus / Prologue PPM)
  {
    id: "ism-433",
    freqHz: 433_920_000,
    kind: "ook-ism",
    amp: 0.42,
  },
  // ISS SSTV, in its current and old frequencies (real Robot 36 VIS + color bars & Earth horizon)
  {
    id: "iss-sstv-uhf",
    freqHz: 437_550_000,
    kind: "nfm-sstv",
    amp: 0.40,
    devHz: 3_500,
  },
  {
    id: "iss-sstv",
    freqHz: 145_800_000,
    kind: "nfm-sstv",
    amp: 0.40,
    devHz: 3_500,
  },
  // NOAA 19 APT 137.100 MHz (real 2400 Hz AM subcarrier, Sync A/B, Ch A + Ch B)
  {
    id: "noaa-19",
    freqHz: 137_100_000,
    kind: "nfm-noaa",
    amp: 0.42,
    devHz: 15_000,
  },
  // Meteor-M N2-4 on 137.900 MHz: an invented landscape, sent like the satellite does
  {
    id: "meteor",
    freqHz: LRPT_FREQ_HZ,
    kind: "lrpt",
    amp: 0.3,
  },
];

const LRPT_DEMO_RATE = 4 * LRPT_SYMBOL_RATE;

/** Smooth irregular shapes, 0 to 1, with details of about `size` pixels. */
function cloudiness(x, y, size) {
  const dot = (i, j) => {
    const h = Math.sin(i * 127.1 + j * 311.7) * 43758.5453;
    return h - Math.floor(h);
  };
  const i = Math.floor(x / size);
  const j = Math.floor(y / size);
  const ease = (f) => f * f * (3 - 2 * f);
  const u = ease(x / size - i);
  const v = ease(y / size - j);
  return (dot(i, j) * (1 - u) + dot(i + 1, j) * u) * (1 - v) + (dot(i, j + 1) * (1 - u) + dot(i + 1, j + 1) * u) * v;
}

/** Land, sea and clouds, by channel: the first ones see the light reflected, the last one the heat. */
function lrptDemoPixel(apid, x, line) {
  const land = x / LRPT_LINE_WIDTH + 0.3 * (cloudiness(line, 7, 130) - 0.5) + 0.08 * (cloudiness(x, line, 30) - 0.5) < 0.55 ? 1 : 0;
  const cloud = 0.55 * cloudiness(x, line, 170) + 0.3 * cloudiness(x, line, 60) + 0.15 * cloudiness(x, line, 18);
  const white = Math.max(0, Math.min(1, (cloud - 0.5) * 5));
  const relief = 40 * land * (cloudiness(x + 900, line, 45) - 0.5);
  const ground = apid === 64 ? 45 + 25 * land : apid === 65 ? 25 + 95 * land : 150 + 40 * land;
  const top = apid < 67 ? 235 : 60;
  return ground + relief + (top - ground - relief) * white;
}

// Demo weather sensors (environmental telemetry only)
export const DEMO_ISM_SENSORS = [
  { name: "Varanda", protocol: "Nexus", id: 0x2a, channel: 1, tempC: 24.8, humidity: 62, batteryOk: true },
  { name: "Sala", protocol: "Nexus", id: 0x3b, channel: 2, tempC: 22.5, humidity: 55, batteryOk: true },
  { name: "Jardim", protocol: "Prologue", id: 0x4c, channel: 3, tempC: 27.3, humidity: 49, batteryOk: false },
];

/**
 * Build an OOK envelope timeline (segments of {level, seconds}) for one sensor transmission:
 * the frame repeated several times with PPM pulse-distance coding.
 */
function buildIsmTransmission(sensor) {
  const bits =
    sensor.protocol === "Prologue"
      ? encodePrologueFrame(sensor)
      : encodeNexusFrame(sensor);
  const t =
    sensor.protocol === "Prologue"
      ? { pulse: 500e-6, zero: 2000e-6, one: 4000e-6, sync: 9000e-6 }
      : { pulse: 500e-6, zero: 1000e-6, one: 2000e-6, sync: 4000e-6 };
  const segs = [];
  for (let r = 0; r < 6; r++) {
    for (const bit of bits) {
      segs.push([1, t.pulse]);
      segs.push([0, bit ? t.one : t.zero]);
    }
    segs.push([1, t.pulse]);
    segs.push([0, t.sync]);
  }
  // Convert to cumulative end times for fast lookup
  let acc = 0;
  const ends = new Float64Array(segs.length);
  const levels = new Uint8Array(segs.length);
  for (let i = 0; i < segs.length; i++) {
    acc += segs[i][1];
    ends[i] = acc;
    levels[i] = segs[i][0];
  }
  return { ends, levels, duration: acc };
}

const DEMO_ISM_TX = DEMO_ISM_SENSORS.map(buildIsmTransmission);
const ISM_SLOT_SEC = 0.75; // one sensor transmission slot; cycle through all sensors

function ismEnvelopeAt(t) {
  const slot = Math.floor(t / ISM_SLOT_SEC);
  const tx = DEMO_ISM_TX[slot % DEMO_ISM_TX.length];
  const inSlot = t - slot * ISM_SLOT_SEC;
  if (inSlot >= tx.duration) return 0;
  // binary search segment
  let lo = 0;
  let hi = tx.ends.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (inSlot < tx.ends[mid]) hi = mid;
    else lo = mid + 1;
  }
  return tx.levels[lo];
}

export class DemoSDRDevice {
  constructor() {
    this.type = "demo";
    this.name = "Modo Demo (IQ sintético)";
    this.sampleRate = 1_024_000;
    this.frequency = 99_500_000;
    this._running = false;
    this._timer = null;
    this._sampleIndex = 0;
    this._clockSec = 0; // time of day of the first sample
    this._fmPhases = new Map();
    this._bursts = new Map(); // "fsk" signals: the burst being sent
    this._rng = 0x12345678;
    this._adsbBlockCount = 0;
    this._adsbStartTimeMs = Date.now();
    this._sstvStartSample = 0;
    this._noaaLineCacheIdx = -1;
    this._noaaLineCacheAudio = null;
    this._noaaEncState = { phase: 0, lineIndex: 0 };
    this._rdsMod = new Rds57kModulator({
      pi: 0x4b1a,
      ps: "SDR WEB ",
      rt: "SDR Web RX-Only WebUSB Receiver",
      amplitude: 0.16,
    });
  }

  async open() {
    return { name: this.name, sampleRate: this.sampleRate };
  }

  async setFrequency(freqHz) {
    const prev = this.frequency;
    this.frequency = Math.max(1_000_000, Math.min(6_000_000_000, Math.round(freqHz)));
    if ([437_550_000, 145_800_000].some((hz) => Math.abs(this.frequency - hz) <= 300_000 && Math.abs(prev - hz) > 300_000)) {
      this._sstvStartSample = this._sampleIndex;
    }
  }

  _getNoaaDemoLineAudio(lineIdx) {
    if (this._noaaLineCacheIdx !== lineIdx || !this._noaaLineCacheAudio) {
      const { chA, chB } = generateNoaaDemoPassLine(lineIdx);
      this._noaaEncState.lineIndex = lineIdx;
      this._noaaLineCacheAudio = encodeNoaaAptLine(chA, chB, NOAA_DEMO_RATE, this._noaaEncState);
      this._noaaLineCacheIdx = lineIdx;
    }
    return this._noaaLineCacheAudio;
  }

  async setSampleRate(sampleRateHz) {
    this.sampleRate = Math.max(256_000, Math.min(8_000_000, Math.round(sampleRateHz)));
    if (this._running && this._onSamples) {
      const cb = this._onSamples;
      await this.stopRx();
      await this.startRx(cb);
    }
  }

  _nextNoise() {
    let x = this._rng;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this._rng = x >>> 0;
    return ((this._rng & 0xffff) / 32768 - 1) * 0.012;
  }

  _generateBlock(numSamples) {
    const iq = new Float32Array(numSamples * 2);
    const fs = this.sampleRate;
    const fc = this.frequency;
    const twoPi = Math.PI * 2;
    const startIdx = this._sampleIndex;

    // Thermal noise floor
    for (let i = 0; i < iq.length; i++) {
      iq[i] = this._nextNoise();
    }

    const halfSpan = fs * 0.48;

    for (const sig of DEMO_SIGNALS) {
      const df = sig.freqHz - fc;
      if (Math.abs(df) > halfSpan) continue;

      const omega = (twoPi * df) / fs;
      const amp = sig.amp;

      if (sig.kind === "wfm") {
        let fmPhase = this._fmPhases.get(sig.id) || 0;
        const devRad = (twoPi * sig.devHz) / fs;
        const notes = sig.notes;
        const rds = sig.hasRds ? this._rdsMod : null;

        for (let i = 0; i < numSamples; i++) {
          const n = startIdx + i;
          const t = n / fs;
          const noteFreq = notes[Math.floor(t * 2.2) % notes.length];
          let mpx =
            0.35 * Math.sin(twoPi * noteFreq * t) +
            0.14 * Math.sin(twoPi * (noteFreq * 1.5) * t);
          if (rds) {
            // 19 kHz stereo pilot, harmony more to the left (L-R) + 57 kHz RDS BPSK subcarrier
            const pilot = twoPi * 19_000 * t;
            const side = 0.1 * Math.sin(twoPi * (noteFreq * 1.5) * t);
            mpx += 0.08 * Math.sin(pilot) + side * Math.sin(2 * pilot) + rds.nextSample(fs);
          }
          fmPhase += devRad * mpx;
          if (fmPhase > twoPi) fmPhase -= twoPi;
          else if (fmPhase < -twoPi) fmPhase += twoPi;
          const ph = omega * n + fmPhase;
          iq[i * 2] += amp * Math.cos(ph);
          iq[i * 2 + 1] += amp * Math.sin(ph);
        }
        this._fmPhases.set(sig.id, fmPhase);
      } else if (sig.kind === "am-voice") {
        for (let i = 0; i < numSamples; i++) {
          const n = startIdx + i;
          const t = n / fs;
          const cycle = (t % sig.burstPeriod) / sig.burstPeriod;
          if (cycle > sig.burstDuty) continue;
          const syllable = 0.55 + 0.45 * Math.sin(twoPi * 4.2 * t);
          const audio =
            (0.55 * Math.sin(twoPi * sig.baseTone * t) +
              0.3 * Math.sin(twoPi * (sig.baseTone * 1.48) * t) +
              0.15 * Math.sin(twoPi * (sig.baseTone * 2.1) * t)) *
            syllable;
          const env = amp * (1 + 0.65 * audio);
          const ph = omega * n;
          iq[i * 2] += env * Math.cos(ph);
          iq[i * 2 + 1] += env * Math.sin(ph);
        }
      } else if (sig.kind === "am-acars") {
        const period = sig.burstPeriod;
        for (let i = 0; i < numSamples; i++) {
          const n = startIdx + i;
          const t = n / fs;
          const cycleNum = Math.floor(t / period);
          const inCycle = t - cycleNum * period;
          const burst = ACARS_DEMO_BURSTS[cycleNum % ACARS_DEMO_BURSTS.length];
          const burstSec = burst.length / ACARS_AUDIO_RATE;
          if (inCycle > burstSec + 0.05) continue;
          const aIdx = Math.floor(inCycle * ACARS_AUDIO_RATE);
          const audio = aIdx >= 0 && aIdx < burst.length ? burst[aIdx] : 0;
          const env = amp * (1 + 0.72 * audio);
          const ph = omega * n;
          iq[i * 2] += env * Math.cos(ph);
          iq[i * 2 + 1] += env * Math.sin(ph);
        }
      } else if (sig.kind === "cw") {
        const totalSlots = CW_BEACON_SLOTS.length;
        for (let i = 0; i < numSamples; i++) {
          const n = startIdx + i;
          const t = n / fs;
          const slotFloat = (t / CW_DIT_SEC) % totalSlots;
          const slotIdx = Math.floor(slotFloat);
          if (!CW_BEACON_SLOTS[slotIdx]) continue;
          const frac = slotFloat - slotIdx;
          let env = 1;
          if (frac < 0.08) env = frac / 0.08;
          else if (frac > 0.92) env = (1 - frac) / 0.08;
          const ph = omega * n;
          iq[i * 2] += amp * env * Math.cos(ph);
          iq[i * 2 + 1] += amp * env * Math.sin(ph);
        }
      } else if (sig.kind === "usb" || sig.kind === "lsb") {
        const sign = sig.kind === "usb" ? 1 : -1;
        for (let i = 0; i < numSamples; i++) {
          const n = startIdx + i;
          const t = n / fs;
          const syllable = 0.5 + 0.5 * Math.sin(twoPi * 3.1 * t);
          const base = sig.baseTone;
          const ph1 = omega * n + sign * twoPi * base * t;
          const ph2 = omega * n + sign * twoPi * (base * 1.62) * t;
          const ph3 = omega * n + sign * twoPi * (base * 2.25) * t;
          const gain = amp * (0.45 + 0.55 * syllable);
          iq[i * 2] += gain * (0.55 * Math.cos(ph1) + 0.3 * Math.cos(ph2) + 0.15 * Math.cos(ph3));
          iq[i * 2 + 1] += gain * (0.55 * Math.sin(ph1) + 0.3 * Math.sin(ph2) + 0.15 * Math.sin(ph3));
        }
      } else if (sig.kind === "nfm-afsk") {
        let fmPhase = this._fmPhases.get(sig.id) || 0;
        const devRad = (twoPi * sig.devHz) / fs;
        const period = sig.burstPeriod;
        const burstLen = APRS_DEMO_AUDIO.length;

        for (let i = 0; i < numSamples; i++) {
          const n = startIdx + i;
          const t = n / fs;
          const inCycle = t % period;
          if (inCycle > APRS_BURST_SEC + 0.04) continue;
          const aIdx = Math.floor(inCycle * APRS_AUDIO_RATE);
          const audio = aIdx >= 0 && aIdx < burstLen ? APRS_DEMO_AUDIO[aIdx] : 0;
          fmPhase += devRad * audio;
          if (fmPhase > twoPi) fmPhase -= twoPi;
          else if (fmPhase < -twoPi) fmPhase += twoPi;
          const ph = omega * n + fmPhase;
          iq[i * 2] += amp * Math.cos(ph);
          iq[i * 2 + 1] += amp * Math.sin(ph);
        }
        this._fmPhases.set(sig.id, fmPhase);
      } else if (sig.kind === "fsk") {
        let fmPhase = this._fmPhases.get(sig.id) || 0;
        const devRad = (twoPi * sig.devHz) / fs;
        const period = sig.burstPeriod ?? sig.burst().length / FSK_RATE; // always on the air
        for (let i = 0; i < numSamples; i++) {
          const n = startIdx + i;
          const t = n / fs - sig.burstDelay;
          if (t < 0) continue;
          const number = Math.floor(t / period);
          let burst = this._bursts.get(sig.id);
          if (burst?.number !== number) {
            burst = { number, signal: sig.burst(number, t) };
            this._bursts.set(sig.id, burst);
          }
          const at = Math.floor((t - number * period) * FSK_RATE);
          if (at >= burst.signal.length) continue;
          fmPhase = (fmPhase + devRad * burst.signal[at]) % twoPi;
          const ph = omega * n + fmPhase;
          iq[i * 2] += amp * Math.cos(ph);
          iq[i * 2 + 1] += amp * Math.sin(ph);
        }
        this._fmPhases.set(sig.id, fmPhase);
      } else if (sig.kind === "iq") {
        for (let i = 0; i < numSamples; i++) {
          const n = startIdx + i;
          const t = n / fs - sig.burstDelay;
          if (t < 0) continue;
          const number = Math.floor(t / sig.burstPeriod);
          const signal = sig.burst(number);
          const pos = (t - number * sig.burstPeriod) * sig.rate;
          const at = Math.floor(pos);
          if (2 * at + 3 >= signal.length) continue;
          const f = pos - at;
          const x = amp * (signal[2 * at] * (1 - f) + signal[2 * at + 2] * f);
          const y = amp * (signal[2 * at + 1] * (1 - f) + signal[2 * at + 3] * f);
          const cos = Math.cos(omega * n);
          const sin = Math.sin(omega * n);
          iq[i * 2] += x * cos - y * sin;
          iq[i * 2 + 1] += x * sin + y * cos;
        }
      } else if (sig.kind === "lrpt") {
        const need = Math.ceil((numSamples * LRPT_DEMO_RATE) / fs) + 2;
        const lrpt = (this._lrpt ??= { encoder: new LrptEncoder(), modulator: new LrptModulator(LRPT_DEMO_RATE), signal: new Float32Array(0), at: 0, line: 0 });
        while (lrpt.signal.length / 2 - lrpt.at < need) {
          const top = lrpt.line;
          const more = lrpt.modulator.modulate(lrpt.encoder.row((apid, x, y) => lrptDemoPixel(apid, x, top + y)));
          lrpt.line += 8;
          const kept = lrpt.signal.subarray(2 * Math.floor(lrpt.at));
          lrpt.at %= 1;
          lrpt.signal = new Float32Array(kept.length + more.length);
          lrpt.signal.set(kept);
          lrpt.signal.set(more, kept.length);
        }
        const { signal } = lrpt;
        for (let i = 0; i < numSamples; i++) {
          const at = Math.floor(lrpt.at);
          const f = lrpt.at - at;
          const x = amp * (signal[2 * at] * (1 - f) + signal[2 * at + 2] * f);
          const y = amp * (signal[2 * at + 1] * (1 - f) + signal[2 * at + 3] * f);
          const cos = Math.cos(omega * (startIdx + i));
          const sin = Math.sin(omega * (startIdx + i));
          iq[i * 2] += x * cos - y * sin;
          iq[i * 2 + 1] += x * sin + y * cos;
          lrpt.at += LRPT_DEMO_RATE / fs;
        }
      } else if (sig.kind === "ft8") {
        for (let i = 0; i < numSamples; i++) {
          const n = startIdx + i;
          const t = n / fs + this._clockSec; // the stations follow the clock
          const number = Math.floor(t / PERIOD_SEC);
          if (this._ft8Period?.number !== number) {
            const stations = FT8_DEMO_PERIODS[number % FT8_DEMO_PERIODS.length];
            this._ft8Period = { number, stations: stations.map((s) => ({ ...s, phase: generateFt8Phase(s.text, s.audioHz, FT8_RATE) })) };
          }
          const at = (t - number * PERIOD_SEC - FT8_START_SEC) * FT8_RATE;
          const k = Math.floor(at);
          for (const { amp: level, phase } of this._ft8Period.stations) {
            if (k < 0 || k + 1 >= phase.length) break;
            const ph = omega * n + phase[k] + (at - k) * (phase[k + 1] - phase[k]);
            iq[i * 2] += level * Math.cos(ph);
            iq[i * 2 + 1] += level * Math.sin(ph);
          }
        }
      } else if (sig.kind === "nfm-voice") {
        let fmPhase = this._fmPhases.get(sig.id) || 0;
        const devRad = (twoPi * sig.devHz) / fs;

        for (let i = 0; i < numSamples; i++) {
          const n = startIdx + i;
          const t = n / fs;
          const cycle = (t % sig.burstPeriod) / sig.burstPeriod;
          const ctcss = sig.ctcssHz ? (sig.ctcssLevel || 0.13) * Math.sin(twoPi * sig.ctcssHz * t) : 0;
          // Without a subtone the carrier drops between voice bursts; with CTCSS the
          // carrier (and sub-audible tone) stays on continuously, as on a repeater.
          if (cycle > sig.burstDuty && !sig.ctcssHz) continue;

          const syllable = 0.55 + 0.45 * Math.sin(twoPi * 3.6 * t);
          const voice =
            cycle > sig.burstDuty
              ? 0
              : (0.6 * Math.sin(twoPi * sig.baseTone * t) +
                  0.3 * Math.sin(twoPi * (sig.baseTone * 1.5) * t)) *
                syllable;
          fmPhase += devRad * (voice + ctcss);
          if (fmPhase > twoPi) fmPhase -= twoPi;
          else if (fmPhase < -twoPi) fmPhase += twoPi;
          const ph = omega * n + fmPhase;
          iq[i * 2] += amp * Math.cos(ph);
          iq[i * 2 + 1] += amp * Math.sin(ph);
        }
        this._fmPhases.set(sig.id, fmPhase);
      } else if (sig.kind === "nfm-sstv") {
        let fmPhase = this._fmPhases.get(sig.id) || 0;
        const devRad = (twoPi * sig.devHz) / fs;
        const sstvAudio = getSstvDemoAudio();
        const totalSamples = sstvAudio.length;
        const gapSamples = Math.round(SSTV_DEMO_RATE * 0.4);
        const cycleSamples = totalSamples + gapSamples;
        const sstvOrigin = this._sstvStartSample || 0;

        for (let i = 0; i < numSamples; i++) {
          const n = startIdx + i;
          const relSec = Math.max(0, (n - sstvOrigin) / fs);
          const aIdx = Math.floor(relSec * SSTV_DEMO_RATE) % cycleSamples;
          const audio = aIdx < totalSamples ? sstvAudio[aIdx] : 0;
          fmPhase += devRad * audio;
          if (fmPhase > twoPi) fmPhase -= twoPi;
          else if (fmPhase < -twoPi) fmPhase += twoPi;
          const ph = omega * n + fmPhase;
          iq[i * 2] += amp * Math.cos(ph);
          iq[i * 2 + 1] += amp * Math.sin(ph);
        }
        this._fmPhases.set(sig.id, fmPhase);
      } else if (sig.kind === "nfm-noaa") {
        let fmPhase = this._fmPhases.get(sig.id) || 0;
        const devRad = (twoPi * sig.devHz) / fs;
        const samplesPerLine = Math.round(NOAA_DEMO_RATE * 0.5);

        for (let i = 0; i < numSamples; i++) {
          const n = startIdx + i;
          const t = n / fs;
          const totalAudioIdx = Math.floor(t * NOAA_DEMO_RATE);
          const lineIdx = Math.floor(totalAudioIdx / samplesPerLine);
          const inLine = totalAudioIdx - lineIdx * samplesPerLine;
          const lineBuf = this._getNoaaDemoLineAudio(lineIdx);
          const audio = inLine < lineBuf.length ? lineBuf[inLine] : 0;
          fmPhase += devRad * audio;
          if (fmPhase > twoPi) fmPhase -= twoPi;
          else if (fmPhase < -twoPi) fmPhase += twoPi;
          const ph = omega * n + fmPhase;
          iq[i * 2] += amp * Math.cos(ph);
          iq[i * 2 + 1] += amp * Math.sin(ph);
        }
        this._fmPhases.set(sig.id, fmPhase);
      } else if (sig.kind === "ook-ism") {
        for (let i = 0; i < numSamples; i++) {
          const n = startIdx + i;
          const t = n / fs;
          if (!ismEnvelopeAt(t)) continue;
          const ph = omega * n;
          iq[i * 2] += amp * Math.cos(ph);
          iq[i * 2 + 1] += amp * Math.sin(ph);
        }
      }
    }


    // ADS-B 1090 MHz Mode-S DF17 burst injection (2 MSPS)
    if (Math.abs(fc - 1_090_000_000) <= fs * 0.45 && fs >= 1_800_000 && fs <= 2_200_000) {
      this._adsbBlockCount++;
      // Emit a burst set every ~8 blocks (~130 ms) cycling across the 3 simulated aircraft
      if (this._adsbBlockCount % 8 === 1 && numSamples >= 2048) {
        const acIdx = Math.floor(this._adsbBlockCount / 8) % DEMO_ADSB_AIRCRAFT.length;
        const ac = DEMO_ADSB_AIRCRAFT[acIdx];
        const elapsedSec = (Date.now() - this._adsbStartTimeMs) / 1000;
        // Move aircraft smoothly along its heading (speed in km/s = kt * 1.852 / 3600; amplified 6x for lively Demo trails)
        const distKm = ((ac.speedKt * 1.852) / 3600) * elapsedSec * 6;
        const hdgRad = (ac.headingDeg * Math.PI) / 180;
        const dLat = (distKm * Math.cos(hdgRad)) / 111.32;
        const dLon = (distKm * Math.sin(hdgRad)) / (111.32 * Math.cos((ac.lat0 * Math.PI) / 180));
        // Wrap gently within ~1.2 deg of initial position
        const lat = ac.lat0 + (((dLat + 1.2) % 2.4) - 1.2);
        const lon = ac.lon0 + (((dLon + 1.2) % 2.4) - 1.2);

        const frames = [
          encodeAdsbDf17({ kind: "identification", icao: ac.icao, callsign: ac.callsign }),
          encodeAdsbDf17({ kind: "position", icao: ac.icao, altitudeFt: ac.altitudeFt, lat, lon, isOdd: false }),
          encodeAdsbDf17({ kind: "position", icao: ac.icao, altitudeFt: ac.altitudeFt, lat, lon, isOdd: true }),
          encodeAdsbDf17({
            kind: "velocity",
            icao: ac.icao,
            speedKt: ac.speedKt,
            headingDeg: ac.headingDeg,
            vrateFpm: ac.vrateFpm,
          }),
        ];

        for (let fIdx = 0; fIdx < frames.length; fIdx++) {
          const burst = generateAdsbIqBurst(frames[fIdx], {
            amp: 0.68,
            carrierOffsetRad: 0.05 + acIdx * 0.04,
            phase0: fIdx * 0.7,
          });
          const offsetSample = 100 + fIdx * 420;
          if (offsetSample + burst.length / 2 < numSamples) {
            for (let k = 0; k < burst.length; k++) {
              iq[offsetSample * 2 + k] += burst[k];
            }
          }
        }
      }
    }

    let clipped = 0;
    for (let i = 0; i < iq.length; i++) {
      if (iq[i] >= 0.995) {
        iq[i] = 1;
        clipped++;
      } else if (iq[i] <= -0.995) {
        iq[i] = -1;
        clipped++;
      }
    }

    this._sampleIndex += numSamples;
    return { iq, clipRatio: clipped / iq.length };
  }

  async startRx(onSamples) {
    if (this._running) return;
    this._onSamples = onSamples;
    this._running = true;
    this._clockSec = Date.now() / 1000 - this._sampleIndex / this.sampleRate;
    const blockSamples = 32768;
    const tickMs = Math.max(16, Math.round((blockSamples / this.sampleRate) * 1000));

    const emit = () => {
      if (!this._running) return;
      const { iq, clipRatio } = this._generateBlock(blockSamples);
      onSamples(iq, this.sampleRate, clipRatio);
    };

    emit();
    this._timer = setInterval(emit, tickMs);
  }

  async stopRx() {
    this._running = false;
    if (this._timer !== null) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  async close() {
    await this.stopRx();
  }
}
