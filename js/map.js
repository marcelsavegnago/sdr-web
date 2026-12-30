// Interactive Radar & Map View (ADS-B Aircraft + AIS Ships + Radiosondes + FT8 and APRS Stations)
// Dual Engine:
//   1) Built-in HiDPI Vector Radar Canvas (works 100% offline / PWA, zero CDN dependency)
//   2) Leaflet + OpenStreetMap tiles, darkened in styles.css (when online & window.L loaded gracefully)

import { formatNumber, t } from "./i18n.js";
import { DEFAULT_RADAR_REF } from "./adsb.js";

const DEG_TO_RAD = Math.PI / 180;
const KM_PER_DEG_LAT = 111.32;

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatAlt(altFt) {
  if (typeof altFt !== "number" || !Number.isFinite(altFt)) return "—";
  if (altFt >= 10_000) {
    return `FL${Math.round(altFt / 100).toString().padStart(3, "0")}`;
  }
  return `${formatNumber(Math.round(altFt))} ft`;
}

export function haversineKm(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLon = (lon2 - lon1) * DEG_TO_RAD;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * DEG_TO_RAD) * Math.cos(lat2 * DEG_TO_RAD) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Radiosondes: meters, and km/h across the ground. */
const sondeText = (s) => ({
  altitude: s.altitudeM === null ? "—" : `${formatNumber(Math.round(s.altitudeM))} m`,
  speed: s.speedMs === null ? "—" : `${Math.round(s.speedMs * 3.6)} km/h`,
  climb: s.climbMs === null ? "—" : `${s.climbMs >= 0 ? "+" : ""}${formatNumber(s.climbMs, 1, 1)} m/s`,
});

/** Direction to turn an antenna to, along the shortest way. */
function bearingDeg(lat1, lon1, lat2, lon2) {
  const [a, b, d] = [lat1 * DEG_TO_RAD, lat2 * DEG_TO_RAD, (lon2 - lon1) * DEG_TO_RAD];
  const angle = Math.atan2(Math.sin(d) * Math.cos(b), Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(d));
  return (angle / DEG_TO_RAD + 360) % 360;
}

const FLAT_RANGE_KM = 500; // up to here the surface is drawn as if it were flat
const MAX_RANGE_KM = 20_000; // the other side of the world

const vesselHeading = (v) => v.headingDeg ?? v.courseDeg ?? 0;

export class RadarMapView {
  constructor({
    canvasEl,
    leafletEl,
    infoEl,
    tableBodyEl,
    countBadgeEl,
    modeBtnEl,
    refLat = DEFAULT_RADAR_REF.lat,
    refLon = DEFAULT_RADAR_REF.lon,
    refLabel = DEFAULT_RADAR_REF.label,
    onSelectAircraft = null,
  }) {
    this.canvas = canvasEl;
    this.ctx = canvasEl ? canvasEl.getContext("2d") : null;
    this.leafletEl = leafletEl;
    this.infoEl = infoEl;
    this.tableBodyEl = tableBodyEl;
    this.countBadgeEl = countBadgeEl;
    this.modeBtnEl = modeBtnEl;
    this.onSelectAircraft = onSelectAircraft;

    this.refLat = refLat;
    this.refLon = refLon;
    this.refLabel = refLabel;

    // Camera state for vector radar
    this.centerLat = refLat;
    this.centerLon = refLon;
    this.rangeKm = 120; // visible radius in km (25..400)

    this.engine = "radar"; // "radar" | "leaflet"
    this._leafletMap = null;
    this._leafletAcMarkers = new Map();
    this._leafletAcTrails = new Map();
    this._leafletAprsMarkers = new Map();
    this._leafletShips = new Map(); // mmsi -> { marker, trail }
    this._leafletSondes = new Map(); // serial -> { marker, trail }
    this._leafletFt8 = new Map(); // call -> marker
    this._leafletRefMarker = null;

    this.aircraft = [];
    this.vessels = []; // from VesselTracker
    this.sondes = []; // from SondeTracker
    this.coverage = []; // outline of the range by direction
    this._leafletCoverage = null;
    this.ft8Stations = []; // from Ft8Tracker, only those with a position
    this.aprsStations = new Map(); // src -> { src, lat, lon, info, path, symbol, timestamp }
    this.selected = null; // { kind: "ac"|"ship"|"sonde"|"ft8"|"aprs", id }

    this._dragging = false;
    this._dragMoved = false;
    this._lastX = 0;
    this._lastY = 0;
    this._hitTargets = [];

    this._bindCanvasEvents();
    this._updateModeBtn();
  }

  _bindCanvasEvents() {
    if (!this.canvas) return;

    this.canvas.addEventListener("pointerdown", (e) => {
      this._dragging = true;
      this._dragMoved = false;
      this._lastX = e.clientX;
      this._lastY = e.clientY;
      this.canvas.setPointerCapture(e.pointerId);
    });

    this.canvas.addEventListener("pointermove", (e) => {
      if (!this._dragging) return;
      const dx = e.clientX - this._lastX;
      const dy = e.clientY - this._lastY;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) this._dragMoved = true;
      this._lastX = e.clientX;
      this._lastY = e.clientY;

      const rect = this.canvas.getBoundingClientRect();
      const radiusPx = Math.max(40, Math.min(rect.width, rect.height) * 0.45);
      const kmPerPx = this.rangeKm / radiusPx;
      const dLat = (dy * kmPerPx) / KM_PER_DEG_LAT;
      const cosLat = Math.max(0.2, Math.cos(this.centerLat * DEG_TO_RAD));
      const dLon = (-dx * kmPerPx) / (KM_PER_DEG_LAT * cosLat);
      this.centerLat = Math.max(-85, Math.min(85, this.centerLat + dLat));
      this.centerLon = ((this.centerLon + dLon + 540) % 360) - 180;
      this.render();
    });

