import { HackRFDevice } from "./hackrf.js";
import { RTLSDRDevice } from "./rtlsdr.js";
import { DemoSDRDevice } from "./demo.js";
import { FFT, SdrDemodulator, MODE_BANDWIDTH_HZ } from "./dsp.js";
import { AudioPlayer } from "./audio.js";
import { WavRecorder } from "./wav.js";

const AUDIO_RATE = 48_000;
const FFT_SIZE = 1024;
const DB_MIN = -110;
const DB_MAX = -10;

// State
const state = {
  device: null,
  centerFreqHz: 99_500_000,
  offsetHz: 0,
  mode: "WFM",
  sampleRate: 1_024_000,
  squelchDb: -65,
  signalDb: -100,
  noiseFloorDb: -95,
  snrDb: 0,
  clipRatio: 0,
  squelchOpen: false,
  latestBins: null,
  dragging: false,
  recordings: [],
};

const fft = new FFT(FFT_SIZE);
const demod = new SdrDemodulator(AUDIO_RATE);
const audioPlayer = new AudioPlayer(AUDIO_RATE);
const recorder = new WavRecorder(AUDIO_RATE, onRecordingReady);

// DOM elements
const $ = (id) => document.getElementById(id);
const statusPill = $("statusPill");
const statusText = $("statusText");
const usbWarning = $("usbWarning");
const errorBanner = $("errorBanner");
const errorText = $("errorText");
const btnCloseError = $("btnCloseError");
const btnHackrf = $("btnHackrf");
const btnRtlsdr = $("btnRtlsdr");
const btnDemo = $("btnDemo");
const btnDisconnect = $("btnDisconnect");
const deviceMeta = $("deviceMeta");

const freqDisplay = $("freqDisplay");
const freqSub = $("freqSub");
const freqForm = $("freqForm");
const freqInput = $("freqInput");
const modeButtons = Array.from(document.querySelectorAll(".mode-btn"));
const stepButtons = Array.from(document.querySelectorAll(".step-btn"));
const presetButtons = Array.from(document.querySelectorAll(".preset-btn"));

const metricSignal = $("metricSignal");
const metricNoise = $("metricNoise");
const metricSnr = $("metricSnr");
const metricSquelch = $("metricSquelch");
const metricClip = $("metricClip");
const metricRate = $("metricRate");

const spectrumCanvas = $("spectrumCanvas");
const waterfallCanvas = $("waterfallCanvas");
const specCtx = spectrumCanvas.getContext("2d");
const wfCtx = waterfallCanvas.getContext("2d");

const squelchSlider = $("squelchSlider");
const squelchValue = $("squelchValue");
const volumeSlider = $("volumeSlider");
const volumeValue = $("volumeValue");
const btnMute = $("btnMute");

const gainHackrf = $("gainHackrf");
const gainRtlsdr = $("gainRtlsdr");
const gainDemo = $("gainDemo");
const lnaSlider = $("lnaSlider");
const lnaValue = $("lnaValue");
const vgaSlider = $("vgaSlider");
const vgaValue = $("vgaValue");
const ampCheckbox = $("ampCheckbox");
const rtlAgcCheckbox = $("rtlAgcCheckbox");
const rtlGainSlider = $("rtlGainSlider");
const rtlGainValue = $("rtlGainValue");
const demoGainSlider = $("demoGainSlider");
const demoGainValue = $("demoGainValue");

const btnRecord = $("btnRecord");
const btnRecordText = $("btnRecordText");
const autoRecCheckbox = $("autoRecCheckbox");
const recordingsList = $("recordingsList");

