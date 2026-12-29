// SDR Web — Professional Console Application Controller
import { HackRFDevice, HACKRF_MAX_FREQ_HZ } from "./hackrf.js";
import { RTLSDRDevice, R820T_GAINS_DB, RTLSDR_MAX_FREQ_HZ } from "./rtlsdr.js";
import { DemoSDRDevice } from "./demo.js";
import { DspEngine, MODES, MODE_CONFIG, clampBandwidth } from "./dsp.js";
import { SpectrumView } from "./spectrum.js";
import { AudioPlayer } from "./audio.js";
import { WavRecorder } from "./wav.js";
import { MemoryStore } from "./memories.js";
import { ScannerController, validateScanRange } from "./scanner.js";
import { AdsbTracker, DEFAULT_RADAR_REF } from "./adsb.js";
import { RadarMapView } from "./map.js";
import { renderNoaaLineRgba, NOAA_LINE_WIDTH } from "./noaa.js";

const AUDIO_RATE = 48_000;
// Tune the scanner's hardware LO 200 kHz above the channel to avoid the DC spike.
const SCANNER_OFFSET_HZ = 200_000;
// A main-thread hiccup delivers every queued USB transfer at once. The worker is
// far faster than real time, so absorb that burst instead of dropping samples.
const MAX_WORKER_IN_FLIGHT = 16;
const VFO_PLACES = [
  1_000_000_000,
  100_000_000, 10_000_000, 1_000_000,
  100_000, 10_000, 1_000,
  100, 10, 1,
];

const SAMPLE_RATE_OPTIONS = {
  hackrf: [
    { value: 2_000_000, label: "2.000 MSPS" },
    { value: 4_000_000, label: "4.000 MSPS" },
    { value: 8_000_000, label: "8.000 MSPS" },
  ],
  rtlsdr: [
    { value: 1_024_000, label: "1.024 MSPS" },
    { value: 2_000_000, label: "2.000 MSPS (ADS-B)" },
    { value: 2_048_000, label: "2.048 MSPS" },
    { value: 2_400_000, label: "2.400 MSPS" },
  ],
  demo: [
    { value: 1_024_000, label: "1.024 MSPS" },
    { value: 2_000_000, label: "2.000 MSPS (ADS-B)" },
    { value: 2_048_000, label: "2.048 MSPS" },
    { value: 2_400_000, label: "2.400 MSPS" },
  ],
};

const MODE_STEP_HZ = {
  WFM: 100_000,
  NFM: 12_500,
  AM: 25_000,
  USB: 1_000,
  LSB: 1_000,
  CW: 500,
};

const state = {
  device: null,
  deviceType: null, // "hackrf" | "rtlsdr" | "demo" | null
  centerFreqHz: 99_500_000,
  offsetHz: 0,
  mode: "WFM",
  bandwidthHz: MODE_CONFIG.WFM.defaultBw,
  sampleRate: 1_024_000,
  fftSize: 2048,
  averaging: 0.62,
  peakHold: false,
  squelchDb: -70,
  agcMode: "medium",
  minDb: -115,
  maxDb: -15,
  palette: "classic",
  audioPaused: false,
  dspMs: 0,
  usingWorker: false,
  workerInFlight: 0,
  recordings: [],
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

// Set when frequency/mode changes; delivered with the next DSP config so the
// engine clears squelch hysteresis left over from the previous channel.
let pendingSquelchReset = false;
let isConnecting = false;
let scannerOwnedRecording = false;
let scanStartBusy = false;


// DSP Worker with transparent main-thread fallback
let dspWorker = null;
let fallbackEngine = null;

const audioPlayer = new AudioPlayer(AUDIO_RATE);
const recorder = new WavRecorder(AUDIO_RATE, onRecordingReady);

// DOM Helpers
const $ = (id) => document.getElementById(id);
const workspace = $("workspace");
const sidebar = $("sidebar");
const sidebarBackdrop = $("sidebarBackdrop");

const statusPill = $("statusPill");
const statusText = $("statusText");
const usbWarning = $("usbWarning");
const errorBanner = $("errorBanner");
const errorText = $("errorText");
const btnCloseError = $("btnCloseError");

const vfoDigitsEl = $("vfoDigits");
const btnDirectFreq = $("btnDirectFreq");
const freqForm = $("freqForm");
const freqInput = $("freqInput");
const btnCancelFreq = $("btnCancelFreq");

const btnHackrf = $("btnHackrf");
const btnRtlsdr = $("btnRtlsdr");
const btnDemo = $("btnDemo");
const btnDisconnect = $("btnDisconnect");
const btnMute = $("btnMute");
const btnRecordTop = $("btnRecordTop");
const btnRecordSide = $("btnRecordSide");
const btnToggleSidebar = $("btnToggleSidebar");

const smeterLabel = $("smeterLabel");
const smeterFill = $("smeterFill");
const metricSignal = $("metricSignal");
const metricSnr = $("metricSnr");
const metricSquelch = $("metricSquelch");
const metricClip = $("metricClip");
const metricMode = $("metricMode");
const zoomLabel = $("zoomLabel");
const btnZoomOut = $("btnZoomOut");
const btnZoomReset = $("btnZoomReset");
const btnZoomIn = $("btnZoomIn");

const modeButtons = Array.from(document.querySelectorAll(".mode-btn"));
const presetButtons = Array.from(document.querySelectorAll(".preset-btn"));
const tabButtons = Array.from(document.querySelectorAll(".tab-btn"));
const tabPanels = Array.from(document.querySelectorAll(".tab-panel"));

const bwSlider = $("bwSlider");
const bwValue = $("bwValue");
const sampleRateSelect = $("sampleRateSelect");
const dspEngineLabel = $("dspEngineLabel");
const agcSelect = $("agcSelect");
const squelchSlider = $("squelchSlider");
const squelchValue = $("squelchValue");
const volumeSlider = $("volumeSlider");
const volumeValue = $("volumeValue");

const gainHackrf = $("gainHackrf");
const gainRtlsdr = $("gainRtlsdr");
const lnaSlider = $("lnaSlider");
const lnaValue = $("lnaValue");
const vgaSlider = $("vgaSlider");
const vgaValue = $("vgaValue");
const ampToggle = $("ampToggle");
const rtlAgcToggle = $("rtlAgcToggle");
const rtlGainSlider = $("rtlGainSlider");
const rtlGainValue = $("rtlGainValue");

const paletteSelect = $("paletteSelect");
const fftSizeSelect = $("fftSizeSelect");
const avgSlider = $("avgSlider");
const avgValue = $("avgValue");
const minDbSlider = $("minDbSlider");
const minDbValue = $("minDbValue");
const maxDbSlider = $("maxDbSlider");
const maxDbValue = $("maxDbValue");
const peakHoldToggle = $("peakHoldToggle");
const btnResetPeak = $("btnResetPeak");

const autoRecordToggle = $("autoRecordToggle");
const recordingsList = $("recordingsList");
const recCount = $("recCount");

const spectrumView = new SpectrumView($("spectrumCanvas"), $("waterfallCanvas"), {
  onOffsetChange: (off) => {
    if (scanner.running && off !== state.offsetHz) scanner.stop();
    if (off !== state.offsetHz) {
      state.tuneSeq++;
      pendingSquelchReset = true;
    }
    state.offsetHz = off;
    syncDspConfig();
    renderVfo();
  },
  onBandwidthChange: (bw) => {
    state.bandwidthHz = bw;
    syncBwUi();
    syncDspConfig();
  },
  onSquelchChange: (db) => {
    state.squelchDb = db;
    squelchSlider.value = String(db);
    squelchValue.textContent = `${db} dB`;
    syncDspConfig();
  },
  onZoomChange: (z) => {
    zoomLabel.textContent = `${z.toFixed(z % 1 === 0 ? 0 : 1)}×`;
  },
  onMemoryClick: (mem) => {
    tuneToMemory(mem);
  },
});

// Expose minimal test/debug handle for headless verification
window.__sdrApp = {
  state,
  spectrumView,
  get usingWorker() {
    return state.usingWorker;
  },
};

function initDsp() {
  try {
    const w = new Worker(new URL("./dsp-worker.js", import.meta.url), { type: "module" });
    w.onmessage = (e) => {
      const msg = e.data;
      if (msg && msg.type === "result") {
        state.workerInFlight = Math.max(0, state.workerInFlight - 1);
        // Drop results computed for a previous tuning (stale blocks in flight).
        const seq = Number.isFinite(msg.tuneSeq) ? msg.tuneSeq : msg.metrics?.tuneSeq;
        if (Number.isFinite(seq) && seq !== state.tuneSeq) return;
        handleDspResult(msg);
      }
    };
    w.onerror = () => {
      if (dspWorker) {
        dspWorker.terminate();
        dspWorker = null;
      }
      state.usingWorker = false;
      state.workerInFlight = 0;
      fallbackEngine = new DspEngine(AUDIO_RATE, state.fftSize);
      dspEngineLabel.textContent = "Main thread";
      syncDspConfig();
    };
    dspWorker = w;
    state.usingWorker = true;
    dspEngineLabel.textContent = "Web Worker";
  } catch {
    state.usingWorker = false;
    fallbackEngine = new DspEngine(AUDIO_RATE, state.fftSize);
    dspEngineLabel.textContent = "Main thread";
  }
  syncDspConfig();
}

function syncDspConfig() {
  const cfg = {
    mode: state.mode,
    offsetHz: state.offsetHz,
    bandwidthHz: state.bandwidthHz,
    fftSize: state.fftSize,
    averaging: state.averaging,
    peakHold: state.peakHold,
    squelchDb: state.squelchDb,
    agcMode: state.agcMode,
    decoderMode: state.decoderMode,
    centerFreqHz: state.centerFreqHz,
    adsbEnabled: state.adsbEnabled,
    acarsEnabled: state.acarsEnabled,
    ism433Mode: state.ism433Mode,
    sstvManualMode: state.sstvManualMode,
    sstvSlantPct: state.sstvSlantPct,
    tuneSeq: state.tuneSeq,
    resetSquelch: pendingSquelchReset,
  };
  pendingSquelchReset = false;
  if (dspWorker) {
    dspWorker.postMessage({ type: "config", config: cfg });
  } else if (fallbackEngine) {
    fallbackEngine.configure(cfg);
  }
  const quickAdsb = $("btnQuickAdsb");
  if (quickAdsb) {
    const active =
      state.adsbEnabled &&
      Math.abs(state.centerFreqHz + state.offsetHz - 1_090_000_000) <= 500_000;
    quickAdsb.classList.toggle("active", active);
    quickAdsb.setAttribute("aria-pressed", active ? "true" : "false");
  }
  spectrumView.setState({
    centerFreqHz: state.centerFreqHz,
    sampleRate: state.sampleRate,
    offsetHz: state.offsetHz,
    mode: state.mode,
    bandwidthHz: state.bandwidthHz,
    squelchDb: state.squelchDb,
    minDb: state.minDb,
    maxDb: state.maxDb,
    palette: state.palette,
    peakHold: state.peakHold,
    memories: memoryStore.getAll(),
  });
}

function handleIqBlock(iq, sampleRate, clipRatio) {
  if (sampleRate && sampleRate !== state.sampleRate) {
    state.sampleRate = sampleRate;
    spectrumView.setState({ sampleRate });
  }
  if (dspWorker) {
    if (state.workerInFlight >= MAX_WORKER_IN_FLIGHT) return; // drop frame only if worker queue is backed up
    state.workerInFlight++;
    dspWorker.postMessage(
      { type: "iq", iq, sampleRate: state.sampleRate, clipRatio },
      [iq.buffer]
    );
  } else if (fallbackEngine) {
    const res = fallbackEngine.processBlock(iq, state.sampleRate, clipRatio);
    res.tuneSeq = res.metrics.tuneSeq;
    handleDspResult(res);
  }
}

function handleDspResult(res) {
  const { spectrumDb, peakDb, audio, metrics, decoded } = res;
  spectrumView.pushSpectrum(spectrumDb, peakDb);

  if (audio && audio.length) {
    if (!state.audioPaused) {
      audioPlayer.push(audio);
    }
    const snr = ScannerController.metricSnr(metrics);
    recorder.push(audio, metrics.squelchOpen, {
      freqHz: getTunedFreqHz(),
      mode: state.mode,
      bandwidthHz: state.bandwidthHz,
      source: recordingSource(),
      peakSnrDb: snr,
    });
    updateRecordButtons();
  }

  // Telemetry & S-Meter
  state.dspMs = metrics.dspMs;
  smeterLabel.textContent = metrics.sUnits.label;
  smeterFill.style.width = `${Math.round(metrics.sUnits.normalized * 100)}%`;
  metricSignal.textContent = `${metrics.signalDb.toFixed(1)} dBFS`;
  metricSnr.textContent = `${metrics.snrDb.toFixed(1)} dB`;
  metricSquelch.textContent = metrics.squelchOpen ? "ABERTO" : "FECHADO";
  metricSquelch.dataset.open = metrics.squelchOpen ? "true" : "false";
  metricClip.textContent = `${metrics.clipPct.toFixed(1)}%`;
  state.lastMetrics = metrics;
  if (scanner.running) {
    scanner.tick(metrics);
  }
  updateSubtoneUi(metrics.subtone || null);
  if (decoded) {
    handleDecodedOutput(decoded);
  }
  updateStatusPill();
}

function getTunedFreqHz() {
  return Math.max(1_000_000, Math.round(state.centerFreqHz + state.offsetHz));
}

function formatBw(bwHz) {
  if (bwHz >= 1000) return `${(bwHz / 1000).toFixed(bwHz % 1000 === 0 ? 0 : 1)} kHz`;
  return `${bwHz} Hz`;
}

function updateStatusPill() {
  if (!state.device) {
    statusPill.dataset.state = "idle";
    statusText.textContent = "Desconectado";
    return;
  }
  const msps = (state.sampleRate / 1e6).toFixed(state.sampleRate % 1e6 === 0 ? 0 : 2);
  const dspStr = state.dspMs > 0 ? ` · ${state.dspMs.toFixed(1)} ms DSP` : "";
  statusPill.dataset.state = state.deviceType === "demo" ? "demo" : "connected";
  const label =
    state.deviceType === "hackrf"
      ? "HackRF One"
      : state.deviceType === "rtlsdr"
      ? "RTL-SDR"
      : "Demo";
  statusText.textContent = `${label} · ${msps} MSPS${dspStr}`;
}

// Interactive VFO (10 clickable/scrollable digits — supports up to 6 GHz / 1090 MHz ADS-B)
function buildVfoDigits() {
  vfoDigitsEl.innerHTML = "";
  VFO_PLACES.forEach((step, idx) => {
    if (idx === 1 || idx === 4 || idx === 7) {
      const sep = document.createElement("span");
      sep.className = "vfo-sep";
      sep.textContent = ".";
      vfoDigitsEl.appendChild(sep);
    }
    const span = document.createElement("span");
    span.className = "vfo-digit";
    span.dataset.step = String(step);
    span.textContent = "0";
    span.title = `Clique cima (+)/baixo (-) ou role: ±${step.toLocaleString("pt-BR")} Hz`;

    span.addEventListener("click", (e) => {
      const rect = span.getBoundingClientRect();
      const delta = e.clientY - rect.top < rect.height / 2 ? step : -step;
      tuneToFrequency(getTunedFreqHz() + delta);
    });

    span.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const delta = e.deltaY < 0 ? step : -step;
        tuneToFrequency(getTunedFreqHz() + delta);
      },
      { passive: false }
    );

    vfoDigitsEl.appendChild(span);
  });
}

