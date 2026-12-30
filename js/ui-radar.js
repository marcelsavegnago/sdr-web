// ADS-B, AIS, radiosonde and FT8 lists, ACARS feed and radar map
import { formatNumber, formatTime, onLanguageChange, t } from "./i18n.js";
import { AdsbTracker } from "./adsb.js";
import { NAV_STATUS, VesselTracker, shipTypeName } from "./ais.js";
import { $, escapeHtml, setActive } from "./dom.js";
import { RadarMapView, haversineKm } from "./map.js";
import { SondeTracker } from "./rs41.js";
import { FT8_DIALS_HZ, Ft8Tracker, PERIOD_SEC } from "./ft8.js";
import { loadRadarReference, parseRadarReference, saveRadarReference } from "./radar-ref.js";
import { state } from "./state.js";

export function createRadarPanel({
  spectrumView,
  updateDecoderBadgeCount,
  onAircraftFrame, // (aircraft, frame), for each ADS-B message
}) {
  const stageContent = $("stageContent");
  const radarPanel = $("radarPanel");
  const viewModeBtns = Array.from(document.querySelectorAll("[data-view-mode]"));
  const adsbTopBadge = $("adsbTopBadge");
  const adsbTopCount = $("adsbTopCount");
  const adsbCountBadge = $("adsbCountBadge");
  const adsbSideList = $("adsbSideList");
  const btnOpenRadarFromDec = $("btnOpenRadarFromDec");
  const aisCountBadge = $("aisCountBadge");
  const aisList = $("aisList");
  const sondeCountBadge = $("sondeCountBadge");
  const sondeList = $("sondeList");
  const ft8CountBadge = $("ft8CountBadge");
  const ft8Status = $("ft8Status");
  const ft8List = $("ft8List");
  const acarsCountBadge = $("acarsCountBadge");
  const acarsFeed = $("acarsFeed");
  const btnRadarEngine = $("btnRadarEngine");
  const btnRadarCenter = $("btnRadarCenter");
  const btnRadarClearTrails = $("btnRadarClearTrails");

  let reference = loadRadarReference(globalThis.localStorage);
  const referenceListeners = [];

  const adsbTracker = new AdsbTracker({ ttlMs: 90_000 });
  const vesselTracker = new VesselTracker();
  const sondeTracker = new SondeTracker();
  const ft8Tracker = new Ft8Tracker();

  const radarMap = new RadarMapView({
    canvasEl: $("radarCanvas"),
    leafletEl: $("leafletMap"),
    infoEl: $("radarInfo"),
    tableBodyEl: $("radarAcTableBody"),
    countBadgeEl: $("radarCountBadge"),
    modeBtnEl: btnRadarEngine,
    refLat: reference.lat,
    refLon: reference.lon,
    refLabel: reference.label,
  });

  function setViewMode(mode) {
    if (!["spectrum", "map", "split"].includes(mode)) return;
    state.viewMode = mode;
    stageContent.dataset.view = mode;
    radarPanel.classList.toggle("hidden", mode === "spectrum");
    viewModeBtns.forEach((b) => setActive(b, b.dataset.viewMode === mode));
    requestAnimationFrame(() => {
      spectrumView.resize();
      radarMap.resize();
    });
  }

  viewModeBtns.forEach((btn) => {
    btn.addEventListener("click", () => setViewMode(btn.dataset.viewMode));
  });

  btnOpenRadarFromDec.addEventListener("click", () => setViewMode("map"));

  btnRadarEngine.addEventListener("click", () => radarMap.toggleEngine());
  btnRadarCenter.addEventListener("click", () => radarMap.centerOn());
  btnRadarClearTrails.addEventListener("click", () => {
    adsbTracker.clearTrails();
    vesselTracker.clearTrails();
    sondeTracker.clearTrails();
    radarMap.clearTrails();
    refreshAdsbUi();
    refreshAisUi();
    refreshSondeUi();
  });

  // Reference position: receiver location typed by the user or read from the device
  const refForm = $("radarRefForm");
  const refLat = $("radarRefLat");
  const refLon = $("radarRefLon");
  const refLabel = $("radarRefLabel");
  const refMsg = $("radarRefMsg");

  function applyReference(ref) {
    reference = ref;
    radarMap.setReference(ref.lat, ref.lon, ref.label);
    if (ft8Tracker.size > 0) refreshFt8Ui(); // the distances change
    radarMap.centerOn();
    referenceListeners.forEach((fn) => fn(ref));
  }

  function openReference() {
    setViewMode("map");
    if (refForm.classList.contains("hidden")) $("btnRadarRef").click();
  }

  radarMap.setReference(reference.lat, reference.lon, reference.label);

  function fillReferenceForm() {
    refLat.value = String(reference.lat);
    refLon.value = String(reference.lon);
    refLabel.value = reference.label;
    refMsg.textContent = "";
  }

  $("btnRadarRef").addEventListener("click", () => {
    fillReferenceForm();
    refForm.classList.toggle("hidden");
    if (!refForm.classList.contains("hidden")) refLat.focus();
  });
  $("btnRadarRefCancel").addEventListener("click", () => refForm.classList.add("hidden"));
  $("btnRadarRefReset").addEventListener("click", () => {
    saveRadarReference(globalThis.localStorage, null);
    applyReference(loadRadarReference(globalThis.localStorage));
    fillReferenceForm();
  });
  $("btnRadarRefLocate").addEventListener("click", () => {
    if (!navigator.geolocation) {
      refMsg.textContent = t("Este navegador não informa a localização.");
      return;
    }
    refMsg.textContent = t("Obtendo localização...");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        refLat.value = coords.latitude.toFixed(4);
        refLon.value = coords.longitude.toFixed(4);
        refLabel.value = t("Minha posição");
        refMsg.textContent = t("Localização preenchida. Clique em Salvar para usar.");
      },
      () => {
        refMsg.textContent = t("Não foi possível obter a localização. Digite as coordenadas.");
      },
      { timeout: 15_000 }
    );
  });
  refForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const res = parseRadarReference(refLat.value, refLon.value, refLabel.value);
    if (!res.ok) {
      refMsg.textContent = res.error;
      return;
    }
    saveRadarReference(globalThis.localStorage, res.ref);
    applyReference(res.ref);
    refForm.classList.add("hidden");
  });

  // The table, the reference form and the toolbar change the space left for the map,
  // not only the window. While the panel is hidden the size is zero and resize() does nothing.
  new ResizeObserver(() => radarMap.resize()).observe($("radarCanvas").parentElement);

  function handleAdsbFrames(frames) {
    for (const frame of frames) {
      const ac = adsbTracker.update(frame);
      if (ac) onAircraftFrame(ac, frame);
    }
    refreshAdsbUi();
  }

  function refreshAdsbUi() {
    const list = adsbTracker.getAircraft();
    radarMap.setAircraft(list);
    adsbCountBadge.textContent = list.length === 1 ? t("1 avião") : t("{n} aviões", { n: list.length });
    if (list.length > 0) {
      adsbTopCount.textContent = String(list.length);
      adsbTopBadge.classList.remove("hidden");
    } else {
      adsbTopBadge.classList.add("hidden");
    }

    if (list.length === 0) {
      adsbSideList.innerHTML =
        `<p class="empty-msg">${t("Sintonize 1090.000 MHz (2 MSPS) para rastrear aeronaves.")}</p>`;
    } else {
      adsbSideList.innerHTML = "";
      for (const ac of list.slice(0, 15)) {
        const el = document.createElement("div");
        el.className = "adsb-mini-item";
        const alt =
          typeof ac.altitudeFt === "number"
            ? ac.altitudeFt >= 10_000
              ? `FL${Math.round(ac.altitudeFt / 100).toString().padStart(3, "0")}`
              : `${ac.altitudeFt} ft`
            : "—";
        el.innerHTML = `
          <div class="aprs-top">
            <span>✈ ${escapeHtml(ac.callsign || ac.icao)}</span>
            <span>${escapeHtml(alt)}</span>
          </div>
          <div class="aprs-path">ICAO ${escapeHtml(ac.icao)} · ${ac.speedKt ?? "—"} kt · ${ac.headingDeg ?? "—"}° · ${ac.frames} fr</div>
        `;
        el.addEventListener("click", () => {
          setViewMode("map");
          if (ac.lat !== null && ac.lon !== null) {
            radarMap.selected = { kind: "ac", id: ac.icao };
            radarMap.centerOn(ac.lat, ac.lon, 80);
            radarMap.setAircraft(adsbTracker.getAircraft());
          }
        });
        adsbSideList.appendChild(el);
      }
    }
    updateDecoderBadgeCount();
  }

  function showVessel(v) {
    setViewMode("map");
    if (v.lat === null) return;
    radarMap.selected = { kind: "ship", id: v.mmsi };
    radarMap.centerOn(v.lat, v.lon, 40);
    radarMap.setVessels(vesselTracker.getVessels());
  }

  $("btnOpenMapFromAis").addEventListener("click", () => {
    const located = vesselTracker.getVessels().find((v) => v.lat !== null);
    if (located) showVessel(located);
    else setViewMode("map");
  });

  function refreshAisUi() {
    const list = vesselTracker.getVessels();
    radarMap.setVessels(list);
    aisCountBadge.textContent = list.length === 1 ? t("1 navio") : t("{n} navios", { n: list.length });
    if (list.length === 0) {
      aisList.innerHTML = `<p class="empty-msg">${t("Nenhum navio (perto do mar ou de rios navegáveis, tente 161.975 MHz NFM).")}</p>`;
    } else {
      aisList.innerHTML = "";
      for (const v of list.slice(0, 200)) {
        const el = document.createElement("div");
        el.className = "adsb-mini-item";
        const what = v.kind === "base" ? t("Estação costeira") : v.kind === "aid" ? t("Boia ou farol") : v.kind === "aircraft" ? t("Aeronave de busca") : t(shipTypeName(v.shipType));
        const details = [`MMSI ${v.mmsi}`, what, t(NAV_STATUS[v.status] || ""), v.destination && t("para {place}", { place: v.destination }), v.lengthM && `${v.lengthM} m`];
        el.innerHTML = `
          <div class="aprs-top">
            <span>${escapeHtml(v.name || v.mmsi)}</span>
            <span>${v.speedKt === null ? "—" : `${v.speedKt} kt`}</span>
          </div>
          <div class="aprs-path">${escapeHtml(details.filter(Boolean).join(" · "))}</div>
        `;
        el.addEventListener("click", () => showVessel(v));
        aisList.appendChild(el);
      }
    }
    updateDecoderBadgeCount();
  }

  // A busy port sends dozens of messages per second
  let aisTimer = null;
  function handleAisMessages(messages) {
    for (const m of messages) if (m.kind) vesselTracker.update(m);
    aisTimer ??= setTimeout(() => {
      aisTimer = null;
      refreshAisUi();
    }, 500);
  }

  function showSonde(s) {
    setViewMode("map");
    if (s.lat === null) return;
    radarMap.selected = { kind: "sonde", id: s.serial };
    radarMap.centerOn(s.lat, s.lon, 80);
    radarMap.setSondes(sondeTracker.getSondes());
  }

  $("btnOpenMapFromSonde").addEventListener("click", () => {
    const located = sondeTracker.getSondes().find((s) => s.lat !== null);
    if (located) showSonde(located);
    else setViewMode("map");
  });

  function refreshSondeUi() {
    const list = sondeTracker.getSondes();
    radarMap.setSondes(list);
    sondeCountBadge.textContent = list.length === 1 ? t("1 sonda") : t("{n} sondas", { n: list.length });
    if (list.length === 0) {
      sondeList.innerHTML = `<p class="empty-msg">${t("Nenhuma radiossonda. Procure um sinal contínuo entre 400 e 406 MHz e sintonize em NFM (no Demo, 403.000 MHz).")}</p>`;
    } else {
      sondeList.innerHTML = "";
      for (const s of list) {
        const el = document.createElement("div");
        el.className = "adsb-mini-item";
        const located = s.lat !== null;
        const details = [
          `${(s.freqHz / 1e6).toFixed(3)} MHz`,
          located ? (s.descending ? t("descendo") : s.climbMs > 1 ? t("subindo") : "") : t("sem posição"),
          located && `${formatNumber(s.climbMs, 1, 1)} m/s`,
          located && t("máxima {m} m", { m: formatNumber(Math.round(s.maxAltitudeM)) }),
          t("bateria {v} V", { v: formatNumber(s.batteryV, 1, 1) }),
          t("ouvida às {time}", { time: formatTime(s.lastSeen) }),
        ];
        el.innerHTML = `
          <div class="aprs-top">
            <span>${escapeHtml(s.serial)}</span>
            <span>${located ? `${formatNumber(Math.round(s.altitudeM))} m` : "—"}</span>
          </div>
          <div class="aprs-path">${escapeHtml(details.filter(Boolean).join(" · "))}</div>
        `;
        el.addEventListener("click", () => showSonde(s));
        sondeList.appendChild(el);
      }
    }
    updateDecoderBadgeCount();
  }

  function handleSondeFrames(frames) {
    for (const f of frames) sondeTracker.update(f);
    refreshSondeUi();
  }

  $("btnOpenMapFromFt8").addEventListener("click", () => {
    setViewMode("map");
    radarMap.showFt8Stations();
  });

  function refreshFt8Ui() {
    const list = ft8Tracker.getStations();
    radarMap.setFt8Stations(list);
    ft8CountBadge.textContent = list.length === 1 ? t("1 estação") : t("{n} estações", { n: list.length });
    if (list.length === 0) {
      ft8List.innerHTML = `<p class="empty-msg">${t("Nenhuma estação ainda. É preciso uma antena para ondas curtas (no Demo, use 14,074 MHz).")}</p>`;
    } else {
      ft8List.innerHTML = "";
      for (const s of list.slice(0, 200)) {
        const el = document.createElement("div");
        el.className = "adsb-mini-item";
        const details = [
          s.grid && `${s.grid} · ${formatNumber(Math.round(haversineKm(reference.lat, reference.lon, s.lat, s.lon)))} km`,
          `${(s.dialHz / 1e6).toFixed(3)} MHz`,
          t("ouvida às {time}", { time: formatTime(s.lastSeen) }),
        ];
        el.innerHTML = `
          <div class="aprs-top">
            <span>${escapeHtml(s.call)}</span>
            <span>${s.snrDb} dB</span>
          </div>
          <div class="aprs-info">${escapeHtml(s.text)}</div>
          <div class="aprs-path">${escapeHtml(details.filter(Boolean).join(" · "))}</div>
        `;
        el.addEventListener("click", () => {
          setViewMode("map");
          radarMap.showFt8Stations(s.call);
        });
        ft8List.appendChild(el);
      }
    }
    showFt8Status();
    updateDecoderBadgeCount();
  }

  function handleFt8Messages(messages) {
    for (const m of messages) ft8Tracker.update(m);
    refreshFt8Ui();
  }

  function showFt8Status() {
    const s = state.ft8Status;
    let text = t("Sintonize em USB uma das frequências do FT8.");
    if (s?.active) {
      if (s.periods === 0) text = t("Ouvindo. As primeiras mensagens levam até {n} segundos.", { n: 2 * PERIOD_SEC });
      else text = s.lastCount === 1 ? t("Ouvindo: 1 mensagem nos últimos 15 segundos.") : t("Ouvindo: {n} mensagens nos últimos 15 segundos.", { n: s.lastCount });
      // Recordings and the Demo have no clock to compare
      const error = ["hackrf", "rtlsdr"].includes(state.deviceType) ? ft8Tracker.getClockError() : null;
      if (error !== null && Math.abs(error) >= 2) {
        const seconds = formatNumber(Math.abs(error), 0, 0);
        text += ` ${error > 0 ? t("O relógio deste computador parece {n} s adiantado.", { n: seconds }) : t("O relógio deste computador parece {n} s atrasado.", { n: seconds })}`;
      }
    }
    if (ft8Status.textContent !== text) ft8Status.textContent = text;
  }

  let shownFt8Dial;
  function updateFt8Status(status) {
    const last = state.ft8Status;
    state.ft8Status = status;
    // The selector follows the radio, until the user picks another frequency in it
    const tunedHz = state.centerFreqHz + state.offsetHz;
    const dial = status.active ? FT8_DIALS_HZ.find((hz) => Math.abs(hz - tunedHz) <= 100) : undefined;
    if (dial && dial !== shownFt8Dial) $("ft8DialSelect").value = String(dial);
    shownFt8Dial = dial;
    if (last?.active !== status.active || last.periods !== status.periods) showFt8Status();
  }

  function renderAcarsFeed() {
    acarsCountBadge.textContent = `${state.acarsMessages.length} msg`;
    if (state.acarsMessages.length === 0) {
      acarsFeed.innerHTML =
        `<p class="empty-msg">${t("Nenhuma mensagem ACARS válida (tente 131.550 MHz AM).")}</p>`;
      return;
    }
    acarsFeed.innerHTML = "";
    for (const m of state.acarsMessages.slice(0, 40)) {
      const el = document.createElement("div");
      el.className = "acars-item";
      const time = formatTime(m.timestamp);
      el.innerHTML = `
        <div class="acars-meta">
          <span>${escapeHtml(m.registration)}${m.flight ? " · " + escapeHtml(m.flight) : ""}</span>
          <span>${time}</span>
        </div>
        <div class="acars-sub">Label ${escapeHtml(m.label)} · ${t("Modo")} ${escapeHtml(m.mode)} · Blk ${escapeHtml(m.blockId)}${m.msgNo ? " · " + escapeHtml(m.msgNo) : ""}</div>
        <div class="acars-text">${escapeHtml(m.text || t("(sem texto)"))}</div>
      `;
      acarsFeed.appendChild(el);
    }
  }

  setInterval(() => {
    if (adsbTracker.size > 0) refreshAdsbUi();
  }, 2500);
  setInterval(() => {
    if (vesselTracker.size > 0) refreshAisUi(); // drops the ones not heard for long
    if (sondeTracker.size > 0) refreshSondeUi();
    if (ft8Tracker.size > 0) refreshFt8Ui();
  }, 30_000);

  onLanguageChange(() => {
    radarMap.updateLanguage();
    refreshAdsbUi();
    refreshAisUi();
    refreshSondeUi();
    refreshFt8Ui();
    renderAcarsFeed();
    refMsg.textContent = "";
  });

  return { adsbTracker, vesselTracker, radarMap, setViewMode, handleAdsbFrames, refreshAdsbUi, refreshAisUi, handleAisMessages, sondeTracker, refreshSondeUi, handleSondeFrames, ft8Tracker, refreshFt8Ui, handleFt8Messages, updateFt8Status, renderAcarsFeed, getReference: () => reference, onReferenceChange: (fn) => referenceListeners.push(fn), openReference };
}