// Waterfall color LUT (256 entries: deep navy -> blue -> cyan -> yellow -> red)
const colorLut = new Uint8ClampedArray(256 * 4);
for (let i = 0; i < 256; i++) {
  const t = i / 255;
  let r = 0, g = 0, b = 0;
  if (t < 0.25) {
    const k = t / 0.25;
    r = 6; g = Math.round(12 + k * 40); b = Math.round(28 + k * 110);
  } else if (t < 0.55) {
    const k = (t - 0.25) / 0.30;
    r = Math.round(6 + k * 20); g = Math.round(52 + k * 165); b = Math.round(138 + k * 100);
  } else if (t < 0.80) {
    const k = (t - 0.55) / 0.25;
    r = Math.round(26 + k * 224); g = Math.round(217 + k * 28); b = Math.round(238 - k * 190);
  } else {
    const k = (t - 0.80) / 0.20;
    r = 255; g = Math.round(245 - k * 205); b = Math.round(48 - k * 30);
  }
  colorLut[i * 4] = r;
  colorLut[i * 4 + 1] = g;
  colorLut[i * 4 + 2] = b;
  colorLut[i * 4 + 3] = 255;
}

function showError(msg) {
  errorText.textContent = msg;
  errorBanner.hidden = false;
}

function clearError() {
  errorBanner.hidden = true;
}

function setStatus(kind, text) {
  statusPill.dataset.state = kind;
  statusText.textContent = text;
}

function getTunedFreqHz() {
  return Math.round(state.centerFreqHz + state.offsetHz);
}

function formatMHz(hz) {
  return (hz / 1_000_000).toFixed(3);
}

function updateFreqUI() {
  const tuned = getTunedFreqHz();
  freqDisplay.innerHTML = `${formatMHz(tuned)} <span>MHz</span>`;
  const offKHz = (state.offsetHz / 1_000).toFixed(1).replace(".", ",");
  freqSub.textContent = `Centro: ${formatMHz(state.centerFreqHz).replace(".", ",")} MHz · Offset: ${state.offsetHz >= 0 ? "+" : ""}${offKHz} kHz`;
  if (document.activeElement !== freqInput) {
    freqInput.value = formatMHz(tuned);
  }
}

function updateGainPanelVisibility() {
  const type = state.device ? state.device.type : "hackrf";
  gainHackrf.hidden = type !== "hackrf";
  gainRtlsdr.hidden = type !== "rtlsdr";
  gainDemo.hidden = type !== "demo";
}

function setMode(mode) {
  state.mode = mode;
  demod.setMode(mode);
  for (const btn of modeButtons) {
    btn.classList.toggle("active", btn.dataset.mode === mode);
  }
}

async function tuneCenter(freqHz, resetOffset = true) {
  const minF = state.device?.type === "rtlsdr" ? 24_000_000 : 1_000_000;
  const maxF = state.device?.type === "rtlsdr" ? 1_766_000_000 : 6_000_000_000;
  const clamped = Math.max(minF, Math.min(maxF, Math.round(freqHz)));
  state.centerFreqHz = clamped;
  if (resetOffset) {
    state.offsetHz = 0;
    demod.setOffsetHz(0);
  }
  fft.resetSmoothing();
  updateFreqUI();
  if (state.device) {
    try {
      await state.device.setFrequency(clamped);
    } catch (err) {
      showError(`Erro ao sintonizar: ${err.message}`);
    }
  }
}

function setOffset(offsetHz) {
  const maxOff = state.sampleRate * 0.46;
  const clamped = Math.max(-maxOff, Math.min(maxOff, Math.round(offsetHz)));
  state.offsetHz = clamped;
  demod.setOffsetHz(clamped);
  updateFreqUI();
}

async function stepFrequency(deltaHz) {
  const target = getTunedFreqHz() + deltaHz;
  const newOffset = target - state.centerFreqHz;
  if (Math.abs(newOffset) <= state.sampleRate * 0.38) {
    setOffset(newOffset);
  } else {
    await tuneCenter(target, true);
  }
}

