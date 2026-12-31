// Scanner tab, "Varredura": controls, drawing of the range and list of what was found
import { formatNumber, onLanguageChange, t } from "./i18n.js";
import { $, formatBw, triggerDownload } from "./dom.js";
import { HACKRF_MAX_FREQ_HZ, HACKRF_MIN_FREQ_HZ } from "./hackrf.js";
import { memoryText } from "./memories.js";
import { RTLSDR_MAX_FREQ_HZ, RTLSDR_MIN_FREQ_HZ } from "./rtlsdr.js";
import { validateScanRange } from "./scanner.js";
import { state } from "./state.js";
import { SETTLE_SEC, SWEEP_RATES, SweepController, buildSignalList, planSweep, suggestMode } from "./sweep.js";

const STORAGE_KEY = "sdr-web-sweep-v1";
const SAVED = ["sweepStartMhz", "sweepEndMhz", "sweepDwell", "sweepThreshold", "sweepSort"];
const RENDER_MS = 1500;
const MAX_ROWS = 300;
const HOP_SEC = SETTLE_SEC + 0.05;
const CLIP_PCT = 0.5;
const LIMITS = { hackrf: [HACKRF_MIN_FREQ_HZ, HACKRF_MAX_FREQ_HZ], rtlsdr: [RTLSDR_MIN_FREQ_HZ, RTLSDR_MAX_FREQ_HZ] };
const CLOCK_HZ = { hackrf: 8_000_000, rtlsdr: 28_800_000 };

/** What the band is used for in Brazil. It says nothing about who is transmitting. */
function bandUse(hz) {
  const mhz = hz / 1e6;
  const within = (...ranges) => ranges.some(([a, b]) => mhz >= a && mhz <= b);
  if (within([87.5, 108])) return t("rádio FM");
  if (within([118, 137])) return t("aviação");
  if (within([137, 138])) return t("satélites");
  if (within([156, 162.05])) return t("marítimo");
  if (within([433.05, 434.79], [902, 907.5], [915, 928], [2400, 2483.5])) return t("uso livre");
  if (within([50, 54], [144, 148], [430, 440])) return t("radioamador");
  if (within([470, 698])) return t("TV digital");
  if (within([703, 803], [824, 894], [1805, 1880], [2110, 2170])) return t("telefonia celular");
  if (within([1089, 1091])) return "ADS-B";
  return "";
}

const mhz = (hz, digits = 3) => (hz / 1e6).toFixed(digits);
const CHANNEL_HZ = 5_000;
const isNoise = (s) => s.kind === "line" || s.kind === "comb";

/**
 * radio: { begin(), tune(centerHz), end() }. onEnd(text, detail) describes a finished sweep.
 * tuneTo(freqHz, mode, bandwidthHz) listens to something from the list.
 */
