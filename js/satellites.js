// Satellites: orbital elements, passes over the receiver and Doppler shift.
// The receiver position is only used here: what is asked of CelesTrak is the satellite number.
import { dopplerFactor, ecfToLookAngles, eciToEcf, geodeticToEcf, gstime, json2satrec, propagate } from "../vendor/satellite.js/satellite.js";

const RAD = Math.PI / 180;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const ORBITS_STORAGE_KEY = "sdr-web-orbits-v1";
export const ORBITS_MAX_AGE_MS = 12 * HOUR;
export const ORBITS_RETRY_MS = 2 * HOUR; // CelesTrak asks to stop after an error
export const ORBITS_STALE_MS = 10 * 24 * HOUR; // from the epoch: predictions drift by seconds a day
export const MIN_PASS_ELEVATION = 10; // lower passes are hidden by buildings and hills

const fm = (id, label, freqHz, bandwidthHz = 16_000) => Object.freeze({ id, label, freqHz, mode: "NFM", bandwidthHz });

/**
 * What still transmits and can be heard with a simple antenna, checked in December 2026.
 * id: catalog number. The first channel is the default; `on` satellites start enabled.
 */
export const SATELLITES = Object.freeze([
  {
    id: 25544,
    name: "ISS",
    on: true,
    channels: [
      fm("sstv", "Imagens (SSTV)", 437_550_000),
      fm("voice", "Repetidor de voz", 437_800_000),
      fm("aprs", "APRS", 145_825_000),
      fm("crew", "Astronautas com escolas", 145_800_000),
    ],
  },
  { id: 59051, name: "Meteor-M N2-4", on: true, channels: [fm("lrpt", "Imagens da Terra (LRPT)", 137_900_000, 38_000)] },
  { id: 57172, name: "UmKA-1", on: true, channels: [fm("sstv", "Imagens (SSTV)", 437_625_000)] },
  { id: 27607, name: "SO-50", on: false, channels: [fm("voice", "Repetidor de voz", 436_795_000)] },
  { id: 61781, name: "AO-123", on: false, channels: [fm("voice", "Repetidor de voz", 435_400_000)] },
]);

/** CelesTrak answers with a header line and one line per satellite. Returns null if it is not that. */
export function parseElements(csv, id) {
  const [head, ...rows] = String(csv).trim().split(/\r?\n/).map((line) => line.split(","));
  for (const row of rows) {
    const omm = Object.fromEntries(head.map((key, i) => [key, row[i]]));
    if (Number(omm.NORAD_CAT_ID) === id && toSatrec(omm)) return omm;
  }
  return null;
}

export function toSatrec(omm) {
  try {
    const satrec = json2satrec(omm);
    const at = propagate(satrec, new Date(epochOf(omm)))?.position;
    return satrec.error === 0 && Number.isFinite(at?.x) ? satrec : null;
  } catch {
    return null;
  }
}

export const epochOf = (omm) => Date.parse(omm.EPOCH.endsWith("Z") ? omm.EPOCH : `${omm.EPOCH}Z`);

/** Keeps the orbital elements in this browser and renews them when they get old. */
export class OrbitStore {
  constructor({ storage = null, fetchText, now = () => Date.now() }) {
    Object.assign(this, { storage, fetchText, now });
    this.items = {}; // id -> { omm, at }
    this.failedAt = 0;
    try {
      const saved = JSON.parse(storage.getItem(ORBITS_STORAGE_KEY));
      for (const [id, item] of Object.entries(saved.items)) if (item.at <= now() && toSatrec(item.omm)) this.items[id] = item;
      if (saved.failedAt <= now()) this.failedAt = saved.failedAt;
    } catch {
      // Nothing saved yet, or storage blocked
    }
  }

  get(id) {
    return this.items[id]?.omm ?? null;
  }

  /** Renew what is missing or old. Returns false when the site did not answer as expected. */
  async refresh(ids) {
    if (this._busy) return this._busy;
    const due = ids.filter((id) => !(this.now() - this.items[id]?.at < ORBITS_MAX_AGE_MS));
    if (!due.length) return true;
    if (this.now() - this.failedAt < ORBITS_RETRY_MS) return false;
    this._busy = this._download(due).finally(() => (this._busy = null));
    return this._busy;
  }

  async _download(ids) {
    let ok = true;
    for (const id of ids) {
      try {
        const omm = parseElements(await this.fetchText(`https://celestrak.org/NORAD/elements/gp.php?CATNR=${id}&FORMAT=csv`), id);
        if (!omm) throw new Error("unexpected answer");
        this.items[id] = { omm, at: this.now() };
      } catch {
        ok = false;
        this.failedAt = this.now();
        break;
      }
    }
    try {
      this.storage.setItem(ORBITS_STORAGE_KEY, JSON.stringify({ items: this.items, failedAt: this.failedAt }));
    } catch {
      // Storage blocked: the elements last until the page is closed
    }
    return ok;
  }
}

