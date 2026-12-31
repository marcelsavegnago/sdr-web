// Automatic hunt: hops between the places where something is likely, sweeps the rest, stops at
// what stands out for the decoders to try, and keeps what was found grouped by kind.
import { SweepController, bandOf, buildSignalList, planSweep, suggestMode } from "./sweep.js";

export const HUNT_RATE = 2_000_000; // of the visits: what ADS-B needs, and light for the computer
const SWEEP_OPTIONS = { dwellMs: 350, thresholdDb: 10 };
const SETTLE_MS = 250; // after tuning: blocks of the previous frequency are still on their way
const QUIET_MS = 2_500; // on a channel that stays silent
const LINGER_MS = 2_500; // after something was decoded, for the rest of its data
const CANDIDATE_MS = 6_000;
const MAX_VISITS = 10; // after each sweep
const MAX_FM_VISITS = 6;
const FRESH_MS = 10 * 60_000; // decoded so recently that it needs no other visit
const SAME_CHANNEL_HZ = 7_000;
const FM_STEP_HZ = 100_000;
const CHANNEL_HZ = 5_000; // narrower than this is a bare carrier
const NARROW_HZ = 50_000;
const FM_ABOVE_DB = 15;

/** Where to look first: common signals that the app decodes. They use the whole time, because they come in bursts. */
export const PLACES = Object.freeze([
  { freqHz: 1_090_000_000, mode: "AM", bandwidthHz: 8_000, ms: 8_000, highGain: true },
  { freqHz: 145_570_000, mode: "NFM", bandwidthHz: 12_500, ms: 8_000 },
  { freqHz: 161_975_000, mode: "NFM", bandwidthHz: 25_000, ms: 8_000 },
  { freqHz: 136_975_000, mode: "AM", bandwidthHz: 20_000, ms: 8_000 },
  { freqHz: 131_550_000, mode: "AM", bandwidthHz: 8_000, ms: 8_000 },
  { freqHz: 433_920_000, mode: "AM", bandwidthHz: 20_000, ms: 10_000 },
]);

const FM_RANGE = [87_500_000, 108_000_000];
/** One round. Null is the visit to the places. */
export const ROUND = Object.freeze([FM_RANGE, null, [108_000_000, 300_000_000], [300_000_000, 1_000_000_000], [30_000_000, 87_500_000]]);

const CERTAINTY = { unknown: 0, probable: 1, confirmed: 2 };
/** Kinds whose items are channels: at one frequency, the surest explanation wins. */
const CHANNEL_KINDS = new Set(["aviation", "marine", "ham", "analog", "dmr", "p25", "nxdn", "pager", "unknown"]);

/** What was found: one entry for each kind, with its items (stations, aircraft, channels...). */
export class Findings {
  constructor() {
    this.kinds = new Map(); // kind -> { kind, certainty, items: Map(id -> item) }
  }

  get size() {
    return this.kinds.size;
  }

  clear() {
    this.kinds.clear();
  }

  /** Channel already listed near this frequency: { kind, item } or null. */
  channelAt(freqHz) {
    let best = null;
    for (const kind of CHANNEL_KINDS) {
      for (const item of this.kinds.get(kind)?.items.values() ?? []) {
        const off = Math.abs(item.freqHz - freqHz);
        if (off <= SAME_CHANNEL_HZ && off < (best?.off ?? Infinity)) best = { off, kind, item };
      }
    }
    return best;
  }

  /**
   * item: { id?, freqHz, name?, ... }. A channel needs no id. seen: counts as one more time on the air,
   * which must be false for the other blocks of the same visit.
   */
  add(kind, certainty, item, now, seen = true) {
    let id = item.id;
    let old = this.kinds.get(kind)?.items.get(id);
    if (CHANNEL_KINDS.has(kind)) {
      const there = this.channelAt(item.freqHz);
      if (there && there.kind !== kind) {
        // A sweep that only sees the channel again does not undo what a decoder told,
        // and the data of a digital radio may look like a subtone for a moment
        if (CERTAINTY[there.item.certainty] >= CERTAINTY[certainty] && (certainty !== "confirmed" || kind === "analog")) {
          return this._see(there.item, now, seen);
        }
        this._remove(there.kind, there.item.id);
      }
      old = there?.item;
      id = old?.id ?? `${item.freqHz}`;
    }
    const known = Object.fromEntries(Object.entries(item).filter(([, v]) => v !== undefined && v !== ""));
    const next = { count: 0, firstAt: now, ...old, ...known, id };
    if (!old || CERTAINTY[certainty] >= CERTAINTY[old.certainty]) next.certainty = certainty;
    if (old && CHANNEL_KINDS.has(kind)) next.freqHz = old.freqHz;
    this._see(next, now, seen || !old);
    let entry = this.kinds.get(kind);
    if (!entry) this.kinds.set(kind, (entry = { kind, items: new Map() }));
    entry.items.set(id, next);
    return next;
  }