function renderVfo() {
  const freq = getTunedFreqHz();
  const str = String(Math.min(6_000_000_000, Math.max(0, freq))).padStart(10, "0");
  const digitEls = vfoDigitsEl.querySelectorAll(".vfo-digit");
  let leading = true;
  for (let i = 0; i < 10; i++) {
    const ch = str[i];
    if (ch !== "0" || i >= 3) leading = false;
    digitEls[i].textContent = ch;
    digitEls[i].classList.toggle("dim", leading);
  }
}

async function tuneToFrequency(targetHz, keepOffset = false, options = {}) {
  // Manual tuning (VFO, direct MHz, presets, memories...) stops a running scanner.
  if (!options.fromScanner && scanner.running) {
    scanner.stop();
  }
  const clamped = Math.max(1_000_000, Math.min(6_000_000_000, Math.round(targetHz)));
  const isAdsbTarget = Math.abs(clamped - 1_090_000_000) <= 500_000;
  const deviceMaxHz =
    state.deviceType === "rtlsdr" ? RTLSDR_MAX_FREQ_HZ :
    state.deviceType === "hackrf" ? HACKRF_MAX_FREQ_HZ : 6_000_000_000;
  const scannerOffset =
    options.fromScanner &&
    state.sampleRate >= 1_000_000 &&
    !isAdsbTarget &&
    clamped + SCANNER_OFFSET_HZ <= deviceMaxHz;
  const useOffset = keepOffset && Math.abs(clamped - state.centerFreqHz) <= state.sampleRate * 0.44;
  const nextOffset = scannerOffset ? -SCANNER_OFFSET_HZ : useOffset ? clamped - state.centerFreqHz : 0;
  const nextCenter = scannerOffset ? clamped + SCANNER_OFFSET_HZ : useOffset ? state.centerFreqHz : clamped;
  const changed = nextCenter !== state.centerFreqHz || nextOffset !== state.offsetHz;

  // Serialize concurrent tunes: only the newest request may apply post-tune state.
  const reqSeq = changed ? ++state.tuneSeq : state.tuneSeq;
  if (changed) pendingSquelchReset = true;

  if (useOffset) {
    state.offsetHz = nextOffset;
  } else {
    state.centerFreqHz = nextCenter;
    state.offsetHz = nextOffset;
    if (state.device && typeof state.device.setFrequency === "function") {
      try {
        await state.device.setFrequency(nextCenter);
      } catch (err) {
        if (reqSeq === state.tuneSeq) showError("Erro ao sintonizar: " + err.message);
      }
    }
  }
  if (reqSeq !== state.tuneSeq) {
    // Superseded: if this older hardware tune landed after the newer one,
    // re-assert the newest center frequency so hardware matches the UI.
    if (!useOffset && state.device && typeof state.device.setFrequency === "function") {
      try {
        await state.device.setFrequency(state.centerFreqHz);
      } catch {
        // ignore
      }
    }
    return false;
  }

  if (Math.abs(clamped - 1_090_000_000) <= 500_000) {
    state.adsbEnabled = true;
    if (state.sampleRate !== 2_000_000) {
      await setSampleRateValue(2_000_000);
      if (reqSeq !== state.tuneSeq) return false;
    }
  } else {
    state.adsbEnabled = false;
  }
  if (changed) resetDecoders("rds");
  syncDspConfig();
  renderVfo();
  return true;
}

async function setSampleRateValue(sr) {
  state.sampleRate = sr;
  if (state.device && typeof state.device.setSampleRate === "function") {
    try {
      await state.device.setSampleRate(sr);
    } catch (err) {
      showError(`Erro ao ajustar taxa de amostragem: ${err.message}`);
    }
  }
  populateSampleRates(state.deviceType || "demo");
  spectrumView.setState({ sampleRate: state.sampleRate });
  updateStatusPill();
}

function setMode(mode) {
  if (!MODE_CONFIG[mode]) return;
  if (state.mode !== mode) {
    state.tuneSeq++;
    pendingSquelchReset = true;
  }
  state.mode = mode;
  state.bandwidthHz = MODE_CONFIG[mode].defaultBw;
  modeButtons.forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
  syncBwUi();
  syncDspConfig();
}

function syncBwUi() {
  const cfg = MODE_CONFIG[state.mode] || MODE_CONFIG.NFM;
  bwSlider.min = String(cfg.minBw);
  bwSlider.max = String(cfg.maxBw);
  bwSlider.step = String(cfg.maxBw <= 10_000 ? 100 : 500);
  bwSlider.value = String(clampBandwidth(state.mode, state.bandwidthHz));
  const txt = formatBw(state.bandwidthHz);
  bwValue.textContent = txt;
  metricMode.textContent = `${state.mode} · ${txt}`;
}

function populateSampleRates(type) {
  const opts = SAMPLE_RATE_OPTIONS[type] || SAMPLE_RATE_OPTIONS.demo;
  sampleRateSelect.innerHTML = "";
  for (const o of opts) {
    const el = document.createElement("option");
    el.value = String(o.value);
    el.textContent = o.label;
    sampleRateSelect.appendChild(el);
  }
  sampleRateSelect.value = String(state.sampleRate);
  if (!sampleRateSelect.value) {
    sampleRateSelect.value = String(opts[0].value);
  }
}

function showError(msg) {
  errorText.textContent = msg;
  errorBanner.classList.remove("hidden");
}

function hideError() {
  errorBanner.classList.add("hidden");
}

async function disconnectCurrent() {
  if (scanner.running) scanner.stop();
  if (recorder.recording) recorder.stop();
  if (state.device) {
    try {
      await state.device.close();
    } catch {
      // ignore close errors
    }
    state.device = null;
    state.deviceType = null;
  }
  state.workerBusy = false;
  btnDisconnect.classList.add("hidden");
  gainHackrf.classList.add("hidden");
  gainRtlsdr.classList.add("hidden");
  updateStatusPill();
  updateRecordButtons();
}

// One-click ADS-B setup (receive only)
let quickAdsbPromise = null;

function isAdsbTuned() {
  return (
    state.adsbEnabled &&
    Math.abs(state.centerFreqHz + state.offsetHz - 1_090_000_000) <= 500_000
  );
}

