// Log tab: search, filters, export
import { $, triggerDownload } from "./dom.js";
import { DecodeEvents, EVENT_TYPES, EventLog, createEventStore, eventsToCsv } from "./event-log.js";

const PAGE = 100;
const RENDER_MS = 500;
const count = (n) => n.toLocaleString("pt-BR");

function safeLocalStorage() {
  try {
    return globalThis.localStorage;
  } catch {
    return null; // blocked by the browser
  }
}

/** context() returns { freqHz, mode, source, keep } of the current reception. */
export function createEventsPanel({ context, tuneTo }) {
  const panel = $("tab-log");
  const list = $("eventList");
  const summary = $("eventSummary");
  const query = $("eventSearch");
  const type = $("eventType");
  const period = $("eventPeriod");
  const btnMore = $("btnEventMore");
  let shown = PAGE;
  let timer = null;

  const log = new EventLog({ store: createEventStore(), rescue: safeLocalStorage(), onChange: renderSoon });
  const events = new DecodeEvents(log);

  for (const [value, label] of Object.entries(EVENT_TYPES)) type.append(new Option(label, value));

  function matches() {
    const hours = Number(period.value);
    return log.search({ query: query.value, type: type.value, sinceMs: hours ? Date.now() - hours * 3_600_000 : 0 });
  }

  function createRow(ev) {
    const row = document.createElement(ev.freqHz ? "button" : "div");
    row.className = "hit-item";
    if (ev.freqHz) {
      row.type = "button";
      row.title = `Sintonizar ${(ev.freqHz / 1e6).toFixed(3)} MHz`;
      row.addEventListener("click", () => tuneTo(ev.freqHz, ev.mode));
    }
    const top = document.createElement("div");
    top.className = "hit-top";
    const text = document.createElement("span");
    text.textContent = ev.text;
    const at = document.createElement("span");
    at.textContent = new Date(ev.at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "medium" });
    top.append(text, at);
    const sub = document.createElement("div");
    sub.className = "hit-sub";
    sub.textContent = [EVENT_TYPES[ev.type], ev.detail, ev.freqHz && `${(ev.freqHz / 1e6).toFixed(3)} MHz ${ev.mode || ""}`.trim(), ev.source]
      .filter(Boolean)
      .join(" · ");
    row.append(top, sub);
    return row;
  }

  function render() {
    timer = null;
    if (!panel.classList.contains("active")) return;
    const found = matches();
    const total = log.items.length;
    summary.textContent =
      (found.length === total ? `${count(total)} evento(s).` : `${count(found.length)} de ${count(total)} evento(s).`) +
      (log.saveFailed ? " Não foi possível guardar no disco: exporte antes de fechar a página." : "");
    btnMore.classList.toggle("hidden", found.length <= shown);
    $("btnEventExport").disabled = !found.length;
    $("btnEventClear").classList.toggle("hidden", !total);
    // Rebuilding would take the keyboard focus or the text selection away
    const focused = [...list.children].indexOf(document.activeElement);
    list.replaceChildren(...found.slice(0, shown).map(createRow));
    if (focused >= 0) list.children[Math.min(focused, list.children.length - 1)]?.focus();
    if (!found.length) {
      const empty = document.createElement("p");
      empty.className = "empty-msg";
      empty.textContent = total ? "Nada encontrado com esses filtros." : "Nada registrado ainda. O que o rádio decodificar aparece aqui.";
      list.append(empty);
    }
  }

  function renderSoon() {
    timer ??= setTimeout(render, RENDER_MS);
  }

  const restart = () => {
    shown = PAGE;
    render();
  };
  query.addEventListener("input", restart);
  type.addEventListener("change", restart);
  period.addEventListener("change", restart);
  btnMore.addEventListener("click", () => {
    shown += PAGE;
    render();
  });
  document.querySelector('.tab-btn[data-tab="log"]').addEventListener("click", renderSoon);
  $("btnEventExport").addEventListener("click", () => {
    // The byte order mark makes spreadsheets read the accents correctly
    triggerDownload("sdr-web-registro.csv", `\uFEFF${eventsToCsv(matches())}`, "text/csv;charset=utf-8");
  });
  $("btnEventClear").addEventListener("click", () => {
    if (window.confirm(`Apagar os ${count(log.items.length)} eventos do registro? Não dá para desfazer.`)) log.clear();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") log.flush();
  });
  window.addEventListener("pagehide", () => log.closing());
  log.load();

  return {
    log,
    decoded: (d) => events.decoded(d, context()),
    subtone: (sub) => events.subtone(sub, context()),
    /** event: { type, text, detail } plus anything that differs from the current reception. */
    add(event) {
      const { keep, ...ctx } = context();
      log.add({ ...ctx, ...event }, keep);
    },
  };
}
