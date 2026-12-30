// Live SSTV and NOAA APT image panels
import { formatDateTime, onLanguageChange, t } from "./i18n.js";
import { $, downloadCanvasPng } from "./dom.js";
import { renderNoaaLineRgba, NOAA_LINE_WIDTH } from "./noaa.js";
import { RecordingStore } from "./recording-store.js";
import { SSTV_ISS_FREQ_HZ } from "./sstv.js";
import { state } from "./state.js";

const MIN_KEPT_LINES = 40; // less than this is a false start
const MAX_KEPT_IMAGES = 100;

export function createImagesPanel({
  context,
  setMode,
  setBandwidth,
  resetDecoders,
  syncDspConfig,
  tuneToFrequency,
}) {
  const NOAA_MAX_STORED_LINES = 480;

  // Received SSTV images: several may arrive in one satellite pass, with nobody watching
  const gallery = $("sstvGallery");
  const store = new RecordingStore("images", { dbName: "sdr-web-images", kinds: ["images"] });
  let kept = []; // newest first
  let received = 0;
  let pending = false; // the canvas has lines that were not kept yet

  /** Images kept since the last call. */
  function countImages() {
    const n = received;
    received = 0;
    return n;
  }

  function keepSstvImage() {
    if (!pending || state.sstvLinesDrawn < MIN_KEPT_LINES) return;
    pending = false;
    received++;
    const { freqHz, keep } = context();
    const at = Date.now();
    const copy = document.createElement("canvas");
    copy.width = $("sstvCanvas").width;
    copy.height = $("sstvCanvas").height;
    copy.getContext("2d").drawImage($("sstvCanvas"), 0, 0);
    copy.toBlob((blob) => {
      if (!blob) return;
      const image = { id: `${at}-${Math.random().toString(36).slice(2, 8)}`, at, freqHz, blob };
      kept.unshift({ ...image, url: URL.createObjectURL(blob) });
      if (keep) store.put(image).catch(() => {}); // it stays in memory
      for (const old of kept.splice(MAX_KEPT_IMAGES)) dropImage(old);
      renderGallery();
    });
  }

  function dropImage(image) {
    URL.revokeObjectURL(image.url);
    store.remove(image.id).catch(() => {});
  }

  function renderGallery() {
    gallery.innerHTML = "";
    for (const image of kept) {
      const name = `${formatDateTime(image.at)} · ${(image.freqHz / 1e6).toFixed(3)} MHz`;
      const item = document.createElement("div");
      item.className = "sstv-kept";
      const link = document.createElement("a");
      link.href = image.url;
      link.download = `sdr-web-sstv-${new Date(image.at).toISOString().slice(0, 19).replace(/\D/g, "")}.png`;
      link.title = t("Baixar PNG");
      const img = document.createElement("img");
      img.src = image.url;
      img.alt = t("Imagem SSTV de {time}", { time: formatDateTime(image.at) });
      link.append(img);
      const text = document.createElement("span");
      text.textContent = name;
      const del = document.createElement("button");
      del.type = "button";
      del.className = "btn btn-ghost btn-xs";
      del.textContent = "×";
      del.setAttribute("aria-label", t("Excluir {name}", { name: img.alt }));
      del.addEventListener("click", () => {
        kept = kept.filter((k) => k !== image);
        dropImage(image);
        renderGallery();
      });
      item.append(link, text, del);
      gallery.append(item);
    }
  }

  store
    .all()
    .then((saved) => {
      kept = [...kept, ...saved.map((s) => ({ ...s, url: URL.createObjectURL(s.blob) }))].sort((a, b) => b.at - a.at);
      renderGallery();
    })
    .catch(() => {}); // no storage: the images of this visit stay in memory

  function clearSstvCanvas() {
    keepSstvImage();
    pending = false;
    const canvas = $("sstvCanvas");
    if (canvas) {
      canvas.width = 320;
      canvas.height = 240;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#060911";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
    }
    state.sstvStatus = null;
    state.sstvLinesDrawn = 0;
    updateSstvStatusUi(null, true);
  }

  function drawSstvRows(rows) {
    const canvas = $("sstvCanvas");
    if (!canvas || !rows || !rows.length) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    for (const row of rows) {
      if (!row || !row.rgba || !row.width || !row.height) continue;
      if (row.line === 0) keepSstvImage(); // the previous one, cut short
      if (canvas.width !== row.width || canvas.height !== row.height || row.line === 0) {
        if (canvas.width !== row.width || canvas.height !== row.height) {
          canvas.width = row.width;
          canvas.height = row.height;
        }
        if (row.line === 0) {
          ctx.fillStyle = "#060911";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          state.sstvLinesDrawn = 0;
        }
      }
      if (row.line >= 0 && row.line < canvas.height) {
        const imgData = new ImageData(new Uint8ClampedArray(row.rgba), row.width, 1);
        ctx.putImageData(imgData, 0, row.line);
        state.sstvLinesDrawn = Math.max(state.sstvLinesDrawn, row.line + 1);
        pending = true;
        if (row.line + 1 >= canvas.height) keepSstvImage();
      }
    }
  }

  function updateSstvStatusUi(status, force = false) {
    const prev = state.sstvStatus;
    if (
      !force &&
      prev &&
      status &&
      prev.state === status.state &&
      prev.line === status.line &&
      prev.modeKey === status.modeKey &&
      prev.visCode === status.visCode &&
      prev.active === status.active
    ) {
      return;
    }
    state.sstvStatus = status;
    const badge = $("sstvStatusBadge");
    const info = $("sstvLineInfo");
    if (badge) {
      if (!status || status.state === "idle") {
        badge.textContent = status && status.active ? t("ESCUTANDO") : t("AGUARDANDO");
        badge.dataset.sync = "false";
      } else if (status.state === "vis") {
        badge.textContent = t("LENDO VIS");
        badge.dataset.sync = "true";
      } else if (status.state === "receiving") {
        badge.textContent = status.modeName ? `RX · ${status.modeName}` : t("RECEBENDO");
        badge.dataset.sync = "true";
      } else if (status.state === "complete") {
        badge.textContent = status.modeName ? `OK · ${status.modeName}` : t("COMPLETO");
        badge.dataset.sync = "true";
      }
    }
    if (info) {
      const line = status ? status.line || 0 : 0;
      const total = status ? status.totalLines || 0 : 0;
      const visStr = status && status.visCode != null ? `VIS ${status.visCode}` : "VIS —";
      const modeStr = status && status.modeName ? ` · ${status.modeName}` : "";
      info.textContent = `${t("Linha {line} / {total}", { line, total })} · ${visStr}${modeStr}`;
    }
  }

  function clearNoaaCanvas() {
    state.noaaRawLines = [];
    state.noaaStatus = null;
    const canvas = $("noaaCanvas");
    if (canvas) {
      canvas.width = NOAA_LINE_WIDTH;
      canvas.height = 160;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#060911";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
    }
    updateNoaaStatusUi(null, true);
  }

  function redrawNoaaCanvas() {
    const canvas = $("noaaCanvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const n = state.noaaRawLines.length;
    const targetH = Math.max(160, n);
    if (canvas.width !== NOAA_LINE_WIDTH || canvas.height !== targetH) {
      canvas.width = NOAA_LINE_WIDTH;
      canvas.height = targetH;
    }
    ctx.fillStyle = "#060911";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (let y = 0; y < n; y++) {
      const rgba = renderNoaaLineRgba(state.noaaRawLines[y], state.noaaPalette);
      ctx.putImageData(new ImageData(rgba, NOAA_LINE_WIDTH, 1), 0, y);
    }
  }

  function drawNoaaLines(lines) {
    const canvas = $("noaaCanvas");
    if (!canvas || !lines || !lines.length) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let trimmed = false;
    for (const item of lines) {
      if (!item || !item.line || item.line.length < NOAA_LINE_WIDTH) continue;
      state.noaaRawLines.push(new Uint8Array(item.line));
      if (state.noaaRawLines.length > NOAA_MAX_STORED_LINES) {
        state.noaaRawLines.shift();
        trimmed = true;
      }
    }

    const n = state.noaaRawLines.length;
    const targetH = Math.max(160, n);
    if (trimmed || canvas.width !== NOAA_LINE_WIDTH || canvas.height !== targetH) {
      redrawNoaaCanvas();
      return;
    }

    const startY = n - lines.length;
    for (let i = 0; i < lines.length; i++) {
      const y = startY + i;
      if (y < 0 || y >= n) continue;
      const rgba = renderNoaaLineRgba(state.noaaRawLines[y], state.noaaPalette);
      ctx.putImageData(new ImageData(rgba, NOAA_LINE_WIDTH, 1), 0, y);
    }
  }

  function updateNoaaStatusUi(status, force = false) {
    const prev = state.noaaStatus;
    if (
      !force &&
      prev &&
      status &&
      prev.synced === status.synced &&
      prev.linesDecoded === status.linesDecoded &&
      prev.active === status.active
    ) {
      return;
    }
    state.noaaStatus = status;
    const badge = $("noaaSyncBadge");
    const info = $("noaaLineInfo");
    const synced = !!(status && status.synced);
    if (badge) {
      badge.textContent = synced ? "SYNC A/B OK" : status && status.active ? t("BUSCANDO SYNC") : t("SEM SYNC");
      badge.dataset.sync = synced ? "true" : "false";
    }
    if (info) {
      const count = state.noaaRawLines.length;
      const corr = status && status.lastCorr ? ` · corr ${(status.lastCorr * 100).toFixed(0)}%` : "";
      info.textContent = `${t("{n} linhas", { n: count })} · ${synced ? t("Sync A/B travado") : t("Aguardando Sync A/B")}${corr}`;
    }
  }

  $("sstvModeSelect")?.addEventListener("change", (e) => {
    state.sstvManualMode = e.target.value || "auto";
    syncDspConfig();
  });

  $("sstvSlantSlider")?.addEventListener("input", (e) => {
    const val = Number(e.target.value) || 0;
    state.sstvSlantPct = val;
    const lbl = $("sstvSlantValue");
    if (lbl) lbl.textContent = `${val >= 0 ? "+" : ""}${val.toFixed(1)}%`;
    syncDspConfig();
  });

  $("btnSstvClear")?.addEventListener("click", () => resetDecoders("sstv"));
  $("btnSstvDownload")?.addEventListener("click", () => {
    const mode = state.sstvStatus && state.sstvStatus.modeKey ? state.sstvStatus.modeKey : "sstv";
    downloadCanvasPng("sstvCanvas", `sdr-web-sstv-${mode}-${Date.now()}.png`);
  });

  $("btnQuickIssSstv")?.addEventListener("click", async () => {
    setMode("NFM");
    setBandwidth(16_000);
    resetDecoders("sstv");
    await tuneToFrequency(SSTV_ISS_FREQ_HZ);
  });

  $("noaaPaletteSelect")?.addEventListener("change", (e) => {
    state.noaaPalette = e.target.value || "msa";
    redrawNoaaCanvas();
  });

  $("btnNoaaClear")?.addEventListener("click", () => resetDecoders("noaa"));
  $("btnNoaaDownload")?.addEventListener("click", () => {
    downloadCanvasPng("noaaCanvas", `sdr-web-noaa-${state.noaaPalette}-${Date.now()}.png`);
  });

  $("btnQuickNoaa19")?.addEventListener("click", async () => {
    setMode("NFM");
    setBandwidth(38_000);
    resetDecoders("noaa");
    await tuneToFrequency(137_100_000);
  });

  onLanguageChange(() => {
    renderGallery();
    updateSstvStatusUi(state.sstvStatus, true);
    updateNoaaStatusUi(state.noaaStatus, true);
  });

  return { keepSstvImage, countImages, clearSstvCanvas, drawSstvRows, updateSstvStatusUi, clearNoaaCanvas, drawNoaaLines, updateNoaaStatusUi };
}
