// Reception diagnostics: loss indicator, live report and copy button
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

const count = (n) => Math.round(n).toLocaleString("pt-BR");
const decimal = (n, digits) => n.toLocaleString("pt-BR", { minimumFractionDigits: digits, maximumFractionDigits: digits });

export function reportRows(s, info) {
  const rows = [["Receptor", info.source || "—"]];
  if (info.firmware) rows.push(["Firmware", info.firmware]);
  rows.push(["Tempo de recepção", duration(s.elapsedSec)]);
  rows.push(["Taxa pedida", `${decimal(s.sampleRate / 1e6, 3)} MSPS`]);
  if (info.timed) {
    rows.push(["Taxa medida", s.measuredRate ? `${decimal(s.measuredRate / 1e6, 3)} MSPS` : "medindo…"]);
    rows.push(["Correção", `${decimal(info.ppm || 0, 1)} ppm`]);
  }
  rows.push(["Amostras recebidas", count(s.receivedPairs)]);
  rows.push([
    "Descartadas no computador",
    s.dropEvents ? `${count(s.droppedPairs)} em ${s.dropEvents} falha(s)` : "nenhuma",
  ]);
  if (info.timed) {
    rows.push(["Atrasadas ou perdidas no USB", s.lateEvents ? `≈ ${count(s.latePairs)} em ${s.lateEvents} falha(s)` : "nenhuma"]);
    if (info.source === "HackRF One") {
      rows.push([
        "Estouros no HackRF",
        !info.firmwareCounter
          ? "o firmware não informa"
          : s.overruns
          ? `${s.overruns} (maior: ${count(s.longestOverrunBytes)} bytes)`
          : "nenhum",
      ]);
    }
  }
  if (info.reconnections) {
    const { count: times, last } = info.reconnections;
    const at = new Date(last.at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "medium" });
    rows.push(["Reconexões", `${times} (última em ${at}, após ${duration(last.downMs / 1000)} sem sinal)`]);
  }
  rows.push(["Processamento", info.dspMs ? `${decimal(info.dspMs, 1)} ms por bloco` : "—"]);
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
    const label = !info ? "—" : s.events ? `${s.events} ${s.events === 1 ? "falha" : "falhas"}` : "0";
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
      copyStatus.textContent = "Conecte um rádio primeiro.";
      return;
    }
    const text = [
      `SDR Web, versão ${APP_VERSION} · diagnóstico de ${new Date().toLocaleString("pt-BR")}`,
      ...reportRows(monitor.snapshot(), info).map((r) => r.join(": ")),
      `Navegador: ${navigator.userAgent}`,
    ].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      copyStatus.textContent = "Copiado.";
    } catch {
      triggerDownload("sdrweb_diagnostico.txt", text, "text/plain");
      copyStatus.textContent = "Salvo em arquivo.";
    }
  });

  /** The counters start over at each connection: this is what goes to the log. */
  const summary = () => (info?.timed ? summaryText(monitor.snapshot()) : "");

  return { begin, end, summary };
}