// Canvas sizing (DPR-aware)
let wfRowImg = null;
function resizeCanvases() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const specRect = spectrumCanvas.getBoundingClientRect();
  const wfRect = waterfallCanvas.getBoundingClientRect();

  if (specRect.width > 0 && specRect.height > 0) {
    spectrumCanvas.width = Math.round(specRect.width * dpr);
    spectrumCanvas.height = Math.round(specRect.height * dpr);
  }
  if (wfRect.width > 0 && wfRect.height > 0) {
    const newW = Math.round(wfRect.width);
    const newH = Math.round(wfRect.height);
    if (waterfallCanvas.width !== newW || waterfallCanvas.height !== newH) {
      waterfallCanvas.width = newW;
      waterfallCanvas.height = newH;
      wfCtx.fillStyle = "#060911";
      wfCtx.fillRect(0, 0, newW, newH);
      wfRowImg = wfCtx.createImageData(newW, 1);
    }
  }
}

function drawSpectrum(binsDb) {
  const w = spectrumCanvas.width;
  const h = spectrumCanvas.height;
  if (w === 0 || h === 0) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const ctx = specCtx;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#060911";
  ctx.fillRect(0, 0, w, h);

  const dbToY = (db) => {
    const norm = (db - DB_MIN) / (DB_MAX - DB_MIN);
    return h - Math.max(0, Math.min(1, norm)) * (h - 22 * dpr) - 18 * dpr;
  };

  // Horizontal dB grid
  ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
  ctx.lineWidth = 1;
  ctx.font = `${10 * dpr}px ui-monospace, monospace`;
  ctx.fillStyle = "rgba(148, 163, 184, 0.7)";
  ctx.textBaseline = "middle";

  for (let db = -100; db <= -20; db += 20) {
    const y = Math.round(dbToY(db)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
    ctx.fillText(`${db} dB`, 6 * dpr, y - 6 * dpr);
  }

  // Vertical frequency grid (fewer ticks on narrow screens)
  const cssW = w / dpr;
  const ticks = cssW < 460 ? 4 : 8;
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  for (let i = 1; i < ticks; i++) {
    const frac = i / ticks;
    const x = Math.round(frac * w) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h - 16 * dpr);
    ctx.stroke();

    const fHz = state.centerFreqHz + (frac - 0.5) * state.sampleRate;
    ctx.fillText(`${(fHz / 1_000_000).toFixed(3)}`, x, h - 3 * dpr);
  }
  ctx.textAlign = "left";

  // Tuned channel passband overlay
  const chCenterFrac = 0.5 + state.offsetHz / state.sampleRate;
  const bwHz = MODE_BANDWIDTH_HZ[state.mode] || 15_000;
  const halfBwFrac = (bwHz * 0.5) / state.sampleRate;
  const xLeft = (chCenterFrac - halfBwFrac) * w;
  const xRight = (chCenterFrac + halfBwFrac) * w;
  const xCenter = chCenterFrac * w;

  ctx.fillStyle = "rgba(56, 189, 248, 0.16)";
  ctx.fillRect(xLeft, 0, Math.max(2 * dpr, xRight - xLeft), h - 18 * dpr);

  ctx.strokeStyle = "rgba(56, 189, 248, 0.9)";
  ctx.lineWidth = 1.5 * dpr;
  ctx.beginPath();
  ctx.moveTo(xCenter, 0);
  ctx.lineTo(xCenter, h - 18 * dpr);
  ctx.stroke();

  // Squelch threshold line
  const sqY = Math.round(dbToY(state.squelchDb)) + 0.5;
  ctx.save();
  ctx.setLineDash([5 * dpr, 5 * dpr]);
  ctx.strokeStyle = state.squelchOpen ? "rgba(34, 197, 94, 0.75)" : "rgba(245, 158, 11, 0.65)";
  ctx.lineWidth = 1.2 * dpr;
  ctx.beginPath();
  ctx.moveTo(0, sqY);
  ctx.lineTo(w, sqY);
  ctx.stroke();
  ctx.restore();

  if (!binsDb || binsDb.length === 0) return;

  // FFT trace with gradient fill
  const N = binsDb.length;
  const grad = ctx.createLinearGradient(0, 0, 0, h - 18 * dpr);
  grad.addColorStop(0, "rgba(56, 189, 248, 0.45)");
  grad.addColorStop(1, "rgba(56, 189, 248, 0.02)");

  ctx.beginPath();
  for (let i = 0; i < N; i++) {
    const x = (i / (N - 1)) * w;
    const y = dbToY(binsDb[i]);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = "#38bdf8";
  ctx.lineWidth = 1.6 * dpr;
  ctx.stroke();

  ctx.lineTo(w, h - 18 * dpr);
  ctx.lineTo(0, h - 18 * dpr);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();
}

function pushWaterfallRow(binsDb) {
  const w = waterfallCanvas.width;
  const h = waterfallCanvas.height;
  if (w === 0 || h === 0 || !wfRowImg || !binsDb) return;

  // Scroll down 1 px
  wfCtx.drawImage(waterfallCanvas, 0, 0, w, h - 1, 0, 1, w, h - 1);

  const data = wfRowImg.data;
  const N = binsDb.length;
  const span = DB_MAX - DB_MIN;

  for (let x = 0; x < w; x++) {
    const binIdx = Math.min(N - 1, Math.floor((x / w) * N));
    const norm = Math.max(0, Math.min(1, (binsDb[binIdx] - DB_MIN) / span));
    const lutIdx = Math.round(norm * 255) * 4;
    const px = x * 4;
    data[px] = colorLut[lutIdx];
    data[px + 1] = colorLut[lutIdx + 1];
    data[px + 2] = colorLut[lutIdx + 2];
    data[px + 3] = 255;
  }
  wfCtx.putImageData(wfRowImg, 0, 0);

  // Subtle center channel tick on top row
  const chX = Math.round((0.5 + state.offsetHz / state.sampleRate) * w);
  if (chX >= 0 && chX < w) {
    wfCtx.fillStyle = "rgba(255, 255, 255, 0.55)";
    wfCtx.fillRect(chX, 0, 1, 1);
  }
}

// Pointer interaction on spectrum & waterfall
function tuneFromPointerEvent(ev, canvas) {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0) return;
  const frac = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
  const newOffset = (frac - 0.5) * state.sampleRate;
  setOffset(newOffset);
}