async function applyCurrentGains(dev, type) {
  if (!dev) return;
  if (type === "rtlsdr") {
    await dev.setGainMode(!rtlAgcToggle.checked);
    if (!rtlAgcToggle.checked) {
      await dev.setGain(R820T_GAINS_DB[Number(rtlGainSlider.value)] ?? 42.1);
    }
    return;
  }
  if (typeof dev.setLnaGain === "function") await dev.setLnaGain(state.lnaGain);
  if (typeof dev.setVgaGain === "function") await dev.setVgaGain(state.vgaGain);
  if (typeof dev.setAmpEnable === "function") await dev.setAmpEnable(state.amp);
}

async function activateAdsbRadar() {
  hideError();
  if (scanner.running) scanner.stop();

  setMode("AM");
  if (state.decoderMode !== "auto" && state.decoderMode !== "adsb") {
    state.decoderMode = "auto";
    decoderModeBtns.forEach((b) =>
      b.classList.toggle("active", b.dataset.decoderMode === "auto")
    );
  }

  const rtl = Boolean(state.device && state.deviceType === "rtlsdr");
  if (!rtl) {
    state.lnaGain = 40;
    state.vgaGain = 40;
    state.amp = true;
    lnaSlider.value = "40";
    vgaSlider.value = "40";
    ampToggle.checked = true;
    lnaValue.textContent = "40 dB";
    vgaValue.textContent = "40 dB";
    $("ampValue").textContent = "ON";
  }
  if (rtl || !state.device) {
    const idx = R820T_GAINS_DB.findIndex((g) => g >= 42);
    rtlAgcToggle.checked = false;
    rtlGainSlider.disabled = false;
    rtlGainSlider.value = String(idx);
    rtlGainValue.textContent = R820T_GAINS_DB[idx].toFixed(1) + " dB";
  }

  setViewMode(window.innerWidth >= 768 ? "split" : "map");
  const decoderTab = tabButtons.find((b) => b.dataset.tab === "decoders");
  if (decoderTab) decoderTab.click();
  // Keep the map visible on mobile instead of covering it with the drawer.
  toggleSidebar(!isMobileLayout());

  $("adsbHint").classList.toggle("hidden", Boolean(state.device));

  await tuneToFrequency(1_090_000_000, false);
  if (state.sampleRate !== 2_000_000) await setSampleRateValue(2_000_000);
  state.adsbEnabled = true;

  try {
    if (state.device) await applyCurrentGains(state.device, state.deviceType);
  } catch (err) {
    showError("Erro ao ajustar ganhos: " + err.message);
  }

  populateSampleRates(state.deviceType || "demo");
  syncDspConfig();
  renderVfo();
  updateStatusPill();
}

async function connectDevice(type) {
  if (isConnecting) return false;
  isConnecting = true;
  try {
    return await connectDeviceInner(type);
  } finally {
    isConnecting = false;
  }
}

async function connectDeviceInner(type) {
  hideError();
  await disconnectCurrent();

  try {
    await audioPlayer.start();
    let dev;
    if (type === "hackrf") {
      dev = await HackRFDevice.requestDevice();
      await dev.open();
      state.sampleRate = dev.sampleRate;
      await dev.setFrequency(state.centerFreqHz);
      await dev.setLnaGain(state.lnaGain);
      await dev.setVgaGain(state.vgaGain);
      await dev.setAmpEnable(state.amp);
      gainHackrf.classList.remove("hidden");
    } else if (type === "rtlsdr") {
      dev = await RTLSDRDevice.requestDevice();
      await dev.open();
      state.sampleRate = dev.sampleRate;
      await dev.setFrequency(state.centerFreqHz);
      await dev.setGainMode(!rtlAgcToggle.checked);
      if (!rtlAgcToggle.checked) {
        const g = R820T_GAINS_DB[Number(rtlGainSlider.value)] || 29.7;
        await dev.setGain(g);
      }
      gainRtlsdr.classList.remove("hidden");
    } else {
      dev = new DemoSDRDevice();
      state.demoDevicesCreated = (state.demoDevicesCreated || 0) + 1;
      await dev.open();
      state.sampleRate = dev.sampleRate;
      await dev.setFrequency(state.centerFreqHz);
    }

    // Preserve ADS-B settings chosen before or during connection.
    if (quickAdsbPromise) await quickAdsbPromise;
    if (isAdsbTuned()) {
      state.sampleRate = 2_000_000;
      if (type !== "hackrf" || dev.sampleRate !== 2_000_000) {
        await dev.setSampleRate(2_000_000);
      }
      await dev.setFrequency(state.centerFreqHz);
      await applyCurrentGains(dev, type);
    }

    state.device = dev;
    state.deviceType = type;
    $("adsbHint").classList.add("hidden");
    populateSampleRates(type);
    btnDisconnect.classList.remove("hidden");
    spectrumView.clearWaterfall();
    if (dspWorker) dspWorker.postMessage({ type: "reset" });
    else if (fallbackEngine) fallbackEngine.reset();
    syncDspConfig();
    updateStatusPill();

    await dev.startRx(
      (iq, sr, clip) => handleIqBlock(iq, sr, clip),
      (err) => showError(`Erro USB: ${err.message}`)
    );
  } catch (err) {
    if (err && err.name === "NotFoundError") return; // user canceled WebUSB dialog
    showError(err?.message || String(err));
    await disconnectCurrent();
  }
}

// Recordings UI
function updateRecordButtons() {
  const active = recorder.recording;
  btnRecordTop.classList.toggle("recording", active);
  btnRecordTop.setAttribute("aria-pressed", active ? "true" : "false");
  btnRecordTop.textContent = active ? "■ REC" : "● REC";
  btnRecordSide.classList.toggle("recording", active);
  btnRecordSide.textContent = active ? "■ Parar gravação .wav" : "● Iniciar gravação .wav";
}

function recordingSource() {
  if (state.deviceType === "hackrf") return "HackRF One";
  if (state.deviceType === "rtlsdr") return "RTL-SDR";
  if (state.deviceType === "demo") return "Demo";
  return "SDR";
}

function toggleRecording() {
  if (recorder.recording) {
    recorder.stop();
    scannerOwnedRecording = false;
  } else {
    recorder.start(
      {
        freqHz: getTunedFreqHz(),
        mode: state.mode,
        bandwidthHz: state.bandwidthHz,
        source: recordingSource(),
      },
      "manual"
    );
  }
  updateRecordButtons();
}

function onRecordingReady(rec) {
  state.recordings.unshift(rec);
  recCount.textContent = String(state.recordings.length);
  renderRecordings();
  updateRecordButtons();
}

function renderRecordings() {
  if (!state.recordings.length) {
    recordingsList.innerHTML = '<p class="empty-msg">Nenhuma gravação ainda. Clique em ● REC ou pressione R.</p>';
    return;
  }
  recordingsList.innerHTML = "";
  for (const rec of state.recordings) {
    const item = document.createElement("div");
    item.className = "rec-item";

    const meta = document.createElement("div");
    meta.className = "rec-meta";
    meta.innerHTML = `<span>${(rec.freqHz / 1e6).toFixed(3)} MHz · ${rec.mode}</span><span>${rec.durationSec.toFixed(1)} s</span>`;

    const audio = document.createElement("audio");
    audio.controls = true;
    audio.src = rec.url;

    const dl = document.createElement("a");
    dl.className = "btn btn-ghost btn-xs";
    dl.href = rec.url;
    dl.download = rec.filename;
    dl.textContent = `⬇ Baixar ${rec.filename}`;

    item.append(meta, audio, dl);
    recordingsList.appendChild(item);
  }
}

// Sidebar / Drawer toggle
function isMobileLayout() {
  return window.innerWidth <= 960;
}

function toggleSidebar(forceOpen = null) {
  if (isMobileLayout()) {
    const next = forceOpen !== null ? forceOpen : !workspace.classList.contains("drawer-open");
    workspace.classList.toggle("drawer-open", next);
    sidebarBackdrop.classList.toggle("hidden", !next);
    btnToggleSidebar.setAttribute("aria-expanded", next ? "true" : "false");
  } else {
    const collapsed = forceOpen !== null ? !forceOpen : !workspace.classList.contains("sidebar-collapsed");
    workspace.classList.toggle("sidebar-collapsed", collapsed);
    btnToggleSidebar.setAttribute("aria-expanded", collapsed ? "false" : "true");
    setTimeout(() => spectrumView.resize(), 180);
  }
}

// Event Bindings
btnHackrf.addEventListener("click", () => connectDevice("hackrf"));
btnRtlsdr.addEventListener("click", () => connectDevice("rtlsdr"));
btnDemo.addEventListener("click", () => connectDevice("demo"));
btnDisconnect.addEventListener("click", () => disconnectCurrent());
btnCloseError.addEventListener("click", hideError);

btnMute.addEventListener("click", () => {
  const muted = !audioPlayer.muted;
  audioPlayer.setMuted(muted);
  btnMute.textContent = muted ? "🔇" : "🔊";
  btnMute.setAttribute("aria-pressed", muted ? "true" : "false");
});

btnRecordTop.addEventListener("click", toggleRecording);
btnRecordSide.addEventListener("click", toggleRecording);
btnToggleSidebar.addEventListener("click", () => toggleSidebar());
sidebarBackdrop.addEventListener("click", () => toggleSidebar(false));

// Direct MHz frequency input
btnDirectFreq.addEventListener("click", () => {
  freqInput.value = (getTunedFreqHz() / 1e6).toFixed(3);
  freqForm.classList.remove("hidden");
  freqInput.focus();
  freqInput.select();
});

btnCancelFreq.addEventListener("click", () => freqForm.classList.add("hidden"));

freqForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const raw = freqInput.value.replace(",", ".").trim();
  const mhz = Number.parseFloat(raw);
  if (Number.isFinite(mhz) && mhz >= 1 && mhz <= 6000) {
    tuneToFrequency(Math.round(mhz * 1e6));
  }
  freqForm.classList.add("hidden");
});

// Zoom buttons
btnZoomIn.addEventListener("click", () => spectrumView.zoomIn());
btnZoomOut.addEventListener("click", () => spectrumView.zoomOut());
btnZoomReset.addEventListener("click", () => spectrumView.resetZoom());

// Sidebar tabs
tabButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    const target = btn.dataset.tab;
    tabButtons.forEach((b) => {
      const active = b === btn;
      b.classList.toggle("active", active);
      b.setAttribute("aria-selected", active ? "true" : "false");
    });
    tabPanels.forEach((p) => p.classList.toggle("active", p.id === `tab-${target}`));
  });
});

// Mode buttons
modeButtons.forEach((btn) => {
  btn.addEventListener("click", () => setMode(btn.dataset.mode));
});

// Presets
presetButtons.forEach((btn) => {
  btn.addEventListener("click", async () => {
    const f = Number(btn.dataset.freq);
    const m = btn.dataset.mode;
    setMode(m);
    await tuneToFrequency(f);
    if (isMobileLayout()) toggleSidebar(false);
  });
});

