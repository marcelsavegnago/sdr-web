// SDR Web — Professional Console Application Controller
import { formatNumber, formatTime, onLanguageChange, t } from "./i18n.js";
import { blocksFor } from "./usb-stream.js";
import { HackRFDevice } from "./hackrf.js";
import { RTLSDRDevice, R820T_GAINS_DB } from "./rtlsdr.js";
import { DemoSDRDevice } from "./demo.js";
import { DspEngine, MODES, MODE_CONFIG, clampBandwidth, dbfsToSUnits } from "./dsp.js";
import { SpectrumView } from "./spectrum.js";
import { RxMonitor } from "./diagnostics.js";
import { AudioPlayer } from "./audio.js";
import { WavRecorder } from "./wav.js";
import { MemoryStore, memoryText } from "./memories.js";
import { ScannerController, parseStrictDecimal } from "./scanner.js";
import { loadSettings, saveSettings } from "./settings.js";
import { $, formatBw, setActive } from "./dom.js";
import { state } from "./state.js";
import { ADSB_FREQ_HZ, MAX_TUNE_HZ, MIN_TUNE_HZ, isAdsbFrequency, planTuning } from "./tuning.js";
import { Reconnector } from "./reconnect.js";
import { WakeLock } from "./wake-lock.js";
import { createAntennasPanel } from "./ui-antennas.js";
import { createChannelsPanel } from "./ui-channels.js";
import { createCoveragePanel } from "./ui-coverage.js";
import { createDecodersPanel } from "./ui-decoders.js";
import { createDiagnosticsPanel } from "./ui-diagnostics.js";
import { createEventsPanel } from "./ui-events.js";
import { createImagesPanel } from "./ui-images.js";
import { createLrptPanel } from "./ui-lrpt.js";
import { createIqPanel } from "./ui-iq.js";
import { createMemoriesPanel } from "./ui-memories.js";
import { NOISE_SETTINGS, createNoisePanel } from "./ui-noise.js";
import { createPpmPanel } from "./ui-ppm.js";
import { createRadarPanel } from "./ui-radar.js";
import { createRecordingsPanel } from "./ui-recordings.js";
import { createRemotePanel } from "./ui-remote.js";
import { REMOTE_SETTINGS } from "./remote-protocol.js";
import { createSatellitesPanel } from "./ui-satellites.js";
import { createScannerPanel } from "./ui-scanner.js";
import { createSignalsPanel } from "./ui-signals.js";
import { CLOCK_HZ, LIMITS, createSweepPanel } from "./ui-sweep.js";
import { createHunterPanel } from "./ui-hunter.js";
import { HUNT_RATE } from "./hunter.js";
import { SWEEP_RATES, SweepAnalyzer } from "./sweep.js";
import { DEFAULT_RADAR_REF } from "./adsb.js";
import { APP_VERSION } from "./version.js";

const AUDIO_RATE = 48_000;
// A main-thread hiccup delivers every queued USB transfer at once. The worker is
// far faster than real time, so absorb that burst instead of dropping samples.
const WORKER_QUEUE_MIN = 16; // blocks
const WORKER_QUEUE_SEC = 0.3; // of signal waiting for the DSP: more than the USB queue delivers at once
const SWEEP_BUSY = 6; // blocks waiting: the sweep then skips half of the spectra
const METERS_MS = 60; // the eye does not follow the 244 blocks per second of 8 MSPS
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

// Set when frequency/mode changes; delivered with the next DSP config so the
// engine clears squelch hysteresis left over from the previous channel.
let pendingSquelchReset = false;
let isConnecting = false;
let followingSatellite = false;


// DSP Worker with transparent main-thread fallback
let dspWorker = null;
let fallbackEngine = null;
let fallbackSweep = null;

const audioPlayer = new AudioPlayer(AUDIO_RATE);
const recorder = new WavRecorder(AUDIO_RATE, (rec) => {
  addRecording(rec);
  events.add({
    type: "recording",
    at: rec.timestamp.getTime(),
    freqHz: rec.freqHz,
    mode: rec.mode,
    text: rec.filename,
    detail: `${formatNumber(rec.durationSec, 1, 1)} s`,
  });
  updateRecordButtons();
});

function addRecording(rec) {
  recordings.library.add(rec);
}

const monitor = new RxMonitor({ onLoss: (detail) => iq.recorder.noteLoss(detail) });

// DOM references
const shell = document.querySelector(".console-shell");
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

const modeButtons = Array.from(document.querySelectorAll(".mode-btn[data-mode]"));
const presetButtons = Array.from(document.querySelectorAll(".preset-btn"));
const tabButtons = Array.from(document.querySelectorAll(".tab-btn"));
const tabPanels = Array.from(document.querySelectorAll(".tab-panel"));

const bwSlider = $("bwSlider");
const bwValue = $("bwValue");
const sampleRateSelect = $("sampleRateSelect");
const dspEngineLabel = $("dspEngineLabel");
const agcSelect = $("agcSelect");
const stereoToggle = $("stereoToggle");
const stereoStatus = $("stereoStatus");
const keepAwakeToggle = $("keepAwakeToggle");
const wakeLock = new WakeLock();
const squelchSlider = $("squelchSlider");
const squelchValue = $("squelchValue");
const squelchAutoToggle = $("squelchAutoToggle");
const volumeSlider = $("volumeSlider");
const volumeValue = $("volumeValue");

const gainHackrf = $("gainHackrf");
const gainRtlsdr = $("gainRtlsdr");
const lnaSlider = $("lnaSlider");
const lnaValue = $("lnaValue");
const vgaSlider = $("vgaSlider");
const vgaValue = $("vgaValue");
const ampToggle = $("ampToggle");
const antennaPowerToggle = $("antennaPowerToggle");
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

