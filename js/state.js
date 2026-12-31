// Shared interface state
import { MODE_CONFIG } from "./dsp.js";

export const emptyDigital = () => ({ last: null, calls: [], totals: new Map(), data: new Map() });

export const state = {
  device: null,
  deviceType: null, // "hackrf" | "rtlsdr" | "demo" | "replay" | null
  centerFreqHz: 99_500_000,
  offsetHz: 0,
  mode: "WFM",
  bandwidthHz: MODE_CONFIG.WFM.defaultBw,
  sampleRate: 1_024_000,
  fftSize: 2048,
  averaging: 0.62,
  peakHold: false,
  squelchDb: -70,
  squelchAuto: true,
  agcMode: "medium",
  stereo: true,
  keepAwake: true, // no sleeping while a radio is received
  watch: [], // channels received along with the tuned one
  watchRecord: true,
  noiseReduction: "off",
  notchMode: "off",
  notchHz: 1000,
  blanker: "off",
  minDb: -115,
  maxDb: -15,
  palette: "classic",
  audioPaused: false,
  dspMs: 0,
  usingWorker: false,
  workerInFlight: 0,
  decoderMode: "auto",
  cwText: "",
  cwWpm: 17,
  aprsPackets: [],
  rds: null,
  adsbEnabled: false,
  acarsEnabled: false,
  lnaGain: 24,
  vgaGain: 20,
  amp: false,
  acarsMessages: [],
  pocsagMessages: [],
  dmr: null, // what was last identified, kept when the signal goes away
  dmrCalls: [],
  dmrTotals: new Map(), // frequency and slot -> voice heard since the list was cleared
  dmrData: new Map(), // frequency -> { kind: packets } since the list was cleared
  // The same of P25 and NXDN, by frequency: { last, calls, totals, data }
  digital: { p25: emptyDigital(), nxdn: emptyDigital() },
  vdl2Messages: [],
  vdl2Channels: new Map(), // frequency -> frames received
  vdl2Unread: new Map(), // frequency -> transmissions noticed that could not be read
  vdl2Listening: false,
  ft8Messages: [],
  ft8Status: null,
  viewMode: "spectrum",
  ism433Mode: "auto",
  ismSensors: new Map(),
  ismStats: null,
  subtone: null,
  subtoneHistory: [],
  sstvManualMode: "auto",
  sstvSlantPct: 0,
  sstvStatus: null,
  sstvLinesDrawn: 0,
  noaaPalette: "msa",
  noaaStatus: null,
  noaaRawLines: [],
  tuneSeq: 0,
};