for (const canvas of [spectrumCanvas, waterfallCanvas]) {
  canvas.addEventListener("pointerdown", (ev) => {
    state.dragging = true;
    canvas.setPointerCapture(ev.pointerId);
    tuneFromPointerEvent(ev, canvas);
  });
  canvas.addEventListener("pointermove", (ev) => {
    if (!state.dragging) return;
    tuneFromPointerEvent(ev, canvas);
  });
  canvas.addEventListener("pointerup", () => {
    state.dragging = false;
  });
  canvas.addEventListener("pointercancel", () => {
    state.dragging = false;
  });
  canvas.addEventListener("dblclick", () => {
    tuneCenter(getTunedFreqHz(), true);
  });
}

// Sample pipeline
let lastUiTick = 0;
function onSamples(iq, sampleRate, clipRatio) {
  state.sampleRate = sampleRate;
  state.clipRatio = clipRatio;

  const spec = fft.computeSpectrumDb(iq, 0.62);
  state.latestBins = spec.binsDb;
  state.noiseFloorDb = spec.noiseFloorDb;
  state.snrDb = spec.snrDb;

  const { audio, squelchOpen, signalDb } = demod.process(iq, sampleRate);
  state.squelchOpen = squelchOpen;
  state.signalDb = signalDb;

  audioPlayer.push(audio);
  recorder.push(audio, squelchOpen, {
    freqHz: getTunedFreqHz(),
    mode: state.mode,
  });

  const now = performance.now();
  if (now - lastUiTick >= 45) {
    lastUiTick = now;
    drawSpectrum(state.latestBins);
    pushWaterfallRow(state.latestBins);
    updateMetricsUI();
  }
}

