// SDR Web — Professional Console Application Controller
import { HackRFDevice } from "./hackrf.js";
import { RTLSDRDevice, R820T_GAINS_DB } from "./rtlsdr.js";
import { DemoSDRDevice } from "./demo.js";
import { DspEngine, MODES, MODE_CONFIG, clampBandwidth } from "./dsp.js";
import { SpectrumView } from "./spectrum.js";
import { AudioPlayer } from "./audio.js";
import { WavRecorder } from "./wav.js";

const AUDIO_RATE = 48_000;
const VFO_PLACES = [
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
    { value: 2_048_000, label: "2.048 MSPS" },
    { value: 2_400_000, label: "2.400 MSPS" },
  ],
  demo: [
    { value: 1_024_000, label: "1.024 MSPS" },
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
  workerBusy: false,
  recordings: [],
};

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
        state.workerBusy = false;
        handleDspResult(msg);
      }
    };
    w.onerror = () => {
      if (dspWorker) {
        dspWorker.terminate();
        dspWorker = null;
      }
      state.usingWorker = false;
      state.workerBusy = false;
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
  };
  if (dspWorker) {
    dspWorker.postMessage({ type: "config", config: cfg });
  } else if (fallbackEngine) {
    fallbackEngine.configure(cfg);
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
  });
}

function handleIqBlock(iq, sampleRate, clipRatio) {
  if (sampleRate && sampleRate !== state.sampleRate) {
    state.sampleRate = sampleRate;
    spectrumView.setState({ sampleRate });
  }
  if (dspWorker) {
    if (state.workerBusy) return; // drop frame if worker is still busy to preserve 60fps UI
    state.workerBusy = true;
    dspWorker.postMessage(
      { type: "iq", iq, sampleRate: state.sampleRate, clipRatio },
      [iq.buffer]
    );
  } else if (fallbackEngine) {
    const res = fallbackEngine.processBlock(iq, state.sampleRate, clipRatio);
    handleDspResult(res);
  }
}

function handleDspResult(res) {
  const { spectrumDb, peakDb, audio, metrics } = res;
  spectrumView.pushSpectrum(spectrumDb, peakDb);

  if (audio && audio.length) {
    if (!state.audioPaused) {
      audioPlayer.push(audio);
    }
    recorder.push(audio, metrics.squelchOpen, { freqHz: getTunedFreqHz(), mode: state.mode });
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

// Interactive VFO (9 clickable/scrollable digits)
function buildVfoDigits() {
  vfoDigitsEl.innerHTML = "";
  VFO_PLACES.forEach((step, idx) => {
    if (idx === 3 || idx === 6) {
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
  const str = String(Math.min(999_999_999, Math.max(0, freq))).padStart(9, "0");
  const digitEls = vfoDigitsEl.querySelectorAll(".vfo-digit");
  let leading = true;
  for (let i = 0; i < 9; i++) {
    const ch = str[i];
    if (ch !== "0" || i >= 2) leading = false;
    digitEls[i].textContent = ch;
    digitEls[i].classList.toggle("dim", leading);
  }
}

async function tuneToFrequency(targetHz, keepOffset = false) {
  const clamped = Math.max(1_000_000, Math.min(6_000_000_000, Math.round(targetHz)));
  if (keepOffset && Math.abs(clamped - state.centerFreqHz) <= state.sampleRate * 0.44) {
    state.offsetHz = clamped - state.centerFreqHz;
  } else {
    state.centerFreqHz = clamped;
    state.offsetHz = 0;
    if (state.device && typeof state.device.setFrequency === "function") {
      try {
        await state.device.setFrequency(clamped);
      } catch (err) {
        showError(`Erro ao sintonizar: ${err.message}`);
      }
    }
  }
  syncDspConfig();
  renderVfo();
}

function setMode(mode) {
  if (!MODE_CONFIG[mode]) return;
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

async function connectDevice(type) {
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
      await dev.setLnaGain(Number(lnaSlider.value));
      await dev.setVgaGain(Number(vgaSlider.value));
      await dev.setAmpEnable(ampToggle.checked);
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
      await dev.open();
      state.sampleRate = dev.sampleRate;
      await dev.setFrequency(state.centerFreqHz);
    }

    state.device = dev;
    state.deviceType = type;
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

function toggleRecording() {
  if (recorder.recording) {
    recorder.stop();
  } else {
    recorder.start({ freqHz: getTunedFreqHz(), mode: state.mode }, "manual");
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
  lnaValue.textContent = `${v} dB`;
  if (state.deviceType === "hackrf" && state.device) await state.device.setLnaGain(v);
});

vgaSlider.addEventListener("input", async () => {
  const v = Number(vgaSlider.value);
  vgaValue.textContent = `${v} dB`;
  if (state.deviceType === "hackrf" && state.device) await state.device.setVgaGain(v);
});

ampToggle.addEventListener("change", async () => {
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

// Register PWA Service Worker
if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
