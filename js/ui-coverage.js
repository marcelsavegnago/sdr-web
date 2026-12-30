// Range by direction: polar chart, outline on the map and export
import { formatDateTime, formatNumber, onLanguageChange, t } from "./i18n.js";
import { Coverage, CoverageStore, SECTORS, SECTOR_DEG, coverageToCsv, isDefaultReference } from "./coverage.js";
import { $, setActive, triggerDownload } from "./dom.js";
import { state } from "./state.js";

const SAVE_MS = 10_000;
const SCALES_KM = [50, 100, 150, 200, 300, 400, 500, 600];
const C = 150; // center of the drawing
const R = 122; // outer ring
const FILL = "#a78bfa";

const directionName = (bearing) =>
  [t("norte"), t("nordeste"), t("leste"), t("sudeste"), t("sul"), t("sudoeste"), t("oeste"), t("noroeste")][Math.round(bearing / 45) % 8];

const middleOf = (index) => (index + 0.5) * SECTOR_DEG;
const km = (n) => `${formatNumber(Math.round(n))} km`;
const escapeXml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

function point(bearing, radius) {
  const a = (bearing * Math.PI) / 180;
  return `${(C + radius * Math.sin(a)).toFixed(1)} ${(C - radius * Math.cos(a)).toFixed(1)}`;
}