    const endDrag = (e) => {
      if (!this._dragging) return;
      this._dragging = false;
      try {
        this.canvas.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      if (!this._dragMoved) {
        const rect = this.canvas.getBoundingClientRect();
        this._handleClick(e.clientX - rect.left, e.clientY - rect.top);
      }
    };

    this.canvas.addEventListener("pointerup", endDrag);
    this.canvas.addEventListener("pointercancel", endDrag);

    this.canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const factor = e.deltaY > 0 ? 1.18 : 0.85;
        this.rangeKm = Math.max(15, Math.min(MAX_RANGE_KM, this.rangeKm * factor));
        this.render();
      },
      { passive: false }
    );
  }

  _handleClick(x, y) {
    let best = null;
    let bestDist = 20;
    for (const t of this._hitTargets) {
      const d = Math.hypot(t.x - x, t.y - y);
      if (d < bestDist) {
        bestDist = d;
        best = t;
      }
    }
    if (best) {
      this.selected = { kind: best.kind, id: best.id };
      this._renderInfoPanel();
      this.render();
      if (best.kind === "ac" && this.onSelectAircraft) {
        this.onSelectAircraft(best.data);
      }
    } else {
      this.selected = null;
      this._renderInfoPanel();
      this.render();
    }
  }

  setEngine(engine) {
    if (engine === "leaflet" && typeof window !== "undefined" && window.L && this.leafletEl) {
      this.engine = "leaflet";
      if (this.canvas) this.canvas.classList.add("hidden");
      this.leafletEl.classList.remove("hidden");
      this._initLeaflet();
      this._syncLeaflet();
      setTimeout(() => {
        if (this._leafletMap) this._leafletMap.invalidateSize();
      }, 60);
    } else {
      this.engine = "radar";
      if (this.leafletEl) this.leafletEl.classList.add("hidden");
      if (this.canvas) this.canvas.classList.remove("hidden");
      this.resize();
      this.render();
    }
    this._updateModeBtn();
  }

  toggleEngine() {
    if (this.engine === "radar") {
      if (typeof window !== "undefined" && window.L) {
        this.setEngine("leaflet");
      } else {
        // Offline / Leaflet not loaded — stay on vector radar gracefully
        this.setEngine("radar");
        if (this.infoEl) {
          this.infoEl.innerHTML =
            `<span class="map-info-note">${t("Modo Radar Vetorial ativo (mapa online indisponível/offline).")}</span>`;
        }
      }
    } else {
      this.setEngine("radar");
    }
  }

  _updateModeBtn() {
    if (!this.modeBtnEl) return;
    const hasLeaflet = typeof window !== "undefined" && Boolean(window.L);
    if (this.engine === "leaflet") {
      this.modeBtnEl.textContent = t("Radar Vetorial");
    } else {
      this.modeBtnEl.textContent = hasLeaflet ? t("Mapa Dark") : t("Radar (Offline)");
    }
  }

  _initLeaflet() {
    if (this._leafletMap || !window.L || !this.leafletEl) return;
    const L = window.L;
    this._leafletMap = L.map(this.leafletEl, {
      center: [this.centerLat, this.centerLon],
      zoom: 9,
      zoomControl: true,
      attributionControl: true,
    });
    // No key needed. The rules ask for this exact URL, the visible credit and normal browser
    // caching, with no download for offline use: https://operations.osmfoundation.org/policies/tiles/
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
    }).addTo(this._leafletMap);

    // Reference position marker
    this._leafletRefMarker = L.circleMarker([this.refLat, this.refLon], {
      radius: 5,
      color: "#38bdf8",
      fillColor: "#38bdf8",
      fillOpacity: 0.4,
      weight: 1.5,
    })
      .bindTooltip(`${escapeHtml(this.refLabel)} (Ref)`, { direction: "top" })
      .addTo(this._leafletMap);
  }

  _syncLeaflet() {
    if (!this._leafletMap || !window.L) return;
    const L = window.L;
    this._syncLeafletCoverage();
    const activeIcaos = new Set();

    for (const ac of this.aircraft) {
      if (ac.lat === null || ac.lon === null) continue;
      activeIcaos.add(ac.icao);
      const hdg = typeof ac.headingDeg === "number" ? ac.headingDeg : 0;
      const label = ac.callsign || ac.icao;
      const iconHtml = `<div class="leaflet-plane-wrap"><span class="leaflet-plane-icon" style="transform:rotate(${hdg}deg)">✈</span><span class="leaflet-plane-lbl">${escapeHtml(label)}</span></div>`;
      const icon = L.divIcon({
        className: "leaflet-plane-div",
        html: iconHtml,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      });

      const popup = `<strong>${escapeHtml(label)}</strong> (${escapeHtml(ac.icao)})<br/>Alt: ${escapeHtml(formatAlt(ac.altitudeFt))}<br/>${t("Vel")}: ${ac.speedKt ?? "—"} kt · ${t("Proa")}: ${ac.headingDeg ?? "—"}°<br/>Pos: ${ac.lat.toFixed(4)}, ${ac.lon.toFixed(4)}`;

      let m = this._leafletAcMarkers.get(ac.icao);
      if (!m) {
        m = L.marker([ac.lat, ac.lon], { icon }).bindPopup(popup).addTo(this._leafletMap);
        this._leafletAcMarkers.set(ac.icao, m);
      } else {
        m.setLatLng([ac.lat, ac.lon]);
        m.setIcon(icon);
        m.setPopupContent(popup);
      }

      if (ac.trail && ac.trail.length >= 2) {
        const pts = ac.trail.map((p) => [p.lat, p.lon]);
        let poly = this._leafletAcTrails.get(ac.icao);
        if (!poly) {
          poly = L.polyline(pts, {
            color: "#38bdf8",
            weight: 2,
            opacity: 0.7,
            dashArray: "4 4",
          }).addTo(this._leafletMap);
          this._leafletAcTrails.set(ac.icao, poly);
        } else {
          poly.setLatLngs(pts);
        }
      }
    }

    for (const [icao, m] of this._leafletAcMarkers.entries()) {
      if (!activeIcaos.has(icao)) {
        m.remove();
        this._leafletAcMarkers.delete(icao);
        const poly = this._leafletAcTrails.get(icao);
        if (poly) {
          poly.remove();
          this._leafletAcTrails.delete(icao);
        }
      }
    }

    const shown = new Set();
    for (const v of this.vessels) {
      if (v.lat === null) continue;
      shown.add(v.mmsi);
      const icon = L.divIcon({
        className: "leaflet-plane-div",
        html: `<div class="leaflet-plane-wrap"><span class="leaflet-ship-icon" style="transform:rotate(${vesselHeading(v)}deg)">▲</span><span class="leaflet-plane-lbl">${escapeHtml(v.name || v.mmsi)}</span></div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      });
      const popup = `<strong>${escapeHtml(v.name || v.mmsi)}</strong> (MMSI ${escapeHtml(v.mmsi)})<br/>${t("Vel")}: ${v.speedKt ?? "—"} kt · ${t("Rumo")}: ${v.courseDeg ?? "—"}°<br/>Pos: ${v.lat.toFixed(4)}, ${v.lon.toFixed(4)}`;
      const points = v.trail.map((p) => [p.lat, p.lon]);
      let ship = this._leafletShips.get(v.mmsi);
      if (!ship) {
        ship = {
          marker: L.marker([v.lat, v.lon], { icon }).bindPopup(popup).addTo(this._leafletMap),
          trail: L.polyline(points, { color: "#fb923c", weight: 2, opacity: 0.7 }).addTo(this._leafletMap),
        };
        this._leafletShips.set(v.mmsi, ship);
      } else {
        ship.marker.setLatLng([v.lat, v.lon]);
        ship.marker.setIcon(icon);
        ship.marker.setPopupContent(popup);
        ship.trail.setLatLngs(points);
      }
    }
    for (const [mmsi, { marker, trail }] of this._leafletShips) {
      if (shown.has(mmsi)) continue;
      marker.remove();
      trail.remove();
      this._leafletShips.delete(mmsi);
    }

    const flying = new Set();
    for (const s of this.sondes) {
      if (s.lat === null) continue;
      flying.add(s.serial);
      const text = sondeText(s);
      const icon = L.divIcon({
        className: "leaflet-plane-div",
        html: `<div class="leaflet-plane-wrap"><span class="leaflet-sonde-icon">●</span><span class="leaflet-plane-lbl">${escapeHtml(s.serial)}</span></div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      });
      const popup = `<strong>${escapeHtml(s.serial)}</strong> (RS41)<br/>Alt: ${text.altitude} · ${text.climb}<br/>${t("Vel")}: ${text.speed}<br/>Pos: ${s.lat.toFixed(4)}, ${s.lon.toFixed(4)}`;
      const points = s.trail.map((p) => [p.lat, p.lon]);
      const shownSonde = this._leafletSondes.get(s.serial);
      if (!shownSonde) {
        this._leafletSondes.set(s.serial, {
          marker: L.marker([s.lat, s.lon], { icon }).bindPopup(popup).addTo(this._leafletMap),
          trail: L.polyline(points, { color: "#f472b6", weight: 2, opacity: 0.7 }).addTo(this._leafletMap),
        });
      } else {
        shownSonde.marker.setLatLng([s.lat, s.lon]);
        shownSonde.marker.setIcon(icon);
        shownSonde.marker.setPopupContent(popup);
        shownSonde.trail.setLatLngs(points);
      }
    }
    for (const [serial, { marker, trail }] of this._leafletSondes) {
      if (flying.has(serial)) continue;
      marker.remove();
      trail.remove();
      this._leafletSondes.delete(serial);
    }

    const heard = new Set();
    for (const s of this.ft8Stations) {
      heard.add(s.call);
      const popup = `<strong>${escapeHtml(s.call)}</strong> (FT8)<br/>${escapeHtml(s.text)}<br/>${s.snrDb} dB · ${escapeHtml(s.grid)} · ${this._ft8Place(s).distance}`;
      const marker = this._leafletFt8.get(s.call);
      if (marker) marker.setLatLng([s.lat, s.lon]).setPopupContent(popup);
      else {
        const style = { radius: 5, color: "#a78bfa", fillColor: "#8b5cf6", fillOpacity: 0.85, weight: 1.5 };
        const added = L.circleMarker([s.lat, s.lon], style).bindPopup(popup).bindTooltip(escapeHtml(s.call), { direction: "right" });
        this._leafletFt8.set(s.call, added.addTo(this._leafletMap));
      }
    }
    for (const [call, marker] of this._leafletFt8) {
      if (heard.has(call)) continue;
      marker.remove();
      this._leafletFt8.delete(call);
    }

    // APRS markers
    for (const st of this.aprsStations.values()) {
      const popup = `<strong>APRS: ${escapeHtml(st.src)}</strong><br/>${escapeHtml(st.comment || st.info)}<br/>${st.lat.toFixed(4)}, ${st.lon.toFixed(4)}`;
      let m = this._leafletAprsMarkers.get(st.src);
      if (!m) {
        m = L.circleMarker([st.lat, st.lon], {
          radius: 6,
          color: "#34d399",
          fillColor: "#10b981",
          fillOpacity: 0.85,
          weight: 2,
        })
          .bindPopup(popup)
          .bindTooltip(st.src, { direction: "right" })
          .addTo(this._leafletMap);
        this._leafletAprsMarkers.set(st.src, m);
      } else {
        m.setLatLng([st.lat, st.lon]);
        m.setPopupContent(popup);
      }
    }
  }

  setReference(lat, lon, label) {
    this.refLat = lat;
    this.refLon = lon;
    this.refLabel = label;
    if (this._leafletRefMarker) {
      this._leafletRefMarker.setLatLng([lat, lon]);
      this._leafletRefMarker.setTooltipContent(`${escapeHtml(label)} (Ref)`);
    }
    this._renderTable();
    this._renderInfoPanel();
  }

  centerOn(lat = this.refLat, lon = this.refLon, rangeKm = 120) {
    this.centerLat = lat;
    this.centerLon = lon;
    if (rangeKm) this.rangeKm = rangeKm;
    if (this._leafletMap) {
      this._leafletMap.setView([lat, lon], rangeKm <= 60 ? 10 : 9);
    }
    this.render();
  }

  setAircraft(list) {
    this.aircraft = Array.isArray(list) ? list : [];
    this._renderTable();
    this._renderInfoPanel();
    if (this.engine === "leaflet") this._syncLeaflet();
    else this.render();
  }

  setVessels(list) {
    this.vessels = list;
    this._renderTable();
    this._renderInfoPanel();
    if (this.engine === "leaflet") this._syncLeaflet();
    else this.render();
  }

  setSondes(list) {
    this.sondes = list;
    this._renderTable();
    this._renderInfoPanel();
    if (this.engine === "leaflet") this._syncLeaflet();
    else this.render();
  }

  /** points: [{ lat, lon }], closed outline; empty hides it. */
  setCoverage(points) {
    this.coverage = points;
    if (this.engine === "leaflet") this._syncLeafletCoverage();
    else this.render();
  }

  _syncLeafletCoverage() {
    this._leafletCoverage ??= window.L.polygon([], {
      color: "#a78bfa",
      weight: 1.5,
      fillOpacity: 0.08,
      interactive: false,
    }).addTo(this._leafletMap);
    this._leafletCoverage.setLatLngs(this.coverage.map((p) => [p.lat, p.lon]));
  }

  setFt8Stations(list) {
    this.ft8Stations = list.filter((s) => s.lat !== null);
    this._renderTable();
    this._renderInfoPanel();
    if (this.engine === "leaflet") this._syncLeaflet();
    else this.render();
  }

  /** Shows the whole region between the reference and the stations, and selects one of them. */
  showFt8Stations(call = null) {
    const chosen = this.ft8Stations.find((s) => s.call === call);
    const shown = chosen ? [chosen] : this.ft8Stations;
    this.selected = chosen ? { kind: "ft8", id: call } : null;
    this._renderTable();
    if (!shown.length) return this._renderInfoPanel();
    const farthest = Math.max(...shown.map((s) => haversineKm(this.refLat, this.refLon, s.lat, s.lon)));
    this.centerOn(this.refLat, this.refLon, Math.max(120, Math.min(MAX_RANGE_KM, farthest * 1.1)));
    this._renderInfoPanel();
    if (this._leafletMap) {
      const points = [[this.refLat, this.refLon], ...shown.map((s) => [s.lat, s.lon])];
      this._leafletMap.fitBounds(points, { padding: [30, 30], maxZoom: 9 });
    }
  }

  _ft8Place(s) {
    return {
      distance: `${formatNumber(Math.round(haversineKm(this.refLat, this.refLon, s.lat, s.lon)))} km`,
      bearing: `${String(Math.round(bearingDeg(this.refLat, this.refLon, s.lat, s.lon)) % 360).padStart(3, "0")}°`,
    };
  }

  addAprsStation(pkt) {
    if (!pkt || !pkt.position) return;
    this.aprsStations.set(pkt.src, {
      src: pkt.src,
      lat: pkt.position.lat,
      lon: pkt.position.lon,
      symbol: pkt.position.symbol || "",
      comment: pkt.position.comment || "",
      info: pkt.info || "",
      path: pkt.path || [],
      timestamp: pkt.timestamp || Date.now(),
    });
    this._updateCounts();
    this._renderInfoPanel();
    if (this.engine === "leaflet") this._syncLeaflet();
    else this.render();
  }

  clearAprsStations() {
    this.aprsStations.clear();
    for (const m of this._leafletAprsMarkers.values()) m.remove();
    this._leafletAprsMarkers.clear();
    this._updateCounts();
    this.render();
  }

  clearTrails() {
    for (const poly of this._leafletAcTrails.values()) poly.remove();
    this._leafletAcTrails.clear();
    this.render();
  }

  updateLanguage() {
    this._updateModeBtn();
    this._renderTable();
    this._renderInfoPanel();
    if (this.engine === "leaflet") this._syncLeaflet();
  }

  _updateCounts() {
    if (this.countBadgeEl) {
      this.countBadgeEl.textContent = [
        this.aircraft.length === 1 ? t("1 avião") : t("{n} aviões", { n: this.aircraft.length }),
        this.vessels.length === 1 ? t("1 navio") : t("{n} navios", { n: this.vessels.length }),
        ...(this.sondes.length ? [this.sondes.length === 1 ? t("1 sonda") : t("{n} sondas", { n: this.sondes.length })] : []),
        ...(this.ft8Stations.length ? [`${this.ft8Stations.length} FT8`] : []),
        `${this.aprsStations.size} APRS`,
      ].join(" · ");
    }
  }

  _renderTable() {
    this._updateCounts();
    if (!this.tableBodyEl) return;
    if (this.aircraft.length === 0 && this.vessels.length === 0 && this.sondes.length === 0 && this.ft8Stations.length === 0) {
      this.tableBodyEl.innerHTML =
        `<tr><td colspan="5" class="empty-msg">${t("Nenhuma aeronave ADS-B (sintonize 1090.000 MHz @ 2 MSPS).")}</td></tr>`;
      return;
    }
    this.tableBodyEl.innerHTML = "";
    for (const ac of this.aircraft.slice(0, 30)) {
      const tr = document.createElement("tr");
      tr.className = "radar-ac-row";
      if (this.selected && this.selected.kind === "ac" && this.selected.id === ac.icao) {
        tr.classList.add("selected");
      }
      const distStr =
        ac.lat !== null && ac.lon !== null
          ? `${Math.round(haversineKm(this.refLat, this.refLon, ac.lat, ac.lon))} km`
          : "—";
      tr.innerHTML = `
        <td><strong>${escapeHtml(ac.callsign || ac.icao)}</strong><span class="sub-icao">${escapeHtml(ac.icao)}</span></td>
        <td>${escapeHtml(formatAlt(ac.altitudeFt))}</td>
        <td>${ac.speedKt !== null ? ac.speedKt + " kt" : "—"}</td>
        <td>${ac.headingDeg !== null ? String(ac.headingDeg).padStart(3, "0") + "°" : "—"}</td>
        <td>${distStr}</td>
      `;
      tr.addEventListener("click", () => {
        this.selected = { kind: "ac", id: ac.icao };
        if (ac.lat !== null && ac.lon !== null) {
          this.centerOn(ac.lat, ac.lon, Math.min(this.rangeKm, 90));
        }
        this._renderTable();
        this._renderInfoPanel();
      });
      this.tableBodyEl.appendChild(tr);
    }
    for (const s of this.sondes) this.tableBodyEl.appendChild(this._sondeRow(s));
    for (const s of this.ft8Stations.slice(0, 200)) this.tableBodyEl.appendChild(this._ft8Row(s));
    for (const v of this.vessels.slice(0, 200)) {
      const tr = document.createElement("tr");
      tr.className = "radar-ac-row";
      tr.classList.toggle("selected", this.selected?.kind === "ship" && this.selected.id === v.mmsi);
      const heading = v.headingDeg ?? v.courseDeg;
      tr.innerHTML = `
        <td><strong>${escapeHtml(v.name || v.mmsi)}</strong><span class="sub-icao">${escapeHtml(v.name ? v.mmsi : "MMSI")}</span></td>
        <td>${t("mar")}</td>
        <td>${v.speedKt === null ? "—" : `${v.speedKt} kt`}</td>
        <td>${heading === null ? "—" : `${String(Math.round(heading) % 360).padStart(3, "0")}°`}</td>
        <td>${v.lat === null ? "—" : `${Math.round(haversineKm(this.refLat, this.refLon, v.lat, v.lon))} km`}</td>
      `;
      tr.addEventListener("click", () => {
        this.selected = { kind: "ship", id: v.mmsi };
        if (v.lat !== null) this.centerOn(v.lat, v.lon, Math.min(this.rangeKm, 40));
        this._renderTable();
        this._renderInfoPanel();
      });
      this.tableBodyEl.appendChild(tr);
    }
  }

  _ft8Row(s) {
    const { distance, bearing } = this._ft8Place(s);
    const tr = document.createElement("tr");
    tr.className = "radar-ac-row";
    tr.classList.toggle("selected", this.selected?.kind === "ft8" && this.selected.id === s.call);
    tr.innerHTML = `
      <td><strong>${escapeHtml(s.call)}</strong><span class="sub-icao">FT8</span></td>
      <td>${s.snrDb} dB</td>
      <td>—</td>
      <td>${bearing}</td>
      <td>${distance}</td>
    `;
    tr.addEventListener("click", () => this.showFt8Stations(s.call));
    return tr;
  }

  _sondeRow(s) {
    const text = sondeText(s);
    const tr = document.createElement("tr");
    tr.className = "radar-ac-row";
    tr.classList.toggle("selected", this.selected?.kind === "sonde" && this.selected.id === s.serial);
    tr.innerHTML = `
      <td><strong>${escapeHtml(s.serial)}</strong><span class="sub-icao">RS41</span></td>
      <td>${text.altitude}</td>
      <td>${text.speed}</td>
      <td>${s.courseDeg === null ? "—" : `${String(Math.round(s.courseDeg) % 360).padStart(3, "0")}°`}</td>
      <td>${s.lat === null ? "—" : `${Math.round(haversineKm(this.refLat, this.refLon, s.lat, s.lon))} km`}</td>
    `;
    tr.addEventListener("click", () => {
      this.selected = { kind: "sonde", id: s.serial };
      if (s.lat !== null) this.centerOn(s.lat, s.lon, Math.min(this.rangeKm, 80));
      this._renderTable();
      this._renderInfoPanel();
    });
    return tr;
  }

  _renderInfoPanel() {
    if (!this.infoEl) return;
    if (!this.selected) {
      this.infoEl.innerHTML = `<span>${t("Centro:")} <strong>${escapeHtml(this.refLabel)}</strong> (${this.refLat.toFixed(4)}, ${this.refLon.toFixed(4)}) · ${t("Raio: {km} km", { km: Math.round(this.rangeKm) })}</span>`;
      return;
    }
    if (this.selected.kind === "ac") {
      const ac = this.aircraft.find((a) => a.icao === this.selected.id);
      if (!ac) {
        this.selected = null;
        this._renderInfoPanel();
        return;
      }
      const vr =
        typeof ac.vrateFpm === "number"
          ? ` · VR ${ac.vrateFpm >= 0 ? "+" : ""}${ac.vrateFpm} fpm`
          : "";
      const pos =
        ac.lat !== null && ac.lon !== null
          ? `${ac.lat.toFixed(4)}, ${ac.lon.toFixed(4)}`
          : t("aguardando CPR");
      this.infoEl.innerHTML = `<span>✈ <strong>${escapeHtml(ac.callsign || ac.icao)}</strong> (${escapeHtml(ac.icao)}) · ${escapeHtml(formatAlt(ac.altitudeFt))} · ${ac.speedKt ?? "—"} kt · ${ac.headingDeg ?? "—"}°${escapeHtml(vr)} · ${pos}</span>`;
    } else if (this.selected.kind === "ship") {
      const v = this.vessels.find((s) => s.mmsi === this.selected.id);
      if (!v) {
        this.selected = null;
        this._renderInfoPanel();
        return;
      }
      const pos = v.lat === null ? t("sem posição") : `${v.lat.toFixed(4)}, ${v.lon.toFixed(4)}`;
      this.infoEl.innerHTML = `<span>▲ <strong>${escapeHtml(v.name || v.mmsi)}</strong> (MMSI ${escapeHtml(v.mmsi)}) · ${v.speedKt ?? "—"} kt · ${v.courseDeg ?? "—"}°${v.destination ? ` · ${escapeHtml(t("para {place}", { place: v.destination }))}` : ""} · ${pos}</span>`;
    } else if (this.selected.kind === "sonde") {
      const s = this.sondes.find((x) => x.serial === this.selected.id);
      if (!s) {
        this.selected = null;
        this._renderInfoPanel();
        return;
      }
      const text = sondeText(s);
      const pos = s.lat === null ? t("sem posição") : `${s.lat.toFixed(4)}, ${s.lon.toFixed(4)}`;
      this.infoEl.innerHTML = `<span>● <strong>${escapeHtml(s.serial)}</strong> (RS41) · ${text.altitude} · ${text.climb} · ${text.speed} · ${pos}</span>`;
    } else if (this.selected.kind === "ft8") {
      const s = this.ft8Stations.find((x) => x.call === this.selected.id);
      if (!s) {
        this.selected = null;
        this._renderInfoPanel();
        return;
      }
      const { distance, bearing } = this._ft8Place(s);
      this.infoEl.innerHTML = `<span>● <strong>${escapeHtml(s.call)}</strong> (FT8) · ${escapeHtml(s.text)} · ${s.snrDb} dB · ${escapeHtml(s.grid)} · ${distance} · ${bearing}</span>`;
    } else if (this.selected.kind === "aprs") {
      const st = this.aprsStations.get(this.selected.id);
      if (!st) {
        this.selected = null;
        this._renderInfoPanel();
        return;
      }
      this.infoEl.innerHTML = `<span>◆ APRS <strong>${escapeHtml(st.src)}</strong> · ${st.lat.toFixed(4)}, ${st.lon.toFixed(4)} · ${escapeHtml(st.comment || st.info)}</span>`;
    }
  }

  resize() {
    if (this.engine === "leaflet" && this._leafletMap) {
      this._leafletMap.invalidateSize();
      return;
    }
    if (!this.canvas || !this.ctx) return;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(rect.width * dpr);
    this.canvas.height = Math.round(rect.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.render();
  }

  _latLonToXY(lat, lon, w, h) {
    const radiusPx = Math.max(40, Math.min(w, h) * 0.45);
    const pxPerKm = radiusPx / this.rangeKm;
    let dxKm;
    let dyKm;
    if (this.rangeKm > FLAT_RANGE_KM) {
      // Distances and directions from the center stay right all around the world
      const km = haversineKm(this.centerLat, this.centerLon, lat, lon);
      const angle = bearingDeg(this.centerLat, this.centerLon, lat, lon) * DEG_TO_RAD;
      dxKm = km * Math.sin(angle);
      dyKm = km * Math.cos(angle);
    } else {
      const cosLat = Math.max(0.2, Math.cos(this.centerLat * DEG_TO_RAD));
      dxKm = (lon - this.centerLon) * KM_PER_DEG_LAT * cosLat;
      dyKm = (lat - this.centerLat) * KM_PER_DEG_LAT;
    }
    return {
      x: w * 0.5 + dxKm * pxPerKm,
      y: h * 0.5 - dyKm * pxPerKm,
    };
  }

  render() {
    if (this.engine !== "radar" || !this.canvas || !this.ctx) return;
    const rect = this.canvas.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;
    if (w < 10 || h < 10) return;

    const ctx = this.ctx;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const radiusPx = Math.max(40, Math.min(w, h) * 0.45);
    const pxPerKm = radiusPx / this.rangeKm;

    // Background radar gradient
    const bg = ctx.createRadialGradient(cx, cy, 10, cx, cy, Math.max(w, h) * 0.7);
    bg.addColorStop(0, "#0b1c2c");
    bg.addColorStop(1, "#060c14");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Subtle lat/lon grid (0.5 deg step)
    ctx.strokeStyle = "rgba(56, 189, 248, 0.08)";
    ctx.lineWidth = 1;
    const latStep = this.rangeKm > 180 ? 1.0 : 0.5;
    const drawGrid = this.rangeKm <= FLAT_RANGE_KM; // farther away, its lines would be curves
    const minLat = Math.floor((this.centerLat - 5) / latStep) * latStep;
    const maxLat = Math.ceil((this.centerLat + 5) / latStep) * latStep;
    for (let lat = minLat; drawGrid && lat <= maxLat; lat += latStep) {
      const p = this._latLonToXY(lat, this.centerLon, w, h);
      if (p.y < 0 || p.y > h) continue;
      ctx.beginPath();
      ctx.moveTo(0, p.y);
      ctx.lineTo(w, p.y);
      ctx.stroke();
    }
    const minLon = Math.floor((this.centerLon - 6) / latStep) * latStep;
    const maxLon = Math.ceil((this.centerLon + 6) / latStep) * latStep;
    for (let lon = minLon; drawGrid && lon <= maxLon; lon += latStep) {
      const p = this._latLonToXY(this.centerLat, lon, w, h);
      if (p.x < 0 || p.x > w) continue;
      ctx.beginPath();
      ctx.moveTo(p.x, 0);
      ctx.lineTo(p.x, h);
      ctx.stroke();
    }

    // Concentric range rings anchored on the reference
    const refPt = this._latLonToXY(this.refLat, this.refLon, w, h);
    const ringsKm = [25, 50, 100, 200, 350, 1000, 2500, 5000, 10_000, 15_000];
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
    for (const rk of ringsKm) {
      const rPx = rk * pxPerKm;
      if (rPx < 14 || rPx > Math.max(w, h) * 1.4) continue;
      ctx.strokeStyle = rk === 100 ? "rgba(56, 189, 248, 0.28)" : "rgba(56, 189, 248, 0.16)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(refPt.x, refPt.y, rPx, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = "rgba(148, 163, 184, 0.72)";
      ctx.fillText(`${formatNumber(rk)} km`, refPt.x + 4, refPt.y - rPx + 11);
    }

    // Azimuth spokes every 30 deg from reference
    ctx.strokeStyle = "rgba(56, 189, 248, 0.11)";
    const maxSpoke = Math.min(Math.max(200, this.rangeKm) * pxPerKm, Math.max(w, h));
    for (let deg = 0; deg < 360; deg += 30) {
      const rad = deg * DEG_TO_RAD;
      ctx.beginPath();
      ctx.moveTo(refPt.x, refPt.y);
      ctx.lineTo(refPt.x + Math.sin(rad) * maxSpoke, refPt.y - Math.cos(rad) * maxSpoke);
      ctx.stroke();
    }

    // Cardinal markers
    ctx.fillStyle = "rgba(148, 163, 184, 0.7)";
    ctx.font = "bold 11px system-ui, sans-serif";
    ctx.fillText("N", cx - 4, 14);
    ctx.fillText("S", cx - 4, h - 6);
    ctx.fillText("W", 6, cy + 4);
    ctx.fillText("E", w - 16, cy + 4);

    if (this.coverage.length) {
      ctx.beginPath();
      for (const p of this.coverage) {
        const pt = this._latLonToXY(p.lat, p.lon, w, h);
        ctx.lineTo(pt.x, pt.y);
      }
      ctx.closePath();
      ctx.fillStyle = "rgba(167, 139, 250, 0.08)";
      ctx.fill();
      ctx.strokeStyle = "rgba(167, 139, 250, 0.7)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // Reference position marker
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(refPt.x - 6, refPt.y);
    ctx.lineTo(refPt.x + 6, refPt.y);
    ctx.moveTo(refPt.x, refPt.y - 6);
    ctx.lineTo(refPt.x, refPt.y + 6);
    ctx.stroke();
    ctx.fillStyle = "#7dd3fc";
    ctx.font = "bold 10px ui-monospace, monospace";
    ctx.fillText(this.refLabel, refPt.x + 8, refPt.y + 3);

    this._hitTargets = [];

    // Draw APRS stations (green diamonds)
    for (const st of this.aprsStations.values()) {
      const pt = this._latLonToXY(st.lat, st.lon, w, h);
      if (pt.x < -30 || pt.x > w + 30 || pt.y < -30 || pt.y > h + 30) continue;
      const isSel = this.selected && this.selected.kind === "aprs" && this.selected.id === st.src;

      ctx.save();
      ctx.translate(pt.x, pt.y);
      ctx.fillStyle = isSel ? "#6ee7b7" : "#10b981";
      ctx.strokeStyle = "#064e3b";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(0, -7);
      ctx.lineTo(7, 0);
      ctx.lineTo(0, 7);
      ctx.lineTo(-7, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#a7f3d0";
      ctx.font = "bold 10px ui-monospace, monospace";
      ctx.fillText(st.src, 10, 3);
      ctx.restore();

      this._hitTargets.push({ kind: "aprs", id: st.src, x: pt.x, y: pt.y, data: st });
    }

    // Draw FT8 stations: the center of the square each one announced
    for (const s of this.ft8Stations) {
      const pt = this._latLonToXY(s.lat, s.lon, w, h);
      if (pt.x < -30 || pt.x > w + 30 || pt.y < -30 || pt.y > h + 30) continue;
      ctx.fillStyle = this.selected?.kind === "ft8" && this.selected.id === s.call ? "#fbbf24" : "#a78bfa";
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ddd6fe";
      ctx.font = "bold 10px ui-monospace, monospace";
      ctx.fillText(s.call, pt.x + 8, pt.y + 3);
      this._hitTargets.push({ kind: "ft8", id: s.call, x: pt.x, y: pt.y, data: s });
    }

    // Draw AIS ships: a hull when under way, a dot for what does not move
    for (const v of this.vessels) {
      if (v.lat === null) continue;
      const isSel = this.selected?.kind === "ship" && this.selected.id === v.mmsi;
      const color = isSel ? "#fbbf24" : "#fb923c";
      ctx.save();
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.6;
      ctx.beginPath();
      v.trail.forEach((p, i) => {
        const tp = this._latLonToXY(p.lat, p.lon, w, h);
        if (i === 0) ctx.moveTo(tp.x, tp.y);
        else ctx.lineTo(tp.x, tp.y);
      });
      ctx.stroke();
      ctx.restore();

      const pt = this._latLonToXY(v.lat, v.lon, w, h);
      if (pt.x < -40 || pt.x > w + 40 || pt.y < -40 || pt.y > h + 40) continue;
      ctx.save();
      ctx.translate(pt.x, pt.y);
      ctx.fillStyle = color;
      ctx.strokeStyle = "#431407";
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (v.kind === "ship") {
        ctx.rotate(vesselHeading(v) * DEG_TO_RAD);
        ctx.moveTo(0, -9);
        ctx.lineTo(4, -3);
        ctx.lineTo(4, 7);
        ctx.lineTo(-4, 7);
        ctx.lineTo(-4, -3);
        ctx.closePath();
      } else ctx.arc(0, 0, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = "#fed7aa";
      ctx.font = "bold 10px ui-monospace, monospace";
      ctx.fillText(v.name || v.mmsi, pt.x + 11, pt.y + 3);
      this._hitTargets.push({ kind: "ship", id: v.mmsi, x: pt.x, y: pt.y, data: v });
    }

    // Draw radiosondes: a balloon over its load
    for (const s of this.sondes) {
      if (s.lat === null) continue;
      const color = this.selected?.kind === "sonde" && this.selected.id === s.serial ? "#fbbf24" : "#f472b6";
      ctx.save();
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.6;
      ctx.beginPath();
      s.trail.forEach((p, i) => {
        const tp = this._latLonToXY(p.lat, p.lon, w, h);
        if (i === 0) ctx.moveTo(tp.x, tp.y);
        else ctx.lineTo(tp.x, tp.y);
      });
      ctx.stroke();
      ctx.restore();

      const pt = this._latLonToXY(s.lat, s.lon, w, h);
      if (pt.x < -40 || pt.x > w + 40 || pt.y < -40 || pt.y > h + 40) continue;
      ctx.save();
      ctx.translate(pt.x, pt.y);
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(0, -5, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, 6);
      ctx.stroke();
      ctx.fillRect(-2, 6, 4, 3);
      ctx.fillStyle = "#fbcfe8";
      ctx.font = "bold 10px ui-monospace, monospace";
      ctx.fillText(s.serial, 10, 0);
      ctx.restore();
      this._hitTargets.push({ kind: "sonde", id: s.serial, x: pt.x, y: pt.y, data: s });
    }

    // Draw ADS-B aircraft trails + rotated airplane icons + labels
    for (const ac of this.aircraft) {
      if (ac.lat === null || ac.lon === null) continue;
      const isSel = this.selected && this.selected.kind === "ac" && this.selected.id === ac.icao;

      // Trail
      if (ac.trail && ac.trail.length >= 2) {
        ctx.save();
        ctx.strokeStyle = isSel ? "rgba(251, 191, 36, 0.85)" : "rgba(56, 189, 248, 0.55)";
        ctx.lineWidth = isSel ? 2 : 1.4;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        for (let i = 0; i < ac.trail.length; i++) {
          const tp = this._latLonToXY(ac.trail[i].lat, ac.trail[i].lon, w, h);
          if (i === 0) ctx.moveTo(tp.x, tp.y);
          else ctx.lineTo(tp.x, tp.y);
        }
        ctx.stroke();
        ctx.restore();
      }

      const pt = this._latLonToXY(ac.lat, ac.lon, w, h);
      if (pt.x < -40 || pt.x > w + 40 || pt.y < -40 || pt.y > h + 40) continue;

      const hdgRad = ((typeof ac.headingDeg === "number" ? ac.headingDeg : 0) * DEG_TO_RAD);

      // Rotated airplane vector icon
      ctx.save();
      ctx.translate(pt.x, pt.y);
      ctx.rotate(hdgRad);
      ctx.fillStyle = isSel ? "#fbbf24" : "#38bdf8";
      ctx.strokeStyle = "#082f49";
      ctx.lineWidth = 1;
      ctx.beginPath();
      // Nose at (0, -9)
      ctx.moveTo(0, -9);
      ctx.lineTo(2, -3);
      ctx.lineTo(9, 1);
      ctx.lineTo(9, 3);
      ctx.lineTo(2, 1.5);
      ctx.lineTo(2, 6);
      ctx.lineTo(5, 8);
      ctx.lineTo(5, 9.5);
      ctx.lineTo(0, 8);
      ctx.lineTo(-5, 9.5);
      ctx.lineTo(-5, 8);
      ctx.lineTo(-2, 6);
      ctx.lineTo(-2, 1.5);
      ctx.lineTo(-9, 3);
      ctx.lineTo(-9, 1);
      ctx.lineTo(-2, -3);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      // Data block tag
      const label = ac.callsign || ac.icao;
      const line2 = `${formatAlt(ac.altitudeFt)} ${ac.speedKt !== null ? ac.speedKt + "kt" : ""}`.trim();
      ctx.save();
      ctx.font = "bold 10px ui-monospace, monospace";
      const tw = Math.max(ctx.measureText(label).width, ctx.measureText(line2).width) + 8;
      const bx = pt.x + 12;
      const by = pt.y - 12;
      ctx.fillStyle = isSel ? "rgba(251, 191, 36, 0.22)" : "rgba(9, 17, 26, 0.82)";
      ctx.strokeStyle = isSel ? "#fbbf24" : "rgba(56, 189, 248, 0.45)";
      ctx.lineWidth = 1;
      ctx.fillRect(bx, by, tw, 24);
      ctx.strokeRect(bx, by, tw, 24);
      ctx.fillStyle = isSel ? "#fde68a" : "#e2e8f0";
      ctx.fillText(label, bx + 4, by + 10);
      ctx.font = "9px ui-monospace, monospace";
      ctx.fillStyle = "#94a3b8";
      ctx.fillText(line2, bx + 4, by + 20);
      ctx.restore();

      this._hitTargets.push({ kind: "ac", id: ac.icao, x: pt.x, y: pt.y, data: ac });
    }
  }
}