/** Where the satellite is in the sky, in degrees, and the factor its frequency arrives with. */
export function lookAt(satrec, { lat, lon }, timeMs) {
  const date = new Date(timeMs);
  const eci = propagate(satrec, date);
  if (!eci?.position || !eci.velocity) return null;
  const gmst = gstime(date);
  const place = { latitude: lat * RAD, longitude: lon * RAD, height: 0 };
  const ecf = eciToEcf(eci.position, gmst);
  const { azimuth, elevation, rangeSat } = ecfToLookAngles(place, ecf);
  return {
    azimuth: (azimuth / RAD + 360) % 360,
    elevation: elevation / RAD,
    rangeKm: rangeSat,
    doppler: dopplerFactor(geodeticToEcf(place), ecf, eciToEcf(eci.velocity, gmst)),
  };
}

/** Passes that end after fromMs, the one going on included. */
export function findPasses(satrec, place, fromMs, hours = 24, minElevation = MIN_PASS_ELEVATION) {
  const step = MINUTE / 2;
  const up = (time) => (lookAt(satrec, place, time)?.elevation ?? -90) > 0;
  const crossing = (before, after) => {
    const rising = up(after);
    while (after - before > 500) {
      const middle = (before + after) / 2;
      if (up(middle) === rising) after = middle;
      else before = middle;
    }
    return Math.round(after);
  };
  const passes = [];
  let start = null;
  let peak = null;
  const until = fromMs + hours * HOUR;
  // Begin early enough to find when a pass already going on started
  for (let time = fromMs - 30 * MINUTE, was = up(time); ; time += step) {
    const look = lookAt(satrec, place, time);
    if (!look) break;
    const is = look.elevation > 0;
    if (is && !was) {
      start = crossing(time - step, time);
      peak = null;
    }
    if (is && start !== null && !(peak?.elevation >= look.elevation)) peak = { ...look, time };
    if (!is && was && start !== null) {
      const end = crossing(time - step, time);
      const top = refinePeak(satrec, place, start, peak?.time ?? (start + end) / 2, end);
      if (end > fromMs && start < until && top.elevation >= minElevation) {
        passes.push({
          start,
          end,
          peak: top.time,
          maxElevation: top.elevation,
          startAzimuth: lookAt(satrec, place, start).azimuth,
          peakAzimuth: top.azimuth,
          endAzimuth: lookAt(satrec, place, end).azimuth,
        });
      }
      start = null;
    }
    if (time > until && !is) break;
    if (time > until + HOUR) break; // never sets, as a geostationary one
    was = is;
  }
  return passes;
}

function refinePeak(satrec, place, start, near, end) {
  let low = Math.max(start, near - MINUTE / 2);
  let high = Math.min(end, near + MINUTE / 2);
  const height = (time) => lookAt(satrec, place, time).elevation;
  while (high - low > 500) {
    const third = (high - low) / 3;
    if (height(low + third) < height(high - third)) low += third;
    else high -= third;
  }
  const time = Math.round((low + high) / 2);
  return { ...lookAt(satrec, place, time), time };
}

/** Index of one of the eight directions, from north and clockwise. */
export const compassIndex = (azimuth) => Math.round(azimuth / 45) % 8;

/**
 * Follows one pass: tunes the radio at its start, corrects the Doppler shift while it
 * lasts and gives the radio back as it was. The user always wins: touching the tuning
 * ends it, and that pass is not taken again.
 *
 * radio: { ready(), save(), tune(channel, freqHz), shift(freqHz), holds(channel, freqHz), restore(saved) }
 */
export class PassFollower {
  constructor({ radio, onStart = () => {}, onEnd = () => {} }) {
    Object.assign(this, { radio, onStart, onEnd });
    this.current = null; // { sat, channel, pass, auto, freqHz }
    this._saved = null;
    this._left = new Set(); // passes the user gave up
    this._busy = false;
  }

  /** candidate: { sat, channel, pass, freqAt(ms) }, where freqAt gives the frequency to tune. */
  async start(candidate, now, auto = false) {
    if (this._busy || !this.radio.ready(auto)) return false;
    this._busy = true;
    try {
      this._saved = this.current ? this._saved : this.radio.save();
      const freqHz = candidate.freqAt(now);
      this.current = { ...candidate, auto, freqHz };
      if (!(await this.radio.tune(candidate.channel, freqHz))) {
        this.current = null;
        this._left.add(key(candidate));
        return false;
      }
      this.onStart(this.current);
      return true;
    } finally {
      this._busy = false;
    }
  }

  /** candidates: the passes going on now that may be followed without asking. */
  async tick(now, candidates) {
    if (this._busy) return;
    const cur = this.current;
    if (cur) {
      if (!this.radio.holds(cur.channel, cur.freqHz)) return this._finish("user");
      if (now >= cur.pass.end) return this._finish("over");
      const freqHz = cur.freqAt(now);
      if (freqHz !== cur.freqHz) this.radio.shift((cur.freqHz = freqHz));
      return;
    }
    const next = candidates.find((c) => now >= c.pass.start && now < c.pass.end && !this._left.has(key(c)));
    if (next) await this.start(next, now, true);
  }

  stop() {
    if (this.current) return this._finish("stopped");
  }

  async _finish(reason) {
    const done = this.current;
    this.current = null;
    if (reason !== "over") this._left.add(key(done));
    this.onEnd(done, reason);
    if (reason === "user") return;
    this._busy = true;
    try {
      await this.radio.restore(this._saved);
    } finally {
      this._busy = false;
    }
  }
}

// The elements may be renewed during the pass, which moves its times by a few seconds
const key = ({ sat, pass }) => `${sat.id}-${Math.round(pass.peak / (20 * MINUTE))}`;
