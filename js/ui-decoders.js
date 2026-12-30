// Decoders tab: CW, APRS, POCSAG and RDS panels, routing of decoded data and export
import { formatNumber, formatTime, onLanguageChange, t } from "./i18n.js";
import { AIS_CHANNELS } from "./ais.js";
import { FT8_DIALS_HZ } from "./ft8.js";
import { $, setActive, escapeHtml, triggerDownload } from "./dom.js";
import { state } from "./state.js";

export function createDecodersPanel({
  radar,
  signals,
  images,
  syncDspConfig,
  setMode,
  setBandwidth,
  tuneToFrequency,
  resetEngineDecoders,
}) {
  const { adsbTracker, vesselTracker, radarMap, refreshAdsbUi, refreshAisUi, handleAisMessages, sondeTracker, refreshSondeUi, handleSondeFrames, ft8Tracker, refreshFt8Ui, handleFt8Messages, updateFt8Status, renderAcarsFeed } = radar;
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
  const pocsagCountBadge = $("pocsagCountBadge");
  const pocsagFeed = $("pocsagFeed");
  const nmeaLines = []; // AIS messages as received, for the export

  function resetDecoders(which = "all") {
    if (which === "all" || which === "cw") {
      state.cwText = "";
      cwConsole.textContent = t("Aguardando sinal CW...");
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
    if (which === "all" || which === "ais") {
      vesselTracker.clear();
      nmeaLines.length = 0;
      refreshAisUi();
    }
    if (which === "all" || which === "pocsag") {
      state.pocsagMessages = [];
      renderPocsagFeed();
    }
    if (which === "all" || which === "rs41") {
      sondeTracker.clear();
      refreshSondeUi();
    }
    if (which === "all" || which === "ft8") {
      state.ft8Messages = [];
      ft8Tracker.clear();
      refreshFt8Ui();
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
      vesselTracker.size +
      sondeTracker.size +
      ft8Tracker.size +
      state.acarsMessages.length +
      state.pocsagMessages.length +
      state.aprsPackets.length +
      state.ismSensors.size +
      (state.rds && state.rds.synced ? 1 : 0);
    decCount.textContent = String(count);
  }

  function renderRdsUi() {
    const r = state.rds;
    if (!r || !r.synced) {
      rdsSyncBadge.dataset.sync = "false";
      rdsSyncBadge.textContent = t("SEM SYNC");
      rdsPiValue.textContent = "—";
      rdsPsValue.textContent = "—";
      rdsGroupsValue.textContent = "0";
      rdsRtValue.textContent = t("Sintonize uma emissora WFM (ex.: 99.500 MHz no Demo).");
      rdsTopBadge.classList.add("hidden");
      return;
    }
    rdsSyncBadge.dataset.sync = "true";
    rdsSyncBadge.textContent = "SYNC";
    rdsPiValue.textContent = r.pi || "—";
    rdsPsValue.textContent = (r.ps || "").trim() || "—";
    rdsGroupsValue.textContent = String(r.groupsDecoded || 0);
    rdsRtValue.textContent = r.rt || t("Aguardando RadioText...");
    if ((r.ps || "").trim()) {
      rdsTopPs.textContent = r.ps.trim();
      rdsTopBadge.classList.remove("hidden");
    }
  }

  function renderAprsFeed() {
    aprsCountBadge.textContent = t("{n} pct", { n: state.aprsPackets.length });
    if (state.aprsPackets.length === 0) {
      aprsFeed.innerHTML = `<p class="empty-msg">${t("Nenhum pacote AX.25 válido recebido (tente 145.570 MHz NFM no Brasil, ou 144.390 no Demo).")}</p>`;
      return;
    }
    aprsFeed.innerHTML = "";
    for (const p of state.aprsPackets.slice(0, 40)) {
      const el = document.createElement("div");
      el.className = "aprs-item";
      const time = formatTime(p.timestamp);
      const pathStr = p.path && p.path.length ? ` via ${p.path.join(",")}` : "";
      el.innerHTML = `
        <div class="aprs-top">
          <span>${escapeHtml(p.src)} → ${escapeHtml(p.dst)}</span>
          <span>${time}</span>
        </div>
        <div class="aprs-path">${escapeHtml(pathStr)}</div>
        <div class="aprs-info">${escapeHtml(p.info)}</div>
      `;
      aprsFeed.appendChild(el);
    }
  }

  function renderPocsagFeed() {
    pocsagCountBadge.textContent = `${state.pocsagMessages.length} msg`;
    if (state.pocsagMessages.length === 0) {
      pocsagFeed.innerHTML = `<p class="empty-msg">${t("Nenhuma mensagem de pager (no Demo, tente 439.9875 MHz NFM).")}</p>`;
      return;
    }
    pocsagFeed.innerHTML = "";
    for (const m of state.pocsagMessages.slice(0, 40)) {
      const el = document.createElement("div");
      el.className = "aprs-item";
      const lost = m.lost ? ` · ${m.lost} ${m.lost === 1 ? t("trecho perdido") : t("trechos perdidos")} (□)` : "";
      el.innerHTML = `
        <div class="aprs-top">
          <span>${t("Endereço {address}", { address: m.address })}</span>
          <span>${formatTime(m.timestamp)}</span>
        </div>
        <div class="aprs-path">${m.baud} baud · ${t("função {n}", { n: m.func })}${lost}</div>
        <div class="aprs-info">${escapeHtml(m.text || t("(aviso sem texto)"))}</div>
      `;
      pocsagFeed.appendChild(el);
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
    if (decoded.aisMessages && decoded.aisMessages.length > 0) {
      for (const m of decoded.aisMessages) nmeaLines.push(...m.nmea);
      if (nmeaLines.length > 5000) nmeaLines.splice(0, nmeaLines.length - 5000);
      handleAisMessages(decoded.aisMessages);
    }
    if (decoded.pocsagMessages && decoded.pocsagMessages.length > 0) {
      state.pocsagMessages.unshift(...decoded.pocsagMessages.slice().reverse());
      if (state.pocsagMessages.length > 100) state.pocsagMessages.length = 100;
      renderPocsagFeed();
      updateDecoderBadgeCount();
    }
    if (decoded.sondeFrames && decoded.sondeFrames.length > 0) handleSondeFrames(decoded.sondeFrames);
    if (decoded.ft8Messages && decoded.ft8Messages.length > 0) {
      state.ft8Messages.push(...decoded.ft8Messages);
      if (state.ft8Messages.length > 5000) state.ft8Messages.splice(0, state.ft8Messages.length - 5000);
      handleFt8Messages(decoded.ft8Messages);
    }
    if (decoded.ft8Status) updateFt8Status(decoded.ft8Status);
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

  $("btnQuickAis").addEventListener("click", async () => {
    setMode("NFM");
    setBandwidth(25_000);
    await tuneToFrequency(AIS_CHANNELS[0].freqHz);
  });

  $("btnQuickSonde").addEventListener("click", async () => {
    setMode("NFM");
    setBandwidth(12_500);
    await tuneToFrequency(403_000_000);
  });

  const ft8DialSelect = $("ft8DialSelect");
  for (const dial of FT8_DIALS_HZ) ft8DialSelect.append(new Option("", String(dial)));
  function nameFt8Dials() {
    for (const option of ft8DialSelect.options) option.textContent = `${formatNumber(Number(option.value) / 1e6, 3, 3)} MHz`;
  }
  nameFt8Dials();
  ft8DialSelect.value = "14074000";

  $("btnQuickFt8").addEventListener("click", async () => {
    setMode("USB");
    setBandwidth(3_000);
    await tuneToFrequency(Number(ft8DialSelect.value));
  });

  btnDecExportJson.addEventListener("click", () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      rds: state.rds,
      cw: { wpm: state.cwWpm, text: state.cwText },
      aprs: state.aprsPackets,
      adsb: adsbTracker.getAircraft(),
      acars: state.acarsMessages,
      ais: { vessels: vesselTracker.getVessels(), nmea: nmeaLines },
      pocsag: state.pocsagMessages,
      sondes: sondeTracker.getSondes(),
      ft8: { stations: ft8Tracker.getStations(), messages: state.ft8Messages },
    };
    triggerDownload("sdr-web-decoders.json", JSON.stringify(payload, null, 2), "application/json");
  });

  btnDecExportTxt.addEventListener("click", () => {
    const lines = [
      `=== SDR Web: ${t("Decodificadores")} (${new Date().toISOString()}) ===`,
      "",
      "--- FM RDS ---",
      state.rds && state.rds.synced
        ? `PI: ${state.rds.pi} | PS: ${state.rds.ps} | RT: ${state.rds.rt}`
        : t("(sem sync)"),
      "",
      `--- Morse CW (${state.cwWpm} WPM) ---`,
      state.cwText || t("(vazio)"),
      "",
      `--- APRS (${t("{n} pacotes", { n: state.aprsPackets.length })}) ---`,
      ...state.aprsPackets.map((p) => `[${new Date(p.timestamp).toISOString()}] ${p.raw}`),
      "",
      `--- ADS-B (${t("{n} aeronaves", { n: adsbTracker.size })}) ---`,
      ...adsbTracker.getAircraft().map((a) => `${a.icao} ${a.callsign || "-"} alt=${a.altitudeFt ?? "-"}ft spd=${a.speedKt ?? "-"}kt hdg=${a.headingDeg ?? "-"} pos=${a.lat?.toFixed(4) ?? "-"},${a.lon?.toFixed(4) ?? "-"}`),
      "",
      `--- ACARS (${t("{n} mensagens", { n: state.acarsMessages.length })}) ---`,
      ...state.acarsMessages.map((m) => `[${new Date(m.timestamp).toISOString()}] ${m.registration} ${m.flight} [${m.label}] ${m.text}`),
      "",
      `--- AIS (${t("{n} navios", { n: vesselTracker.size })}) ---`,
      ...vesselTracker.getVessels().map((v) => `${v.mmsi} ${v.name || "-"} spd=${v.speedKt ?? "-"}kt cog=${v.courseDeg ?? "-"} pos=${v.lat?.toFixed(4) ?? "-"},${v.lon?.toFixed(4) ?? "-"}`),
      "",
      "--- AIS (NMEA 0183) ---",
      ...nmeaLines,
      "",
      `--- POCSAG (${t("{n} mensagens", { n: state.pocsagMessages.length })}) ---`,
      ...state.pocsagMessages.map((m) => `[${new Date(m.timestamp).toISOString()}] ${m.address} F${m.func} ${m.baud} ${m.text}`),
      "",
      `--- RS41 (${t("{n} sondas", { n: sondeTracker.size })}) ---`,
      ...sondeTracker.getSondes().map((s) => `[${new Date(s.lastSeen).toISOString()}] ${s.serial} ${(s.freqHz / 1e6).toFixed(3)}MHz alt=${s.altitudeM?.toFixed(0) ?? "-"}m climb=${s.climbMs?.toFixed(1) ?? "-"}m/s spd=${s.speedMs?.toFixed(1) ?? "-"}m/s hdg=${s.courseDeg?.toFixed(0) ?? "-"} pos=${s.lat?.toFixed(5) ?? "-"},${s.lon?.toFixed(5) ?? "-"}`),
      "",
      `--- FT8 (${t("{n} mensagens", { n: state.ft8Messages.length })}) ---`,
      ...state.ft8Messages.map((m) => `[${new Date(m.timestamp).toISOString()}] ${(m.dialHz / 1e6).toFixed(3)}MHz ${m.snrDb}dB dt=${m.delaySec.toFixed(1)} ${m.audioHz}Hz ${m.text}`),
    ];
    triggerDownload("sdr-web-decoders.txt", lines.join("\n"), "text/plain;charset=utf-8");
  });

  onLanguageChange(() => {
    if (!state.cwText) cwConsole.textContent = t("Aguardando sinal CW...");
    renderRdsUi();
    renderAprsFeed();
    renderPocsagFeed();
    nameFt8Dials();
  });

  return { resetDecoders, updateDecoderBadgeCount, renderRdsUi, renderAprsFeed, handleDecodedOutput, setDecoderMode };
}