/** Standalone SVG: styles go in attributes because the same drawing becomes the exported image. */
function chartSvg(coverage, { title = "" } = {}) {
  const far = coverage.farthest;
  const scale = SCALES_KM.find((s) => s >= (far?.km ?? 0)) ?? SCALES_KM.at(-1);
  const step = scale / (scale % 150 === 0 ? 3 : 2);
  const top = title ? 40 : 0;
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 ${-top} 300 ${300 + top}" font-family="system-ui, sans-serif" font-size="11" role="img" aria-label="${escapeXml(summary(coverage)).replace(/"/g, "&quot;")}">`,
    `<rect y="${-top}" width="300" height="${300 + top}" fill="#0b1117"/>`,
  ];
  if (title) {
    parts.push(
      `<text x="150" y="-18" text-anchor="middle" font-size="14" font-weight="600" fill="#e2e8f0">${escapeXml(title)}</text>`,
      `<text x="150" y="-2" text-anchor="middle" fill="#94a3b8">${escapeXml(t("máximo {km} · SDR Web", { km: km(far?.km ?? 0) }))}</text>`
    );
  }
  for (let deg = 0; deg < 360; deg += 45) parts.push(`<path d="M${C} ${C}L${point(deg, R)}" stroke="#94a3b8" stroke-opacity=".14"/>`);
  for (let d = step; d <= scale + 1; d += step) {
    parts.push(`<circle cx="${C}" cy="${C}" r="${((R * d) / scale).toFixed(1)}" fill="none" stroke="#94a3b8" stroke-opacity=".25"/>`);
  }
  coverage.sectors.forEach((s, i) => {
    if (!s) return;
    const r = Math.max(2, (R * s.km) / scale);
    const from = i * SECTOR_DEG;
    parts.push(
      `<path d="M${C} ${C}L${point(from, r)}A${r.toFixed(1)} ${r.toFixed(1)} 0 0 1 ${point(from + SECTOR_DEG, r)}Z" fill="${FILL}" fill-opacity="${i === far.index ? 1 : 0.7}" stroke="#0b1117"/>`
    );
  });
  // Labels over the fills, with the background around the letters
  for (let d = step; d <= scale + 1; d += step) {
    parts.push(
      `<text x="${C + 3}" y="${(C - (R * d) / scale + 11).toFixed(1)}" font-size="10" fill="#cbd5e1" stroke="#0b1117" stroke-width="3" paint-order="stroke">${km(d)}</text>`
    );
  }
  for (const [label, x, y] of [[t("N"), C, 20], [t("S"), C, 290], [t("L"), 288, C + 4], [t("O"), 12, C + 4]]) {
    parts.push(`<text x="${x}" y="${y}" text-anchor="middle" font-weight="600" fill="#cbd5e1">${label}</text>`);
  }
  // Whole slices answer to the pointer: a short one would be hard to hit
  for (let i = 0; i < SECTORS && !title; i++) {
    const from = i * SECTOR_DEG;
    parts.push(`<path data-sector="${i}" d="M${C} ${C}L${point(from, R)}A${R} ${R} 0 0 1 ${point(from + SECTOR_DEG, R)}Z" fill="#fff" fill-opacity="0"/>`);
  }
  return `${parts.join("")}</svg>`;
}

function summary(coverage) {
  const far = coverage.farthest;
  if (!far) return t("Nenhum avião com posição ainda. Clique em ✈ Radar ADS-B e deixe recebendo.");
  return t("Mais longe: {km}, a {direction}. Aviões recebidos em {n} de {total} direções, desde {date}.", {
    km: km(far.km),
    direction: directionName(middleOf(far.index)),
    n: coverage.heard,
    total: SECTORS,
    date: formatDateTime(coverage.since),
  });
}

function sectorText(coverage, i) {
  const s = coverage.sectors[i];
  const where = `${i * SECTOR_DEG}° – ${(i + 1) * SECTOR_DEG}° (${directionName(middleOf(i))})`;
  if (!s) return `${where}: ${t("nenhum avião ainda")}`;
  const altitude = s.altitudeFt === null ? "" : `, ${t("avião a {ft} pés", { ft: formatNumber(Math.round(s.altitudeFt)) })}`;
  return `${where}: ${km(s.km)}${altitude}`;
}

export function createCoveragePanel({ radarMap, getReference, openReference }) {
  const chart = $("coverageChart");
  const text = $("coverageText");
  const badge = $("coverageBadge");
  const exportBox = $("coverageExportBox");
  const btnMap = $("btnRadarRange");
  let storage = null;
  try {
    storage = globalThis.localStorage;
  } catch {
    // blocked by the browser
  }
  const store = new CoverageStore(storage);
  let mine = store.at(getReference());
  let simulated = null; // the Demo and captures get a chart of their own, never saved
  let source = null;
  let dirty = false;
  let hovered = null;
  let drawn = null;

  /** The chart of what is being received now. */
  function current() {
    if (state.device && state.device !== source) {
      source = state.device;
      simulated = state.deviceType === "demo" || state.deviceType === "replay" ? new Coverage(getReference()) : null;
    }
    return (state.device && simulated) || mine;
  }

  function showText() {
    text.textContent = hovered === null ? summary(current()) : sectorText(current(), hovered);
  }

  function render() {
    const coverage = current();
    chart.innerHTML = chartSvg(coverage);
    badge.textContent = coverage.heard ? km(coverage.farthest.km) : "—";
    $("btnCoverageExport").disabled = !coverage.heard;
    $("btnCoverageClear").disabled = !coverage.heard;
    $("coverageDefaultRef").classList.toggle("hidden", !isDefaultReference(getReference()));
    $("coverageSimulated").classList.toggle("hidden", coverage === mine);
    if (!coverage.heard) exportBox.classList.add("hidden");
    showText();
    setActive(btnMap, store.onMap);
    radarMap.setCoverage(store.onMap ? coverage.outline() : []);
  }

  let renderTimer = null;
  const renderSoon = () => {
    renderTimer ??= setTimeout(() => {
      renderTimer = null;
      render();
    }, 1000);
  };

  function save() {
    if (!dirty) return;
    dirty = false;
    store.save();
  }
  setInterval(() => {
    save();
    if (drawn !== current()) redraw(); // connected or disconnected since then
  }, SAVE_MS);
  window.addEventListener("pagehide", save);

  function redraw() {
    drawn = current();
    render();
  }

  for (const type of ["pointermove", "pointerdown"]) {
    chart.addEventListener(type, (e) => {
      const i = e.target.dataset?.sector;
      hovered = i === undefined ? null : Number(i);
      showText();
    });
  }
  chart.addEventListener("pointerleave", (e) => {
    if (e.pointerType !== "mouse") return; // a finger leaves right after touching
    hovered = null;
    showText();
  });

  btnMap.addEventListener("click", () => {
    store.onMap = !store.onMap;
    store.save();
    render();
  });
  $("btnCoverageRef").addEventListener("click", openReference);
  $("btnCoverageClear").addEventListener("click", () => {
    if (!window.confirm(t("Apagar o alcance medido neste lugar? Não dá para desfazer."))) return;
    current().clear();
    store.save();
    redraw();
  });
  $("btnCoverageExport").addEventListener("click", () => exportBox.classList.toggle("hidden"));
  $("btnCoverageCsv").addEventListener("click", () => {
    const headers = ["bearing_from_deg", "bearing_to_deg", "range_km", "altitude_ft"];
    triggerDownload("sdr-web-alcance.csv", coverageToCsv(current(), headers), "text/csv;charset=utf-8");
  });
  $("btnCoveragePng").addEventListener("click", async () => {
    const svg = chartSvg(current(), { title: t("Alcance ADS-B por direção") }).replace("<svg ", '<svg width="900" height="1020" ');
    const image = new Image();
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = 900;
    canvas.height = 1020;
    canvas.getContext("2d").drawImage(image, 0, 0);
    canvas.toBlob((blob) => triggerDownload("sdr-web-alcance.png", blob, "image/png"), "image/png");
  });

  onLanguageChange(render);
  redraw();

  return {
    /** Returns the distance in km when the frame brought a trustworthy position. */
    add(ac) {
      if (!state.device) return null; // the last blocks of the Demo must not reach the saved chart
      const coverage = current();
      const distance = coverage.add(ac);
      if (distance === null) return null;
      if (coverage === mine) dirty = true;
      drawn = coverage;
      renderSoon();
      return distance;
    },
    referenceChanged(ref) {
      save();
      mine = store.at(ref);
      if (simulated) simulated = new Coverage(ref);
      hovered = null;
      redraw();
    },
  };
}
