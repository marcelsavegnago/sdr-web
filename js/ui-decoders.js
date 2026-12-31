// Decoders tab: CW, APRS, POCSAG, DMR and RDS panels, routing of decoded data and export
import { formatNumber, formatTime, onLanguageChange, t } from "./i18n.js";
import { AIS_CHANNELS } from "./ais.js";
import { dmrNetworkNames } from "./dmr-names.js";
import { FT8_DIALS_HZ } from "./ft8.js";
import { $, setActive, escapeHtml, triggerDownload } from "./dom.js";
import { state } from "./state.js";
import { VDL2_COMMON_HZ } from "./vdl2.js";

export function createDecodersPanel({
  radar,
  signals,
  images,
  lrpt,
  syncDspConfig,
  setMode,
  setBandwidth,
  tuneToFrequency,
  resetEngineDecoders,
}) {
  const { adsbTracker, vesselTracker, radarMap, handleAdsbFrames, refreshAdsbUi, refreshAisUi, handleAisMessages, sondeTracker, refreshSondeUi, handleSondeFrames, ft8Tracker, refreshFt8Ui, handleFt8Messages, updateFt8Status, renderAcarsFeed } = radar;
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
  const dmrBadge = $("dmrBadge");
  const dmrColor = $("dmrColor");
  const dmrNetwork = $("dmrNetwork");
  const dmrSource = $("dmrSource");
  const dmrSlots = $("dmrSlots");
  const dmrCalls = $("dmrCalls");
  const dmrTotals = $("dmrTotals");
  const dmrData = $("dmrData");
  let dmrOrigin = "radio";
  const vdl2CountBadge = $("vdl2CountBadge");
  const vdl2Channels = $("vdl2Channels");
  const vdl2Feed = $("vdl2Feed");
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
    if (which === "all" || which === "dmr") {
      state.dmr = null;
      state.dmrCalls = [];
      state.dmrTotals.clear();
      state.dmrData.clear();
      renderDmrUi();
    }
    if (which === "all" || which === "vdl2") {
      state.vdl2Messages = [];
      state.vdl2Channels.clear();
      state.vdl2Unread.clear();
      renderVdl2Feed();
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
    if (which === "all" || which === "lrpt") lrpt.clear();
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
      state.vdl2Messages.length +
      (state.dmr?.receiving ? 1 : 0) +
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

  const DMR_SOURCES = {
    repeater: () => t("Repetidora"),
    mobile: () => t("Rádio móvel ou portátil"),
    direct: () => t("Rádio, sem repetidora"),
  };

  const dmrNetworkText = (d) => dmrNetworkNames(d) || t("não informada");

  const DMR_CIPHERS = { arc4: "ARC4", des: "DES", aes128: "AES-128", aes256: "AES-256" };
  const DMR_DATA_KINDS = {
    text: () => t("mensagens de texto"),
    lrrp: () => t("pedidos e respostas de localização (LRRP)"),
    location: () => t("localização (GPS)"),
    registration: () => t("registro de rádios (ARS)"),
    status: () => t("avisos curtos"),
    other: () => t("outros ou não identificados"),
  };

  const dmrEncryptionText = (encryption) =>
    !encryption ? "" : DMR_CIPHERS[encryption] ? t("cifrada, {cipher}", { cipher: DMR_CIPHERS[encryption] }) : t("cifrada, tipo não informado");

  const dmrCallText = ({ call, emergency, encryption }) =>
    [call === "group" ? t("em grupo") : call === "individual" ? t("individual") : "", emergency ? t("emergência") : "", dmrEncryptionText(encryption)]
      .filter(Boolean)
      .join(", ");

  /** Where the radios of the network wait for a call. */
  function dmrRestText({ system, restChannel }) {
    if (!restChannel) return "";
    return system === "xpt" ? t("Repetidora livre da rede: {n}", { n: restChannel }) : t("Canal de repouso da rede: {n}", { n: restChannel });
  }

  const dmrDataList = (freqHz) =>
    Object.entries(state.dmrData.get(freqHz) ?? {}).map(([kind, count]) => `${DMR_DATA_KINDS[kind]()}: ${count}`).join(" · ");

  function dmrSlotText(slot) {
    if (slot.activity === "voice") {
      const kind = dmrCallText(slot);
      return kind ? t("alguém falando ({kind})", { kind }) : t("alguém falando");
    }
    return { idle: t("livre"), data: t("dados"), control: t("controle da rede") }[slot.activity];
  }

  const dmrTotalKey = (freqHz, slot) => `${freqHz}|${slot}`;
  const dmrDuration = (seconds) => {
    const s = Math.round(seconds);
    return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
  };

  function renderDmrUi() {
    const d = state.dmr;
    dmrBadge.dataset.sync = String(Boolean(d?.receiving));
    dmrBadge.textContent = d?.receiving ? t("RECEBENDO") : t("SEM SINAL");
    dmrColor.textContent = d ? String(d.colorCode) : "—";
    dmrNetwork.textContent = d ? dmrNetworkText(d) : "—";
    dmrSource.textContent = d ? DMR_SOURCES[d.source]() : "—";
    const lines = [];
    if (!d) lines.push(t("Sintonize em NFM um canal de rádio digital (438.500 MHz no Demo)."));
    else if (!d.receiving) lines.push(t("Sem sinal agora. Os dados acima são da última vez, em {freq} MHz.", { freq: (d.freqHz / 1e6).toFixed(4) }));
    else if (d.source === "mobile") lines.push(t("Agora: {state}", { state: dmrSlotText(d.slots[0]) }));
    else d.slots.forEach((slot, i) => lines.push(t("Canal {n}: {state}", { n: i + 1, state: dmrSlotText(slot) })));
    if (d?.receiving && dmrRestText(d)) lines.push(dmrRestText(d));
    dmrSlots.replaceChildren(...lines.map((line) => Object.assign(document.createElement("div"), { textContent: line })));

    const totals = d ? [1, 2, null].map((slot) => [slot, state.dmrTotals.get(dmrTotalKey(d.freqHz, slot))]).filter(([, total]) => total) : [];
    dmrTotals.classList.toggle("hidden", totals.length === 0);
    dmrTotals.textContent = t("Falas em {freq} MHz: {list}", {
      freq: d ? (d.freqHz / 1e6).toFixed(4) : "",
      list: totals.map(([slot, { count, seconds }]) => `${slot ? `${t("Canal {n}", { n: slot })}: ` : ""}${count} (${dmrDuration(seconds)})`).join(" · "),
    });

    const packets = d ? dmrDataList(d.freqHz) : "";
    dmrData.classList.toggle("hidden", !packets);
    dmrData.textContent = t("Pacotes de dados em {freq} MHz: {list}", { freq: d ? (d.freqHz / 1e6).toFixed(4) : "", list: packets });

    dmrCalls.classList.toggle("hidden", state.dmrCalls.length === 0);
    dmrCalls.replaceChildren(
      ...state.dmrCalls.slice(0, 20).map((c) => {
        const el = document.createElement("div");
        el.className = "aprs-item";
        const slot = c.slot ? t("Canal {n}", { n: c.slot }) : "";
        const duration = t("fala de {s} s", { s: formatNumber(c.seconds, 1, 1) });
        const details = [`${(c.freqHz / 1e6).toFixed(4)} MHz`, slot, dmrCallText(c)].filter(Boolean).join(" · ");
        el.innerHTML = `
          <div class="aprs-top"><span>${escapeHtml(duration)}</span><span>${formatTime(c.timestamp)}</span></div>
          <div class="aprs-path">${escapeHtml(details)}</div>
        `;
        return el;
      })
    );
  }

  /** status: null while DMR is not being looked for. */
  function handleDmr(status, calls = [], packets = []) {
    // What the Demo or a capture showed must not be mixed with the real thing
    const origin = state.deviceType === "demo" || state.deviceType === "replay" ? state.deviceType : "radio";
    if (origin !== dmrOrigin) {
      dmrOrigin = origin;
      state.dmr = null;
      state.dmrCalls = [];
      state.dmrTotals.clear();
      state.dmrData.clear();
      renderDmrUi();
    }
    let next = state.dmr;
    if (status && status.colorCode !== null) next = status;
    else if (next?.receiving) next = { ...next, receiving: false };
    if (!calls.length && !packets.length && JSON.stringify(next) === JSON.stringify(state.dmr)) return;
    state.dmr = next;
    for (const c of calls) {
      const key = dmrTotalKey(c.freqHz, c.slot);
      const total = state.dmrTotals.get(key) ?? { count: 0, seconds: 0 };
      state.dmrTotals.set(key, { count: total.count + 1, seconds: total.seconds + c.seconds });
    }
    for (const { freqHz, kind } of packets) {
      const counts = state.dmrData.get(freqHz) ?? {};
      state.dmrData.set(freqHz, { ...counts, [kind]: (counts[kind] ?? 0) + 1 });
    }
    state.dmrCalls.unshift(...calls.slice().reverse());
    if (state.dmrCalls.length > 100) state.dmrCalls.length = 100;
    renderDmrUi();
    updateDecoderBadgeCount();
  }

  /** Without a radio, nothing says that the signal ended. */
  function dmrSignalLost() {
    if (!state.dmr?.receiving) return;
    state.dmr = { ...state.dmr, receiving: false };
    renderDmrUi();
    updateDecoderBadgeCount();
  }

  const vdl2Station = (kind, address) =>
    kind === "all" ? t("todos") : kind === "ground" ? t("solo {address}", { address }) : `✈ ${address}`;

  /** What a frame without text is about. */
  function vdl2Summary(m) {
    const parts = [];
    if (m.airports) parts.push(t("Estação de solo que atende {airports}", { airports: m.airports.join(", ") }));
    if (m.destination) parts.push(t("Avião com destino a {airport}", { airport: m.destination }));
    if (m.location) parts.push(t("perto de {position}", { position: `${m.location.lat.toFixed(1)}, ${m.location.lon.toFixed(1)}` }));
    if (m.frequenciesHz) parts.push(t("outros canais: {list} MHz", { list: m.frequenciesHz.map((hz) => (hz / 1e6).toFixed(3)).join(", ") }));
    if (parts.length) return parts.join(" · ");
    if (m.type === "XID") return t("Apresentação entre avião e solo");
    return t("Dados sem texto ({n} bytes)", { n: m.size });
  }

  function renderVdl2Feed() {
    vdl2CountBadge.textContent = `${state.vdl2Messages.length} msg`;
    const perChannel = (counts) => [...counts].sort((a, b) => b[1] - a[1]).map(([hz, n]) => `${(hz / 1e6).toFixed(3)}: ${n}`).join(" · ");
    const lines = [];
    if (state.vdl2Channels.size) lines.push(t("Quadros por canal (MHz): {list}", { list: perChannel(state.vdl2Channels) }));
    if (state.vdl2Unread.size) lines.push(t("Percebidas, mas sem leitura (MHz): {list}. O sinal chega, mas fraco ou com interferência.", { list: perChannel(state.vdl2Unread) }));
    if (!lines.length && state.vdl2Listening) lines.push(t("Nenhuma transmissão VDL2 percebida até agora."));
    vdl2Channels.classList.toggle("hidden", lines.length === 0);
    vdl2Channels.replaceChildren(...lines.map((line) => Object.assign(document.createElement("div"), { textContent: line })));
    if (state.vdl2Messages.length === 0) {
      vdl2Feed.innerHTML = `<p class="empty-msg">${t("Nenhuma mensagem VDL2 (tente 136.975 MHz, perto de um aeroporto ou de uma rota).")}</p>`;
      return;
    }
    vdl2Feed.innerHTML = "";
    for (const m of state.vdl2Messages.slice(0, 40)) {
      const el = document.createElement("div");
      el.className = "acars-item";
      const { acars } = m;
      const title = acars ? [acars.registration, acars.flight].filter(Boolean).join(" · ") : vdl2Station(m.fromKind, m.from);
      const details = [
        `${vdl2Station(m.fromKind, m.from)} → ${vdl2Station(m.toKind, m.to)}`,
        `${(m.freqHz / 1e6).toFixed(3)} MHz`,
        m.onGround ? t("no solo") : "",
        acars ? `Label ${acars.label}` : m.type,
      ];
      el.innerHTML = `
        <div class="acars-meta">
          <span>${escapeHtml(title)}</span>
          <span>${formatTime(m.timestamp)}</span>
        </div>
        <div class="acars-sub">${escapeHtml(details.filter(Boolean).join(" · "))}</div>
        <div class="acars-text">${escapeHtml(acars ? acars.text || t("(sem texto)") : vdl2Summary(m))}</div>
      `;
      vdl2Feed.appendChild(el);
    }
  }

  function handleVdl2Frames(frames) {
    for (const m of frames) {
      state.vdl2Channels.set(m.freqHz, (state.vdl2Channels.get(m.freqHz) ?? 0) + 1);
      if (m.size > 0) state.vdl2Messages.unshift(m); // the others only confirm what was received
    }
    if (state.vdl2Messages.length > 100) state.vdl2Messages.length = 100;
    renderVdl2Feed();
    updateDecoderBadgeCount();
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
      handleAdsbFrames(decoded.adsbFrames);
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
    handleDmr(decoded.dmr, decoded.dmrCalls, decoded.dmrPackets);
    const vdl2Listening = Boolean(decoded.vdl2Unread);
    const vdl2Changed = vdl2Listening !== state.vdl2Listening || decoded.vdl2Unread?.length > 0;
    state.vdl2Listening = vdl2Listening;
    for (const hz of decoded.vdl2Unread ?? []) state.vdl2Unread.set(hz, (state.vdl2Unread.get(hz) ?? 0) + 1);
    if (decoded.vdl2Frames && decoded.vdl2Frames.length > 0) handleVdl2Frames(decoded.vdl2Frames);
    else if (vdl2Changed) renderVdl2Feed();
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
    if (decoded.lrptStrips?.length) lrpt.draw(decoded.lrptStrips);
    if (decoded.lrptStatus) lrpt.updateStatus(decoded.lrptStatus);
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

  $("btnQuickVdl2").addEventListener("click", async () => {
    setMode("AM");
    setBandwidth(20_000);
    await tuneToFrequency(VDL2_COMMON_HZ);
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
      vdl2: state.vdl2Messages,
      ais: { vessels: vesselTracker.getVessels(), nmea: nmeaLines },
      pocsag: state.pocsagMessages,
      dmr: { channel: state.dmr, calls: state.dmrCalls, packets: Object.fromEntries(state.dmrData) },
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
      `--- VDL2 (${t("{n} mensagens", { n: state.vdl2Messages.length })}) ---`,
      ...state.vdl2Messages.map((m) => `[${new Date(m.timestamp).toISOString()}] ${(m.freqHz / 1e6).toFixed(3)}MHz ${m.from} > ${m.to} ${m.type} ${m.acars ? `${m.acars.registration} ${m.acars.flight} [${m.acars.label}] ${m.acars.text}` : (m.airports ?? [m.destination ?? ""]).join(" ")}`.trimEnd()),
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
      "--- DMR ---",
      state.dmr ? `${(state.dmr.freqHz / 1e6).toFixed(4)}MHz CC${state.dmr.colorCode} ${state.dmr.source} ${dmrNetworkText(state.dmr)}` : t("(vazio)"),
      ...state.dmrCalls.map((c) => `[${new Date(c.timestamp).toISOString()}] ${(c.freqHz / 1e6).toFixed(4)}MHz CC${c.colorCode} TS${c.slot ?? "-"} ${c.call ?? "-"} ${c.seconds.toFixed(1)}s${c.encryption ? ` ENC=${c.encryption}` : ""}`),
      ...[...state.dmrData.keys()].map((hz) => `${(hz / 1e6).toFixed(4)}MHz ${dmrDataList(hz)}`),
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
    renderDmrUi();
    renderVdl2Feed();
    nameFt8Dials();
  });

  return { dmrSignalLost, resetDecoders, updateDecoderBadgeCount, renderRdsUi, renderAprsFeed, handleDecodedOutput, setDecoderMode };
}