const spectrumView = new SpectrumView($("spectrumCanvas"), $("waterfallCanvas"), {
  onOffsetChange: (off) => {
    if (activeSweep() || hunter.active) {
      tuneToFrequency(spectrumView.centerFreqHz + off);
      return;
    }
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
    syncSquelchUi();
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
      if (msg && msg.type === "sweep") {
        state.workerInFlight = Math.max(0, state.workerInFlight - 1);
        if (msg.result) handleSweepStep(msg.result);
      } else if (msg && msg.type === "result") {
        state.workerInFlight = Math.max(0, state.workerInFlight - 1);
        // Drop results computed for a previous tuning (stale blocks in flight).
        // A watched channel goes on while only the tuned one changes
        if (state.device && msg.centerFreqHz === state.centerFreqHz) channels.handle(msg.channels);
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
    squelchAuto: state.squelchAuto,
    agcMode: state.agcMode,
    noiseReduction: state.noiseReduction,
    notchMode: state.notchMode,
    notchHz: state.notchHz,
    blanker: state.blanker,
    stereo: state.stereo,
    watch: state.watch,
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
    const active = isAdsbTuned();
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
    squelchAuto: state.squelchAuto,
    minDb: state.minDb,
    maxDb: state.maxDb,
    palette: state.palette,
    peakHold: state.peakHold,
    memories: memoryStore.getAll(),
  });
  if (activeSweep()?.running) showSweepBand();
  remote.push();
  remote.syncHost();
  scheduleSettingsSave();
}

// Settings remembered between visits
let settingsTimer = null;

function scheduleSettingsSave() {
  // Keep the user's own channel, not a satellite's nor the ones the scanner is hopping through.
  // A capture's frequency is not the user's choice either, nor what someone else's radio is on.
  if (scanner.running || hunter.active || followingSatellite || state.deviceType === "replay" || state.deviceType === "remote") return;
  clearTimeout(settingsTimer);
  settingsTimer = setTimeout(persistSettings, 300);
}

function persistSettings() {
  clearTimeout(settingsTimer);
  settingsTimer = null;
  if (state.deviceType === "replay" || state.deviceType === "remote") return;
  saveSettings(globalThis.localStorage, {
    freqHz: getTunedFreqHz(),
    mode: state.mode,
    bandwidthHz: state.bandwidthHz,
    volume: Number(volumeSlider.value),
    squelchDb: state.squelchDb,
    squelchAuto: state.squelchAuto,
    agcMode: state.agcMode,
    stereo: state.stereo,
    keepAwake: state.keepAwake,
    watch: state.watch,
    watchRecord: state.watchRecord,
    ...Object.fromEntries(NOISE_SETTINGS.map((key) => [key, state[key]])),
    palette: state.palette,
    fftSize: state.fftSize,
    averaging: state.averaging,
    minDb: state.minDb,
    maxDb: state.maxDb,
    ppmHackrf: ppm.get("hackrf"),
    ppmRtlsdr: ppm.get("rtlsdr"),
  });
}

/** Mode, squelch, filters: what can also come from the other side of the remote access. */
function applyRadioSettings(s) {
  if (s.mode && s.mode !== state.mode) setMode(s.mode);
  for (const key of REMOTE_SETTINGS) if (s[key] !== undefined) state[key] = s[key];
  syncBwUi();
  syncSquelchUi();
  agcSelect.value = state.agcMode;
  noise.sync();
  stereoToggle.checked = state.stereo;
}

function applySavedSettings(s) {
  ppm.load(s);
  // Someone who had already chosen a threshold keeps it
  if (s.squelchAuto === undefined && s.squelchDb !== undefined && s.squelchDb !== -70) state.squelchAuto = false;
  for (const key of ["keepAwake", "watch", "watchRecord", "palette", "fftSize", "averaging", "minDb", "maxDb"]) {
    if (s[key] !== undefined) state[key] = s[key];
  }
  applyRadioSettings(s);
  if (s.volume !== undefined) {
    volumeSlider.value = String(s.volume);
    volumeValue.textContent = `${s.volume}%`;
    audioPlayer.setVolume(s.volume / 100);
  }
  keepAwakeToggle.checked = state.keepAwake;
  channels.sync();
  paletteSelect.value = state.palette;
  fftSizeSelect.value = String(state.fftSize);
  const avgPct = Math.round(state.averaging * 100);
  avgSlider.value = String(avgPct);
  avgValue.textContent = `${avgPct}%`;
  minDbSlider.value = String(state.minDb);
  minDbValue.textContent = `${state.minDb} dB`;
  maxDbSlider.value = String(state.maxDb);
  maxDbValue.textContent = `${state.maxDb} dB`;
  if (s.freqHz) tuneToFrequency(s.freqHz);
}

/** The one that has the radio now: the user's sweep or the one of the hunt. */
const activeSweep = () => (sweep.active ? sweep : hunter.sweep.active ? hunter.sweep : null);

/** Blocks for the sweep, which has its own frequency and rate: the user's stay in the state. */
function handleSweepBlock(samples, sampleRate, clipRatio) {
  const pairs = samples.length >>> 1;
  if (monitor.sampleRate !== sampleRate) monitor.restartClock(sampleRate);
  monitor.addBlock(pairs);
  if (dspWorker && state.workerInFlight >= blocksFor(WORKER_QUEUE_SEC, sampleRate, pairs, WORKER_QUEUE_MIN)) {
    monitor.dropped(pairs);
    return false;
  }
  monitor.accepted();
  const step = activeSweep()?.current;
  if (!step) return true; // the radio is changing frequency
  if (dspWorker) {
    state.workerInFlight++;
    dspWorker.postMessage({ type: "sweep", iq: samples, sampleRate, clipRatio, step, busy: state.workerInFlight > SWEEP_BUSY }, [samples.buffer]);
  } else {
    fallbackSweep ??= new SweepAnalyzer();
    const result = fallbackSweep.push(samples, sampleRate, clipRatio, step);
    if (result) handleSweepStep(result);
  }
  return true;
}

function handleSweepStep(result) {
  if (!activeSweep()?.handle(result)) return;
  spectrumView.setState({ centerFreqHz: result.centerHz, sampleRate: result.sampleRate });
  spectrumView.pushSpectrum(result.spectrumDb);
  result.spectrumDb = null; // the sweep keeps its results: hundreds of these would pile up
  satellites.tick(); // a pass that starts now takes the radio
}

function showSweepBand() {
  const last = activeSweep().results.at(-1);
  if (last) spectrumView.setState({ centerFreqHz: last.centerHz, sampleRate: last.sampleRate });
}

/** Returns false when the block could not be taken because the DSP is behind. */
function handleIqBlock(samples, sampleRate, clipRatio) {
  if (activeSweep()) return handleSweepBlock(samples, sampleRate, clipRatio);
  if (sampleRate && sampleRate !== state.sampleRate) {
    state.sampleRate = sampleRate;
    sampleRateSelect.value = String(sampleRate); // e.g. a block captured before the change
    spectrumView.setState({ sampleRate });
  }
  const pairs = samples.length >>> 1;
  const busy = Boolean(dspWorker) && state.workerInFlight >= blocksFor(WORKER_QUEUE_SEC, state.sampleRate, pairs, WORKER_QUEUE_MIN);
  if (busy && state.deviceType === "replay") return false; // a file can wait
  if (monitor.sampleRate !== state.sampleRate) monitor.restartClock(state.sampleRate);
  monitor.addBlock(pairs);
  // Record before anything is discarded: a slow DSP must not damage the capture.
  if (iq.recorder.recording) {
    if (iq.recorder.info.sampleRate !== state.sampleRate) iq.stop(t("A gravação parou porque a taxa de amostragem mudou."));
    else iq.recorder.push(samples);
  }
  if (busy) {
    monitor.dropped(pairs);
    return false;
  }
  monitor.accepted();
  if (dspWorker) {
    state.workerInFlight++;
    dspWorker.postMessage(
      { type: "iq", iq: samples, sampleRate: state.sampleRate, clipRatio },
      [samples.buffer]
    );
  } else if (fallbackEngine) {
    const res = fallbackEngine.processBlock(samples, state.sampleRate, clipRatio);
    res.tuneSeq = res.metrics.tuneSeq;
    channels.handle(res.channels);
    handleDspResult(res);
  }
  return true;
}

let metersAt = 0;

function showMeters(metrics) {
  smeterLabel.textContent = metrics.sUnits.label;
  smeterFill.style.width = `${Math.round(metrics.sUnits.normalized * 100)}%`;
  metricSignal.textContent = `${metrics.signalDb.toFixed(1)} dBFS`;
  metricSnr.textContent = `${metrics.snrDb.toFixed(1)} dB`;
  metricSquelch.textContent = metrics.squelchOpen ? t("ABERTO") : t("FECHADO");
  metricSquelch.dataset.open = metrics.squelchOpen ? "true" : "false";
  metricClip.textContent = `${metrics.clipPct.toFixed(1)}%`;
}

function handleDspResult(res) {
  if (!state.device) return; // block still in flight when the radio was stopped
  const { spectrumDb, peakDb, audio, audioRight, metrics, decoded } = res;
  spectrumView.pushSpectrum(spectrumDb, peakDb);

  if (audio && audio.length) {
    const mixed = channels.mix(audio, audioRight);
    // The hunt hops every few seconds: pieces of sound would only disturb
    if (!hunter.active) audioPlayer.push(mixed.left, mixed.right);
    const snr = ScannerController.metricSnr(metrics);
    if (!hunter.active) recorder.push(audio, metrics.squelchOpen, {
      freqHz: getTunedFreqHz(),
      mode: state.mode,
      bandwidthHz: state.bandwidthHz,
      source: recordingSource(),
      peakSnrDb: snr,
    }, audioRight);
    updateRecordButtons();
  }

  // Telemetry & S-Meter
  state.dspMs = metrics.dspMs;
  const now = performance.now();
  if (now - metersAt >= METERS_MS || metrics.squelchOpen !== state.lastMetrics?.squelchOpen) {
    metersAt = now;
    showMeters(metrics);
    updateStatusPill();
  }
  state.lastMetrics = metrics;
  // Every block of a radio has the same length, audio included
  noise.onMetrics(metrics);
  setStereoStatus(metrics.stereo ? t("Estéreo") : t("Mono"));
  ppm.onMetrics(metrics, (audio?.length || 0) / AUDIO_RATE);
  signals.updateSubtoneUi(metrics.subtone || null);
  if (metrics.subtone && state.mode === "NFM") events.subtone(metrics.subtone);
  if (decoded) {
    events.decoded(decoded);
    decoders.handleDecodedOutput(decoded);
  }
  remote.onBlock(spectrumDb, metrics);
  hunter.observe(decoded, metrics);
  // Last: it may hop to another channel, and this block belongs to the current one
  if (scanner.running) {
    scanner.tick(metrics);
  }
  satellites.tick();
}

/** Without a radio, the meters and the live trace must not keep showing the last signal. */
function clearLiveReadings() {
  smeterLabel.textContent = "S1";
  smeterFill.style.width = "0%";
  metricSignal.textContent = "-100.0 dBFS";
  metricSnr.textContent = "0.0 dB";
  metricSquelch.textContent = t("FECHADO");
  metricSquelch.dataset.open = "false";
  metricClip.textContent = "0.0%";
  setStereoStatus("");
  state.lastMetrics = null;
  spectrumView.clearSpectrum();
  signals.updateSubtoneUi(null);
  resetDecoders("rds");
  decoders.digitalSignalLost();
}

function setStereoStatus(text) {
  if (stereoStatus.textContent !== text) stereoStatus.textContent = text;
}

function getTunedFreqHz() {
  return Math.max(1_000_000, Math.round(state.centerFreqHz + state.offsetHz));
}

function updateStatusPill() {
  remote.syncHost(); // the visitor sees the radio connect and stop
  const radio = state.device ? state.deviceType === "hackrf" || state.deviceType === "rtlsdr" : Boolean(reconnector.lost);
  wakeLock.set(radio && state.keepAwake);
  if (!state.device && reconnector.lost) {
    statusPill.dataset.state = "waiting";
    statusText.textContent = t("Aguardando o rádio voltar…");
    return;
  }
  if (!state.device) {
    statusPill.dataset.state = "idle";
    statusText.textContent = t("Desconectado");
    return;
  }
  const msps = (state.sampleRate / 1e6).toFixed(state.sampleRate % 1e6 === 0 ? 0 : 2);
  const dspStr = state.dspMs > 0 ? ` · ${state.dspMs.toFixed(1)} ms DSP` : "";
  if (state.deviceType === "remote") {
    statusPill.dataset.state = "connected";
    statusText.textContent = remoteLabel();
    return;
  }
  statusPill.dataset.state = state.deviceType === "demo" || state.deviceType === "replay" ? "demo" : "connected";
  const label =
    state.deviceType === "hackrf"
      ? "HackRF One"
      : state.deviceType === "rtlsdr"
      ? "RTL-SDR"
      : state.deviceType === "replay"
      ? t("Captura I/Q")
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
    const unit = step >= 1e6 ? `${step / 1e6} MHz` : step >= 1e3 ? `${step / 1e3} kHz` : `${step} Hz`;
    span.setAttribute("role", "spinbutton");
    span.setAttribute("aria-label", t("Frequência, passo de {unit}", { unit }));
    span.tabIndex = step === 1_000 ? 0 : -1; // one Tab stop: the arrows go to the other digits
    span.title = t("Clique cima (+)/baixo (-) ou role: ±{hz} Hz", { hz: formatNumber(step) });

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

    span.addEventListener("keydown", (e) => {
      const digits = [...vfoDigitsEl.querySelectorAll(".vfo-digit")];
      const next = digits[digits.indexOf(span) + { ArrowLeft: -1, ArrowRight: 1 }[e.key]];
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        tuneToFrequency(getTunedFreqHz() + (e.key === "ArrowUp" ? step : -step));
      } else if (next) {
        span.tabIndex = -1;
        next.tabIndex = 0;
        next.focus();
      } else if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") {
        return;
      }
      e.preventDefault();
      e.stopPropagation(); // not the shortcuts of the page
    });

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
    digitEls[i].setAttribute("aria-valuenow", String(freq));
    digitEls[i].setAttribute("aria-valuetext", `${formatNumber(freq / 1e6, 0, 6)} MHz`);
  }
}