function updateMetricsUI() {
  metricSignal.textContent = `${state.signalDb.toFixed(1)} dB`;
  metricNoise.textContent = `${state.noiseFloorDb.toFixed(1)} dB`;
  metricSnr.textContent = `${state.snrDb.toFixed(1)} dB`;

  metricSquelch.textContent = state.squelchOpen ? "ABERTO" : "FECHADO";
  metricSquelch.className = state.squelchOpen ? "sq-open" : "sq-closed";

  const clipPct = (state.clipRatio * 100).toFixed(2).replace(".", ",");
  metricClip.textContent = `${clipPct}%`;
  metricClip.className = state.clipRatio > 0.005 ? "clip-warn" : "";

  metricRate.textContent = `${(state.sampleRate / 1_000_000).toFixed(3)} MSPS`;

  if (recorder.recording) {
    btnRecord.classList.add("recording");
    btnRecordText.textContent = `Parar (${recorder.durationSec.toFixed(1)}s)`;
  } else {
    btnRecord.classList.remove("recording");
    btnRecordText.textContent = "Gravar";
  }
}

// Recordings list rendering
function onRecordingReady(item) {
  state.recordings.unshift(item);
  renderRecordings();
}

function renderRecordings() {
  if (state.recordings.length === 0) {
    recordingsList.innerHTML =
      '<p class="empty-state">Nenhuma gravação ainda. Conecte um SDR ou ative o Modo Demo e clique em <strong>Gravar</strong>.</p>';
    return;
  }

  recordingsList.innerHTML = "";
  for (const rec of state.recordings) {
    const row = document.createElement("div");
    row.className = "rec-item";

    const timeStr = rec.timestamp.toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    const kb = (rec.sizeBytes / 1024).toFixed(1);
    const trig = rec.trigger === "squelch" ? "auto-squelch" : "manual";

    const info = document.createElement("div");
    info.className = "rec-info";
    info.innerHTML = `
      <span class="rec-title">${formatMHz(rec.freqHz)} MHz · ${rec.mode}</span>
      <span class="rec-meta">${timeStr} · ${rec.durationSec.toFixed(1)} s · ${kb} KB · ${trig}</span>
    `;

    const actions = document.createElement("div");
    actions.className = "rec-actions";

    const audio = document.createElement("audio");
    audio.controls = true;
    audio.preload = "metadata";
    audio.src = rec.url;

    const dl = document.createElement("a");
    dl.className = "btn btn-secondary btn-sm";
    dl.href = rec.url;
    dl.download = rec.filename;
    dl.textContent = "Baixar .wav";

    actions.appendChild(audio);
    actions.appendChild(dl);
    row.appendChild(info);
    row.appendChild(actions);
    recordingsList.appendChild(row);
  }
}

// Connection lifecycle
let pendingDevice = null;
let connectionBusy = false;
let disconnectQueue = Promise.resolve();
let pageExited = false;

async function closeQuietly(dev) {
  if (!dev) return;
  try {
    await dev.close();
  } catch {
    // ignore
  }
}

function disconnectDevice() {
  // Serialize disconnects so reconnecting always waits for USB cleanup.
  const run = disconnectQueue.then(performDisconnect);
  disconnectQueue = run.catch(() => {});
  return run;
}

async function performDisconnect() {
  if (recorder.recording) {
    recorder.stop();
  }
  if (state.device) {
    const dev = state.device;
    state.device = null;
    await closeQuietly(dev);
  }
  await audioPlayer.stop();

  setStatus("idle", "Desconectado");
  deviceMeta.textContent = "Nenhum dispositivo ativo";
  btnDisconnect.disabled = true;
  btnRecord.disabled = true;
  btnHackrf.disabled = !("usb" in navigator);
  btnRtlsdr.disabled = !("usb" in navigator);
  btnDemo.disabled = false;
  metricRate.textContent = "-- MSPS";
  updateMetricsUI();
}