// Radio controls
bwSlider.addEventListener("input", () => {
  state.bandwidthHz = clampBandwidth(state.mode, Number(bwSlider.value));
  syncBwUi();
  syncDspConfig();
});

sampleRateSelect.addEventListener("change", async () => {
  const sr = Number(sampleRateSelect.value);
  state.sampleRate = sr;
  if (state.device && typeof state.device.setSampleRate === "function") {
    try {
      await state.device.setSampleRate(sr);
    } catch (err) {
      showError(`Erro ao mudar taxa de amostragem: ${err.message}`);
    }
  }
  spectrumView.clearWaterfall();
  syncDspConfig();
  updateStatusPill();
});

agcSelect.addEventListener("change", () => {
  state.agcMode = agcSelect.value;
  syncDspConfig();
});

squelchSlider.addEventListener("input", () => {
  state.squelchDb = Number(squelchSlider.value);
  squelchValue.textContent = `${state.squelchDb} dB`;
  syncDspConfig();
});

volumeSlider.addEventListener("input", () => {
  const v = Number(volumeSlider.value);
  volumeValue.textContent = `${v}%`;
  audioPlayer.setVolume(v / 100);
});

// Hardware gains
lnaSlider.addEventListener("input", async () => {
  const v = Number(lnaSlider.value);
  state.lnaGain = v;
  lnaValue.textContent = `${v} dB`;
  if (state.deviceType === "hackrf" && state.device) await state.device.setLnaGain(v);
});

vgaSlider.addEventListener("input", async () => {
  const v = Number(vgaSlider.value);
  state.vgaGain = v;
  vgaValue.textContent = `${v} dB`;
  if (state.deviceType === "hackrf" && state.device) await state.device.setVgaGain(v);
});

ampToggle.addEventListener("change", async () => {
  state.amp = ampToggle.checked;
  $("ampValue").textContent = state.amp ? "ON" : "OFF";
  if (state.deviceType === "hackrf" && state.device) {
    await state.device.setAmpEnable(ampToggle.checked);
  }
});

rtlAgcToggle.addEventListener("change", async () => {
  const manual = !rtlAgcToggle.checked;
  rtlGainSlider.disabled = !manual;
  if (state.deviceType === "rtlsdr" && state.device) {
    await state.device.setGainMode(manual);
    if (manual) {
      const g = R820T_GAINS_DB[Number(rtlGainSlider.value)] || 29.7;
      await state.device.setGain(g);
    }
  }
});

rtlGainSlider.addEventListener("input", async () => {
  const g = R820T_GAINS_DB[Number(rtlGainSlider.value)] || 29.7;
  rtlGainValue.textContent = `${g.toFixed(1)} dB`;
  if (state.deviceType === "rtlsdr" && state.device && !rtlAgcToggle.checked) {
    await state.device.setGain(g);
  }
});

// Visual controls
paletteSelect.addEventListener("change", () => {
  state.palette = paletteSelect.value;
  syncDspConfig();
});

fftSizeSelect.addEventListener("change", () => {
  state.fftSize = Number(fftSizeSelect.value);
  syncDspConfig();
});

avgSlider.addEventListener("input", () => {
  const pct = Number(avgSlider.value);
  state.averaging = pct / 100;
  avgValue.textContent = `${pct}%`;
  syncDspConfig();
});

minDbSlider.addEventListener("input", () => {
  state.minDb = Math.min(state.maxDb - 10, Number(minDbSlider.value));
  minDbValue.textContent = `${state.minDb} dB`;
  syncDspConfig();
});

maxDbSlider.addEventListener("input", () => {
  state.maxDb = Math.max(state.minDb + 10, Number(maxDbSlider.value));
  maxDbValue.textContent = `${state.maxDb} dB`;
  syncDspConfig();
});

peakHoldToggle.addEventListener("change", () => {
  state.peakHold = peakHoldToggle.checked;
  syncDspConfig();
});

btnResetPeak.addEventListener("click", () => {
  if (dspWorker) dspWorker.postMessage({ type: "resetPeak" });
  else if (fallbackEngine) fallbackEngine.resetPeakHold();
});

autoRecordToggle.addEventListener("change", () => {
  recorder.autoSquelch = autoRecordToggle.checked;
});

// Keyboard Shortcuts
window.addEventListener("keydown", (e) => {
  const tag = (e.target && e.target.tagName) || "";
  if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;

  if (e.key === "m" || e.key === "M") {
    e.preventDefault();
    btnMute.click();
  } else if (e.key === "r" || e.key === "R") {
    e.preventDefault();
    toggleRecording();
  } else if (e.key === " ") {
    e.preventDefault();
    state.audioPaused = !state.audioPaused;
  } else if (e.key === "ArrowLeft") {
    e.preventDefault();
    tuneToFrequency(getTunedFreqHz() - (MODE_STEP_HZ[state.mode] || 10_000), true);
  } else if (e.key === "ArrowRight") {
    e.preventDefault();
    tuneToFrequency(getTunedFreqHz() + (MODE_STEP_HZ[state.mode] || 10_000), true);
  } else if (e.key === "+" || e.key === "=") {
    e.preventDefault();
    spectrumView.zoomIn();
  } else if (e.key === "-") {
    e.preventDefault();
    spectrumView.zoomOut();
  } else if (e.key >= "1" && e.key <= "6") {
    const idx = Number(e.key) - 1;
    if (MODES[idx]) setMode(MODES[idx]);
  }
});

window.addEventListener("resize", () => spectrumView.resize());
window.addEventListener("beforeunload", () => {
  if (state.device) state.device.close();
});


// ============================================================================
// Phase 2: Memories, Scanner & Live Decoders Controllers
// ============================================================================

const memoryStore = new MemoryStore();

const memCount = $("memCount");
const decCount = $("decCount");
const btnAddMemCurrent = $("btnAddMemCurrent");
const btnExportMemJson = $("btnExportMemJson");
const btnExportMemCsv = $("btnExportMemCsv");
const btnImportMem = $("btnImportMem");
const memImportFile = $("memImportFile");
const memForm = $("memForm");
const memEditId = $("memEditId");
const memNameInput = $("memNameInput");
const memFreqInput = $("memFreqInput");
const memModeInput = $("memModeInput");
const memBwInput = $("memBwInput");
const memGroupInput = $("memGroupInput");
const memScanInput = $("memScanInput");
const btnCancelMemForm = $("btnCancelMemForm");
const memGroupFilter = $("memGroupFilter");
const memSearchInput = $("memSearchInput");
const memList = $("memList");
const memFeedback = $("memFeedback");

const scanStatusBadge = $("scanStatusBadge");
const scanTopBadge = $("scanTopBadge");
const scanTopState = $("scanTopState");
const btnScanModeMem = $("btnScanModeMem");
const btnScanModeRange = $("btnScanModeRange");
const scanMemoriesOpts = $("scanMemoriesOpts");
const scanRangeOpts = $("scanRangeOpts");
const scanGroupSelect = $("scanGroupSelect");
const scanStartMhz = $("scanStartMhz");
const scanEndMhz = $("scanEndMhz");
const scanStepSelect = $("scanStepSelect");
const scanRangeModeSelect = $("scanRangeModeSelect");
const scanDwellSlider = $("scanDwellSlider");
const scanDwellValue = $("scanDwellValue");
const scanHoldSlider = $("scanHoldSlider");
const scanHoldValue = $("scanHoldValue");
const scanAutoRecToggle = $("scanAutoRecToggle");
const btnScanToggle = $("btnScanToggle");
const btnScanSkip = $("btnScanSkip");
const scanCurrentInfo = $("scanCurrentInfo");
const scanSkippedCount = $("scanSkippedCount");
const scanSkippedList = $("scanSkippedList");
const btnScanClearSkipped = $("btnScanClearSkipped");
const scanHitsCount = $("scanHitsCount");
const scanHitsList = $("scanHitsList");
const btnScanClearHits = $("btnScanClearHits");

const decoderModeBtns = Array.from(document.querySelectorAll("[data-decoder-mode]"));
const btnDecClear = $("btnDecClear");
const btnDecExportTxt = $("btnDecExportTxt");
const btnDecExportJson = $("btnDecExportJson");
const rdsTopBadge = $("rdsTopBadge");
const rdsTopPs = $("rdsTopPs");
const rdsSyncBadge = $("rdsSyncBadge");
const rdsPiValue = $("rdsPiValue");
const rdsPsValue = $("rdsPsValue");
const rdsGroupsValue = $("rdsGroupsValue");
const rdsRtValue = $("rdsRtValue");
const cwWpmBadge = $("cwWpmBadge");
const cwConsole = $("cwConsole");
const aprsCountBadge = $("aprsCountBadge");
const aprsFeed = $("aprsFeed");