  _see(item, now, seen) {
    if (seen) item.count++;
    item.lastAt = now;
    return item;
  }

  _remove(kind, id) {
    const entry = this.kinds.get(kind);
    entry?.items.delete(id);
    if (entry && !entry.items.size) this.kinds.delete(kind);
  }

  certaintyOf(kind) {
    const all = [...(this.kinds.get(kind)?.items.values() ?? [])].map((i) => i.certainty);
    return ["confirmed", "probable"].find((c) => all.includes(c)) ?? "unknown";
  }
}

/** What the decoders read in one block: [{ kind, ...item }]. Only technical data of the networks of other people. */
export function readDecoded(d, metrics, visit) {
  const at = { freqHz: visit.freqHz, mode: visit.mode, bandwidthHz: visit.bandwidthHz };
  const out = [];
  if (!d) return out;
  for (const f of d.adsbFrames ?? []) if (f.icao) out.push({ kind: "aircraft", ...at, id: f.icao, name: f.callsign?.trim() });
  for (const m of d.acarsMessages ?? []) out.push({ kind: "airdata", ...at, id: "acars", system: "ACARS" });
  for (const m of d.vdl2Frames ?? []) out.push({ kind: "airdata", ...at, id: "vdl2", system: "VDL2" });
  for (const p of d.aprsPackets ?? []) out.push({ kind: "aprs", ...at, id: p.src, name: p.src });
  for (const m of d.aisMessages ?? []) out.push({ kind: "ship", ...at, id: m.mmsi, name: m.name?.trim() });
  for (const p of d.ismPackets ?? []) out.push({ kind: "sensor", ...at, id: p.key, name: p.protocol, tempC: Number(p.tempC) });
  for (const s of d.sondeFrames ?? []) out.push({ kind: "sonde", ...at, id: s.serial, name: s.serial, altitudeM: s.altitudeM });
  if (d.pocsagMessages?.length) out.push({ kind: "pager", ...at });
  if (d.dmr?.receiving) out.push({ kind: "dmr", ...at, code: d.dmr.colorCode });
  for (const [system, { status }] of Object.entries(d.digital ?? {})) {
    if (status.receiving && status.code !== null) out.push({ kind: system, ...at, code: status.code });
  }
  if (d.rds?.pi && d.rds.synced !== false) out.push({ kind: "fm", ...at, id: fmId(visit.freqHz), name: d.rds.ps?.trim() });
  const sub = metrics?.subtone;
  // The digital systems come first: their data may look like a subtone
  if (sub?.type && sub.stable !== false && !out.length) out.push({ kind: "analog", ...at, subtone: sub.label });
  return out;
}

const fmChannel = (hz) => Math.round(hz / FM_STEP_HZ) * FM_STEP_HZ;
const fmId = (hz) => `${fmChannel(hz)}`;
const width = (s) => s.highHz - s.lowHz;
const inBand = (hz, ...bands) => bands.includes(bandOf(hz));

/** What a signal of the sweep probably is, by its band and its shape, before any visit. Null: nothing to say. */
export function guessFromSweep(s) {
  const at = { freqHz: Math.round(s.freqHz), lowHz: s.lowHz, highHz: s.highHz, aboveDb: s.aboveDb };
  if (s.kind === "wide") {
    if (inBand(s.freqHz, "telefonia celular")) return { kind: "cell", ...at, id: `${Math.round(s.freqHz / 10e6)}` };
    if (inBand(s.freqHz, "TV digital")) return { kind: "tv", ...at, id: `${Math.floor((s.freqHz - 470e6) / 6e6)}` };
    return null;
  }
  if (s.kind === "group") return inBand(s.freqHz, "uso livre") ? { kind: "wireless", ...at, id: `${Math.round(s.freqHz / 20e6)}` } : null;
  if (s.kind === "signal" && inBand(s.freqHz, "rádio FM") && !s.brief && width(s) >= NARROW_HZ && s.aboveDb >= FM_ABOVE_DB) {
    const freqHz = fmChannel(s.freqHz);
    return { kind: "fm", ...at, id: fmId(freqHz), freqHz, mode: "WFM", bandwidthHz: 180_000 };
  }
  return null;
}