export function createSweepPanel({ memoryStore, isRecording, isConnecting, connectDevice, radio, onEnd, tuneTo, showError, hideError }) {
  const btn = $("btnSweepToggle");
  const status = $("sweepStatus");
  const progress = $("sweepProgress");
  const preset = $("sweepPreset");
  const threshold = $("sweepThreshold");
  const list = $("sweepList");
  const chart = $("sweepChart");
  const topBadge = $("scanTopBadge");
  let busy = false;
  let timer = null;
  let run = null; // { startHz, endHz, clockHz, estimateSec, reported }
  let signals = [];

  const sweep = new SweepController({
    radio,
    onChange: () => {
      renderStatus();
      if (sweep.active) renderSoon();
      else finish();
    },
    onError: (err) => showError(t("A varredura parou: {error}", { error: err.message })),
  });

  function finish() {
    clearTimeout(timer);
    timer = null;
    renderResults();
    if (!sweep.completed || run.reported) return;
    run.reported = true;
    onEnd(
      t("Varredura de {from} a {to} MHz", { from: mhz(run.startHz, 1), to: mhz(run.endHz, 1) }),
      t("{n} sinais", { n: signals.filter((s) => !isNoise(s)).length })
    );
  }

  function statusText() {
    if (!run) return t("Aguardando início...");
    const range = { from: mhz(run.startHz, 1), to: mhz(run.endHz, 1) };
    if (sweep.running) {
      const { results, steps, remainingMs } = sweep;
      const sec = (remainingMs ?? run.estimateSec * 1000) / 1000;
      const left = sec >= 90 ? t("cerca de {n} min", { n: Math.round(sec / 60) }) : `${Math.max(1, Math.ceil(sec))} s`;
      const at = steps[results.length] ?? steps.at(-1);
      return t("{mhz} MHz · {pct}% · faltam {left}", { mhz: mhz(at.centerHz, 1), pct: Math.floor(100 * sweep.progress), left });
    }
    return sweep.completed
      ? t("Varredura concluída: {from} a {to} MHz.", range)
      : t("Varredura interrompida em {pct}%.", { pct: Math.floor(100 * sweep.progress) });
  }

  function renderStatus() {
    btn.textContent = sweep.running ? t("■ Parar varredura") : t("▶ Iniciar varredura");
    btn.classList.toggle("btn-danger", sweep.running);
    btn.classList.toggle("btn-primary", !sweep.running);
    status.textContent = statusText();
    progress.classList.toggle("hidden", !sweep.running);
    progress.value = sweep.progress;
    if (sweep.running) $("scanTopState").textContent = `${Math.floor(100 * sweep.progress)}%`;
    topBadge.classList.toggle("hidden", !sweep.running);
    const clipped = sweep.results.filter((r) => r.clipPct > CLIP_PCT).length;
    $("sweepClip").classList.toggle("hidden", !clipped);
    if (clipped) {
      $("sweepClip").textContent = t("Sinal forte demais em {n} de {total} trechos: podem aparecer sinais falsos. Diminua o ganho e repita.", {
        n: clipped,
        total: sweep.results.length,
      });
    }
  }

  function renderSoon() {
    timer ??= setTimeout(() => {
      timer = null;
      renderResults();
    }, RENDER_MS);
  }

  function memoryAt(s) {
    if (s.kind !== "signal") return null;
    const reach = Math.max(5_000, (s.highHz - s.lowHz) / 4);
    let best = null;
    for (const m of memoryStore.getAll()) {
      const off = Math.abs(m.freqHz - s.freqHz);
      if (off <= reach && off < (best?.off ?? Infinity)) best = { off, m };
    }
    return best?.m ?? null;
  }

  const spread = (s) => `${mhz(s.lowHz, 1)}–${mhz(s.highHz, 1)} MHz`;

  function describe(s) {
    const mem = memoryAt(s);
    const use = bandUse(s.freqHz);
    const band = use && t("faixa: {use}", { use });
    const hz = s.highHz - s.lowHz;
    const width = formatBw(hz >= 10_000 ? Math.round(hz / 1000) * 1000 : hz);
    if (s.kind === "wide") return { title: spread(s), detail: [t("Sinal largo"), band] };
    if (s.kind === "group") return { title: spread(s), detail: [t("{n} sinais curtos", { n: s.count }), band] };
    if (s.kind === "comb") {
      return { title: spread(s), detail: [t("{n} linhas a cada {khz} kHz", { n: s.count, khz: formatNumber(s.spacingHz / 1000, 1, 1) }), t("provável interferência")] };
    }
    const title = `${mhz(s.freqHz)} MHz${mem ? ` · ${memoryText(mem.name)}` : ""}`;
    if (s.kind === "line") return { title, detail: [t("múltiplo de um relógio comum"), t("provável interferência")] };
    return { title, detail: [s.line ? t("portadora estreita") : width, s.brief ? t("passageiro") : t("contínuo"), band], mem };
  }

  function createRow(s) {
    const { title, detail, mem } = describe(s);
    const row = document.createElement("button");
    row.type = "button";
    row.className = "hit-item";
    row.dataset.freqHz = String(s.freqHz);
    row.dataset.kind = s.kind;
    const mode = mem?.mode ?? suggestMode(s);
    row.title = `${t("Sintonizar {mhz} MHz", { mhz: mhz(s.freqHz) })} (${mode})`;
    row.addEventListener("click", () => {
      hideError();
      tuneTo(mem?.freqHz ?? s.freqHz, mode, mem?.bandwidthHz);
    });
    const top = document.createElement("div");
    top.className = "hit-top";
    top.append(
      Object.assign(document.createElement("span"), { textContent: title }),
      Object.assign(document.createElement("span"), { textContent: `+${Math.round(s.aboveDb)} dB` })
    );
    const sub = Object.assign(document.createElement("div"), { className: "hit-sub", textContent: detail.filter(Boolean).join(" · ") });
    row.append(top, sub);
    return row;
  }

  function renderResults() {
    signals = buildSignalList(sweep.results, { clockHz: run?.clockHz });
    $("sweepResults").classList.toggle("hidden", !sweep.results.length);
    if (!sweep.results.length) return;
    const noise = signals.filter(isNoise);
    const found = signals.length - noise.length;
    $("sweepNoiseRow").classList.toggle("hidden", !noise.length);
    $("sweepNoiseLabel").textContent = t("Mostrar também {n} de provável interferência", { n: noise.length });
    $("btnSweepCsv").disabled = !signals.length;

    let shown = $("sweepShowNoise").checked ? signals.slice() : signals.filter((s) => !isNoise(s));
    if ($("sweepChannels").checked) shown = shown.filter((s) => s.kind !== "signal" || s.highHz - s.lowHz >= CHANNEL_HZ);
    const visible = shown.filter((s) => !isNoise(s)).length;
    $("sweepCount").textContent = visible === found ? String(found) : t("{n} de {total}", { n: visible, total: found });
    if ($("sweepSort").value === "level") shown.sort((a, b) => b.aboveDb - a.aboveDb);
    // Rebuilding would take the keyboard focus and the position in the list away
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset.freqHz : null;
    const scroll = list.scrollTop;
    list.replaceChildren(...shown.slice(0, MAX_ROWS).map(createRow));
    if (shown.length > MAX_ROWS || !shown.length) {
      const note = document.createElement("p");
      note.className = "empty-msg";
      note.textContent = signals.length && !shown.length ? t("Nada encontrado com esses filtros.") : shown.length ? t("Mostrando {n} de {total}. O arquivo .csv traz todos.", { n: MAX_ROWS, total: shown.length }) : t("Nenhum sinal encontrado ainda.");
      list.append(note);
    }
    list.scrollTop = scroll;
    if (focused) list.querySelector(`[data-freq-hz="${focused}"]`)?.focus({ preventScroll: true });
    drawChart();
  }

  function drawChart() {
    const width = Math.round(chart.clientWidth * (window.devicePixelRatio || 1));
    const height = Math.round(chart.clientHeight * (window.devicePixelRatio || 1));
    if (!width || !run) return;
    if (chart.width !== width || chart.height !== height) Object.assign(chart, { width, height });
    const ctx = chart.getContext("2d");
    ctx.clearRect(0, 0, width, height);
    const mean = new Float32Array(width).fill(-Infinity);
    const top = new Float32Array(width).fill(-Infinity);
    const xOf = (hz) => ((hz - run.startHz) / (run.endHz - run.startHz)) * width;
    for (const { trace, lowHz, highHz } of sweep.results) {
      const half = (highHz - lowHz) / trace.length / 2;
      for (const p of trace) {
        for (let x = Math.max(0, Math.floor(xOf(p.hz - half))); x < Math.min(width, Math.ceil(xOf(p.hz + half))); x++) {
          mean[x] = Math.max(mean[x], p.meanDb);
          top[x] = Math.max(top[x], p.maxDb);
        }
      }
    }
    let low = Infinity;
    let high = -Infinity;
    for (let x = 0; x < width; x++) {
      if (mean[x] === -Infinity) continue;
      low = Math.min(low, mean[x]);
      high = Math.max(high, top[x]);
    }
    const yOf = (db) => height - 2 - ((db - low + 3) / Math.max(20, high - low + 6)) * (height - 4);
    for (const [values, color] of [[top, "rgba(56, 189, 248, 0.3)"], [mean, "#38bdf8"]]) {
      ctx.fillStyle = color;
      for (let x = 0; x < width; x++) if (values[x] !== -Infinity) ctx.fillRect(x, yOf(values[x]), 1, height);
    }
    $("sweepAxisStart").textContent = `${mhz(run.startHz, 1)} MHz`;
    $("sweepAxisEnd").textContent = `${mhz(run.endHz, 1)} MHz`;
  }

  async function start() {
    hideError();
    if (state.deviceType === "replay") return showError(t("A varredura precisa de um rádio: uma captura I/Q tem frequência fixa."));
    if (isRecording()) return showError(t("Pare a gravação antes de varrer: a frequência vai mudar o tempo todo."));
    const range = validateScanRange($("sweepStartMhz").value, $("sweepEndMhz").value, 10_000_000);
    if (!range.ok) return showError(range.error);
    if (!state.device) {
      await connectDevice("demo");
      if (!state.device) return;
      showError(t("Nenhum rádio conectado: a varredura está no Demo, com sinais simulados. Para sinais reais, conecte o HackRF ou o RTL-SDR."));
    }
    const type = state.deviceType;
    const [minHz, maxHz] = LIMITS[type] || [1_000_000, 6_000_000_000];
    const steps = planSweep({ ...range, sampleRate: SWEEP_RATES[type], minHz, maxHz });
    if (!steps.length) {
      return showError(t("Este rádio só recebe de {from} a {to} MHz.", { from: formatNumber(minHz / 1e6), to: formatNumber(maxHz / 1e6) }));
    }
    // Each stretch is heard in two halves
    const options = { dwellMs: Number($("sweepDwell").value) / 2, thresholdDb: Number(threshold.value) };
    run = {
      startHz: steps[0].lowHz,
      endHz: steps.at(-1).highHz,
      clockHz: CLOCK_HZ[type] ?? 0,
      estimateSec: steps.length * (HOP_SEC + options.dwellMs / 1000),
    };
    await sweep.start(steps, options);
  }

  btn.addEventListener("click", async () => {
    if (sweep.running) return sweep.stop();
    if (busy || sweep.active || isConnecting()) return;
    busy = true;
    try {
      await start();
    } finally {
      busy = false;
    }
  });

  function syncPreset() {
    const value = `${$("sweepStartMhz").value.trim()}-${$("sweepEndMhz").value.trim()}`;
    preset.value = [...preset.options].some((o) => o.value === value) ? value : "";
  }

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(SAVED.map((id) => [id, $(id).value]))));
    } catch {
      // Storage blocked: the options last until the page is closed
    }
  }

  const showThreshold = () => ($("sweepThresholdValue").textContent = `${threshold.value} dB`);
  threshold.addEventListener("input", showThreshold);
  preset.addEventListener("change", () => {
    if (!preset.value) return $("sweepStartMhz").focus();
    [$("sweepStartMhz").value, $("sweepEndMhz").value] = preset.value.split("-");
    save();
  });
  for (const id of ["sweepStartMhz", "sweepEndMhz"]) $(id).addEventListener("input", syncPreset);
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    for (const id of SAVED) {
      const el = $(id);
      if (typeof saved?.[id] !== "string" || (el.options && ![...el.options].some((o) => o.value === saved[id]))) continue;
      el.value = saved[id];
    }
  } catch {
    // Missing or corrupted: use the defaults
  }
  showThreshold();
  syncPreset();
  for (const id of SAVED) $(id).addEventListener("change", save);
  for (const id of ["sweepSort", "sweepShowNoise", "sweepChannels"]) $(id).addEventListener("change", renderResults);

  $("btnSweepCsv").addEventListener("click", () => {
    const cell = (v) => (/[",;\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
    const rows = signals.map((s) => {
      const { title, detail } = describe(s);
      return [mhz(s.freqHz, 6), mhz(s.lowHz, 6), mhz(s.highHz, 6), s.aboveDb.toFixed(1), s.levelDb.toFixed(1), suggestMode(s), title, detail.filter(Boolean).join(" · ")].map(cell).join(",");
    });
    triggerDownload("sdr-web-varredura.csv", `\uFEFF${[t("mhz,inicio_mhz,fim_mhz,db_acima_do_ruido,dbfs,modo,sinal,detalhe"), ...rows].join("\r\n")}`, "text/csv;charset=utf-8");
  });

  new ResizeObserver(drawChart).observe(chart);
  onLanguageChange(() => {
    renderStatus();
    renderResults();
  });
  renderStatus();

  return { sweep };
}