function triggerDownload(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function tuneToMemory(mem) {
  if (!mem) return;
  setMode(mem.mode);
  if (Number.isFinite(mem.bandwidthHz)) {
    state.bandwidthHz = clampBandwidth(mem.mode, mem.bandwidthHz);
    syncBwUi();
  }
  if (mem.adsb) state.adsbEnabled = true;
  if (Number.isFinite(mem.sampleRate) && mem.sampleRate !== state.sampleRate) {
    await setSampleRateValue(mem.sampleRate);
  }
  await tuneToFrequency(mem.freqHz, false);
}

function showMemFeedback(msg, isError = false) {
  memFeedback.textContent = msg;
  memFeedback.style.color = isError ? "#fb7185" : "#34d399";
  memFeedback.classList.remove("hidden");
  clearTimeout(showMemFeedback._t);
  showMemFeedback._t = setTimeout(() => memFeedback.classList.add("hidden"), 4500);
}

function refreshGroupSelects() {
  const groups = memoryStore.getGroups();
  for (const sel of [memGroupFilter, scanGroupSelect]) {
    const prev = sel.value || "ALL";
    sel.innerHTML = '<option value="ALL">Todos os grupos</option>';
    for (const g of groups) {
      const opt = document.createElement("option");
      opt.value = g;
      opt.textContent = g;
      sel.appendChild(opt);
    }
    sel.value = groups.includes(prev) ? prev : "ALL";
  }
}

function renderMemories() {
  const all = memoryStore.getAll();
  memCount.textContent = String(all.length);
  spectrumView.setState({ memories: all });
  refreshGroupSelects();

  const filtered = memoryStore.filter({
    group: memGroupFilter.value,
    query: memSearchInput.value,
  });

  if (filtered.length === 0) {
    memList.innerHTML = '<p class="empty-msg">Nenhuma memória encontrada.</p>';
    return;
  }

  memList.innerHTML = "";
  for (const m of filtered) {
    const item = document.createElement("div");
    item.className = "mem-item";
    item.innerHTML = `
      <div class="mem-main" title="Clique para sintonizar">
        <div class="mem-name">${escapeHtml(m.name)}</div>
        <div class="mem-meta">${(m.freqHz / 1e6).toFixed(3)} MHz · ${escapeHtml(m.mode)} · ${escapeHtml(m.group)}</div>
      </div>
      <div class="mem-actions">
        <button type="button" class="mem-scan-btn ${m.scan ? "active" : ""}" data-act="scan" title="Ativar/desativar no Scanner">SCAN</button>
        <button type="button" class="btn btn-ghost btn-xs" data-act="edit" title="Editar">✎</button>
        <button type="button" class="btn btn-ghost btn-xs" data-act="del" title="Excluir">×</button>
      </div>
    `;
    item.querySelector(".mem-main").addEventListener("click", () => tuneToMemory(m));
    item.querySelector('[data-act="scan"]').addEventListener("click", () => {
      memoryStore.toggleScan(m.id);
    });
    item.querySelector('[data-act="edit"]').addEventListener("click", () => openMemoryForm(m));
    item.querySelector('[data-act="del"]').addEventListener("click", () => {
      memoryStore.remove(m.id);
    });
    memList.appendChild(item);
  }
}

function openMemoryForm(mem = null) {
  if (mem) {
    memEditId.value = mem.id;
    memNameInput.value = mem.name;
    memFreqInput.value = (mem.freqHz / 1e6).toFixed(4);
    memModeInput.value = mem.mode;
    memBwInput.value = String(mem.bandwidthHz);
    memGroupInput.value = mem.group;
    memScanInput.checked = Boolean(mem.scan);
  } else {
    const f = getTunedFreqHz();
    memEditId.value = "";
    memNameInput.value = `${(f / 1e6).toFixed(3)} MHz ${state.mode}`;
    memFreqInput.value = (f / 1e6).toFixed(4);
    memModeInput.value = state.mode;
    memBwInput.value = String(state.bandwidthHz);
    memGroupInput.value = "Geral";
    memScanInput.checked = true;
  }
  memForm.classList.remove("hidden");
  memNameInput.focus();
}

btnAddMemCurrent.addEventListener("click", () => openMemoryForm(null));
btnCancelMemForm.addEventListener("click", () => memForm.classList.add("hidden"));

memForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const freqMhz = parseFloat(memFreqInput.value.replace(",", "."));
  if (!Number.isFinite(freqMhz) || freqMhz < 0.1 || freqMhz > 6000) {
    showMemFeedback("Frequência inválida (0.1–6000 MHz).", true);
    return;
  }
  const payload = {
    name: memNameInput.value.trim(),
    freqHz: Math.round(freqMhz * 1e6),
    mode: memModeInput.value,
    bandwidthHz: Number(memBwInput.value) || MODE_CONFIG[memModeInput.value].defaultBw,
    group: memGroupInput.value.trim() || "Geral",
    scan: memScanInput.checked,
  };
  if (memEditId.value) {
    memoryStore.update(memEditId.value, payload);
    showMemFeedback("Memória atualizada.");
  } else {
    memoryStore.add(payload);
    showMemFeedback("Memória salva.");
  }
  memForm.classList.add("hidden");
});

memGroupFilter.addEventListener("change", renderMemories);
memSearchInput.addEventListener("input", renderMemories);

btnExportMemJson.addEventListener("click", () => {
  triggerDownload("sdr-web-memories.json", memoryStore.exportJson(), "application/json");
});

btnExportMemCsv.addEventListener("click", () => {
  triggerDownload("sdr-web-memories.csv", memoryStore.exportCsv(), "text/csv;charset=utf-8");
});

btnImportMem.addEventListener("click", () => memImportFile.click());
memImportFile.addEventListener("change", async () => {
  const file = memImportFile.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const isJson = file.name.toLowerCase().endsWith(".json") || text.trim().startsWith("{") || text.trim().startsWith("[");
    const res = isJson ? memoryStore.importJson(text, { merge: true }) : memoryStore.importCsv(text, { merge: true });
    showMemFeedback(`Importado: +${res.added} novas (${res.skipped} ignoradas/duplicadas).`);
  } catch (err) {
    showMemFeedback(`Erro ao importar: ${err.message}`, true);
  } finally {
    memImportFile.value = "";
  }
});

memoryStore.onChange(renderMemories);

// --- Scanner Controller ---
const scanner = new ScannerController({
  onTune: (ch) => {
    setMode(ch.mode);
    if (Number.isFinite(ch.bandwidthHz)) {
      state.bandwidthHz = clampBandwidth(ch.mode, ch.bandwidthHz);
      syncBwUi();
    }
    const p = tuneToFrequency(ch.freqHz, false, { fromScanner: true });
    // tuneToFrequency bumps state.tuneSeq synchronously before its first await.
    scanner.expectTuneSeq(state.tuneSeq);
    return p;
  },
  onStateChange: () => renderScannerUi(),
  onHit: () => renderScannerUi(),
  onRecordStart: (ch) => {
    // Never take over (or later stop) a recording the user started manually.
    if (!recorder.recording) {
      recorder.start(
        {
          freqHz: ch.freqHz,
          mode: ch.mode,
          bandwidthHz: state.bandwidthHz,
          source: recordingSource(),
          peakSnrDb: scanner.getStatus().activePeakSnrDb,
        },
        "scanner"
      );
      scannerOwnedRecording = true;
      updateRecordButtons();
    }
  },
  onRecordStop: () => {
    if (scannerOwnedRecording && recorder.recording) {
      recorder.stop();
      updateRecordButtons();
    }
    scannerOwnedRecording = false;
  },
});

function renderScannerUi() {
  const st = scanner.getStatus();
  scanStatusBadge.dataset.state = st.state;
  scanStatusBadge.textContent = st.waitingCooldown
    ? "AGUARDANDO COOLDOWN"
    : st.state === "holding"
    ? "SINAL (HOLD)"
    : st.state === "scanning"
    ? "VARRENDO"
    : "PARADO";

  scanTopBadge.classList.toggle("hidden", !st.running);
  if (st.running) {
    scanTopState.textContent = st.state === "holding" ? "HOLD" : "SCAN";
  }

  btnScanToggle.textContent = st.running ? "■ Parar Scanner" : "▶ Iniciar Scanner";
  btnScanToggle.classList.toggle("btn-danger", st.running);
  btnScanToggle.classList.toggle("btn-primary", !st.running);
  btnScanSkip.disabled = !st.running;

  if (st.running && st.currentChannel) {
    const ch = st.currentChannel;
    scanCurrentInfo.textContent = `[${st.currentIndex + 1}/${st.channelCount}] ${(ch.freqHz / 1e6).toFixed(3)} MHz · ${ch.mode} · ${ch.name}`;
  } else {
    scanCurrentInfo.textContent = "Aguardando início...";
  }

  const skipped = scanner.getSkipped();
  scanSkippedCount.textContent = String(skipped.length);
  scanSkippedList.innerHTML = "";
  for (const s of skipped) {
    const chip = document.createElement("span");
    chip.className = "skip-chip";
    chip.textContent = `${(s.freqHz / 1e6).toFixed(3)} MHz`;
    scanSkippedList.appendChild(chip);
  }

  scanHitsCount.textContent = String(scanner.hits.length);
  if (scanner.hits.length === 0) {
    scanHitsList.innerHTML = '<p class="empty-msg">Nenhum hit registrado ainda.</p>';
  } else {
    scanHitsList.innerHTML = "";
    for (const h of scanner.hits.slice(0, 30)) {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "hit-item";
      el.dataset.freqHz = String(h.freqHz);
      el.dataset.mode = h.mode;
      el.title = "Sintonizar " + (h.freqHz / 1e6).toFixed(3) + " MHz (" + h.mode + ")";
      el.setAttribute("aria-label", "Sintonizar hit " + h.name + " em " + (h.freqHz / 1e6).toFixed(3) + " MHz");
      el.addEventListener("click", async () => {
        if (scanner.running) scanner.stop();
        if (MODE_CONFIG[h.mode]) setMode(h.mode);
        await tuneToFrequency(h.freqHz, false);
      });
      const timeStr = new Date(h.timestamp).toLocaleTimeString("pt-BR");
      el.innerHTML = `
        <div class="hit-top">
          <span>${escapeHtml(h.name)} (${(h.freqHz / 1e6).toFixed(3)} MHz)</span>
          <span>${timeStr}</span>
        </div>
        <div class="hit-sub">${escapeHtml(h.mode)} · ${escapeHtml(h.group)} · Pico SNR ${h.peakSnrDb.toFixed(1)} dB · ${(h.durationMs / 1000).toFixed(1)}s</div>
      `;
      scanHitsList.appendChild(el);
    }
  }
}

function setScanModeUi(mode) {
  scanner.configure({ mode });
  btnScanModeMem.classList.toggle("active", mode === "memories");
  btnScanModeRange.classList.toggle("active", mode === "range");
  scanMemoriesOpts.classList.toggle("hidden", mode !== "memories");
  scanRangeOpts.classList.toggle("hidden", mode !== "range");
}

btnScanModeMem.addEventListener("click", () => setScanModeUi("memories"));
btnScanModeRange.addEventListener("click", () => setScanModeUi("range"));

scanDwellSlider.addEventListener("input", () => {
  const v = Number(scanDwellSlider.value);
  scanDwellValue.textContent = `${v} ms`;
  scanner.configure({ dwellMs: v });
});

scanHoldSlider.addEventListener("input", () => {
  const v = Number(scanHoldSlider.value);
  scanHoldValue.textContent = `${(v / 1000).toFixed(1)} s`;
  scanner.configure({ holdMs: v });
});

scanAutoRecToggle.addEventListener("change", () => {
  scanner.configure({ autoRecord: scanAutoRecToggle.checked });
});

function readScannerControls() {
  const snrEl = $("scanSnrSlider");
  const maxHoldEl = $("scanMaxHoldSlider");
  scanner.configure({
    group: scanGroupSelect.value,
    rangeMode: scanRangeModeSelect.value,
    dwellMs: Number(scanDwellSlider.value),
    holdMs: Number(scanHoldSlider.value),
    autoRecord: scanAutoRecToggle.checked,
    minSnrDb: snrEl ? Number(snrEl.value) : 12,
    maxHoldSec: maxHoldEl ? Number(maxHoldEl.value) : 15,
  });
}

btnScanToggle.addEventListener("click", async () => {
  if (scanner.running) {
    scanner.stop();
    return;
  }
  if (scanStartBusy || isConnecting) return;
  scanStartBusy = true;
  btnScanToggle.disabled = true;
  try {
    hideError();
    let range = null;
    if (scanner.config.mode === "range") {
      range = validateScanRange(scanStartMhz.value, scanEndMhz.value, scanStepSelect.value);
      if (!range.ok) {
        showError(range.error);
        return;
      }
    }
    if (!state.device) {
      await connectDevice("demo");
      if (!state.device) return; // connection failed or cancelled
    }
    readScannerControls();
    if (range) {
      scanner.configure({ startHz: range.startHz, endHz: range.endHz, stepHz: range.stepHz });
    }
    const res = scanner.start(memoryStore.getAll());
    if (!res.ok) {
      showError(res.reason || "Nenhum canal disponível para o scanner.");
    }
  } finally {
    scanStartBusy = false;
    btnScanToggle.disabled = false;
  }
});

