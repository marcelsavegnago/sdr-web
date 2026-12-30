// Radar reference position (receiver location), persisted in this browser only
import { t } from "./i18n.js";
import { DEFAULT_RADAR_REF } from "./adsb.js";
import { parseStrictDecimal } from "./scanner.js";

export const RADAR_REF_STORAGE_KEY = "sdr-web-radar-ref-v1";

/** Validate a reference typed by the user. Returns { ok, ref } or { ok: false, error }. */
export function parseRadarReference(latText, lonText, label = "") {
  const lat = parseStrictDecimal(latText);
  const lon = parseStrictDecimal(lonText);
  if (lat === null || Math.abs(lat) > 90) {
    return { ok: false, error: t("Latitude inválida: use graus decimais entre -90 e 90.") };
  }
  if (lon === null || Math.abs(lon) > 180) {
    return { ok: false, error: t("Longitude inválida: use graus decimais entre -180 e 180.") };
  }
  return { ok: true, ref: { lat, lon, label: String(label ?? "").trim().slice(0, 24) || t("Referência") } };
}

export function loadRadarReference(storage) {
  try {
    const saved = JSON.parse(storage.getItem(RADAR_REF_STORAGE_KEY));
    const res = saved && parseRadarReference(saved.lat, saved.lon, saved.label);
    if (res && res.ok) return res.ref;
  } catch {
    // Missing, blocked or corrupted storage: use the default
  }
  return { ...DEFAULT_RADAR_REF };
}

export function saveRadarReference(storage, ref) {
  try {
    if (ref) storage.setItem(RADAR_REF_STORAGE_KEY, JSON.stringify(ref));
    else storage.removeItem(RADAR_REF_STORAGE_KEY);
  } catch {
    // Storage blocked: the reference lasts until the page is closed
  }
}
