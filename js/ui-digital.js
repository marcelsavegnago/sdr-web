// Panels of the P25 and NXDN identifiers, which only show technical data
import { SYSTEMS, activityText, callText, dataText } from "./digital-names.js";
import { $, escapeHtml } from "./dom.js";
import { formatNumber, formatTime, t } from "./i18n.js";
import { emptyDigital, state } from "./state.js";

const MAX_CALLS = 100;
const megahertz = (hz) => (hz / 1e6).toFixed(4);

export function voiceDuration(seconds) {
  const s = Math.round(seconds);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/** An item of the list of calls. details: what goes under the duration. */
export function callItem({ seconds, timestamp }, details) {
  const el = document.createElement("div");
  el.className = "aprs-item";
  el.innerHTML = `
    <div class="aprs-top"><span>${escapeHtml(t("fala de {s} s", { s: formatNumber(seconds, 1, 1) }))}</span><span>${formatTime(timestamp)}</span></div>
    <div class="aprs-path">${escapeHtml(details.filter(Boolean).join(" · "))}</div>
  `;
  return el;
}

export function createDigitalPanel(system, { demoText, notes, onChange }) {
  const { name, code, codeText, network, site } = SYSTEMS[system];
  const el = (part) => $(`${system}${part}`);
  let origin = "radio";

  function clear() {
    state.digital[system] = emptyDigital();
    render();
  }

  function render() {
    const { last: d, calls, totals, data } = state.digital[system];
    el("Badge").dataset.sync = String(Boolean(d?.receiving));
    el("Badge").textContent = d?.receiving ? t("RECEBENDO") : t("SEM SINAL");
    el("Code").textContent = d ? code(d) : "—";
    el("Network").textContent = d ? network(d) || t("não informada") : "—";
    el("Site").textContent = d ? site(d) || t("não informado") : "—";

    const lines = [];
    if (!d) lines.push(demoText());
    else if (!d.receiving) lines.push(t("Sem sinal agora. Os dados acima são da última vez, em {freq} MHz.", { freq: megahertz(d.freqHz) }));
    else lines.push(t("Agora: {state}", { state: activityText(d) }), ...notes(d));
    el("Now").replaceChildren(...lines.map((line) => Object.assign(document.createElement("div"), { textContent: line })));

    const total = d && totals.get(d.freqHz);
    el("Totals").classList.toggle("hidden", !total);
    el("Totals").textContent = total ? t("Falas em {freq} MHz: {list}", { freq: megahertz(d.freqHz), list: `${total.count} (${voiceDuration(total.seconds)})` }) : "";
    const packets = d ? dataText(data.get(d.freqHz)) : "";
    el("Data").classList.toggle("hidden", !packets);
    el("Data").textContent = packets ? t("Pacotes de dados em {freq} MHz: {list}", { freq: megahertz(d.freqHz), list: packets }) : "";
    el("Calls").classList.toggle("hidden", calls.length === 0);
    el("Calls").replaceChildren(...calls.slice(0, 20).map((c) => callItem(c, [`${megahertz(c.freqHz)} MHz`, callText(c)])));
  }

  /** result: { status, calls, packets }, or null while this system is not being looked for. */
  function handle(result) {
    // What the Demo or a capture showed must not be mixed with the real thing
    const now = state.deviceType === "demo" || state.deviceType === "replay" ? state.deviceType : "radio";
    if (now !== origin) {
      origin = now;
      clear();
    }
    const s = state.digital[system];
    const { status, calls = [], packets = [] } = result ?? {};
    let next = s.last;
    if (status && status.code !== null) next = status;
    else if (next?.receiving) next = { ...next, receiving: false };
    if (!calls.length && !packets.length && JSON.stringify(next) === JSON.stringify(s.last)) return;
    s.last = next;
    for (const c of calls) {
      const total = s.totals.get(c.freqHz) ?? { count: 0, seconds: 0 };
      s.totals.set(c.freqHz, { count: total.count + 1, seconds: total.seconds + c.seconds });
    }
    for (const { freqHz, kind } of packets) {
      const counts = s.data.get(freqHz) ?? {};
      s.data.set(freqHz, { ...counts, [kind]: (counts[kind] ?? 0) + 1 });
    }
    s.calls.unshift(...calls.slice().reverse());
    if (s.calls.length > MAX_CALLS) s.calls.length = MAX_CALLS;
    render();
    onChange();
  }

  /** Without a radio, nothing says that the signal ended. */
  function signalLost() {
    const s = state.digital[system];
    if (!s.last?.receiving) return;
    s.last = { ...s.last, receiving: false };
    render();
    onChange();
  }

  const toJson = () => {
    const { last, calls, data } = state.digital[system];
    return { channel: last, calls, packets: Object.fromEntries(data) };
  };

  function toLines() {
    const { last, calls, data } = state.digital[system];
    return [
      `--- ${name} ---`,
      last ? [`${megahertz(last.freqHz)}MHz`, codeText(last), network(last), site(last)].filter(Boolean).join(" ") : t("(vazio)"),
      ...calls.map((c) => `[${new Date(c.timestamp).toISOString()}] ${megahertz(c.freqHz)}MHz ${codeText(c)} ${c.call ?? "-"} ${c.seconds.toFixed(1)}s${c.encryption ? ` ENC=${c.encryption}` : ""}`),
      ...[...data].map(([hz, counts]) => `${megahertz(hz)}MHz ${dataText(counts)}`),
    ];
  }

  return { clear, render, handle, signalLost, toJson, toLines };
}