const scanSnrSlider = $("scanSnrSlider");
const scanSnrValue = $("scanSnrValue");
if (scanSnrSlider) {
  scanSnrSlider.addEventListener("input", () => {
    const v = Number(scanSnrSlider.value);
    scanSnrValue.textContent = v + " dB";
    scanner.configure({ minSnrDb: v });
  });
}

const scanMaxHoldSlider = $("scanMaxHoldSlider");
const scanMaxHoldValue = $("scanMaxHoldValue");
if (scanMaxHoldSlider) {
  scanMaxHoldSlider.addEventListener("input", () => {
    const v = Number(scanMaxHoldSlider.value);
    scanMaxHoldValue.textContent = v > 0 ? v + " s" : "sem limite";
    scanner.configure({ maxHoldSec: v });
  });
}

btnScanSkip.addEventListener("click", () => scanner.skipCurrent());
btnScanClearSkipped.addEventListener("click", () => scanner.clearSkipped());
btnScanClearHits.addEventListener("click", () => scanner.clearHits());


// --- Phase 3: ADS-B Tracker, ACARS Feed & Interactive Radar Map ---
const stageContent = $("stageContent");
const radarPanel = $("radarPanel");
const viewModeBtns = Array.from(document.querySelectorAll("[data-view-mode]"));
const adsbTopBadge = $("adsbTopBadge");
const adsbTopCount = $("adsbTopCount");
const adsbCountBadge = $("adsbCountBadge");
const adsbSideList = $("adsbSideList");
const btnOpenRadarFromDec = $("btnOpenRadarFromDec");
const acarsCountBadge = $("acarsCountBadge");
const acarsFeed = $("acarsFeed");
const btnRadarEngine = $("btnRadarEngine");
const btnRadarCenter = $("btnRadarCenter");
const btnRadarClearTrails = $("btnRadarClearTrails");

const adsbTracker = new AdsbTracker({
  ttlMs: 90_000,
  refLat: DEFAULT_RADAR_REF.lat,
  refLon: DEFAULT_RADAR_REF.lon,
});

const radarMap = new RadarMapView({
  canvasEl: $("radarCanvas"),
  leafletEl: $("leafletMap"),
  infoEl: $("radarInfo"),
  tableBodyEl: $("radarAcTableBody"),
  countBadgeEl: $("radarCountBadge"),
  modeBtnEl: btnRadarEngine,
  refLat: DEFAULT_RADAR_REF.lat,
  refLon: DEFAULT_RADAR_REF.lon,
  refLabel: DEFAULT_RADAR_REF.label,
});

function setViewMode(mode) {
  if (!["spectrum", "map", "split"].includes(mode)) return;
  state.viewMode = mode;
  stageContent.dataset.view = mode;
  radarPanel.classList.toggle("hidden", mode === "spectrum");
  viewModeBtns.forEach((b) => b.classList.toggle("active", b.dataset.viewMode === mode));
  requestAnimationFrame(() => {
    spectrumView.resize();
    radarMap.resize();
  });
}

viewModeBtns.forEach((btn) => {
  btn.addEventListener("click", () => setViewMode(btn.dataset.viewMode));
});

btnOpenRadarFromDec.addEventListener("click", () => setViewMode("map"));

$("btnQuickAdsb").addEventListener("click", () => {
  if (quickAdsbPromise) return;
  quickAdsbPromise = activateAdsbRadar()
    .catch((err) => showError("Erro ao configurar ADS-B: " + err.message))
    .finally(() => {
      quickAdsbPromise = null;
    });
});
$("btnCloseAdsbHint").addEventListener("click", () => $("adsbHint").classList.add("hidden"));
btnRadarEngine.addEventListener("click", () => radarMap.toggleEngine());
btnRadarCenter.addEventListener("click", () =>
  radarMap.centerOn(DEFAULT_RADAR_REF.lat, DEFAULT_RADAR_REF.lon, 120)
);
btnRadarClearTrails.addEventListener("click", () => {
  adsbTracker.clearTrails();
  radarMap.clearTrails();
  refreshAdsbUi();
});

window.addEventListener("resize", () => {
  if (state.viewMode !== "spectrum") radarMap.resize();
});

function refreshAdsbUi() {
  const list = adsbTracker.getAircraft();
  radarMap.setAircraft(list);
  adsbCountBadge.textContent = `${list.length} ${list.length === 1 ? "avião" : "aviões"}`;
  if (list.length > 0) {
    adsbTopCount.textContent = String(list.length);
    adsbTopBadge.classList.remove("hidden");
  } else {
    adsbTopBadge.classList.add("hidden");
  }

  if (list.length === 0) {
    adsbSideList.innerHTML =
      '<p class="empty-msg">Sintonize 1090.000 MHz (2 MSPS) para rastrear aeronaves.</p>';
  } else {
    adsbSideList.innerHTML = "";
    for (const ac of list.slice(0, 15)) {
      const el = document.createElement("div");
      el.className = "adsb-mini-item";
      const alt =
        typeof ac.altitudeFt === "number"
          ? ac.altitudeFt >= 10_000
            ? `FL${Math.round(ac.altitudeFt / 100).toString().padStart(3, "0")}`
            : `${ac.altitudeFt} ft`
          : "—";
      el.innerHTML = `
        <div class="aprs-top">
          <span>✈ ${escapeHtml(ac.callsign || ac.icao)}</span>
          <span>${escapeHtml(alt)}</span>
        </div>
        <div class="aprs-path">ICAO ${escapeHtml(ac.icao)} · ${ac.speedKt ?? "—"} kt · ${ac.headingDeg ?? "—"}° · ${ac.frames} fr</div>
      `;
      el.addEventListener("click", () => {
        setViewMode("map");
        if (ac.lat !== null && ac.lon !== null) {
          radarMap.selected = { kind: "ac", id: ac.icao };
          radarMap.centerOn(ac.lat, ac.lon, 80);
          radarMap.setAircraft(adsbTracker.getAircraft());
        }
      });
      adsbSideList.appendChild(el);
    }
  }
  updateDecoderBadgeCount();
}

function renderAcarsFeed() {
  acarsCountBadge.textContent = `${state.acarsMessages.length} msg`;
  if (state.acarsMessages.length === 0) {
    acarsFeed.innerHTML =
      '<p class="empty-msg">Nenhuma mensagem ACARS válida (tente 131.550 MHz AM).</p>';
    return;
  }
  acarsFeed.innerHTML = "";
  for (const m of state.acarsMessages.slice(0, 40)) {
    const el = document.createElement("div");
    el.className = "acars-item";
    const t = new Date(m.timestamp).toLocaleTimeString("pt-BR");
    el.innerHTML = `
      <div class="acars-meta">
        <span>${escapeHtml(m.registration)}${m.flight ? " · " + escapeHtml(m.flight) : ""}</span>
        <span>${t}</span>
      </div>
      <div class="acars-sub">Label ${escapeHtml(m.label)} · Modo ${escapeHtml(m.mode)} · Blk ${escapeHtml(m.blockId)}${m.msgNo ? " · " + escapeHtml(m.msgNo) : ""}</div>
      <div class="acars-text">${escapeHtml(m.text || "(sem texto)")}</div>
    `;
    acarsFeed.appendChild(el);
  }
}

setInterval(() => {
  if (adsbTracker.size > 0) refreshAdsbUi();
}, 2500);

// --- Live Decoders UI ---
function resetDecoders(which = "all") {
  if (which === "all" || which === "cw") {
    state.cwText = "";
    cwConsole.textContent = "Aguardando sinal CW...";
  }
  if (which === "all" || which === "aprs") {
    state.aprsPackets = [];
    renderAprsFeed();
refreshAdsbUi();
renderAcarsFeed();
  }
  if (which === "all" || which === "rds") {
    state.rds = null;
    renderRdsUi();
  }
  if (which === "all" || which === "adsb") {
    adsbTracker.clear();
    refreshAdsbUi();
  }
  if (which === "all" || which === "acars") {
    state.acarsMessages = [];
    renderAcarsFeed();
  }
  if (which === "all" || which === "ism433") {
    state.ismSensors.clear();
    if (state.ismStats) state.ismStats = { ...state.ismStats, otherBursts: 0, sensors: 0 };
    renderIsmUi();
  }
  if (which === "all" || which === "subtone") {
    state.subtoneHistory = [];
    updateSubtoneUi(null, true);
  }
  if (which === "all" || which === "sstv") {
    clearSstvCanvas();
  }
  if (which === "all" || which === "noaa") {
    clearNoaaCanvas();
  }
  if (which === "all") {
    radarMap.clearAprsStations();
  }
  updateDecoderBadgeCount();
  if (dspWorker) dspWorker.postMessage({ type: "resetDecoders", which });
  else if (fallbackEngine) fallbackEngine.resetDecoders(which);
}

function updateDecoderBadgeCount() {
  const count =
    adsbTracker.size +
    state.acarsMessages.length +
    state.aprsPackets.length +
    state.ismSensors.size +
    (state.rds && state.rds.synced ? 1 : 0);
  decCount.textContent = String(count);
}

function renderRdsUi() {
  const r = state.rds;
  if (!r || !r.synced) {
    rdsSyncBadge.dataset.sync = "false";
    rdsSyncBadge.textContent = "SEM SYNC";
    rdsPiValue.textContent = "—";
    rdsPsValue.textContent = "—";
    rdsGroupsValue.textContent = "0";
    rdsRtValue.textContent = "Sintonize uma emissora WFM (ex.: 99.500 MHz no Demo).";
    rdsTopBadge.classList.add("hidden");
    return;
  }
  rdsSyncBadge.dataset.sync = "true";
  rdsSyncBadge.textContent = "SYNC";
  rdsPiValue.textContent = r.pi || "—";
  rdsPsValue.textContent = (r.ps || "").trim() || "—";
  rdsGroupsValue.textContent = String(r.groupsDecoded || 0);
  rdsRtValue.textContent = r.rt || "Aguardando RadioText...";
  if ((r.ps || "").trim()) {
    rdsTopPs.textContent = r.ps.trim();
    rdsTopBadge.classList.remove("hidden");
  }
}

