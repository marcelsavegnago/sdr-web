// ADS-B list, ACARS feed and radar map
import { AdsbTracker } from "./adsb.js";
import { $, escapeHtml } from "./dom.js";
import { RadarMapView } from "./map.js";
import { loadRadarReference, parseRadarReference, saveRadarReference } from "./radar-ref.js";
import { state } from "./state.js";

export function createRadarPanel({
  spectrumView,
  updateDecoderBadgeCount,
}) {
  const stageContent = $("stageContent");
  const radarPanel = $("radarPanel");
  const viewModeBtns = Array.from(document.querySelectorAll("[data-view-mode]"));
  const adsbTopBadge = $("adsbTopBadge");
  const adsbTopCount = $("adsbTopCount");
  const adsbCountBadge = $("adsbCountBadge");
  const adsbSideList = $("adsbSideList");
  const btnOpenRadarFromDec = $("btnOpenRadarFromDec");
  const acarsCountBadge = $("acarsCountBadge");
  const acarsFeed = $("acarsFeed");
  const btnRadarEngine = $("btnRadarEngine");
  const btnRadarCenter = $("btnRadarCenter");
  const btnRadarClearTrails = $("btnRadarClearTrails");

  let reference = loadRadarReference(globalThis.localStorage);

  const adsbTracker = new AdsbTracker({ ttlMs: 90_000 });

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
    viewModeBtns.forEach((b) => b.classList.toggle("active", b.dataset.viewMode === mode));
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
    radarMap.clearTrails();
    refreshAdsbUi();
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
    radarMap.centerOn();
  }

  applyReference(reference);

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
      refMsg.textContent = "Este navegador não informa a localização.";
      return;
    }
    refMsg.textContent = "Obtendo localização...";
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        refLat.value = coords.latitude.toFixed(4);
        refLon.value = coords.longitude.toFixed(4);
        refLabel.value = "Minha posição";
        refMsg.textContent = "Localização preenchida. Clique em Salvar para usar.";
      },
      () => {
        refMsg.textContent = "Não foi possível obter a localização. Digite as coordenadas.";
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

  function refreshAdsbUi() {
    const list = adsbTracker.getAircraft();
    radarMap.setAircraft(list);
    adsbCountBadge.textContent = `${list.length} ${list.length === 1 ? "avião" : "aviões"}`;
    if (list.length > 0) {
      adsbTopCount.textContent = String(list.length);
      adsbTopBadge.classList.remove("hidden");
    } else {
      adsbTopBadge.classList.add("hidden");
    }

    if (list.length === 0) {
      adsbSideList.innerHTML =
        '<p class="empty-msg">Sintonize 1090.000 MHz (2 MSPS) para rastrear aeronaves.</p>';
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

  function renderAcarsFeed() {
    acarsCountBadge.textContent = `${state.acarsMessages.length} msg`;
    if (state.acarsMessages.length === 0) {
      acarsFeed.innerHTML =
        '<p class="empty-msg">Nenhuma mensagem ACARS válida (tente 131.550 MHz AM).</p>';
      return;
    }
    acarsFeed.innerHTML = "";
    for (const m of state.acarsMessages.slice(0, 40)) {
      const el = document.createElement("div");
      el.className = "acars-item";
      const t = new Date(m.timestamp).toLocaleTimeString("pt-BR");
      el.innerHTML = `
        <div class="acars-meta">
          <span>${escapeHtml(m.registration)}${m.flight ? " · " + escapeHtml(m.flight) : ""}</span>
          <span>${t}</span>
        </div>
        <div class="acars-sub">Label ${escapeHtml(m.label)} · Modo ${escapeHtml(m.mode)} · Blk ${escapeHtml(m.blockId)}${m.msgNo ? " · " + escapeHtml(m.msgNo) : ""}</div>
        <div class="acars-text">${escapeHtml(m.text || "(sem texto)")}</div>
      `;
      acarsFeed.appendChild(el);
    }
  }

  setInterval(() => {
    if (adsbTracker.size > 0) refreshAdsbUi();
  }, 2500);

  return { adsbTracker, radarMap, setViewMode, refreshAdsbUi, renderAcarsFeed };
}