/** Kind of a channel that was heard and not decoded. lively: it came and went, as a conversation does. */
export function guessFromVisit(freqHz, lively) {
  if (inBand(freqHz, "radioamador")) return "ham";
  if (lively && inBand(freqHz, "aviação")) return "aviation";
  if (lively && inBand(freqHz, "marítimo")) return "marine";
  return "unknown";
}

/** Is it worth stopping there? The bands of cell phones and TV have nothing that this app decodes. */
export function isCandidate(s) {
  if (s.kind !== "signal" || inBand(s.freqHz, "telefonia celular", "TV digital", "rádio FM")) return false;
  if (width(s) > NARROW_HZ) return false;
  // Between two sentences, an aircraft or a tower may be a bare carrier; a steady one is usually interference
  return width(s) >= CHANNEL_HZ || (s.brief && inBand(s.freqHz, "aviação"));
}

/**
 * radio: { save(), begin(), tune(visit), end(saved, restore), limits(), sweepRate() }; tune resolves to false
 * when something else took the radio. sweepRadio: the one of SweepController.
 */
export class Hunter {
  constructor({ radio, sweepRadio, now = () => performance.now(), clock = () => Date.now(), onChange = () => {}, onError = () => {} }) {
    Object.assign(this, { radio, now, clock, onChange, onError });
    this.findings = new Findings();
    this.visits = new Map(); // channel -> times visited
    this.hidden = 0; // probable interference in the last sweep of each range
    this._hiddenBy = new Map();
    this.running = false;
    this.saved = null; // the user's tuning, while the hunt has the radio
    this.visit = null; // the channel being listened to
    this.range = null; // the range being swept
    this.round = 0;
    this.startedAt = 0;
    this._ending = null;
    this.sweep = new SweepController({
      radio: sweepRadio,
      onChange: () => {
        if (!this.sweep.active) this._swept?.();
        this.onChange();
      },
      onError: (err) => (this._error = err),
    });
  }

  /** While true, the radio belongs to the hunt. */
  get active() {
    return this.running || this._ending !== null;
  }

  clear() {
    this.findings.clear();
    this.visits.clear();
    this._hiddenBy.clear();
    this.hidden = 0;
    this.onChange();
  }

  /** Resolves when the hunt has the radio; the rounds go on until stop(). */
  async start() {
    if (this.active) return false;
    Object.assign(this, { running: true, saved: this.radio.save(), round: 0, startedAt: this.clock(), _error: null });
    this.onChange();
    try {
      await (this._work = this.radio.begin());
    } catch (err) {
      this._fail(err);
      return false;
    }
    if (this.running) this._loop = this._rounds();
    return this.running;
  }

  /** restore: go back to the user's channel. False when the user has just chosen another one. */
  stop({ restore = true } = {}) {
    if (this._ending) return this._ending;
    if (!this.running) return Promise.resolve();
    this.running = false;
    const { saved } = this;
    this._leave?.();
    this._ending = Promise.resolve(this.sweep.stop())
      .then(() => this._work)
      .catch(() => {})
      .then(() => this.radio.end(saved, restore))
      .catch((err) => this.onError(err))
      .finally(() => {
        Object.assign(this, { _ending: null, saved: null, visit: null, range: null });
        this.onChange();
      });
    this.onChange();
    return this._ending;
  }

  async _fail(err) {
    if (!this.running) return;
    await this.stop();
    this.onError(err);
  }

  async _rounds() {
    try {
      while (this.running) {
        this.round++;
        let worked = false;
        for (const range of ROUND) {
          if (!this.running) return;
          worked = (range ? await this._explore(range) : await this._places()) || worked;
        }
        if (this.running && !worked) throw this._error ?? new Error("no range");
      }
    } catch (err) {
      await this._fail(err);
    }
  }

  async _places() {
    const [min, max] = this.radio.limits();
    let worked = false;
    for (const place of PLACES) {
      if (!this.running) break;
      if (place.freqHz < min || place.freqHz > max) continue;
      worked = (await this._listen({ ...place, place: true })) !== null || worked;
    }
    return worked;
  }

  async _explore([startHz, endHz]) {
    const [minHz, maxHz] = this.radio.limits();
    const steps = planSweep({ startHz, endHz, sampleRate: this.radio.sweepRate(), minHz, maxHz });
    if (!steps.length) return false;
    Object.assign(this, { visit: null, range: [startHz, endHz] });
    const swept = new Promise((resolve) => (this._swept = resolve));
    await this.sweep.start(steps, SWEEP_OPTIONS);
    if (this.sweep.active) await swept;
    if (!this.running) return false;
    if (!this.sweep.completed) throw this._error ?? new Error("sweep");
    this.range = null;
    const signals = buildSignalList(this.sweep.results, { clockHz: this.radio.clockHz?.() ?? 0 });
    for (const visit of this.study(signals, startHz)) {
      if (!this.running) return true;
      await this._listen(visit);
    }
    return true;
  }