function renderAprsFeed() {
  aprsCountBadge.textContent = `${state.aprsPackets.length} pct`;
  if (state.aprsPackets.length === 0) {
    aprsFeed.innerHTML = '<p class="empty-msg">Nenhum pacote AX.25 válido recebido (tente 144.390 MHz NFM).</p>';
    return;
  }
  aprsFeed.innerHTML = "";
  for (const p of state.aprsPackets.slice(0, 40)) {
    const el = document.createElement("div");
    el.className = "aprs-item";
    const t = new Date(p.timestamp).toLocaleTimeString("pt-BR");
    const pathStr = p.path && p.path.length ? ` via ${p.path.join(",")}` : "";
    el.innerHTML = `
      <div class="aprs-top">
        <span>${escapeHtml(p.src)} → ${escapeHtml(p.dst)}</span>
        <span>${t}</span>
      </div>
      <div class="aprs-path">${escapeHtml(pathStr)}</div>
      <div class="aprs-info">${escapeHtml(p.info)}</div>
    `;
    aprsFeed.appendChild(el);
  }
}

function handleDecodedOutput(decoded) {
  if (decoded.cwWpm) {
    state.cwWpm = decoded.cwWpm;
    cwWpmBadge.textContent = `${decoded.cwWpm} WPM`;
  }
  if (decoded.cwAppended) {
    state.cwText += decoded.cwAppended;
    if (state.cwText.length > 4000) state.cwText = state.cwText.slice(-4000);
    cwConsole.textContent = state.cwText;
    cwConsole.scrollTop = cwConsole.scrollHeight;
  }
  if (decoded.aprsPackets && decoded.aprsPackets.length > 0) {
    for (const pkt of decoded.aprsPackets) {
      state.aprsPackets.unshift(pkt);
      if (pkt.position) radarMap.addAprsStation(pkt);
    }
    if (state.aprsPackets.length > 100) state.aprsPackets.length = 100;
    renderAprsFeed();
    updateDecoderBadgeCount();
  }
  if (decoded.adsbFrames && decoded.adsbFrames.length > 0) {
    for (const fr of decoded.adsbFrames) {
      adsbTracker.update(fr);
    }
    refreshAdsbUi();
  }
  if (decoded.acarsMessages && decoded.acarsMessages.length > 0) {
    for (const msg of decoded.acarsMessages) {
      state.acarsMessages.unshift(msg);
    }
    if (state.acarsMessages.length > 100) state.acarsMessages.length = 100;
    renderAcarsFeed();
    updateDecoderBadgeCount();
  }
  if (decoded.ismPackets && decoded.ismPackets.length > 0) {
    for (const p of decoded.ismPackets) {
      state.ismSensors.set(p.key, p);
    }
    renderIsmUi();
  }
  if (decoded.ismStats) {
    const prev = state.ismStats;
    state.ismStats = decoded.ismStats;
    if (!prev || prev.active !== decoded.ismStats.active || prev.otherBursts !== decoded.ismStats.otherBursts || prev.mode !== decoded.ismStats.mode) {
      renderIsmUi();
    }
  }
  if (decoded.rds) {
    state.rds = decoded.rds;
    renderRdsUi();
    updateDecoderBadgeCount();
  }
  if (decoded.sstvRows && decoded.sstvRows.length > 0) {
    drawSstvRows(decoded.sstvRows);
  }
  if (decoded.sstvStatus) {
    updateSstvStatusUi(decoded.sstvStatus);
  }
  if (decoded.noaaLines && decoded.noaaLines.length > 0) {
    drawNoaaLines(decoded.noaaLines);
  }
  if (decoded.noaaStatus) {
    updateNoaaStatusUi(decoded.noaaStatus);
  }
}

decoderModeBtns.forEach((btn) => {
  btn.addEventListener("click", () => {
    state.decoderMode = btn.dataset.decoderMode;
    decoderModeBtns.forEach((b) => b.classList.toggle("active", b === btn));
    syncDspConfig();
  });
});

btnDecClear.addEventListener("click", () => resetDecoders("all"));

btnDecExportJson.addEventListener("click", () => {
  const payload = {
    exportedAt: new Date().toISOString(),
    rds: state.rds,
    cw: { wpm: state.cwWpm, text: state.cwText },
    aprs: state.aprsPackets,
    adsb: adsbTracker.getAircraft(),
    acars: state.acarsMessages,
  };
  triggerDownload("sdr-web-decoders.json", JSON.stringify(payload, null, 2), "application/json");
});

btnDecExportTxt.addEventListener("click", () => {
  const lines = [
    `=== SDR Web Decodificadores (${new Date().toISOString()}) ===`,
    "",
    "--- FM RDS ---",
    state.rds && state.rds.synced
      ? `PI: ${state.rds.pi} | PS: ${state.rds.ps} | RT: ${state.rds.rt}`
      : "(sem sync)",
    "",
    `--- Morse CW (${state.cwWpm} WPM) ---`,
    state.cwText || "(vazio)",
    "",
    `--- APRS (${state.aprsPackets.length} pacotes) ---`,
    ...state.aprsPackets.map((p) => `[${new Date(p.timestamp).toISOString()}] ${p.raw}`),
    "",
    `--- ADS-B (${adsbTracker.size} aeronaves) ---`,
    ...adsbTracker.getAircraft().map((a) => `${a.icao} ${a.callsign || "-"} alt=${a.altitudeFt ?? "-"}ft spd=${a.speedKt ?? "-"}kt hdg=${a.headingDeg ?? "-"} pos=${a.lat?.toFixed(4) ?? "-"},${a.lon?.toFixed(4) ?? "-"}`),
    "",
    `--- ACARS (${state.acarsMessages.length} mensagens) ---`,
    ...state.acarsMessages.map((m) => `[${new Date(m.timestamp).toISOString()}] ${m.registration} ${m.flight} [${m.label}] ${m.text}`),
  ];
  triggerDownload("sdr-web-decoders.txt", lines.join("\n"), "text/plain;charset=utf-8");
});

// Expose Phase 2 handles on debug hook
window.__sdrApp.memoryStore = memoryStore;
window.__sdrApp.scanner = scanner;
window.__sdrApp.tuneToMemory = tuneToMemory;
window.__sdrApp.tuneToFrequency = tuneToFrequency;
window.__sdrApp.setMode = setMode;
window.__sdrApp.adsbTracker = adsbTracker;
window.__sdrApp.radarMap = radarMap;
window.__sdrApp.setViewMode = setViewMode;
window.__sdrApp.setSampleRate = setSampleRateValue;

renderMemories();
renderScannerUi();
renderRdsUi();
renderAprsFeed();

// Boot
if (!("usb" in navigator)) {
  usbWarning.classList.remove("hidden");
  btnHackrf.disabled = true;
  btnRtlsdr.disabled = true;
}

buildVfoDigits();
renderVfo();
syncBwUi();
populateSampleRates("demo");
initDsp();
spectrumView.resize();


// ---------------------------------------------------------------------------
// Phase 4: CTCSS/DCS subtone + ISM 433 MHz weather sensors UI
// ---------------------------------------------------------------------------
const DEMO_ISM_NAMES = { "Nexus:42:1": "Varanda", "Nexus:59:2": "Sala", "Prologue:76:3": "Jardim" };

function formatAge(ms) {
  if (!Number.isFinite(ms)) return "—";
  const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (sec < 60) return `${sec}s atrás`;
  const min = Math.floor(sec / 60);
  return `${min}min atrás`;
}

function updateSubtoneUi(sub, force = false) {
  const prev = state.subtone;
  const same =
    !force &&
    ((prev && sub && prev.label === sub.label) || (!prev && !sub));
  state.subtone = sub;
  if (sub && sub.type) {
    const freqHz = getTunedFreqHz();
    const last = state.subtoneHistory[0];
    if (!last || last.label !== sub.label || last.freqHz !== freqHz) {
      state.subtoneHistory.unshift({ label: sub.label, freqHz, snrDb: sub.snrDb, at: Date.now() });
      if (state.subtoneHistory.length > 12) state.subtoneHistory.length = 12;
      renderSubtoneHistory();
    }
  }
  if (same) return;
  const badge = $("subtoneBadge");
  const value = $("subtoneValue");
  const snr = $("subtoneSnr");
  const top = $("subtoneTopBadge");
  const topVal = $("subtoneTopValue");
  const locked = !!(sub && sub.type && sub.stable !== false);
  if (badge) {
    badge.textContent = locked ? "TRAVADO" : "SEM SUBTOM";
    badge.dataset.sync = locked ? "true" : "false";
  }
  if (value) value.textContent = locked ? sub.label : "—";
  if (snr) snr.textContent = locked && sub.type === "CTCSS" ? `SNR ${Number(sub.snrDb || 0).toFixed(1)} dB` : locked ? "Golay OK" : "SNR —";
  if (top && topVal) {
    const show = locked && (state.mode === "NFM" || state.mode === "WFM");
    top.classList.toggle("hidden", !show);
    topVal.textContent = show ? sub.label.replace("CTCSS ", "").replace("DCS ", "") : "—";
  }
}

function renderSubtoneHistory() {
  const el = $("subtoneHistory");
  if (!el) return;
  if (state.subtoneHistory.length === 0) {
    el.innerHTML = '<p class="empty-msg">Nenhum subtom detectado ainda.</p>';
    return;
  }
  el.innerHTML = state.subtoneHistory
    .map(
      (h) =>
        `<div class="subtone-hist-item"><strong>${escapeHtml(h.label)}</strong><span>${(h.freqHz / 1e6).toFixed(4)} MHz · ${new Date(h.at).toLocaleTimeString("pt-BR")}</span></div>`
    )
    .join("");
}

function renderIsmUi() {
  const list = $("ismSensorList");
  const badge = $("ismStateBadge");
  const toggle = $("btnIsmToggle");
  const other = $("ismOtherStats");
  const stats = state.ismStats || { active: false, otherBursts: 0 };
  const modeLabel = state.ism433Mode === "on" ? "LIGADO" : state.ism433Mode === "off" ? "DESLIGADO" : "AUTO";
  if (toggle) {
    toggle.textContent = modeLabel === "AUTO" ? "Auto" : modeLabel === "LIGADO" ? "Ligado" : "Desligado";
    toggle.setAttribute("aria-pressed", stats.active ? "true" : "false");
  }
  if (badge) {
    badge.textContent = stats.active ? `${modeLabel} · ATIVO` : modeLabel;
    badge.dataset.sync = stats.active ? "true" : "false";
  }
  if (other) {
    const n = stats.otherBursts || 0;
    other.textContent =
      n > 0
        ? `Outras rajadas OOK: ${n} · pulso médio ${stats.otherPulseWidthUs || 0} µs · SNR ${Number(stats.otherSnrDb || 0).toFixed(1)} dB`
        : "Outras rajadas OOK: 0";
  }
  if (!list) return;
  const sensors = Array.from(state.ismSensors.values()).sort((a, b) => b.lastSeenMs - a.lastSeenMs);
  if (sensors.length === 0) {
    list.innerHTML = '<p class="empty-msg">Sintonize 433.920 MHz (AM) para receber sensores meteorológicos.</p>';
    return;
  }
  list.innerHTML = sensors
    .map((p) => {
      const name = DEMO_ISM_NAMES[p.key];
      const hum = p.humidity == null ? "—" : `${p.humidity} %`;
      const batt = p.batteryOk ? "OK" : "BAIXA";
      return `<div class="ism-sensor-item" data-sensor-key="${escapeHtml(p.key)}">
        <div class="ism-sensor-head"><span>${escapeHtml(p.protocol)} ID ${p.id}${name ? " · " + escapeHtml(name) : ""}</span><span>Canal ${p.channel}</span></div>
        <div class="ism-sensor-grid">
          <div><span>TEMPERATURA</span><strong>${Number(p.tempC).toFixed(1)} °C</strong></div>
          <div><span>UMIDADE</span><strong>${hum}</strong></div>
          <div><span>BATERIA</span><strong class="${p.batteryOk ? "" : "ism-batt-low"}">${batt}</strong></div>
          <div><span>PACOTES</span><strong>${p.packets}</strong></div>
          <div><span>SNR</span><strong>${Number(p.snrDb || 0).toFixed(1)} dB</strong></div>
          <div><span>ÚLTIMA LEITURA</span><strong>${formatAge(p.lastSeenMs)}</strong></div>
        </div>
      </div>`;
    })
    .join("");
  updateDecoderBadgeCount();
}

