// Searchable log of what the station received, kept on disk by the browser.
import { SYSTEMS, digitalNetworkNames } from "./digital-names.js";
import { dmrNetworkNames } from "./dmr-names.js";
import { formatNumber, t } from "./i18n.js";
import { RecordingStore } from "./recording-store.js";

// Portuguese, translated where they are shown
export const EVENT_TYPES = Object.freeze({
  aircraft: "Avião",
  acars: "ACARS",
  vdl2: "VDL2",
  aprs: "APRS",
  ship: "Navio (AIS)",
  pager: "Pager",
  dmr: "Rádio digital (DMR)",
  p25: "Rádio digital (P25)",
  nxdn: "Rádio digital (NXDN)",
  sonde: "Radiossonda",
  satellite: "Satélite",
  ft8: "Radioamador (FT8)",
  sensor: "Sensor 433 MHz",
  rds: "Emissora FM",
  subtone: "Subtom",
  scanner: "Scanner",
  channel: "Canal vigiado",
  recording: "Gravação",
  radio: "Rádio",
});

export const MAX_EVENTS = 50_000;
const FLUSH_MS = 2000;
const RESCUE_KEY = "sdr-web-events-pending-v1";
const QUIET_MS = 10 * 60_000;

export const createEventStore = () => new RecordingStore("events", { dbName: "sdr-web-events", kinds: ["events"] });

const fold = (text) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export class EventLog {
  constructor({
    store = null,
    rescue = null,
    max = MAX_EVENTS,
    onChange = () => {},
    now = () => Date.now(),
    setTimer = (fn, ms) => setTimeout(fn, ms),
  } = {}) {
    Object.assign(this, { store, rescue, max, onChange, now, setTimer });
    this.items = []; // oldest first
    this.saveFailed = false;
    this._ids = new Set();
    this._dirty = new Set();
    this._writing = new Set();
    this._removed = [];
    this._timer = null;
    this._seq = 0;
  }

  /** Bring back the events of previous visits. */
  async load() {
    if (!this.store) return;
    try {
      const saved = (await this.store.all()).filter((ev) => !this._ids.has(ev.id));
      this.items = [...saved, ...this.items].sort((a, b) => a.at - b.at);
      for (const ev of saved) this._ids.add(ev.id);
      this._prune();
    } catch {
      this.saveFailed = true;
    }
    const rescued = this._rescued();
    for (const ev of rescued) {
      let item = this._ids.has(ev.id) && this.items.find((it) => it.id === ev.id);
      if (item) Object.assign(item, ev); // the copy may be newer than the disk
      else this.items.push((item = ev));
      this._ids.add(ev.id);
      this._save(item);
    }
    if (rescued.length) {
      this.items.sort((x, y) => x.at - y.at);
      this._prune();
    }
    this.onChange();
  }

  /** event: { type, text, detail, freqHz, mode, source }. keep = false leaves it out of the disk. */
  add(event, keep = true) {
    const at = event.at ?? this.now();
    const ev = { ...event, at, id: `${at}-${this._seq++}-${Math.random().toString(36).slice(2, 8)}` };
    this.items.push(ev);
    this._ids.add(ev.id);
    if (keep) this._save(ev);
    this._prune();
    this.onChange();
    return ev;
  }

  update(ev, changes, keep = true) {
    if (!this._ids.has(ev.id)) return; // cleared meanwhile
    Object.assign(ev, changes);
    if (keep) this._save(ev);
    this.onChange();
  }

  _save(ev) {
    if (!this.store) return;
    this._dirty.add(ev);
    this._timer ??= this.setTimer(() => this.flush(), FLUSH_MS);
  }

  _prune() {
    if (this.items.length <= this.max) return;
    // Some slack, so that a full log is not trimmed at every event
    for (const ev of this.items.splice(0, this.items.length - Math.floor(this.max * 0.98))) {
      this._ids.delete(ev.id);
      this._dirty.delete(ev);
      this._removed.push(ev.id);
    }
    if (this.store) this._timer ??= this.setTimer(() => this.flush(), FLUSH_MS);
  }

  /** What closing pages could not be sure to have written to the disk. */
  _rescued() {
    try {
      const list = JSON.parse(this.rescue?.getItem(RESCUE_KEY));
      return Array.isArray(list) ? list.filter((ev) => typeof ev?.id === "string" && Number.isFinite(ev.at) && typeof ev.text === "string") : [];
    } catch {
      return [];
    }
  }

  _setRescued(list) {
    try {
      if (list.length) this.rescue?.setItem(RESCUE_KEY, JSON.stringify(list));
      else this.rescue?.removeItem(RESCUE_KEY);
    } catch {
      // Storage blocked or full: only the copy on the disk is left
    }
  }

  /**
   * The page is closing: a busy browser may drop writes to the disk that are still pending,
   * so they also go to a storage that writes at once. The next visit brings them back.
   */
  closing() {
    const pending = [...this._writing, ...this._dirty];
    if (pending.length) {
      const ids = new Set(pending.map((ev) => ev.id));
      this._setRescued([...this._rescued().filter((ev) => !ids.has(ev.id)), ...pending]);
    }
    return this.flush();
  }

  /** Write what is pending now: also called when the page is being hidden. */
  async flush() {
    clearTimeout(this._timer);
    this._timer = null;
    if (!this.store || (!this._dirty.size && !this._removed.length)) return;
    const events = [...this._dirty];
    const removed = this._removed;
    this._dirty.clear();
    this._removed = [];
    for (const ev of events) this._writing.add(ev);
    const failed = await Promise.all([this.store.putAll(events), this.store.removeAll(removed)]).then(
      () => false,
      () => true
    );
    for (const ev of events) this._writing.delete(ev);
    if (!failed) {
      const rescued = this._rescued();
      const written = new Set(events.map((ev) => ev.id));
      if (rescued.some((ev) => written.has(ev.id))) this._setRescued(rescued.filter((ev) => !written.has(ev.id)));
    }
    if (failed) for (const ev of events) if (this._ids.has(ev.id)) this._dirty.add(ev); // tried again with the next event
    if (failed !== this.saveFailed) {
      this.saveFailed = failed;
      this.onChange();
    }
  }

  async clear() {
    this.items = [];
    this._ids.clear();
    this._dirty.clear();
    this._removed = [];
    this._setRescued([]);
    this.onChange();
    try {
      await this.store?.clear();
    } catch {
      this.saveFailed = true;
      this.onChange();
    }
  }

  /** Newest first. Every word of the query must appear, accents ignored. */
  search({ query = "", type = "", sinceMs = 0 } = {}) {
    const words = fold(query.replaceAll(",", ".")).split(/\s+/).filter(Boolean);
    const out = [];
    for (let i = this.items.length - 1; i >= 0; i--) {
      const ev = this.items[i];
      if (ev.at < sinceMs) break;
      if (type && ev.type !== type) continue;
      if (words.length) {
        const mhz = ev.freqHz ? (ev.freqHz / 1e6).toFixed(3) : "";
        const hay = fold([t(EVENT_TYPES[ev.type] || ""), ev.text, ev.detail, mhz, ev.source].filter(Boolean).join(" ")).replaceAll(",", ".");
        if (!words.every((w) => hay.includes(w))) continue;
      }
      out.push(ev);
    }
    return out;
  }
}

