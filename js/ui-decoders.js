// Decoders tab: CW, APRS and RDS panels, routing of decoded data and export
import { $, setActive, escapeHtml, triggerDownload } from "./dom.js";
import { state } from "./state.js";

export function createDecodersPanel({
  radar,
  signals,
  images,
  syncDspConfig,
  resetEngineDecoders,
}) {
  const { adsbTracker, radarMap, refreshAdsbUi, renderAcarsFeed } = radar;
  const { renderIsmUi, updateSubtoneUi } = signals;
  const {
    clearSstvCanvas,
    drawSstvRows,
    updateSstvStatusUi,
    clearNoaaCanvas,
    drawNoaaLines,
    updateNoaaStatusUi,
  } = images;

  const decCount = $("decCount");
  const decoderModeBtns = Array.from(document.querySelectorAll("[data-decoder-mode]"));
  const btnDecClear = $("btnDecClear");
  const btnDecExportTxt = $("btnDecExportTxt");
  const btnDecExportJson = $("btnDecExportJson");
  const rdsTopBadge = $("rdsTopBadge");
  const rdsTopPs = $("rdsTopPs");
  const rdsSyncBadge = $("rdsSyncBadge");
  const rdsPiValue = $("rdsPiValue");
  const rdsPsValue = $("rdsPsValue");
  const rdsGroupsValue = $("rdsGroupsValue");
  const rdsRtValue = $("rdsRtValue");
  const cwWpmBadge = $("cwWpmBadge");
  const cwConsole = $("cwConsole");
  const aprsCountBadge = $("aprsCountBadge");
  const aprsFeed = $("aprsFeed");

  function resetDecoders(which = "all") {
    if (which === "all" || which === "cw") {
      state.cwText = "";
      cwConsole.textContent = "Aguardando sinal CW...";
    }
    if (which === "all" || which === "aprs") {
      state.aprsPackets = [];
      renderAprsFeed();
    }
    if (which === "all" || which === "rds") {
      state.rds = null;
      renderRdsUi();
    }
    if (which === "all" || which === "adsb") {
      adsbTracker.clear();
      refreshAdsbUi();
    }
    if (which === "all" || which === "acars") {
      state.acarsMessages = [];
      renderAcarsFeed();
    }
    if (which === "all" || which === "ism433") {
      state.ismSensors.clear();
      if (state.ismStats) state.ismStats = { ...state.ismStats, otherBursts: 0, sensors: 0 };
      renderIsmUi();
    }
    if (which === "all" || which === "subtone") {
      state.subtoneHistory = [];
      updateSubtoneUi(null, true);
    }
    if (which === "all" || which === "sstv") {
      clearSstvCanvas();
    }
    if (which === "all" || which === "noaa") {
      clearNoaaCanvas();
    }
    if (which === "all") {
      radarMap.clearAprsStations();
    }
    updateDecoderBadgeCount();
    resetEngineDecoders(which);
  }

  function updateDecoderBadgeCount() {
    const count =
      adsbTracker.size +
      state.acarsMessages.length +
      state.aprsPackets.length +
      state.ismSensors.size +
      (state.rds && state.rds.synced ? 1 : 0);
    decCount.textContent = String(count);
  }

  function renderRdsUi() {
    const r = state.rds;
    if (!r || !r.synced) {
      rdsSyncBadge.dataset.sync = "false";
      rdsSyncBadge.textContent = "SEM SYNC";
      rdsPiValue.textContent = "—";
      rdsPsValue.textContent = "—";
      rdsGroupsValue.textContent = "0";
      rdsRtValue.textContent = "Sintonize uma emissora WFM (ex.: 99.500 MHz no Demo).";
      rdsTopBadge.classList.add("hidden");
      return;
    }
    rdsSyncBadge.dataset.sync = "true";
    rdsSyncBadge.textContent = "SYNC";
    rdsPiValue.textContent = r.pi || "—";
    rdsPsValue.textContent = (r.ps || "").trim() || "—";
    rdsGroupsValue.textContent = String(r.groupsDecoded || 0);
    rdsRtValue.textContent = r.rt || "Aguardando RadioText...";
    if ((r.ps || "").trim()) {
      rdsTopPs.textContent = r.ps.trim();
      rdsTopBadge.classList.remove("hidden");
    }
  }

  function renderAprsFeed() {
    aprsCountBadge.textContent = `${state.aprsPackets.length} pct`;
    if (state.aprsPackets.length === 0) {
      aprsFeed.innerHTML = '<p class="empty-msg">Nenhum pacote AX.25 válido recebido (tente 145.570 MHz NFM no Brasil, ou 144.390 no Demo).</p>';
      return;
    }
    aprsFeed.innerHTML = "";
    for (const p of state.aprsPackets.slice(0, 40)) {
      const el = document.createElement("div");
      el.className = "aprs-item";
      const t = new Date(p.timestamp).toLocaleTimeString("pt-BR");
      const pathStr = p.path && p.path.length ? ` via ${p.path.join(",")}` : "";
      el.innerHTML = `
        <div class="aprs-top">
          <span>${escapeHtml(p.src)} → ${escapeHtml(p.dst)}</span>
          <span>${t}</span>
        </div>
        <div class="aprs-path">${escapeHtml(pathStr)}</div>
        <div class="aprs-info">${escapeHtml(p.info)}</div>
      `;
      aprsFeed.appendChild(el);
    }
  }

  function handleDecodedOutput(decoded) {
    if (decoded.cwWpm) {
      state.cwWpm = decoded.cwWpm;
      cwWpmBadge.textContent = `${decoded.cwWpm} WPM`;
    }
    if (decoded.cwAppended) {
      state.cwText += decoded.cwAppended;
      if (state.cwText.length > 4000) state.cwText = state.cwText.slice(-4000);
      cwConsole.textContent = state.cwText;
      cwConsole.scrollTop = cwConsole.scrollHeight;
    }
    if (decoded.aprsPackets && decoded.aprsPackets.length > 0) {
      for (const pkt of decoded.aprsPackets) {
        state.aprsPackets.unshift(pkt);
        if (pkt.position) radarMap.addAprsStation(pkt);
      }
      if (state.aprsPackets.length > 100) state.aprsPackets.length = 100;
      renderAprsFeed();
      updateDecoderBadgeCount();
    }
    if (decoded.adsbFrames && decoded.adsbFrames.length > 0) {
      for (const fr of decoded.adsbFrames) {
        adsbTracker.update(fr);
      }
      refreshAdsbUi();
    }
    if (decoded.acarsMessages && decoded.acarsMessages.length > 0) {
      for (const msg of decoded.acarsMessages) {
        state.acarsMessages.unshift(msg);
      }
      if (state.acarsMessages.length > 100) state.acarsMessages.length = 100;
      renderAcarsFeed();
      updateDecoderBadgeCount();
    }
    if (decoded.ismPackets && decoded.ismPackets.length > 0) {
      for (const p of decoded.ismPackets) {
        state.ismSensors.set(p.key, p);
      }
      renderIsmUi();
    }
    if (decoded.ismStats) {
      const prev = state.ismStats;
      state.ismStats = decoded.ismStats;
      if (!prev || prev.active !== decoded.ismStats.active || prev.otherBursts !== decoded.ismStats.otherBursts || prev.mode !== decoded.ismStats.mode) {
        renderIsmUi();
      }
    }
    if (decoded.rds) {
      state.rds = decoded.rds;
      renderRdsUi();
      updateDecoderBadgeCount();
    }
    if (decoded.sstvRows && decoded.sstvRows.length > 0) {
      drawSstvRows(decoded.sstvRows);
    }
    if (decoded.sstvStatus) {
      updateSstvStatusUi(decoded.sstvStatus);
    }
    if (decoded.noaaLines && decoded.noaaLines.length > 0) {
      drawNoaaLines(decoded.noaaLines);
    }
    if (decoded.noaaStatus) {
      updateNoaaStatusUi(decoded.noaaStatus);
    }
  }

  function setDecoderMode(mode) {
    state.decoderMode = mode;
    decoderModeBtns.forEach((b) => setActive(b, b.dataset.decoderMode === mode));
  }

  decoderModeBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      setDecoderMode(btn.dataset.decoderMode);
      syncDspConfig();
    });
  });

  btnDecClear.addEventListener("click", () => resetDecoders("all"));

  btnDecExportJson.addEventListener("click", () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      rds: state.rds,
      cw: { wpm: state.cwWpm, text: state.cwText },
      aprs: state.aprsPackets,
      adsb: adsbTracker.getAircraft(),
      acars: state.acarsMessages,
    };
    triggerDownload("sdr-web-decoders.json", JSON.stringify(payload, null, 2), "application/json");
  });

  btnDecExportTxt.addEventListener("click", () => {
    const lines = [
      `=== SDR Web Decodificadores (${new Date().toISOString()}) ===`,
      "",
      "--- FM RDS ---",
      state.rds && state.rds.synced
        ? `PI: ${state.rds.pi} | PS: ${state.rds.ps} | RT: ${state.rds.rt}`
        : "(sem sync)",
      "",
      `--- Morse CW (${state.cwWpm} WPM) ---`,
      state.cwText || "(vazio)",
      "",
      `--- APRS (${state.aprsPackets.length} pacotes) ---`,
      ...state.aprsPackets.map((p) => `[${new Date(p.timestamp).toISOString()}] ${p.raw}`),
      "",
      `--- ADS-B (${adsbTracker.size} aeronaves) ---`,
      ...adsbTracker.getAircraft().map((a) => `${a.icao} ${a.callsign || "-"} alt=${a.altitudeFt ?? "-"}ft spd=${a.speedKt ?? "-"}kt hdg=${a.headingDeg ?? "-"} pos=${a.lat?.toFixed(4) ?? "-"},${a.lon?.toFixed(4) ?? "-"}`),
      "",
      `--- ACARS (${state.acarsMessages.length} mensagens) ---`,
      ...state.acarsMessages.map((m) => `[${new Date(m.timestamp).toISOString()}] ${m.registration} ${m.flight} [${m.label}] ${m.text}`),
    ];
    triggerDownload("sdr-web-decoders.txt", lines.join("\n"), "text/plain;charset=utf-8");
  });

  return { resetDecoders, updateDecoderBadgeCount, renderRdsUi, renderAprsFeed, handleDecodedOutput, setDecoderMode };
}