function ismExportRows() {
  return Array.from(state.ismSensors.values()).map((p) => ({
    protocol: p.protocol,
    id: p.id,
    channel: p.channel,
    tempC: p.tempC,
    humidity: p.humidity,
    batteryOk: p.batteryOk,
    snrDb: p.snrDb,
    packets: p.packets,
    lastSeen: new Date(p.lastSeenMs).toISOString(),
  }));
}

$("btnIsmToggle")?.addEventListener("click", () => {
  state.ism433Mode = state.ism433Mode === "auto" ? "on" : state.ism433Mode === "on" ? "off" : "auto";
  syncDspConfig();
  renderIsmUi();
});
$("btnIsmClear")?.addEventListener("click", () => resetDecoders("ism433"));
$("btnIsmExportJson")?.addEventListener("click", () => {
  const payload = {
    exportedAt: new Date().toISOString(),
    sensors: ismExportRows(),
    otherOokBursts: state.ismStats ? state.ismStats.otherBursts || 0 : 0,
  };
  triggerDownload("sdr-web-ism433-sensores.json", JSON.stringify(payload, null, 2), "application/json");
});
$("btnIsmExportCsv")?.addEventListener("click", () => {
  const header = "protocol,id,channel,tempC,humidity,batteryOk,snrDb,packets,lastSeen";
  const rows = ismExportRows().map((r) =>
    [r.protocol, r.id, r.channel, r.tempC, r.humidity ?? "", r.batteryOk, r.snrDb, r.packets, r.lastSeen].join(",")
  );
  triggerDownload("sdr-web-ism433-sensores.csv", [header, ...rows].join("\n"), "text/csv;charset=utf-8");
});
setInterval(() => {
  if (state.ismSensors.size > 0) renderIsmUi();
}, 5000);


// ---------------------------------------------------------------------------
// Phase 5: Live SSTV & NOAA APT Weather Satellite Image UI
// ---------------------------------------------------------------------------
const NOAA_MAX_STORED_LINES = 480;

function clearSstvCanvas() {
  const canvas = $("sstvCanvas");
  if (canvas) {
    canvas.width = 320;
    canvas.height = 240;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#060911";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
  }
  state.sstvStatus = null;
  state.sstvLinesDrawn = 0;
  updateSstvStatusUi(null, true);
}

function drawSstvRows(rows) {
  const canvas = $("sstvCanvas");
  if (!canvas || !rows || !rows.length) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  for (const row of rows) {
    if (!row || !row.rgba || !row.width || !row.height) continue;
    if (canvas.width !== row.width || canvas.height !== row.height || row.line === 0) {
      if (canvas.width !== row.width || canvas.height !== row.height) {
        canvas.width = row.width;
        canvas.height = row.height;
      }
      if (row.line === 0) {
        ctx.fillStyle = "#060911";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        state.sstvLinesDrawn = 0;
      }
    }
    if (row.line >= 0 && row.line < canvas.height) {
      const imgData = new ImageData(new Uint8ClampedArray(row.rgba), row.width, 1);
      ctx.putImageData(imgData, 0, row.line);
      state.sstvLinesDrawn = Math.max(state.sstvLinesDrawn, row.line + 1);
    }
  }
}

function updateSstvStatusUi(status, force = false) {
  const prev = state.sstvStatus;
  if (
    !force &&
    prev &&
    status &&
    prev.state === status.state &&
    prev.line === status.line &&
    prev.modeKey === status.modeKey &&
    prev.visCode === status.visCode &&
    prev.active === status.active
  ) {
    return;
  }
  state.sstvStatus = status;
  const badge = $("sstvStatusBadge");
  const info = $("sstvLineInfo");
  if (badge) {
    if (!status || status.state === "idle") {
      badge.textContent = status && status.active ? "ESCUTANDO" : "AGUARDANDO";
      badge.dataset.sync = "false";
    } else if (status.state === "vis") {
      badge.textContent = "LENDO VIS";
      badge.dataset.sync = "true";
    } else if (status.state === "receiving") {
      badge.textContent = status.modeName ? `RX · ${status.modeName}` : "RECEBENDO";
      badge.dataset.sync = "true";
    } else if (status.state === "complete") {
      badge.textContent = status.modeName ? `OK · ${status.modeName}` : "COMPLETO";
      badge.dataset.sync = "true";
    }
  }
  if (info) {
    const line = status ? status.line || 0 : 0;
    const total = status ? status.totalLines || 0 : 0;
    const visStr = status && status.visCode != null ? `VIS ${status.visCode}` : "VIS —";
    const modeStr = status && status.modeName ? ` · ${status.modeName}` : "";
    info.textContent = `Linha ${line} / ${total} · ${visStr}${modeStr}`;
  }
}

function clearNoaaCanvas() {
  state.noaaRawLines = [];
  state.noaaStatus = null;
  const canvas = $("noaaCanvas");
  if (canvas) {
    canvas.width = NOAA_LINE_WIDTH;
    canvas.height = 160;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#060911";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
  }
  updateNoaaStatusUi(null, true);
}

function redrawNoaaCanvas() {
  const canvas = $("noaaCanvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const n = state.noaaRawLines.length;
  const targetH = Math.max(160, n);
  if (canvas.width !== NOAA_LINE_WIDTH || canvas.height !== targetH) {
    canvas.width = NOAA_LINE_WIDTH;
    canvas.height = targetH;
  }
  ctx.fillStyle = "#060911";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let y = 0; y < n; y++) {
    const rgba = renderNoaaLineRgba(state.noaaRawLines[y], state.noaaPalette);
    ctx.putImageData(new ImageData(rgba, NOAA_LINE_WIDTH, 1), 0, y);
  }
}

function drawNoaaLines(lines) {
  const canvas = $("noaaCanvas");
  if (!canvas || !lines || !lines.length) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  let trimmed = false;
  for (const item of lines) {
    if (!item || !item.line || item.line.length < NOAA_LINE_WIDTH) continue;
    state.noaaRawLines.push(new Uint8Array(item.line));
    if (state.noaaRawLines.length > NOAA_MAX_STORED_LINES) {
      state.noaaRawLines.shift();
      trimmed = true;
    }
  }

  const n = state.noaaRawLines.length;
  const targetH = Math.max(160, n);
  if (trimmed || canvas.width !== NOAA_LINE_WIDTH || canvas.height !== targetH) {
    redrawNoaaCanvas();
    return;
  }

  const startY = n - lines.length;
  for (let i = 0; i < lines.length; i++) {
    const y = startY + i;
    if (y < 0 || y >= n) continue;
    const rgba = renderNoaaLineRgba(state.noaaRawLines[y], state.noaaPalette);
    ctx.putImageData(new ImageData(rgba, NOAA_LINE_WIDTH, 1), 0, y);
  }
}

function updateNoaaStatusUi(status, force = false) {
  const prev = state.noaaStatus;
  if (
    !force &&
    prev &&
    status &&
    prev.synced === status.synced &&
    prev.linesDecoded === status.linesDecoded &&
    prev.active === status.active
  ) {
    return;
  }
  state.noaaStatus = status;
  const badge = $("noaaSyncBadge");
  const info = $("noaaLineInfo");
  const synced = !!(status && status.synced);
  if (badge) {
    badge.textContent = synced ? "SYNC A/B OK" : status && status.active ? "BUSCANDO SYNC" : "SEM SYNC";
    badge.dataset.sync = synced ? "true" : "false";
  }
  if (info) {
    const count = state.noaaRawLines.length;
    const corr = status && status.lastCorr ? ` · corr ${(status.lastCorr * 100).toFixed(0)}%` : "";
    info.textContent = `${count} linhas · ${synced ? "Sync A/B travado" : "Aguardando Sync A/B"}${corr}`;
  }
}

function downloadCanvasPng(canvasId, filename) {
  const canvas = $(canvasId);
  if (!canvas) return;
  const url = canvas.toDataURL("image/png");
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

$("sstvModeSelect")?.addEventListener("change", (e) => {
  state.sstvManualMode = e.target.value || "auto";
  syncDspConfig();
});

$("sstvSlantSlider")?.addEventListener("input", (e) => {
  const val = Number(e.target.value) || 0;
  state.sstvSlantPct = val;
  const lbl = $("sstvSlantValue");
  if (lbl) lbl.textContent = `${val >= 0 ? "+" : ""}${val.toFixed(1)}%`;
  syncDspConfig();
});

$("btnSstvClear")?.addEventListener("click", () => resetDecoders("sstv"));
$("btnSstvDownload")?.addEventListener("click", () => {
  const mode = state.sstvStatus && state.sstvStatus.modeKey ? state.sstvStatus.modeKey : "sstv";
  downloadCanvasPng("sstvCanvas", `sdr-web-sstv-${mode}-${Date.now()}.png`);
});

$("btnQuickIssSstv")?.addEventListener("click", async () => {
  setMode("NFM");
  state.bandwidthHz = 12_500;
  syncBwUi();
  resetDecoders("sstv");
  await tuneToFrequency(145_800_000);
});

$("noaaPaletteSelect")?.addEventListener("change", (e) => {
  state.noaaPalette = e.target.value || "msa";
  redrawNoaaCanvas();
});

$("btnNoaaClear")?.addEventListener("click", () => resetDecoders("noaa"));
$("btnNoaaDownload")?.addEventListener("click", () => {
  downloadCanvasPng("noaaCanvas", `sdr-web-noaa-${state.noaaPalette}-${Date.now()}.png`);
});

$("btnQuickNoaa19")?.addEventListener("click", async () => {
  setMode("NFM");
  state.bandwidthHz = 38_000;
  syncBwUi();
  resetDecoders("noaa");
  await tuneToFrequency(137_100_000);
});

clearSstvCanvas();
clearNoaaCanvas();

// Register PWA Service Worker
if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