async function tuneToFrequency(targetHz, keepOffset = false, options = {}) {
  if (sweep.active) await sweep.stop();
  if (!options.fromHunter && hunter.active) await hunter.stop({ restore: false });
  // Manual tuning (VFO, direct MHz, presets, memories...) stops a running scanner.
  if (!options.fromScanner && scanner.running) {
    scanner.stop();
  }
  if (state.deviceType === "remote") {
    // Shown at once; the owner's radio answers with where it really is
    state.offsetHz = Math.max(MIN_TUNE_HZ, Math.min(MAX_TUNE_HZ, Math.round(targetHz))) - state.centerFreqHz;
    remote.push(keepOffset);
    syncDspConfig();
    renderVfo();
    return true;
  }
  const plan = planTuning({
    targetHz,
    keepOffset,
    fromScanner: Boolean(options.fromScanner || options.alone),
    centerFreqHz: state.centerFreqHz,
    sampleRate: state.sampleRate,
    deviceType: state.deviceType,
    watch: state.watch,
  });
  if (plan.outOfBand) {
    const half = state.sampleRate / 2;
    const mhz = (hz) => (hz / 1e6).toFixed(3);
    showError(
      t("Esta captura só cobre de {from} a {to} MHz. Clique em Parar para sintonizar outra frequência.", {
        from: mhz(state.centerFreqHz - half),
        to: mhz(state.centerFreqHz + half),
      })
    );
    return false;
  }
  const { centerFreqHz: nextCenter, offsetHz: nextOffset, keepCenter } = plan;
  const changed = nextCenter !== state.centerFreqHz || nextOffset !== state.offsetHz;

  // Serialize concurrent tunes: only the newest request may apply post-tune state.
  const reqSeq = changed ? ++state.tuneSeq : state.tuneSeq;
  if (changed) pendingSquelchReset = true;

  if (keepCenter) {
    state.offsetHz = nextOffset;
  } else {
    if (nextCenter !== state.centerFreqHz) iq.stop(t("A gravação parou porque a sintonia mudou."));
    state.centerFreqHz = nextCenter;
    state.offsetHz = nextOffset;
    if (state.device && typeof state.device.setFrequency === "function") {
      try {
        await state.device.setFrequency(nextCenter);
      } catch (err) {
        if (reqSeq === state.tuneSeq) showError(t("Erro ao sintonizar: {error}", { error: err.message }));
      }
    }
  }
  if (reqSeq !== state.tuneSeq) {
    // Superseded: if this older hardware tune landed after the newer one,
    // re-assert the newest center frequency so hardware matches the UI.
    if (!keepCenter && state.device && typeof state.device.setFrequency === "function") {
      try {
        await state.device.setFrequency(state.centerFreqHz);
      } catch {
        // ignore
      }
    }
    return false;
  }

  if (isAdsbFrequency(plan.freqHz)) {
    state.adsbEnabled = true;
    if (state.sampleRate !== 2_000_000 && state.deviceType !== "replay") {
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
  if (state.deviceType === "replay" || state.deviceType === "remote") return; // the capture has its own rate
  if (sweep.active) await sweep.stop();
  state.sampleRate = sr;
  if (state.device && typeof state.device.setSampleRate === "function") {
    try {
      await state.device.setSampleRate(sr);
    } catch (err) {
      showError(t("Erro ao ajustar taxa de amostragem: {error}", { error: err.message }));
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
  modeButtons.forEach((b) => setActive(b, b.dataset.mode === mode));
  syncBwUi();
  syncDspConfig();
}

function syncSquelchUi() {
  squelchSlider.value = String(state.squelchDb);
  squelchValue.textContent = state.squelchAuto ? t("Automático") : `${state.squelchDb} dB`;
  squelchAutoToggle.checked = state.squelchAuto;
}

function syncBwUi() {
  const cfg = MODE_CONFIG[state.mode] || MODE_CONFIG.NFM;
  bwSlider.min = String(cfg.minBw);
  bwSlider.max = String(cfg.maxBw);
  bwSlider.step = String(cfg.maxBw <= 10_000 ? 100 : 500);
  bwSlider.value = String(clampBandwidth(state.mode, state.bandwidthHz));
  const txt = formatBw(state.bandwidthHz);
  bwValue.textContent = txt;
  $("stereoGroup").classList.toggle("hidden", state.mode !== "WFM");
  metricMode.textContent = `${state.mode} · ${txt}`;
}

function populateSampleRates(type) {
  const opts =
    type === "replay"
      ? [{ value: state.sampleRate, label: t("{rate} MSPS (captura)", { rate: (state.sampleRate / 1e6).toFixed(3) }) }]
      : SAMPLE_RATE_OPTIONS[type] || SAMPLE_RATE_OPTIONS.demo;
  sampleRateSelect.disabled = type === "replay";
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
  freqInput.removeAttribute("aria-invalid");
}

/** The radio stopped delivering samples (cable pulled, USB error): leave the connected state. */
async function handleDeviceLost(dev, detail) {
  if (state.device !== dev) return;
  const name = recordingSource();
  events.add({ type: "radio", text: t("Rádio desconectado"), detail: [monitorPanel.summary(), detail].filter(Boolean).join(" · ") });
  const lost = { type: state.deviceType, device: dev.device, name, scanning: scanner.running, hunting: hunter.running, antennaPower: dev.antennaPower };
  await disconnectCurrent();
  if (state.device || isConnecting) return; // the user already connected something else
  const waiting = reconnector.start(lost);
  const params = { name, time: formatTime(Date.now()) };
  showError(
    (waiting
      ? t("{name} desconectado às {time}: a comunicação USB foi perdida. Verifique o cabo: a recepção volta sozinha. Se não voltar, conecte o rádio novamente.", params)
      : t("{name} desconectado às {time}: a comunicação USB foi perdida. Verifique o cabo e conecte novamente.", params)) +
      (detail ? ` (${detail})` : "")
  );
}

const reconnector = new Reconnector({
  usb: navigator.usb,
  onChange: () => {
    if (!state.device) btnDisconnect.classList.toggle("hidden", !reconnector.lost);
    updateStatusPill();
  },
  connect: async (usbDevice, lost) => {
    if (isConnecting || state.device) return false;
    const sampleRate = state.sampleRate;
    await connectDevice(lost.type, { usbDevice, sampleRate });
    if (!state.device) {
      state.sampleRate = sampleRate; // the next attempt still wants the user's rate
      return false;
    }
    const downSec = Math.round((Date.now() - lost.since) / 1000);
    const cause = lost.replugged ? t("o rádio saiu do USB e voltou") : t("o rádio não saiu do USB");
    events.add({ type: "radio", text: t("Rádio reconectado"), detail: t("{sec} s sem sinal, {cause}", { sec: downSec, cause }) });
    if (lost.scanning) scanner.start(memoryStore.getAll());
    if (lost.hunting) hunter.start();
    if (lost.antennaPower) {
      showError(t("{name} reconectado. A alimentação de antena voltou desligada: ligue de novo se precisar.", { name: lost.name }));
    }
    return true;
  },
});

async function disconnectCurrent() {
  const wasRemote = state.deviceType === "remote";
  sweep.stop();
  // Only the screen goes back to the user's channel: the radio is on its way out
  const hunt = hunter.stop({ restore: false });
  const { saved } = hunter;
  if (scanner.running) scanner.stop();
  if (recorder.recording) recorder.stop();
  channels.end();
  iq.stop(t("A gravação parou porque o receptor foi desconectado."));
  if (state.device) {
    const dev = state.device;
    if (!wasRemote) monitorPanel.end();
    if (state.deviceType === "replay" || wasRemote) {
      state.sampleRate = SAMPLE_RATE_OPTIONS.demo[0].value;
      populateSampleRates("demo");
    }
    state.device = null;
    state.deviceType = null;
    try {
      await dev.close();
    } catch {
      // ignore close errors
    }
  }
  await hunt;
  if (saved) {
    setMode(saved.mode);
    setBandwidth(saved.bandwidthHz);
    await tuneToFrequency(saved.freqHz);
  }
  clearLiveReadings();
  shell.classList.remove("is-connected");
  btnDisconnect.classList.add("hidden");
  gainHackrf.classList.add("hidden");
  showAntennaPower(false);
  gainRtlsdr.classList.add("hidden");
  ppm.sync();
  if (wasRemote) restoreLocalScreen();
  updateStatusPill();
  updateRecordButtons();
}

// One-click ADS-B setup (receive only)
let quickAdsbPromise = null;

function isAdsbTuned() {
  return state.adsbEnabled && isAdsbFrequency(state.centerFreqHz + state.offsetHz);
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
  await hunter.stop({ restore: false });
  if (scanner.running) scanner.stop();

  setMode("AM");
  if (state.decoderMode !== "auto" && state.decoderMode !== "adsb") {
    setDecoderMode("auto");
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

  await tuneToFrequency(ADSB_FREQ_HZ, false);
  if (state.sampleRate !== 2_000_000) await setSampleRateValue(2_000_000);
  state.adsbEnabled = true;

  try {
    if (state.device) await applyCurrentGains(state.device, state.deviceType);
  } catch (err) {
    showError(t("Erro ao ajustar ganhos: {error}", { error: err.message }));
  }

  populateSampleRates(state.deviceType || "demo");
  syncDspConfig();
  renderVfo();
  updateStatusPill();
}

/** options: { replay } for a capture, { usbDevice, sampleRate } to resume a lost radio. */
async function connectDevice(type, options = {}) {
  if (isConnecting) return false;
  isConnecting = true;
  if (!options.usbDevice) reconnector.reset();
  try {
    return await connectDeviceInner(type, options);
  } finally {
    isConnecting = false;
  }
}

async function connectDeviceInner(type, { replay, usbDevice, sampleRate }) {
  hideError();
  await disconnectCurrent();

  let dev = null;
  try {
    await audioPlayer.start();
    if (type === "hackrf") {
      dev = usbDevice ? new HackRFDevice(usbDevice) : await HackRFDevice.requestDevice();
      await dev.open();
      if (sampleRate) await dev.setSampleRate(sampleRate);
      state.sampleRate = dev.sampleRate;
      dev.ppm = ppm.get(type);
      const plan = planTuning({
        targetHz: getTunedFreqHz(),
        centerFreqHz: state.centerFreqHz,
        sampleRate: state.sampleRate,
        deviceType: type,
        watch: state.watch,
      });
      state.centerFreqHz = plan.centerFreqHz;
      state.offsetHz = plan.offsetHz;
      await dev.setFrequency(state.centerFreqHz);
      await dev.setLnaGain(state.lnaGain);
      await dev.setVgaGain(state.vgaGain);
      await dev.setAmpEnable(state.amp);
      gainHackrf.classList.remove("hidden");
    } else if (type === "rtlsdr") {
      dev = usbDevice ? new RTLSDRDevice(usbDevice) : await RTLSDRDevice.requestDevice();
      await dev.open();
      if (sampleRate) await dev.setSampleRate(sampleRate);
      state.sampleRate = sampleRate || dev.sampleRate;
      dev.ppm = ppm.get(type);
      await dev.setFrequency(state.centerFreqHz);
      await dev.setGainMode(!rtlAgcToggle.checked);
      if (!rtlAgcToggle.checked) {
        const g = R820T_GAINS_DB[Number(rtlGainSlider.value)] || 29.7;
        await dev.setGain(g);
      }
      gainRtlsdr.classList.remove("hidden");
    } else if (type === "replay") {
      dev = replay;
      loadCaptureTuning(dev.capture);
    } else {
      dev = new DemoSDRDevice();
      state.demoDevicesCreated = (state.demoDevicesCreated || 0) + 1;
      await dev.open();
      state.sampleRate = dev.sampleRate;
      await dev.setFrequency(state.centerFreqHz);
    }

    // Preserve ADS-B settings chosen before or during connection.
    if (quickAdsbPromise) await quickAdsbPromise;
    if (type !== "replay" && isAdsbTuned()) {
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
    shell.classList.add("is-connected");
    spectrumView.clearWaterfall();
    if (dspWorker) dspWorker.postMessage({ type: "reset" });
    else if (fallbackEngine) fallbackEngine.reset();
    syncDspConfig();
    renderVfo();
    updateStatusPill();
    ppm.sync();
    monitorPanel.begin(dev, recordingSource());
    if (!usbDevice) events.add({ type: "radio", text: t("Recepção iniciada") });

    await dev.startRx(
      (samples, sr, clip) => handleIqBlock(samples, sr, clip),
      (err) => handleDeviceLost(dev, err.message)
    );
  } catch (err) {
    // A radio that failed halfway is not in state.device yet: release it here.
    if (dev && dev !== state.device) await dev.close().catch(() => {});
    if (err && err.name === "NotFoundError" && !dev) return; // user canceled WebUSB dialog
    showError(err?.message || String(err));
    await disconnectCurrent();
  }
}

/** Tune to what a capture contains, as it was heard when recorded. */
function loadCaptureTuning(capture) {
  state.sampleRate = capture.sampleRate;
  state.centerFreqHz = capture.freqHz;
  state.offsetHz = Math.abs(capture.offsetHz) <= capture.sampleRate / 2 ? capture.offsetHz : 0;
  state.adsbEnabled = isAdsbFrequency(getTunedFreqHz());
  state.tuneSeq++;
  pendingSquelchReset = true;
  if (MODE_CONFIG[capture.mode]) {
    setMode(capture.mode);
    if (Number.isFinite(capture.bandwidthHz)) state.bandwidthHz = clampBandwidth(capture.mode, capture.bandwidthHz);
    syncBwUi();
  }
}

// Recordings UI
let recordingShown = false;

function updateRecordButtons() {
  const active = recorder.recording;
  if (active === recordingShown) return; // called for every block
  recordingShown = active;
  btnRecordTop.classList.toggle("recording", active);
  btnRecordTop.setAttribute("aria-pressed", active ? "true" : "false");
  btnRecordTop.textContent = active ? "■ REC" : "● REC";
  btnRecordSide.classList.toggle("recording", active);
  btnRecordSide.textContent = active ? t("■ Parar gravação .wav") : t("● Iniciar gravação .wav");
}

function recordingSource() {
  if (state.deviceType === "hackrf") return "HackRF One";
  if (state.deviceType === "rtlsdr") return "RTL-SDR";
  if (state.deviceType === "demo") return "Demo";
  if (state.deviceType === "replay") return t("Captura I/Q");
  if (state.deviceType === "remote") return remoteLabel();
  return "SDR";
}

function toggleRecording() {
  if (state.deviceType === "remote") return; // the R key: only the owner records
  if (sweep.active) return showError(t("Pare a varredura antes de gravar."));
  if (hunter.active) return showError(t("Pare a caça antes de gravar."));
  if (recorder.recording) {
    recorder.stop();
    releaseRecording();
  } else if (!state.device) {
    showError(t("Nada para gravar: conecte um rádio ou abra o Demo primeiro."));
    return;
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
  syncSidebarFocus();
}

/** A closed panel must not be reached with Tab nor read aloud. */
function syncSidebarFocus() {
  const open = isMobileLayout() ? workspace.classList.contains("drawer-open") : !workspace.classList.contains("sidebar-collapsed");
  if (!open && sidebar.contains(document.activeElement)) btnToggleSidebar.focus();
  sidebar.inert = !open;
}

// Event Bindings
btnHackrf.addEventListener("click", () => connectDevice("hackrf"));
btnRtlsdr.addEventListener("click", () => connectDevice("rtlsdr"));
btnDemo.addEventListener("click", () => connectDevice("demo"));
btnDisconnect.addEventListener("click", () => {
  reconnector.cancel();
  hideError();
  if (state.device && state.deviceType !== "remote") events.add({ type: "radio", text: t("Recepção encerrada"), detail: monitorPanel.summary() });
  return disconnectCurrent();
});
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
$("btnCloseSidebar").addEventListener("click", () => toggleSidebar(false));
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && isMobileLayout() && workspace.classList.contains("drawer-open")) toggleSidebar(false);
});

// Direct MHz frequency input
btnDirectFreq.addEventListener("click", () => {
  freqInput.value = (getTunedFreqHz() / 1e6).toFixed(3);
  freqForm.classList.remove("hidden");
  freqInput.focus();
  freqInput.select();
});

function closeFreqForm() {
  if (freqInput.hasAttribute("aria-invalid")) hideError();
  freqForm.classList.add("hidden");
  btnDirectFreq.focus();
}

btnCancelFreq.addEventListener("click", closeFreqForm);
freqForm.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeFreqForm();
});

freqForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const mhz = parseStrictDecimal(freqInput.value);
  if (mhz === null || mhz < 1 || mhz > 6000) {
    showError(t("Frequência inválida: digite um valor em MHz entre 1 e 6000, como 99.5."));
    freqInput.setAttribute("aria-invalid", "true");
    freqInput.select();
    return;
  }
  closeFreqForm();
  tuneToFrequency(Math.round(mhz * 1e6));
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
  btn.addEventListener("click", async () => {
    await hunter.stop({ restore: false });
    setMode(btn.dataset.mode);
  });
});