  /** Notes what the sweep tells by itself and chooses the channels to visit, the least visited first. */
  study(signals, rangeKey = 0) {
    const now = this.clock();
    const visits = [];
    let hidden = 0;
    for (const s of signals) {
      const guess = guessFromSweep(s);
      if (guess) {
        const { kind, ...item } = guess;
        const found = this.findings.add(kind, "probable", item, now);
        if (kind === "fm" && !found.name) visits.push({ freqHz: item.freqHz, mode: "WFM", bandwidthHz: 180_000, ms: CANDIDATE_MS, aboveDb: s.aboveDb, brief: false });
        continue;
      }
      if (!isCandidate(s)) {
        if (s.kind !== "wide" && s.kind !== "group") hidden++;
        continue;
      }
      const known = this.findings.channelAt(s.freqHz)?.item;
      if (known) this.findings._see(known, now, true);
      if (known?.certainty === "confirmed" && now - known.decodedAt < FRESH_MS) continue;
      if (PLACES.some((p) => Math.abs(p.freqHz - s.freqHz) <= SAME_CHANNEL_HZ)) continue;
      visits.push({
        freqHz: known?.freqHz ?? Math.round(s.freqHz / 500) * 500,
        mode: suggestMode(s),
        bandwidthHz: inBand(s.freqHz, "aviação") ? 8_000 : width(s) > 16_000 ? 20_000 : 12_500,
        ms: CANDIDATE_MS,
        aboveDb: s.aboveDb,
        brief: s.brief,
        widthHz: width(s),
      });
    }
    this._hiddenBy.set(rangeKey, hidden);
    this.hidden = [...this._hiddenBy.values()].reduce((a, b) => a + b, 0);
    const times = (v) => this.visits.get(this._channel(v.freqHz)) ?? 0;
    return visits.sort((a, b) => times(a) - times(b) || a.brief - b.brief || b.aboveDb - a.aboveDb).slice(0, rangeKey === FM_RANGE[0] ? MAX_FM_VISITS : MAX_VISITS);
  }

  _channel(freqHz) {
    return Math.round(freqHz / (2 * SAME_CHANNEL_HZ));
  }

  /** Stops at a channel. Resolves to true when something was decoded, or null when it was not heard. */
  async _listen(visit) {
    const v = { ...visit, seen: new Set(), at: null, decodedAt: null, open: 0, closed: 0 };
    Object.assign(this, { visit: v, range: null });
    this.onChange();
    const key = this._channel(v.freqHz);
    this.visits.set(key, (this.visits.get(key) ?? 0) + 1);
    const tuned = await (this._work = this.radio.tune(v));
    if (!tuned || !this.running) return null;
    const over = new Promise((resolve) => (this._leave = resolve));
    v.at = this.now();
    await over;
    this._leave = null;
    if (!this.running) return null;
    if (v.decodedAt === null && !v.place && v.mode !== "WFM" && v.open) {
      const kind = guessFromVisit(v.freqHz, v.brief || v.closed > 0);
      const { freqHz, mode, bandwidthHz, widthHz } = v;
      this.findings.add(kind, kind === "unknown" ? "unknown" : "probable", { freqHz, mode, bandwidthHz, widthHz }, this.clock());
    }
    this.onChange();
    return v.decodedAt !== null;
  }

  /** One block of the channel being visited. */
  observe(decoded, metrics) {
    const v = this.visit;
    if (!this.running || !v || v.at === null) return;
    const now = this.now();
    const elapsed = now - v.at;
    if (elapsed < SETTLE_MS) return;
    if (metrics?.squelchOpen) v.open++;
    else v.closed++;
    const found = readDecoded(decoded, metrics, v);
    for (const { kind, ...item } of found) {
      const key = `${kind}|${item.id ?? ""}`;
      const clock = this.clock();
      this.findings.add(kind, "confirmed", { ...item, decodedAt: clock }, clock, !v.seen.has(key));
      v.seen.add(key);
    }
    if (found.length) {
      v.decodedAt ??= now;
      this.onChange();
    }
    const waitingName = v.mode === "WFM" && !this.findings.kinds.get("fm")?.items.get(fmId(v.freqHz))?.name;
    const enough = v.decodedAt !== null && !v.place && !waitingName && now - v.decodedAt >= LINGER_MS;
    const silent = !v.place && !v.open && v.decodedAt === null && elapsed >= QUIET_MS;
    if (elapsed >= v.ms || enough || silent) this._leave?.();
  }
}
