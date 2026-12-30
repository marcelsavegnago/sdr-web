// Reception diagnostics: loss indicator, live report and copy button
import { formatDateTime, formatNumber, onLanguageChange, t } from "./i18n.js";
import { $, triggerDownload } from "./dom.js";
import { summaryText } from "./diagnostics.js";
import { state } from "./state.js";
import { APP_VERSION } from "./version.js";

const POLL_MS = 1000;
const CHECKPOINT_SEC = 3600;

function duration(sec) {
  const s = Math.floor(sec);
  const parts = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60];
  return parts.map((n) => String(n).padStart(2, "0")).join(":");
}

const count = (n) => formatNumber(Math.round(n));
const decimal = (n, digits) => formatNumber(n, digits, digits);

export function reportRows(s, info) {
  const rows = [[t("Receptor"), info.source || "—"]];
  if (info.firmware) rows.push(["Firmware", info.firmware]);
  rows.push([t("Tempo de recepção"), duration(s.elapsedSec)]);
  rows.push([t("Taxa pedida"), `${decimal(s.sampleRate / 1e6, 3)} MSPS`]);
  if (info.timed) {
    rows.push([t("Taxa medida"), s.measuredRate ? `${decimal(s.measuredRate / 1e6, 3)} MSPS` : t("medindo…")]);
    rows.push([t("Correção"), `${decimal(info.ppm || 0, 1)} ppm`]);
  }
  rows.push([t("Amostras recebidas"), count(s.receivedPairs)]);
  rows.push([
    t("Descartadas no computador"),
    s.dropEvents ? t("{n} em {events} falha(s)", { n: count(s.droppedPairs), events: s.dropEvents }) : t("nenhuma"),
  ]);
  if (info.timed) {
    rows.push([t("Atrasadas ou perdidas no USB"), s.lateEvents ? t("{n} em {events} falha(s)", { n: `≈ ${count(s.latePairs)}`, events: s.lateEvents }) : t("nenhuma")]);
    if (info.source === "HackRF One") {
      rows.push([
        t("Estouros no HackRF"),
        !info.firmwareCounter
          ? t("o firmware não informa")
          : s.overruns
          ? t("{n} (maior: {bytes} bytes)", { n: s.overruns, bytes: count(s.longestOverrunBytes) })
          : t("nenhum"),
      ]);
    }
  }
  if (info.reconnections) {
    const { count: times, last } = info.reconnections;
    const at = formatDateTime(last.at);
    rows.push([t("Reconexões"), t("{n} (última em {at}, após {time} sem sinal)", { n: times, at, time: duration(last.downMs / 1000) })]);
  }
  rows.push([t("Processamento"), info.dspMs ? t("{ms} ms por bloco", { ms: decimal(info.dspMs, 1) }) : "—"]);
  return rows;
}

export function createDiagnosticsPanel({ monitor, reconnector, onTick, onCheckpoint }) {
  const badge = $("metricLoss");
  const details = $("rxDiagnostics");
  const table = $("rxDiagTable");
  const btnCopy = $("btnCopyDiag");
  const copyStatus = $("diagCopyStatus");
  let info = null;
  let polling = false;
  let nextCheckpoint = CHECKPOINT_SEC;

  function render() {
    const s = monitor.snapshot();
    const label = !info ? "—" : s.events ? `${s.events} ${s.events === 1 ? t("falha") : t("falhas")}` : "0";
    if (badge.textContent !== label) badge.textContent = label;
    badge.dataset.loss = s.events ? "true" : "false";
    if (!details.open || !info) return;
    table.replaceChildren(
      ...reportRows(s, info).map(([name, value]) => {
        const tr = document.createElement("tr");
        const th = document.createElement("th");
        th.scope = "row";
        th.textContent = name;
        const td = document.createElement("td");
        td.textContent = value;
        tr.append(th, td);
        return tr;
      })
    );
  }

  async function pollFirmware() {
    const dev = state.device;
    if (polling || !info?.firmwareCounter || typeof dev?.readRxHealth !== "function") return;
    polling = true;
    try {
      const health = await dev.readRxHealth();
      if (state.device === dev && health) monitor.firmware(health);
      else if (state.device === dev) info.firmwareCounter = false;
    } catch {
      if (state.device === dev) info.firmwareCounter = false; // reception goes on without the counter
    } finally {
      polling = false;
    }
  }

  setInterval(async () => {
    onTick();
    if (state.device && info) {
      info.dspMs = state.dspMs;
      info.ppm = state.device.ppm;
      info.reconnections = reconnector.last && { count: reconnector.count, last: reconnector.last };
      monitor.tick();
      await pollFirmware();
      if (info.timed && monitor.snapshot().elapsedSec >= nextCheckpoint) {
        nextCheckpoint += CHECKPOINT_SEC;
        onCheckpoint(summary()); // a crash or a power cut must not erase a whole day
      }
    }
    render();
  }, POLL_MS);

  /** A receiver was connected. */
  function begin(dev, source) {
    const timed = dev.type === "hackrf" || dev.type === "rtlsdr";
    info = { source, timed, firmware: dev.version || "", firmwareCounter: typeof dev.readRxHealth === "function" };
    monitor.reset(state.sampleRate, timed);
    nextCheckpoint = CHECKPOINT_SEC;
    copyStatus.textContent = "";
    render();
  }

  /** Reception ended: the last report stays available. */
  function end() {
    monitor.stop();
    render();
  }

  details.addEventListener("toggle", render);
  btnCopy.addEventListener("click", async () => {
    if (!info) {
      copyStatus.textContent = t("Conecte um rádio primeiro.");
      return;
    }
    const text = [
      t("SDR Web, versão {version} · diagnóstico de {date}", { version: APP_VERSION, date: formatDateTime(Date.now()) }),
      ...reportRows(monitor.snapshot(), info).map((r) => r.join(": ")),
      `${t("Navegador")}: ${navigator.userAgent}`,
    ].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      copyStatus.textContent = t("Copiado.");
    } catch {
      triggerDownload("sdrweb_diagnostico.txt", text, "text/plain");
      copyStatus.textContent = t("Salvo em arquivo.");
    }
  });

  onLanguageChange(() => {
    copyStatus.textContent = "";
    render();
  });

  /** The counters start over at each connection: this is what goes to the log. */
  const summary = () => (info?.timed ? summaryText(monitor.snapshot()) : "");

  return { begin, end, summary };
}