// Presets
presetButtons.forEach((btn) => {
  btn.addEventListener("click", async () => {
    const f = Number(btn.dataset.freq);
    const m = btn.dataset.mode;
    await hunter.stop({ restore: false });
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
  if (sweep.active) await sweep.stop();
  await hunter.stop();
  state.sampleRate = sr;
  if (state.device && typeof state.device.setSampleRate === "function") {
    try {
      await state.device.setSampleRate(sr);
    } catch (err) {
      showError(t("Erro ao mudar taxa de amostragem: {error}", { error: err.message }));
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

keepAwakeToggle.addEventListener("change", () => {
  state.keepAwake = keepAwakeToggle.checked;
  updateStatusPill();
  syncDspConfig(); // also saves the settings
});

stereoToggle.addEventListener("change", () => {
  state.stereo = stereoToggle.checked;
  syncDspConfig();
});

squelchSlider.addEventListener("input", () => {
  state.squelchDb = Number(squelchSlider.value);
  state.squelchAuto = false;
  syncSquelchUi();
  syncDspConfig();
});

squelchAutoToggle.addEventListener("change", () => {
  state.squelchAuto = squelchAutoToggle.checked;
  syncSquelchUi();
  syncDspConfig();
});

volumeSlider.addEventListener("input", () => {
  const v = Number(volumeSlider.value);
  volumeValue.textContent = `${v}%`;
  audioPlayer.setVolume(v / 100);
  scheduleSettingsSave();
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

function showAntennaPower(on) {
  antennaPowerToggle.checked = on;
  $("antennaPowerValue").textContent = on ? "ON" : "OFF";
}

antennaPowerToggle.addEventListener("change", async () => {
  const dev = state.device;
  const wanted =
    antennaPowerToggle.checked &&
    window.confirm(
      `${t("Ligar 3,3 V na entrada de antena?")}\n\n` +
        t("Isso pode danificar equipamentos que não aceitam tensão e antenas em curto para corrente contínua. Confirme só se a sua antena ou amplificador precisa dessa alimentação e usa até 50 mA.")
    );
  try {
    await dev?.setAntennaPower?.(wanted);
  } catch (err) {
    showError(t("Erro na alimentação de antena: {error}", { error: err.message }));
  }
  if (state.device === dev) showAntennaPower(Boolean(dev?.antennaPower));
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

function setAudioPaused(paused) {
  state.audioPaused = paused;
  audioPlayer.setPaused(paused);
  $("pausedBanner").classList.toggle("hidden", !paused);
}
$("btnResumeAudio").addEventListener("click", () => setAudioPaused(false));

// Space must press a button reached with Tab, but a button that was merely clicked
// keeps the focus too: there, Space stays the pause shortcut.
let focusFromKeyboard = false;
window.addEventListener("pointerdown", () => (focusFromKeyboard = false), true);
window.addEventListener("keydown", (e) => e.key === "Tab" && (focusFromKeyboard = true), true);

// Keyboard Shortcuts
window.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return; // browser and system shortcuts
  const tag = (e.target && e.target.tagName) || "";
  if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;

  if (e.key === "m" || e.key === "M") {
    e.preventDefault();
    btnMute.click();
  } else if (e.key === "r" || e.key === "R") {
    e.preventDefault();
    toggleRecording();
  } else if (e.key === " ") {
    if (focusFromKeyboard && e.target.closest?.("button, a, summary")) return;
    e.preventDefault();
    if (!e.repeat) setAudioPaused(!state.audioPaused);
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
    if (MODES[idx]) hunter.stop({ restore: false }).then(() => setMode(MODES[idx]));
  }
});

window.addEventListener("resize", () => {
  spectrumView.resize();
  syncSidebarFocus();
});
window.addEventListener("pagehide", () => settingsTimer !== null && persistSettings());
window.addEventListener("pagehide", () => {
  if (!state.device || state.deviceType === "remote") return;
  const detail = monitorPanel.summary();
  if (detail) events.add({ type: "radio", text: t("Página fechada durante a recepção"), detail });
  state.device.close();
});


// ============================================================================
// Remote access: this radio used from afar, or this page showing someone else's radio
// ============================================================================

const GAIN_CONTROLS = { lnaGain: lnaSlider, vgaGain: vgaSlider, rtlAgc: rtlAgcToggle, rtlGain: rtlGainSlider };
let remoteRadio = null; // visitor: last state of the owner's radio
let localGains = null; // visitor: this page's own gains, to put back afterwards

function getGains() {
  return { lnaGain: Number(lnaSlider.value), vgaGain: Number(vgaSlider.value), rtlAgc: rtlAgcToggle.checked, rtlGain: Number(rtlGainSlider.value) };
}

/** Moves the controls as a hand would, so that their own listeners reach the radio. */
function applyGains(gains) {
  for (const [key, control] of Object.entries(GAIN_CONTROLS)) {
    if (gains[key] === undefined || gains[key] === getGains()[key]) continue;
    if (control.type === "checkbox") control.checked = gains[key];
    else control.value = String(gains[key]);
    control.dispatchEvent(new Event(control.type === "checkbox" ? "change" : "input"));
  }
}

function remoteLabel() {
  if (!remoteRadio?.radio) return t("Rádio remoto parado");
  const params = { radio: remoteRadio.radio };
  return remoteRadio.canControl ? t("Remoto · {radio}", params) : t("Remoto · {radio} · só ouvir", params);
}

const remote = createRemotePanel({
  audioPlayer,
  showError,
  hideError,
  logEvent: (text) => events.add({ type: "radio", text }),
  getSettings: () => ({
    freqHz: getTunedFreqHz(),
    ...Object.fromEntries(REMOTE_SETTINGS.map((key) => [key, state[key]])),
    ...getGains(),
  }),
  getRadio: () => ({
    radio: state.device ? recordingSource() : "",
    gains: state.device ? state.deviceType : null,
    centerFreqHz: state.centerFreqHz,
    offsetHz: state.offsetHz,
    sampleRate: state.sampleRate,
    station: (state.rds?.synced && state.rds.ps?.trim()) || "",
  }),
  applyCommand: async ({ set, keepOffset }) => {
    if (scanner.running && (set.freqHz || set.mode)) scanner.stop();
    if (set.freqHz || set.mode) await hunter.stop({ restore: false });
    applyRadioSettings(set);
    applyGains(set);
    syncDspConfig();
    if (set.freqHz) await tuneToFrequency(set.freqHz, keepOffset);
  },
  visitor: {
    enter: async (close) => {
      reconnector.reset();
      persistSettings();
      await disconnectCurrent();
      localGains = getGains();
      remoteRadio = null;
      state.device = { close };
      state.deviceType = "remote";
      setViewMode("spectrum");
      if (document.querySelector(".tab-btn.active").hasAttribute("data-local-only")) $("tabbtn-radio").click();
      if (isMobileLayout()) toggleSidebar(false);
      btnDisconnect.classList.remove("hidden");
      shell.classList.add("is-connected", "is-remote");
      spectrumView.clearWaterfall();
      updateStatusPill();
    },
    leave: () => state.deviceType === "remote" && disconnectCurrent(),
    showState: (remoteState) => {
      const moved = remoteState.centerFreqHz !== state.centerFreqHz || remoteState.sampleRate !== state.sampleRate;
      remoteRadio = remoteState;
      Object.assign(state, { centerFreqHz: remoteState.centerFreqHz, offsetHz: remoteState.offsetHz, sampleRate: remoteState.sampleRate });
      applyRadioSettings(remoteState.set);
      applyGains(remoteState.set);
      gainHackrf.classList.toggle("hidden", remoteState.gains !== "hackrf");
      gainRtlsdr.classList.toggle("hidden", remoteState.gains !== "rtlsdr");
      if (!remoteState.radio) clearLiveReadings();
      else if (moved) spectrumView.clearSpectrum();
      $("rdsTopPs").textContent = remoteState.station;
      $("rdsTopBadge").classList.toggle("hidden", !remoteState.station);
      syncDspConfig();
      renderVfo();
      updateStatusPill();
    },
    showLive: ({ spectrumDb, metrics }) => {
      state.lastMetrics = { ...metrics, sUnits: dbfsToSUnits(metrics.signalDb) };
      spectrumView.pushSpectrum(spectrumDb);
      showMeters(state.lastMetrics);
      setStereoStatus(metrics.stereo ? t("Estéreo") : t("Mono"));
    },
  },
});

for (const control of Object.values(GAIN_CONTROLS)) {
  control.addEventListener(control.type === "checkbox" ? "change" : "input", () => {
    remote.push();
    remote.syncHost();
  });
}

function restoreLocalScreen() {
  shell.classList.remove("is-remote");
  remoteRadio = null;
  applyGains(localGains);
  applySavedSettings(loadSettings(globalThis.localStorage));
  renderVfo();
}

// ============================================================================
// Interface panels
// ============================================================================

const memoryStore = new MemoryStore();

async function tuneToMemory(mem) {
  if (!mem) return;
  await hunter.stop({ restore: false });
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

// Decoder buttons in one panel reset state shown in others, hence the late-bound callbacks.
const resetDecoders = (which) => decoders.resetDecoders(which);
const updateDecoderBadgeCount = () => decoders.updateDecoderBadgeCount();

const recordings = createRecordingsPanel();
const events = createEventsPanel({
  // What the Demo and a played back capture produce is not something this station received now
  context: () => ({
    freqHz: getTunedFreqHz(),
    mode: state.mode,
    source: recordingSource(),
    keep: state.deviceType === "hackrf" || state.deviceType === "rtlsdr",
  }),
  tuneTo: async (freqHz, mode) => {
    if (scanner.running) scanner.stop();
    await hunter.stop({ restore: false });
    if (MODE_CONFIG[mode]) setMode(mode);
    await tuneToFrequency(freqHz, false);
  },
});
const noise = createNoisePanel({ onChange: syncDspConfig });
const ppm = createPpmPanel({ getTunedFreqHz, showError, save: scheduleSettingsSave });
const iq = createIqPanel({
  getRecordingInfo: () =>
    scanner.running || sweep.active || hunter.active
      ? null
      : {
          freqHz: state.centerFreqHz,
          sampleRate: state.sampleRate,
          datatype: state.deviceType === "rtlsdr" ? "cu8" : "ci8",
          source: recordingSource(),
          firmware: state.device.version || undefined,
          mode: state.mode,
          bandwidthHz: state.bandwidthHz,
          offsetHz: state.offsetHz,
          ppm: state.device.ppm,
          gains:
            state.deviceType === "hackrf" ? { lna: state.lnaGain, vga: state.vgaGain, amp: state.amp } : undefined,
        },
  connectReplay: (dev) => connectDevice("replay", { replay: dev }),
  disconnect: disconnectCurrent,
  showError,
  hideError,
});
const monitorPanel = createDiagnosticsPanel({
  monitor,
  reconnector,
  onTick: iq.tick,
  onCheckpoint: (detail) => events.add({ type: "radio", text: t("Resumo da recepção"), detail }),
});
const memories = createMemoriesPanel({ memoryStore, spectrumView, tuneToMemory, getTunedFreqHz });
const channels = createChannelsPanel({
  audioRate: AUDIO_RATE,
  getTunedFreqHz,
  recordingSource,
  showError,
  onChange: () => syncDspConfig(),
  onRecording: addRecording,
  onTransmission: ({ channel, startedAt, durationSec, peakSnrDb, digital }) =>
    events.add({
      type: "channel",
      at: startedAt,
      freqHz: channel.freqHz,
      mode: channel.mode,
      text: channel.name || t("Transmissão em {mhz} MHz", { mhz: (channel.freqHz / 1e6).toFixed(3) }),
      detail: `SNR ${peakSnrDb.toFixed(0)} dB · ${formatNumber(durationSec, 1, 1)} s${digital ? ` · ${digital}` : ""}`,
    }),
  tuneTo: async (freqHz, mode, bandwidthHz) => {
    if (scanner.running) scanner.stop();
    await hunter.stop({ restore: false });
    setMode(mode);
    state.bandwidthHz = bandwidthHz;
    syncBwUi();
    await tuneToFrequency(freqHz);
  },
});
const { scanner, renderScannerUi, releaseRecording } = createScannerPanel({
  memoryStore,
  recorder,
  recordingSource,
  onHit: (hit) =>
    events.add({
      type: "scanner",
      at: hit.timestamp,
      freqHz: hit.freqHz,
      mode: hit.mode,
      text: memoryText(hit.name),
      detail: `SNR ${hit.peakSnrDb.toFixed(0)} dB · ${formatNumber(hit.durationMs / 1000, 1, 1)} s`,
    }),
  updateRecordButtons,
  setMode,
  syncBwUi,
  tuneToFrequency,
  connectDevice,
  isConnecting: () => isConnecting,
  beforeStart: async () => {
    await sweep.stop();
    await hunter.stop();
  },
  showError,
  hideError,
});
const sweepRadio = {
  begin: async () => {
    if (scanner.running) scanner.stop();
    clearLiveReadings();
    await state.device.setSampleRate(SWEEP_RATES[state.deviceType]);
  },
  tune: (centerHz) => state.device.setFrequency(centerHz),
  // The state kept the tuning all along
  end: async () => {
    state.tuneSeq++;
    pendingSquelchReset = true;
    const dev = state.device;
    if (!dev) return;
    await dev.setSampleRate(state.sampleRate);
    await dev.setFrequency(state.centerFreqHz);
    if (dev !== state.device) return;
    spectrumView.clearSpectrum();
    resetEngine();
    syncDspConfig();
  },
};

function resetEngine() {
  if (dspWorker) dspWorker.postMessage({ type: "reset" });
  else if (fallbackEngine) fallbackEngine.reset();
}

const { sweep } = createSweepPanel({
  memoryStore,
  isRecording: () => recorder.recording || iq.recorder.recording,
  isConnecting: () => isConnecting,
  connectDevice,
  beforeStart: () => hunter.stop(),
  radio: sweepRadio,
  onEnd: (text, detail) => events.add({ type: "scanner", freqHz: undefined, mode: undefined, text, detail }),
  tuneTo: async (freqHz, mode, bandwidthHz) => {
    await sweep.stop();
    setMode(mode);
    if (Number.isFinite(bandwidthHz)) {
      state.bandwidthHz = clampBandwidth(mode, bandwidthHz);
      syncBwUi();
    }
    await tuneToFrequency(freqHz);
  },
  showError,
  hideError,
});
let huntBoost = false; // gains above the user's, for the aircraft
const { hunter, noteAircraft } = createHunterPanel({
  isRecording: () => recorder.recording || iq.recorder.recording,
  isConnecting: () => isConnecting,
  connectDevice,
  // Before the hunt notes the user's tuning: these give it back
  beforeStart: async () => {
    await sweep.stop();
    await satellites.follower.stop();
  },
  sweepRadio,
  radio: {
    limits: () => LIMITS[state.deviceType] ?? [1_000_000, 6_000_000_000],
    clockHz: () => CLOCK_HZ[state.deviceType] ?? 0,
    sweepRate: () => SWEEP_RATES[state.deviceType],
    save: () => {
      if (settingsTimer !== null) persistSettings(); // the user's channel, before it changes
      return {
        freqHz: getTunedFreqHz(),
        mode: state.mode,
        bandwidthHz: state.bandwidthHz,
        decoderMode: state.decoderMode,
        sampleRate: state.sampleRate,
        squelchAuto: state.squelchAuto,
      };
    },
    begin: async () => {
      if (scanner.running) scanner.stop();
      if (state.decoderMode !== "auto") setDecoderMode("auto");
      state.squelchAuto = true; // a manual one would hide weak signals from the decoders
      syncSquelchUi();
      if (state.sampleRate !== HUNT_RATE) await setSampleRateValue(HUNT_RATE);
    },
    tune: async ({ freqHz, mode, bandwidthHz, highGain }) => {
      setMode(mode);
      setBandwidth(bandwidthHz);
      const tuned = await tuneToFrequency(freqHz, false, { fromHunter: true, alone: true });
      const dev = state.device;
      if (!tuned || !dev) return false;
      if (highGain && state.deviceType === "hackrf") {
        await dev.setLnaGain(Math.max(40, state.lnaGain));
        await dev.setVgaGain(Math.max(40, state.vgaGain));
        huntBoost = true;
      } else if (huntBoost) {
        huntBoost = false;
        await applyCurrentGains(dev, state.deviceType);
      }
      resetEngine();
      return dev === state.device;
    },
    end: async (saved, restore) => {
      if (saved.decoderMode !== state.decoderMode) setDecoderMode(saved.decoderMode);
      state.squelchAuto = saved.squelchAuto;
      syncSquelchUi();
      if (saved.sampleRate !== state.sampleRate) await setSampleRateValue(saved.sampleRate);
      if (restore) {
        setMode(saved.mode);
        setBandwidth(saved.bandwidthHz);
        await tuneToFrequency(saved.freqHz, false, { fromHunter: true });
      }
      if (state.device && huntBoost) await applyCurrentGains(state.device, state.deviceType);
      huntBoost = false;
      resetEngine();
      syncDspConfig();
    },
  },
  openRadar: () => $("btnQuickAdsb").click(),
  openTab: () => {
    $("tabbtn-hunter").click();
    toggleSidebar(true);
  },
  tuneTo: async (freqHz, mode, bandwidthHz) => {
    await hunter.stop({ restore: false });
    setMode(mode);
    state.bandwidthHz = clampBandwidth(mode, bandwidthHz);
    syncBwUi();
    await tuneToFrequency(freqHz);
  },
  onEnd: (text, detail) => events.add({ type: "scanner", freqHz: undefined, mode: undefined, text, detail }),
  showError,
  hideError,
});
const radar = createRadarPanel({
  spectrumView,
  updateDecoderBadgeCount,
  onAircraftFrame: (ac, frame) => {
    const distanceKm = coverage.add(ac);
    antennas.add(frame.icao, distanceKm);
    const { lat, lon } = radar.getReference();
    const own = lat !== DEFAULT_RADAR_REF.lat || lon !== DEFAULT_RADAR_REF.lon; // the default is just an airport
    if (own) noteAircraft(frame.icao, distanceKm);
  },
});
const { adsbTracker, radarMap, setViewMode } = radar;
const coverage = createCoveragePanel({
  radarMap,
  getReference: radar.getReference,
  openReference: () => {
    if (isMobileLayout()) toggleSidebar(false);
    radar.openReference();
  },
});
radar.onReferenceChange((ref) => coverage.referenceChanged(ref));
const antennas = createAntennasPanel({
  isReady: () => Boolean(state.device) && !["replay", "remote"].includes(state.deviceType) && isAdsbTuned(),
  radioKey: () =>
    JSON.stringify([
      state.deviceType,
      state.sampleRate,
      state.deviceType === "rtlsdr" ? [rtlAgcToggle.checked, rtlGainSlider.value] : [state.lnaGain, state.vgaGain, state.amp],
      Boolean(state.device?.antennaPower),
    ]),
  // The Demo makes its samples at the pace of the page, so a busy computer is not a loss there
  receivedSeconds: () =>
    state.deviceType === "demo" ? performance.now() / 1000 : (monitor.receivedPairs - monitor.droppedPairs) / state.sampleRate,
  onResult: (detail) => events.add({ type: "radio", text: t("Comparação de antenas"), detail }),
});
const signals = createSignalsPanel({ getTunedFreqHz, syncDspConfig, resetDecoders, updateDecoderBadgeCount });
const setBandwidth = (bwHz) => {
  state.bandwidthHz = bwHz;
  syncBwUi();
};
// Images of the Demo and of captures are not stored
const imageContext = () => ({ freqHz: getTunedFreqHz(), keep: state.deviceType === "hackrf" || state.deviceType === "rtlsdr" });
const lrpt = createLrptPanel({ context: imageContext, setMode, setBandwidth, resetDecoders, tuneToFrequency });
const images = createImagesPanel({
  context: imageContext,
  setMode,
  setBandwidth,
  resetDecoders,
  syncDspConfig,
  tuneToFrequency,
});
const decoders = createDecodersPanel({
  radar,
  signals,
  images,
  lrpt,
  syncDspConfig,
  setMode,
  setBandwidth,
  tuneToFrequency,
  resetEngineDecoders: (which) => {
    if (dspWorker) dspWorker.postMessage({ type: "resetDecoders", which });
    else if (fallbackEngine) fallbackEngine.resetDecoders(which);
  },
});
const { setDecoderMode } = decoders;

const satellites = createSatellitesPanel({
  getReference: radar.getReference,
  onReferenceChange: radar.onReferenceChange,
  openReference: radar.openReference,
  showError,
  radio: {
    // On its own, it does not interrupt a recording that the user started
    ready: (auto) =>
      Boolean(state.device) &&
      state.deviceType !== "replay" &&
      state.deviceType !== "remote" &&
      !isConnecting &&
      !(auto && (iq.recorder.recording || (recorder.recording && recorder.trigger === "manual"))),
    save: () => {
      if (settingsTimer !== null) persistSettings(); // the user's channel, before it changes
      return {
        freqHz: getTunedFreqHz(),
        mode: state.mode,
        bandwidthHz: state.bandwidthHz,
        decoderMode: state.decoderMode,
        ...hunter.saved, // during a hunt, the tuning on the screen is not the user's
        scanning: scanner.running,
        hunting: hunter.running,
      };
    },
    tune: async ({ mode, bandwidthHz }, freqHz) => {
      followingSatellite = true;
      if (scanner.running) scanner.stop();
      await hunter.stop({ restore: false });
      if (state.decoderMode !== "auto") setDecoderMode("auto");
      setMode(mode);
      setBandwidth(bandwidthHz);
      return (followingSatellite = await tuneToFrequency(freqHz));
    },
    // Only the digital offset moves: the radio stays put and nothing is interrupted
    shift: (freqHz) => {
      state.offsetHz = freqHz - state.centerFreqHz;
      syncDspConfig();
      renderVfo();
    },
    holds: ({ mode }, freqHz) => (state.device || reconnector.lost) && state.mode === mode && getTunedFreqHz() === freqHz,
    restore: async (saved) => {
      setMode(saved.mode);
      setBandwidth(saved.bandwidthHz);
      if (saved.decoderMode !== state.decoderMode) setDecoderMode(saved.decoderMode);
      const tuned = await tuneToFrequency(saved.freqHz);
      if (tuned && saved.scanning && state.device) scanner.start(memoryStore.getAll());
      if (tuned && saved.hunting && state.device) hunter.start();
    },
  },
  onPassStart: () => {
    images.keepSstvImage();
    lrpt.keep();
    images.countImages(); // from zero
    lrpt.countImages();
    resetDecoders("sstv");
    resetDecoders("lrpt");
  },
  onPassEnd: ({ sat, channel, pass }) => {
    followingSatellite = false;
    scheduleSettingsSave();
    images.keepSstvImage();
    lrpt.keep();
    const n = images.countImages() + lrpt.countImages();
    events.add({
      type: "satellite",
      freqHz: channel.freqHz,
      mode: channel.mode,
      text: sat.name,
      detail: [t("até {deg}° de altura", { deg: Math.round(pass.maxElevation) }), n === 1 ? t("1 imagem") : n && t("{n} imagens", { n })].filter(Boolean).join(" · "),
    });
  },
});

$("btnQuickAdsb").addEventListener("click", () => {
  if (quickAdsbPromise) return;
  quickAdsbPromise = activateAdsbRadar()
    .catch((err) => showError(t("Erro ao configurar ADS-B: {error}", { error: err.message })))
    .finally(() => {
      quickAdsbPromise = null;
    });
});
$("btnCloseAdsbHint").addEventListener("click", () => $("adsbHint").classList.add("hidden"));

// Handles for debugging and browser tests
window.__sdrApp.memoryStore = memoryStore;
window.__sdrApp.scanner = scanner;
window.__sdrApp.sweep = sweep;
window.__sdrApp.hunter = hunter;
window.__sdrApp.satellites = satellites;
window.__sdrApp.monitor = monitor;
window.__sdrApp.iq = iq;
window.__sdrApp.tuneToMemory = tuneToMemory;
window.__sdrApp.tuneToFrequency = tuneToFrequency;
window.__sdrApp.setMode = setMode;
window.__sdrApp.adsbTracker = adsbTracker;
window.__sdrApp.radarMap = radarMap;
window.__sdrApp.radar = radar;
window.__sdrApp.setViewMode = setViewMode;
window.__sdrApp.setSampleRate = setSampleRateValue;

memories.renderMemories();
renderScannerUi();
decoders.renderRdsUi();
decoders.renderAprsFeed();

function showVersion() {
  $("appVersion").textContent = t("Versão {version}", { version: APP_VERSION });
}

onLanguageChange(() => {
  hideError(); // written in the previous language
  updateStatusPill();
  syncSquelchUi();
  recordingShown = null;
  updateRecordButtons();
  populateSampleRates(state.deviceType || "demo");
  buildVfoDigits();
  renderVfo();
  if (state.lastMetrics) {
    showMeters(state.lastMetrics);
    setStereoStatus(state.lastMetrics.stereo ? t("Estéreo") : t("Mono"));
  } else {
    metricSquelch.textContent = t("FECHADO");
  }
  showVersion();
});

// Boot
if (!("usb" in navigator)) {
  usbWarning.classList.remove("hidden");
  btnHackrf.disabled = true;
  btnRtlsdr.disabled = true;
} else {
  navigator.usb.addEventListener("disconnect", (e) => {
    if (state.device && state.device.device === e.device) handleDeviceLost(state.device);
  });
}

buildVfoDigits();
renderVfo();
syncSidebarFocus();
syncBwUi();
populateSampleRates("demo");
initDsp();
applySavedSettings(loadSettings(globalThis.localStorage));
spectrumView.resize();

showVersion();
remote.openFromAddress();
images.clearSstvCanvas();
images.clearNoaaCanvas();
lrpt.clear();

// Register PWA Service Worker
if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