async function connectDevice(kind) {
  if (connectionBusy) return;
  connectionBusy = true;
  let dev = null;
  try {
    clearError();
    await disconnectDevice();

    if (kind === "hackrf") {
      dev = await HackRFDevice.requestDevice();
      dev.lnaGain = Number(lnaSlider.value);
      dev.vgaGain = Number(vgaSlider.value);
      dev.ampEnabled = ampCheckbox.checked;
    } else if (kind === "rtlsdr") {
      dev = await RTLSDRDevice.requestDevice();
      dev.autoGain = rtlAgcCheckbox.checked;
      dev.gainDb = Number(rtlGainSlider.value);
    } else {
      dev = new DemoSDRDevice();
      dev.gainDb = Number(demoGainSlider.value);
    }

    pendingDevice = dev;
    dev.frequency = state.centerFreqHz;
    await audioPlayer.start();

    // Ensure any disconnect already in progress has finished before opening.
    await disconnectQueue;
    if (state.device) {
      await disconnectDevice();
      await audioPlayer.start();
    }
    try {
      await dev.open();
    } catch (err) {
      await closeQuietly(dev);
      throw err;
    }
    if (pageExited) {
      await closeQuietly(dev);
      return;
    }

    state.device = dev;
    pendingDevice = null;
    state.sampleRate = dev.sampleRate;
    fft.resetSmoothing();
    demod.reset();
    demod.setMode(state.mode);
    demod.setOffsetHz(state.offsetHz);
    demod.setSquelchDb(state.squelchDb);
    updateGainPanelVisibility();

    await dev.startRx(onSamples, (err) => {
      if (state.device !== dev) return;
      showError(`Erro na leitura USB: ${err.message}`);
      disconnectDevice();
    });

    if (state.device !== dev) return;

    btnDisconnect.disabled = false;
    btnRecord.disabled = false;
    if (kind === "demo") {
      setStatus("demo", "Modo Demo ativo");
      deviceMeta.textContent = `${dev.name} · ${(dev.sampleRate / 1e6).toFixed(3)} MSPS · Sem hardware`;
    } else {
      setStatus("active", `${dev.name} conectado`);
      const ver = dev.version ? ` · fw ${dev.version}` : "";
      deviceMeta.textContent = `${dev.name}${ver} · ${(dev.sampleRate / 1e6).toFixed(3)} MSPS · RX-only`;
    }
    updateFreqUI();
  } catch (err) {
    if (dev) {
      await closeQuietly(dev);
      if (state.device === dev) state.device = null;
    }
    pendingDevice = null;
    await disconnectDevice();
    if (!dev && err && err.name === "NotFoundError") {
      // User cancelled WebUSB device chooser
      return;
    }
    setStatus("error", "Erro de conexão");
    showError(err?.message || String(err));
  } finally {
    pendingDevice = null;
    connectionBusy = false;
  }
}

// Wire UI events
btnCloseError.addEventListener("click", clearError);
btnHackrf.addEventListener("click", () => connectDevice("hackrf"));
btnRtlsdr.addEventListener("click", () => connectDevice("rtlsdr"));
btnDemo.addEventListener("click", () => connectDevice("demo"));
btnDisconnect.addEventListener("click", disconnectDevice);

freqForm.addEventListener("submit", (ev) => {
  ev.preventDefault();
  const parsed = Number(freqInput.value.replace(",", ".").trim());
  if (!Number.isFinite(parsed) || parsed <= 0) {
    showError("Informe uma frequência válida em MHz (ex.: 119.750).");
    return;
  }
  clearError();
  tuneCenter(Math.round(parsed * 1_000_000), true);
});

for (const btn of modeButtons) {
  btn.addEventListener("click", () => setMode(btn.dataset.mode));
}

for (const btn of stepButtons) {
  btn.addEventListener("click", () => stepFrequency(Number(btn.dataset.step)));
}

for (const btn of presetButtons) {
  btn.addEventListener("click", async () => {
    setMode(btn.dataset.mode);
    await tuneCenter(Number(btn.dataset.freq), true);
  });
}

squelchSlider.addEventListener("input", () => {
  state.squelchDb = Number(squelchSlider.value);
  squelchValue.textContent = `${state.squelchDb} dB`;
  demod.setSquelchDb(state.squelchDb);
  drawSpectrum(state.latestBins);
});