/** Turns decoder output into events. Something heard all the time is logged once per visit. */
export class DecodeEvents {
  constructor(log, { quietMs = QUIET_MS } = {}) {
    this.log = log;
    this.quietMs = quietMs;
    this._seen = new Map(); // key -> { at, ev }
  }

  _sighting(key, event, ctx) {
    const now = this.log.now();
    key = `${ctx.source}|${key}`;
    const seen = this._seen.get(key);
    if (seen && now - seen.at < this.quietMs) {
      seen.at = now;
      return seen.ev;
    }
    if (this._seen.size > 2000) {
      for (const [k, s] of this._seen) if (now - s.at >= this.quietMs) this._seen.delete(k);
    }
    const ev = this._add(event, ctx);
    this._seen.set(key, { at: now, ev });
    return ev;
  }

  _add(event, { freqHz, mode, source, keep }) {
    return this.log.add({ freqHz, mode, source, ...event }, keep);
  }

  /** ctx: { freqHz, mode, source, keep } of the block that was decoded. */
  decoded(d, ctx) {
    for (const f of d.adsbFrames || []) {
      if (!f.icao) continue;
      const ev = this._sighting(`a${f.icao}`, { type: "aircraft", text: f.icao, detail: "" }, ctx);
      const callsign = f.callsign?.trim();
      if (callsign && !ev.detail) this.log.update(ev, { detail: t("Voo {callsign}", { callsign }) }, ctx.keep);
    }
    for (const m of d.acarsMessages || []) {
      this._add({ type: "acars", text: `${m.registration} ${m.flight}`.trim(), detail: `[${m.label}] ${m.text}` }, ctx);
    }
    for (const m of d.vdl2Frames || []) {
      const mhz = `${(m.freqHz / 1e6).toFixed(3)} MHz`;
      if (m.acars) {
        const { registration, flight, label, text } = m.acars;
        this._add({ type: "vdl2", text: `${registration} ${flight}`.trim() || m.from, detail: `${mhz} · [${label}] ${text}` }, ctx);
      } else {
        const who = m.fromKind === "ground" ? t("Estação {address}", { address: m.from }) : m.from;
        this._sighting(`d${m.from}|${m.freqHz}`, { type: "vdl2", text: who, detail: [mhz, ...(m.airports ?? [])].join(" · ") }, ctx);
      }
    }
    for (const p of d.aprsPackets || []) {
      this._add({ type: "aprs", text: `${p.src} → ${p.dst}`, detail: p.info }, ctx);
    }
    for (const m of d.aisMessages || []) {
      const ev = this._sighting(`v${m.mmsi}`, { type: "ship", text: m.name || `MMSI ${m.mmsi}`, detail: m.name ? `MMSI ${m.mmsi}` : "" }, ctx);
      if (m.name && !ev.detail) this.log.update(ev, { text: m.name, detail: `MMSI ${m.mmsi}` }, ctx.keep);
    }
    for (const m of d.pocsagMessages || []) {
      // What pagers receive may be private: the text stays out of the log, which is kept on disk
      const kind = { alpha: t("texto"), numeric: t("números"), tone: t("aviso sem texto") }[m.type];
      this._add({ type: "pager", text: t("Endereço {address}", { address: m.address }), detail: `${kind} · ${m.baud} baud` }, ctx);
    }
    if (d.dmr?.receiving) {
      const { colorCode, freqHz } = d.dmr;
      const names = dmrNetworkNames(d.dmr);
      const ev = this._sighting(`m${colorCode}|${freqHz}`, { type: "dmr", text: t("Código de cor {n}", { n: colorCode }), detail: names }, ctx);
      if (names.length > ev.detail.length) this.log.update(ev, { detail: names }, ctx.keep);
    }
    for (const [system, { status }] of Object.entries(d.digital || {})) {
      if (!status.receiving) continue;
      const names = digitalNetworkNames(system, status);
      const ev = this._sighting(`${system}${status.code}|${status.freqHz}`, { type: system, text: SYSTEMS[system].codeText(status), detail: names }, ctx);
      if (names.length > ev.detail.length) this.log.update(ev, { detail: names }, ctx.keep);
    }
    for (const s of d.sondeFrames || []) {
      const detail = s.altitudeM === undefined ? "RS41" : `RS41 · ${t("{m} m de altitude", { m: formatNumber(Math.round(s.altitudeM)) })}`;
      this._sighting(`w${s.serial}`, { type: "sonde", text: s.serial, detail }, ctx);
    }
    for (const m of d.ft8Messages || []) {
      if (m.from) this._sighting(`h${m.from}|${m.dialHz}`, { type: "ft8", text: m.from, detail: `${m.text} · ${m.snrDb} dB` }, ctx);
    }
    for (const p of d.ismPackets || []) {
      const hum = p.humidity == null ? "" : ` · ${p.humidity} %`;
      const detail = `${formatNumber(Number(p.tempC), 1, 1)} °C${hum}${p.batteryOk ? "" : ` · ${t("bateria baixa")}`}`;
      this._sighting(`s${p.key}`, { type: "sensor", text: `${p.protocol} ID ${p.id} ${t("canal {n}", { n: p.channel })}`, detail }, ctx);
    }
    if (d.rds?.pi && d.rds.synced !== false) {
      const { pi } = d.rds;
      const ps = (d.rds.ps || "").trim();
      const ev = this._sighting(`r${pi}|${ctx.freqHz}`, { type: "rds", text: ps || `PI ${pi}`, detail: ps ? `PI ${pi}` : "" }, ctx);
      // The name arrives two letters at a time: keep the most complete one
      const letters = (s) => s.replaceAll(" ", "").length;
      if (ps && (!ev.detail || letters(ps) > letters(ev.text))) {
        this.log.update(ev, { text: ps, detail: `PI ${pi}` }, ctx.keep);
      }
    }
  }

  subtone(sub, ctx) {
    if (sub?.type && sub.stable !== false) this._sighting(`t${sub.label}|${ctx.freqHz}`, { type: "subtone", text: sub.label }, ctx);
  }
}

/** Spreadsheets run cells that start with these: what came over the air must stay text. */
const cell = (value) => {
  const text = String(value ?? "");
  return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;
};

export function eventsToCsv(events) {
  const rows = events.map((ev) =>
    [new Date(ev.at).toISOString(), t(EVENT_TYPES[ev.type] || ev.type), ev.freqHz ? (ev.freqHz / 1e6).toFixed(6) : "", ev.mode, ev.text, ev.detail, ev.source]
      .map(cell)
      .join(",")
  );
  return [t("data_utc,tipo,mhz,modo,evento,detalhe,receptor"), ...rows].join("\r\n");
}
