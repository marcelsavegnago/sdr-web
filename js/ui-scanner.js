// Scanner tab: controls, status, hits and automatic recording
import { formatTime, onLanguageChange, t } from "./i18n.js";
import { $, setActive, escapeHtml } from "./dom.js";
import { MODE_CONFIG, clampBandwidth } from "./dsp.js";
import { memoryText } from "./memories.js";
import { ScannerController, validateScanRange } from "./scanner.js";
import { state } from "./state.js";

const STORAGE_KEY = "sdr-web-scanner-v1";
const SAVED_CONTROLS = [
  "scanGroupSelect", "scanStartMhz", "scanEndMhz", "scanStepSelect", "scanRangeModeSelect",
  "scanDwellSlider", "scanHoldSlider", "scanSnrSlider", "scanMaxHoldSlider", "scanAutoRecToggle",
];

export function createScannerPanel({
  memoryStore,
  recorder,
  recordingSource,
  onHit,
  updateRecordButtons,
  setMode,
  syncBwUi,
  tuneToFrequency,
  connectDevice,
  isConnecting,
  beforeStart,
  showError,
  hideError,
}) {
  const scanStatusBadge = $("scanStatusBadge");
  const scanTopBadge = $("scanTopBadge");
  const scanTopState = $("scanTopState");
  const btnScanModeMem = $("btnScanModeMem");
  const btnScanModeRange = $("btnScanModeRange");
  const btnScanModeSweep = $("btnScanModeSweep"); // see ui-sweep.js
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

  let scannerOwnedRecording = false;
  let scanStartBusy = false;
  let shownMode = "memories";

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
    onHit: (hit) => {
      onHit(hit);
      renderScannerUi();
    },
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
      ? t("AGUARDANDO COOLDOWN")
      : st.state === "holding"
      ? t("SINAL (HOLD)")
      : st.state === "scanning"
      ? t("VARRENDO")
      : t("PARADO");

    scanTopBadge.classList.toggle("hidden", !st.running);
    if (st.running) {
      scanTopState.textContent = st.state === "holding" ? "HOLD" : "SCAN";
    }

    btnScanToggle.textContent = st.running ? t("■ Parar Scanner") : t("▶ Iniciar Scanner");
    btnScanToggle.classList.toggle("btn-danger", st.running);
    btnScanToggle.classList.toggle("btn-primary", !st.running);
    btnScanSkip.disabled = !st.running;

    if (st.running && st.currentChannel) {
      const ch = st.currentChannel;
      scanCurrentInfo.textContent = `[${st.currentIndex + 1}/${st.channelCount}] ${(ch.freqHz / 1e6).toFixed(3)} MHz · ${ch.mode} · ${memoryText(ch.name)}`;
    } else {
      scanCurrentInfo.textContent = t("Aguardando início...");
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
      scanHitsList.innerHTML = `<p class="empty-msg">${t("Nenhum sinal encontrado ainda.")}</p>`;
    } else {
      scanHitsList.innerHTML = "";
      for (const h of scanner.hits.slice(0, 30)) {
        const name = memoryText(h.name);
        const mhz = (h.freqHz / 1e6).toFixed(3);
        const el = document.createElement("button");
        el.type = "button";
        el.className = "hit-item";
        el.dataset.freqHz = String(h.freqHz);
        el.dataset.mode = h.mode;
        el.title = `${t("Sintonizar {mhz} MHz", { mhz })} (${h.mode})`;
        el.setAttribute("aria-label", t("Sintonizar {name} em {mhz} MHz", { name, mhz }));
        el.addEventListener("click", async () => {
          if (scanner.running) scanner.stop();
          if (MODE_CONFIG[h.mode]) setMode(h.mode);
          await tuneToFrequency(h.freqHz, false);
        });
        const timeStr = formatTime(h.timestamp);
        el.innerHTML = `
          <div class="hit-top">
            <span>${escapeHtml(name)} (${mhz} MHz)</span>
            <span>${timeStr}</span>
          </div>
          <div class="hit-sub">${escapeHtml(h.mode)} · ${escapeHtml(memoryText(h.group))} · ${t("Pico SNR")} ${h.peakSnrDb.toFixed(1)} dB · ${(h.durationMs / 1000).toFixed(1)}s</div>
        `;
        scanHitsList.appendChild(el);
      }
    }
  }

  function setScanModeUi(mode) {
    shownMode = mode;
    if (mode !== "sweep") scanner.configure({ mode });
    setActive(btnScanModeMem, mode === "memories");
    setActive(btnScanModeRange, mode === "range");
    setActive(btnScanModeSweep, mode === "sweep");
    $("scanListenOpts").classList.toggle("hidden", mode === "sweep");
    $("scanSweepOpts").classList.toggle("hidden", mode !== "sweep");
    scanMemoriesOpts.classList.toggle("hidden", mode !== "memories");
    scanRangeOpts.classList.toggle("hidden", mode !== "range");
  }

  btnScanModeMem.addEventListener("click", () => setScanModeUi("memories"));
  btnScanModeRange.addEventListener("click", () => setScanModeUi("range"));
  btnScanModeSweep.addEventListener("click", () => setScanModeUi("sweep"));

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
    if (scanStartBusy || isConnecting()) return;
    scanStartBusy = true;
    btnScanToggle.disabled = true;
    try {
      hideError();
      if (state.deviceType === "replay") {
        showError(t("O scanner precisa de um rádio: uma captura I/Q tem frequência fixa."));
        return;
      }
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
        showError(t("Nenhum rádio conectado: o scanner está no Demo, com sinais simulados. Para sinais reais, conecte o HackRF ou o RTL-SDR."));
      }
      readScannerControls();
      if (range) {
        scanner.configure({ startHz: range.startHz, endHz: range.endHz, stepHz: range.stepHz });
      }
      await beforeStart();
      const res = scanner.start(memoryStore.getAll());
      if (!res.ok) {
        showError(res.reason);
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
      scanMaxHoldValue.textContent = v > 0 ? v + " s" : t("sem limite");
      scanner.configure({ maxHoldSec: v });
    });
  }

  function saveControls() {
    const saved = { mode: shownMode };
    for (const id of SAVED_CONTROLS) saved[id] = $(id).type === "checkbox" ? $(id).checked : $(id).value;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    } catch {
      // Storage blocked: the options last until the page is closed
    }
  }

  function restoreControls() {
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    } catch {
      // Missing or corrupted: use the defaults
    }
    if (!saved || typeof saved !== "object") return;
    for (const id of SAVED_CONTROLS) {
      const el = $(id);
      const value = saved[id];
      if (el.type === "checkbox") {
        if (typeof value === "boolean") el.checked = value;
      } else if (typeof value === "string") {
        if (el.options && ![...el.options].some((o) => o.value === value)) continue;
        el.value = value;
      } else continue;
      el.dispatchEvent(new Event(el.type === "checkbox" ? "change" : "input")); // updates the label
    }
    if (saved.mode === "range" || saved.mode === "sweep") setScanModeUi(saved.mode);
  }

  onLanguageChange(() => {
    renderScannerUi();
    if (scanMaxHoldSlider.value === "0") scanMaxHoldValue.textContent = t("sem limite");
  });

  restoreControls();
  for (const id of SAVED_CONTROLS) $(id).addEventListener("change", saveControls);
  for (const btn of [btnScanModeMem, btnScanModeRange, btnScanModeSweep]) btn.addEventListener("click", saveControls);

  btnScanSkip.addEventListener("click", () => scanner.skipCurrent());
  btnScanClearSkipped.addEventListener("click", () => scanner.clearSkipped());
  btnScanClearHits.addEventListener("click", () => scanner.clearHits());

  /** The user took over the current recording: the scanner must not stop it later. */
  function releaseRecording() {
    scannerOwnedRecording = false;
  }

  return { scanner, renderScannerUi, releaseRecording };
}
