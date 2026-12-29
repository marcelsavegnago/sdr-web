// Small DOM and download helpers shared by the interface modules

export const $ = (id) => document.getElementById(id);

/** Highlights a toggle or choice button, and tells screen readers too. */
export function setActive(button, active) {
  button.classList.toggle("active", active);
  button.setAttribute("aria-pressed", String(active));
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function triggerDownload(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadCanvasPng(canvasId, filename) {
  const canvas = $(canvasId);
  if (!canvas) return;
  const url = canvas.toDataURL("image/png");
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export function formatBw(bwHz) {
  if (bwHz >= 1000) return `${(bwHz / 1000).toFixed(bwHz % 1000 === 0 ? 0 : 1)} kHz`;
  return `${bwHz} Hz`;
}
