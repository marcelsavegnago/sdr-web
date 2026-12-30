// How far aircraft are received in each direction, seen from the reference position.
// Only the farthest distance of each direction is kept, and only in this browser.
import { DEFAULT_RADAR_REF } from "./adsb.js";

export const COVERAGE_STORAGE_KEY = "sdr-web-coverage-v1";
export const SECTORS = 36;
export const SECTOR_DEG = 360 / SECTORS;

const DEG = Math.PI / 180;
const EARTH_KM = 6371;
// Aircraft at 13 km are below the horizon past ~470 km; the rest is for high sites
const MAX_KM = 600;
// Two fixes of an aircraft must be reachable by flying: this rejects wrong positions,
// which would otherwise stay in the chart for good.
const MAX_SPEED_KM_S = 0.45;
const FIX_SLACK_KM = 1;
const CONFIRM_MS = 60_000;
const MAX_PLACES = 5;

export function distanceAndBearing(lat1, lon1, lat2, lon2) {
  const a1 = lat1 * DEG;
  const a2 = lat2 * DEG;
  const dLon = (lon2 - lon1) * DEG;
  const h = Math.sin((a2 - a1) / 2) ** 2 + Math.cos(a1) * Math.cos(a2) * Math.sin(dLon / 2) ** 2;
  const y = Math.sin(dLon) * Math.cos(a2);
  const x = Math.cos(a1) * Math.sin(a2) - Math.sin(a1) * Math.cos(a2) * Math.cos(dLon);
  return { km: 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h))), bearing: (Math.atan2(y, x) / DEG + 360) % 360 };
}

export function destination(lat, lon, bearing, km) {
  const a = lat * DEG;
  const b = bearing * DEG;
  const d = km / EARTH_KM;
  const lat2 = Math.asin(Math.sin(a) * Math.cos(d) + Math.cos(a) * Math.sin(d) * Math.cos(b));
  const lon2 = lon * DEG + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(a), Math.cos(d) - Math.sin(a) * Math.sin(lat2));
  return { lat: lat2 / DEG, lon: ((lon2 / DEG + 540) % 360) - 180 };
}

export const isDefaultReference = (ref) => ref.lat === DEFAULT_RADAR_REF.lat && ref.lon === DEFAULT_RADAR_REF.lon;

/** Farthest reception per direction around one place. */
export class Coverage {
  constructor(ref) {
    this.ref = { lat: ref.lat, lon: ref.lon };
    this._fixes = new Map(); // icao -> last position, to confirm the next one
    this.clear();
  }

  clear() {
    this.sectors = Array(SECTORS).fill(null); // { km, altitudeFt, at }
    this.since = null;
  }

  /**
   * Call with an aircraft of AdsbTracker after each frame. Returns its distance when the
   * frame brought a position that agrees with the previous one, null otherwise.
   */
  add(ac, now = ac.lastSeen) {
    const last = this._fixes.get(ac.icao);
    if (ac.lat === null || last?.fixes === ac.fixes) return null;
    this._fixes.set(ac.icao, { lat: ac.lat, lon: ac.lon, fixes: ac.fixes, at: now });
    if (this._fixes.size > 500) this._forget(now);
    if (!last || now - last.at > CONFIRM_MS) return null;
    const moved = distanceAndBearing(last.lat, last.lon, ac.lat, ac.lon).km;
    if (moved > FIX_SLACK_KM + (Math.max(0, now - last.at) / 1000) * MAX_SPEED_KM_S) return null;
    const { km, bearing } = distanceAndBearing(this.ref.lat, this.ref.lon, ac.lat, ac.lon);
    if (km > MAX_KM) return null;
    this.since ??= now;
    const i = Math.floor(bearing / SECTOR_DEG) % SECTORS;
    if (!this.sectors[i] || km > this.sectors[i].km) this.sectors[i] = { km, altitudeFt: ac.altitudeFt, at: now };
    return km;
  }

  _forget(now) {
    for (const [icao, fix] of this._fixes) if (now - fix.at > CONFIRM_MS) this._fixes.delete(icao);
  }

  /** Farthest direction, or null: { index, km, altitudeFt, at }. */
  get farthest() {
    let best = null;
    this.sectors.forEach((s, index) => {
      if (s && (!best || s.km > best.km)) best = { index, ...s };
    });
    return best;
  }

  get heard() {
    return this.sectors.filter(Boolean).length;
  }

  /** Closed outline in degrees, for the maps. */
  outline() {
    if (!this.heard) return [];
    const points = [];
    this.sectors.forEach((s, i) => {
      if (!s) {
        points.push({ ...this.ref });
        return;
      }
      for (let step = 0; step <= 2; step++) {
        points.push(destination(this.ref.lat, this.ref.lon, (i + step / 2) * SECTOR_DEG, s.km));
      }
    });
    return points;
  }

  toJSON() {
    return {
      ref: this.ref,
      since: this.since,
      sectors: this.sectors.map((s) => s && [Math.round(s.km * 10) / 10, s.altitudeFt, s.at]),
    };
  }

  static fromJSON(raw) {
    const valid = (n, max) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= max;
    if (!valid(raw?.ref?.lat, 90) || !valid(raw.ref.lon, 180) || !Array.isArray(raw.sectors) || raw.sectors.length !== SECTORS) return null;
    const out = new Coverage(raw.ref);
    out.sectors = raw.sectors.map((s) =>
      Array.isArray(s) && valid(s[0], MAX_KM) && s[0] >= 0
        ? { km: s[0], altitudeFt: valid(s[1], 200_000) ? s[1] : null, at: valid(s[2], 8.64e15) ? s[2] : 0 }
        : null
    );
    out.since = out.heard && valid(raw.since, 8.64e15) ? raw.since : null;
    return out;
  }
}

/**
 * The charts of the last few places. Distances only make sense around one position, so a
 * new reference gets its own chart, and going back to a place brings its chart back.
 */
export class CoverageStore {
  constructor(storage) {
    this._storage = storage;
    this.places = [];
    this.onMap = true;
    try {
      const saved = JSON.parse(storage.getItem(COVERAGE_STORAGE_KEY));
      this.places = (saved?.places || []).map(Coverage.fromJSON).filter(Boolean).slice(0, MAX_PLACES);
      this.onMap = saved?.onMap !== false;
    } catch {
      // Missing, blocked or corrupted storage: start empty
    }
  }

  /** The chart of this position; moving less than 1 km keeps the current one. */
  at(ref) {
    let place = this.places.find((p) => distanceAndBearing(p.ref.lat, p.ref.lon, ref.lat, ref.lon).km < 1);
    if (place) this.places.splice(this.places.indexOf(place), 1);
    else place = new Coverage(ref);
    this.places.unshift(place); // most recently used first
    return place;
  }

  save() {
    try {
      const places = this.places.filter((p) => p.heard).slice(0, MAX_PLACES);
      this._storage.setItem(COVERAGE_STORAGE_KEY, JSON.stringify({ onMap: this.onMap, places }));
    } catch {
      // Storage blocked: the chart lasts until the page is closed
    }
  }
}

/** No times: along with the altitude, they would help to find the receiver from flight records. */
export function coverageToCsv(coverage, headers) {
  const rows = coverage.sectors.map((s, i) => [i * SECTOR_DEG, (i + 1) * SECTOR_DEG, s ? Math.round(s.km) : "", s?.altitudeFt ?? ""]);
  return [headers, ...rows].map((r) => r.join(",")).join("\r\n");
}
