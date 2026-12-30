// CTCSS/DCS subtone and ISM 433 MHz weather sensor panels
import { formatTime, onLanguageChange, t } from "./i18n.js";
import { $, escapeHtml, triggerDownload } from "./dom.js";
import { state } from "./state.js";

export function createSignalsPanel({
  getTunedFreqHz,
  syncDspConfig,
  resetDecoders,
  updateDecoderBadgeCount,
}) {
  const DEMO_ISM_NAMES = { "Nexus:42:1": () => t("Varanda"), "Nexus:59:2": () => t("Sala"), "Prologue:76:3": () => t("Jardim") };

  function formatAge(ms) {
    if (!Number.isFinite(ms)) return "—";
    const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (sec < 60) return t("{n}s atrás", { n: sec });
    const min = Math.floor(sec / 60);
    return t("{n}min atrás", { n: min });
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
      badge.textContent = locked ? t("TRAVADO") : t("SEM SUBTOM");
      badge.dataset.sync = locked ? "true" : "false";
    }
    if (value) value.textContent = locked ? sub.label : "—";
    if (snr) snr.textContent = locked && sub.type === "CTCSS" ? `SNR ${Number(sub.snrDb || 0).toFixed(1)} dB` : locked ? "Golay OK" : "SNR —";
    if (top && topVal) {
      const show = locked && state.mode === "NFM";
      top.classList.toggle("hidden", !show);
      topVal.textContent = show ? sub.label.replace("CTCSS ", "").replace("DCS ", "") : "—";
    }
  }

  function renderSubtoneHistory() {
    const el = $("subtoneHistory");
    if (!el) return;
    if (state.subtoneHistory.length === 0) {
      el.innerHTML = `<p class="empty-msg">${t("Nenhum subtom detectado ainda.")}</p>`;
      return;
    }
    el.innerHTML = state.subtoneHistory
      .map(
        (h) =>
          `<div class="subtone-hist-item"><strong>${escapeHtml(h.label)}</strong><span>${(h.freqHz / 1e6).toFixed(4)} MHz · ${formatTime(h.at)}</span></div>`
      )
      .join("");
  }

  function renderIsmUi() {
    const list = $("ismSensorList");
    const badge = $("ismStateBadge");
    const toggle = $("btnIsmToggle");
    const other = $("ismOtherStats");
    const stats = state.ismStats || { active: false, otherBursts: 0 };
    const modeLabel = state.ism433Mode === "on" ? t("LIGADO") : state.ism433Mode === "off" ? t("DESLIGADO") : "AUTO";
    if (toggle) {
      toggle.textContent = state.ism433Mode === "on" ? t("Ligado") : state.ism433Mode === "off" ? t("Desligado") : "Auto";
      toggle.setAttribute("aria-pressed", stats.active ? "true" : "false");
    }
    if (badge) {
      badge.textContent = stats.active ? `${modeLabel} · ${t("ATIVO")}` : modeLabel;
      badge.dataset.sync = stats.active ? "true" : "false";
    }
    if (other) {
      const n = stats.otherBursts || 0;
      other.textContent =
        n > 0
          ? `${t("Outras rajadas OOK: {n} · pulso médio {us} µs", { n, us: stats.otherPulseWidthUs || 0 })} · SNR ${Number(stats.otherSnrDb || 0).toFixed(1)} dB`
          : t("Outras rajadas OOK: 0");
    }
    if (!list) return;
    const sensors = Array.from(state.ismSensors.values()).sort((a, b) => b.lastSeenMs - a.lastSeenMs);
    if (sensors.length === 0) {
      list.innerHTML = `<p class="empty-msg">${t("Sintonize 433.920 MHz (AM) para receber sensores meteorológicos.")}</p>`;
      return;
    }
    list.innerHTML = sensors
      .map((p) => {
        const name = DEMO_ISM_NAMES[p.key]?.();
        const hum = p.humidity == null ? "—" : `${p.humidity} %`;
        const batt = p.batteryOk ? "OK" : t("BAIXA");
        return `<div class="ism-sensor-item" data-sensor-key="${escapeHtml(p.key)}">
          <div class="ism-sensor-head"><span>${escapeHtml(p.protocol)} ID ${p.id}${name ? " · " + escapeHtml(name) : ""}</span><span>${t("Canal {n}", { n: p.channel })}</span></div>
          <div class="ism-sensor-grid">
            <div><span>${t("TEMPERATURA")}</span><strong>${Number(p.tempC).toFixed(1)} °C</strong></div>
            <div><span>${t("UMIDADE")}</span><strong>${hum}</strong></div>
            <div><span>${t("BATERIA")}</span><strong class="${p.batteryOk ? "" : "ism-batt-low"}">${batt}</strong></div>
            <div><span>${t("PACOTES")}</span><strong>${p.packets}</strong></div>
            <div><span>SNR</span><strong>${Number(p.snrDb || 0).toFixed(1)} dB</strong></div>
            <div><span>${t("ÚLTIMA LEITURA")}</span><strong>${formatAge(p.lastSeenMs)}</strong></div>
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

  onLanguageChange(() => {
    updateSubtoneUi(state.subtone, true);
    renderSubtoneHistory();
    renderIsmUi();
  });

  return { updateSubtoneUi, renderIsmUi };
}