volumeSlider.addEventListener("input", () => {
  const pct = Number(volumeSlider.value);
  volumeValue.textContent = `${pct}%`;
  audioPlayer.setVolume(pct / 100);
});

btnMute.addEventListener("click", () => {
  const next = !audioPlayer.muted;
  audioPlayer.setMuted(next);
  btnMute.textContent = next ? "Com som" : "Mudo";
  btnMute.classList.toggle("btn-danger", next);
});

// HackRF gain controls
lnaSlider.addEventListener("input", async () => {
  const val = Number(lnaSlider.value);
  lnaValue.textContent = `${val} dB`;
  if (state.device?.type === "hackrf") {
    try { await state.device.setLnaGain(val); } catch (e) { showError(e.message); }
  }
});

vgaSlider.addEventListener("input", async () => {
  const val = Number(vgaSlider.value);
  vgaValue.textContent = `${val} dB`;
  if (state.device?.type === "hackrf") {
    try { await state.device.setVgaGain(val); } catch (e) { showError(e.message); }
  }
});

ampCheckbox.addEventListener("change", async () => {
  if (state.device?.type === "hackrf") {
    try { await state.device.setAmpEnable(ampCheckbox.checked); } catch (e) { showError(e.message); }
  }
});

// RTL-SDR gain controls
rtlAgcCheckbox.addEventListener("change", async () => {
  const agc = rtlAgcCheckbox.checked;
  rtlGainSlider.disabled = agc;
  if (state.device?.type === "rtlsdr") {
    try {
      await state.device.setAutoGain(agc);
      if (!agc) await state.device.setGain(Number(rtlGainSlider.value));
    } catch (e) {
      showError(e.message);
    }
  }
});

rtlGainSlider.addEventListener("input", async () => {
  const val = Number(rtlGainSlider.value);
  rtlGainValue.textContent = `${val.toFixed(1).replace(".", ",")} dB`;
  if (state.device?.type === "rtlsdr" && !rtlAgcCheckbox.checked) {
    try { await state.device.setGain(val); } catch (e) { showError(e.message); }
  }
});

// Demo gain controls
demoGainSlider.addEventListener("input", () => {
  const val = Number(demoGainSlider.value);
  demoGainValue.textContent = `${val} dB`;
  if (state.device?.type === "demo") {
    state.device.setGain(val);
  }
});

// Recording controls
btnRecord.addEventListener("click", () => {
  if (!state.device) return;
  if (recorder.recording) {
    recorder.stop();
  } else {
    recorder.start({ freqHz: getTunedFreqHz(), mode: state.mode }, "manual");
  }
  updateMetricsUI();
});

autoRecCheckbox.addEventListener("change", () => {
  recorder.autoSquelch = autoRecCheckbox.checked;
});

// Handle USB hot-unplug
if ("usb" in navigator) {
  navigator.usb.addEventListener("disconnect", (ev) => {
    if (state.device && state.device.device === ev.device) {
      showError("Dispositivo USB desconectado.");
      disconnectDevice();
    }
  });
} else {
  usbWarning.hidden = false;
  btnHackrf.disabled = true;
  btnRtlsdr.disabled = true;
}

// Init layout & canvases
const ro = new ResizeObserver(() => {
  resizeCanvases();
  drawSpectrum(state.latestBins);
});
ro.observe(spectrumCanvas);
ro.observe(waterfallCanvas);
resizeCanvases();
updateFreqUI();
updateGainPanelVisibility();
drawSpectrum(null);

// Release USB when the page is closed or reloaded (best effort).
function closeDevicesOnExit() {
  const devices = new Set([state.device, pendingDevice].filter(Boolean));
  for (const dev of devices) {
    void closeQuietly(dev);
  }
}
window.addEventListener("beforeunload", closeDevicesOnExit);
window.addEventListener("pagehide", () => {
  pageExited = true;
  closeDevicesOnExit();
});
window.addEventListener("pageshow", (ev) => {
  const restored = pageExited;
  pageExited = false;
  if (ev.persisted && restored) {
    disconnectDevice();
  }
});
