// Automatic Memory & Range Scanner Controller with Squelch Hold, Skip & Hit Log
import { formatNumber, t } from "./i18n.js";

export class ScannerController {
  constructor(callbacks = {}) {
    this.callbacks = {
      onTune: callbacks.onTune || (() => {}),
      onStateChange: callbacks.onStateChange || (() => {}),
      onHit: callbacks.onHit || (() => {}),
      onRecordStart: callbacks.onRecordStart || (() => {}),
      onRecordStop: callbacks.onRecordStop || (() => {}),
    };
    this.nowFn = callbacks.nowFn || (() => Date.now());

    this.config = {
      mode: "memories", // "memories" | "range"
      group: "ALL",
      startHz: 144_000_000,
      endHz: 148_000_000,
      stepHz: 25_000,
      rangeMode: "NFM",
      dwellMs: 900,
      holdMs: 3_000,
      autoRecord: false,
      minSnrDb: 12,
      maxHoldSec: 15,
      settleMs: 80,
      cooldownMs: 60_000,
      confirmMs: 150,
    };

    this.running = false;
    this.state = "idle"; // "idle" | "scanning" | "holding"
    this._channels = [];
    this._index = -1;
    this._enteredAt = 0;
    this._activeHit = null;
    this._squelchClosedAt = null;
    this._recordingForHit = false;
    this._skipped = new Map(); // key -> { key, freqHz, mode, name }
    this._cooldowns = new Map(); // key -> expiresAt
    this._waitingCooldown = false;
    this._confirmStartedAt = null;
    this._confirmPeakSnrDb = 0;
    this._expectedTuneSeq = null;
    this._holdStartedAt = 0;
    this.hits = [];
    this._hitSeq = 0;
  }

  configure(partial = {}) {
    if (partial.mode === "memories" || partial.mode === "range") {
      this.config.mode = partial.mode;
    }
    if (typeof partial.group === "string") {
      this.config.group = partial.group;
    }
    if (Number.isFinite(partial.startHz)) {
      this.config.startHz = Math.max(1_000_000, Math.round(partial.startHz));
    }
    if (Number.isFinite(partial.endHz)) {
      this.config.endHz = Math.max(1_000_000, Math.round(partial.endHz));
    }
    if (Number.isFinite(partial.stepHz) && partial.stepHz >= 1_000) {
      this.config.stepHz = Math.round(partial.stepHz);
    }
    if (typeof partial.rangeMode === "string") {
      this.config.rangeMode = partial.rangeMode;
    }
    if (Number.isFinite(partial.dwellMs)) {
      this.config.dwellMs = Math.max(300, Math.min(4_000, Math.round(partial.dwellMs)));
    }
    if (Number.isFinite(partial.holdMs)) {
      this.config.holdMs = Math.max(1_000, Math.min(15_000, Math.round(partial.holdMs)));
    }
    if (typeof partial.autoRecord === "boolean") {
      this.config.autoRecord = partial.autoRecord;
    }
    if (Number.isFinite(partial.minSnrDb)) {
      this.config.minSnrDb = Math.max(0, Math.min(40, partial.minSnrDb));
    }
    if (Number.isFinite(partial.maxHoldSec)) {
      this.config.maxHoldSec = Math.max(0, Math.min(600, partial.maxHoldSec));
    }
    if (Number.isFinite(partial.cooldownMs)) {
      this.config.cooldownMs = Math.max(0, Math.round(partial.cooldownMs));
    }
    if (Number.isFinite(partial.confirmMs)) {
      this.config.confirmMs = Math.max(0, Math.round(partial.confirmMs));
    }
    if (Number.isFinite(partial.settleMs)) {
      this.config.settleMs = Math.max(0, Math.min(1_000, Math.round(partial.settleMs)));
    }
  }

  static metricSnr(metrics = {}) {
    // Prefer the bandwidth-normalized channel SNR when the DSP provides it.
    if (Number.isFinite(metrics.channelSnrDb)) return metrics.channelSnrDb;
    return Number.isFinite(metrics.snrDb) ? metrics.snrDb : null;
  }

  isSignal(metrics = {}) {
    const snrDb = ScannerController.metricSnr(metrics);
    if (snrDb === null) {
      // Backwards compatibility: callers that only provide squelchOpen.
      return Boolean(metrics.squelchOpen);
    }
    if (snrDb < this.config.minSnrDb) return false;
    const squelchDb = Number.isFinite(metrics.squelchDb) ? metrics.squelchDb : null;
    if (
      squelchDb !== null &&
      squelchDb > ScannerController.DEFAULT_RADIO_SQUELCH_DB &&
      metrics.squelchOpen === false
    ) {
      return false;
    }
    return true;
  }

  _channelKey(ch) {
    return `${ch.freqHz}:${ch.mode}`;
  }

  _buildChannels(memories = []) {
    if (this.config.mode === "memories") {
      return memories
        .filter((m) => m.scan && (this.config.group === "ALL" || m.group === this.config.group))
        .map((m) => ({
          freqHz: m.freqHz,
          mode: m.mode,
          bandwidthHz: m.bandwidthHz,
          name: m.name,
          group: m.group,
        }));
    }

    const lo = Math.min(this.config.startHz, this.config.endHz);
    const hi = Math.max(this.config.startHz, this.config.endHz);
    const step = Math.max(1_000, this.config.stepHz);
    const list = [];
    const maxSteps = 2_000;
    for (let f = lo, count = 0; f <= hi && count < maxSteps; f += step, count++) {
      list.push({
        freqHz: f,
        mode: this.config.rangeMode,
        bandwidthHz: null,
        name: `${(f / 1e6).toFixed(4)} MHz`,
        group: "Faixa",
      });
    }
    return list;
  }

  start(memories = []) {
    const channels = this._buildChannels(memories);
    const active = channels.filter((ch) => !this._skipped.has(this._channelKey(ch)));
    if (active.length === 0) {
      return { ok: false, reason: t("Nenhum canal habilitado para varredura.") };
    }
    this._channels = channels;
    this._cooldowns.clear();
    this._waitingCooldown = false;
    this._index = -1;
    this._activeHit = null;
    this._squelchClosedAt = null;
    this._recordingForHit = false;
    this.running = true;
    this.state = "scanning";
    this._advance(this.nowFn());
    return { ok: true, count: active.length };
  }

  stop() {
    if (!this.running) return;
    const now = this.nowFn();
    if (this._activeHit) {
      this._finalizeHit(now);
    }
    this.running = false;
    this.state = "idle";
    this._activeHit = null;
    this._squelchClosedAt = null;
    this._cooldowns.clear();
    this._waitingCooldown = false;
    this._resetConfirmation();
    this._emitState();
  }

  /** Tell the scanner which tuneSeq belongs to the channel it just tuned to. */
  expectTuneSeq(seq) {
    this._expectedTuneSeq = Number.isFinite(seq) ? seq : null;
  }

  getCurrentChannel() {
    if (this._index < 0 || this._index >= this._channels.length) return null;
    return this._channels[this._index];
  }

  getSkipped() {
    return Array.from(this._skipped.values());
  }

  clearSkipped() {
    this._skipped.clear();
    this._cooldowns.clear();
    if (this.running && this._waitingCooldown) {
      this._advance(this.nowFn());
      return;
    }
    this._emitState();
  }

  _resetConfirmation() {
    this._confirmStartedAt = null;
    this._confirmPeakSnrDb = 0;
  }

  _isCoolingDown(ch, now) {
    const key = this._channelKey(ch);
    const until = this._cooldowns.get(key);
    if (until === undefined) return false;
    if (now >= until) {
      this._cooldowns.delete(key);
      return false;
    }
    return true;
  }

  _timeoutCurrent(now, cur) {
    this._finalizeHit(now);
    if (this.config.cooldownMs > 0) {
      this._cooldowns.set(this._channelKey(cur), now + this.config.cooldownMs);
    }
    this._advance(now);
  }

  clearHits() {
    this.hits = [];
    this._emitState();
  }

  skipCurrent() {
    if (!this.running) return false;
    if (this._waitingCooldown) return false;
    const cur = this.getCurrentChannel();
    if (!cur) return false;
    const key = this._channelKey(cur);
    this._skipped.set(key, {
      key,
      freqHz: cur.freqHz,
      mode: cur.mode,
      name: cur.name,
    });
    if (this._activeHit) {
      this._finalizeHit(this.nowFn());
    }
    const moved = this._advance(this.nowFn());
    if (!moved) {
      this.stop();
    }
    return true;
  }

  _advance(now) {
    if (this._channels.length === 0) return false;
    const n = this._channels.length;
    let hasEnabled = false;
    for (let step = 1; step <= n; step++) {
      const nextIdx = (this._index + step) % n;
      const ch = this._channels[nextIdx];
      if (this._skipped.has(this._channelKey(ch))) continue;
      hasEnabled = true;
      if (this._isCoolingDown(ch, now)) continue;
      this._index = nextIdx;
      this._enteredAt = now;
      this._expectedTuneSeq = null;
      this._activeHit = null;
      this._squelchClosedAt = null;
      this._waitingCooldown = false;
      this._resetConfirmation();
      this.state = "scanning";
      this.callbacks.onTune(ch);
      this._emitState();
      return true;
    }
    if (hasEnabled) {
      // Every remaining channel is cooling down. Wait for later ticks and
      // resume automatically when a cooldown expires; never busy-loop.
      this._waitingCooldown = true;
      this._activeHit = null;
      this._squelchClosedAt = null;
      this._resetConfirmation();
      this.state = "scanning";
      this._emitState();
      return true;
    }
    return false;
  }

  _finalizeHit(now) {
    if (!this._activeHit) return;
    const endAt = this._squelchClosedAt || now;
    const durationMs = Math.max(0, endAt - this._activeHit.startedAt);
    const hit = {
      id: ++this._hitSeq,
      timestamp: this._activeHit.startedAt,
      freqHz: this._activeHit.target.freqHz,
      mode: this._activeHit.target.mode,
      name: this._activeHit.target.name,
      group: this._activeHit.target.group,
      peakSnrDb: this._activeHit.peakSnrDb,
      durationMs,
    };
    this.hits.unshift(hit);
    if (this.hits.length > 100) this.hits.length = 100;
    this._activeHit = null;
    this._squelchClosedAt = null;
    if (this._recordingForHit) {
      this._recordingForHit = false;
      this.callbacks.onRecordStop();
    }
    this.callbacks.onHit(hit);
  }

  tick(metrics = {}, nowOverride = null) {
    if (!this.running) return;
    const now = nowOverride !== null ? nowOverride : this.nowFn();
    if (this._waitingCooldown) {
      const ready = this._channels.some(
        (ch) => !this._skipped.has(this._channelKey(ch)) && !this._isCoolingDown(ch, now)
      );
      if (ready) this._advance(now);
      return;
    }

    const cur = this.getCurrentChannel();
    if (!cur) return;

    // Ignore stale DSP results produced before the latest channel hop.
    if (
      Number.isFinite(metrics.tuneSeq) &&
      Number.isFinite(this._expectedTuneSeq) &&
      metrics.tuneSeq !== this._expectedTuneSeq
    ) {
      return;
    }

    const snrMeasured = ScannerController.metricSnr(metrics);
    const snrDb = snrMeasured === null ? 0 : snrMeasured;
    let signal = this.isSignal(metrics);

    // Settle window right after hopping: the DSP/hardware may still be
    // delivering blocks from the previous channel.
    if (!this._activeHit && now - this._enteredAt < this.config.settleMs) {
      return;
    }

    if (signal) {
      if (!this._activeHit) {
        if (this._confirmStartedAt === null) {
          this._confirmStartedAt = now;
          this._confirmPeakSnrDb = snrDb;
        } else if (snrDb > this._confirmPeakSnrDb) {
          this._confirmPeakSnrDb = snrDb;
        }
        if (now - this._confirmStartedAt < this.config.confirmMs) {
          // A signal beginning near the end of the dwell gets time to confirm.
          const maxDwell = Math.max(
            this.config.dwellMs,
            this._confirmStartedAt - this._enteredAt + this.config.confirmMs
          );
          if (now - this._enteredAt >= maxDwell) this._advance(now);
          return;
        }
        const confirmedPeak = Math.max(snrDb, this._confirmPeakSnrDb);
        this._resetConfirmation();
        this._activeHit = {
          startedAt: now,
          peakSnrDb: confirmedPeak,
          target: cur,
        };
        this._holdStartedAt = now;
        this.state = "holding";
        if (this.config.autoRecord) {
          this._recordingForHit = true;
          this.callbacks.onRecordStart(cur);
        }
        this._emitState();
      } else if (snrDb > this._activeHit.peakSnrDb) {
        this._activeHit.peakSnrDb = snrDb;
      }
      this._squelchClosedAt = null;

      if (
        this.config.maxHoldSec > 0 &&
        now - this._holdStartedAt >= this.config.maxHoldSec * 1000
      ) {
        this._timeoutCurrent(now, cur);
      }
      return;
    }

    // No signal
    this._resetConfirmation();
    if (this._activeHit) {
      if (this._squelchClosedAt === null) {
        this._squelchClosedAt = now;
      }
      const heldTooLong =
        this.config.maxHoldSec > 0 &&
        now - this._holdStartedAt >= this.config.maxHoldSec * 1000;
      // A transmission that ended normally does not put its channel on cooldown.
      if (now - this._squelchClosedAt >= this.config.holdMs) {
        this._finalizeHit(now);
        this._advance(now);
      } else if (heldTooLong) {
        this._timeoutCurrent(now, cur);
      }
      return;
    }

    if (now - this._enteredAt >= this.config.dwellMs) {
      this._advance(now);
    }
  }

  processMetrics(metrics = {}, nowOverride = null) {
    return this.tick(metrics, nowOverride);
  }

  getStatus() {
    const cur = this.getCurrentChannel();
    return {
      running: this.running,
      state: this.state,
      mode: this.config.mode,
      currentChannel: cur,
      currentIndex: this._index,
      channelCount: this._channels.length,
      skippedCount: this._skipped.size,
      cooldownCount: Array.from(this._cooldowns.values()).filter((until) => until > this.nowFn()).length,
      waitingCooldown: this._waitingCooldown,
      activePeakSnrDb: this._activeHit ? this._activeHit.peakSnrDb : null,
      hitCount: this.hits.length,
    };
  }

  _emitState() {
    this.callbacks.onStateChange(this.getStatus());
  }
}

ScannerController.DEFAULT_RADIO_SQUELCH_DB = -70;
ScannerController.MAX_RANGE_CHANNELS = 2_000;

/**
 * Strict decimal parser accepting comma or dot as decimal separator.
 * Rejects empty strings, "abc", "118.0.5", "1e3", hex, etc.
 */
export function parseStrictDecimal(raw) {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string") return null;
  const s = raw.trim().replace(",", ".");
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(s)) return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}

/**
 * Validate range-scan inputs (strings from the UI or numbers).
 * startMhz/endMhz in MHz, step in Hz (number or string).
 * Returns { ok: true, startHz, endHz, stepHz, channelCount } or { ok: false, error }.
 */
export function validateScanRange(startMhz, endMhz, step) {
  const start = parseStrictDecimal(startMhz);
  const end = parseStrictDecimal(endMhz);
  const stepVal = parseStrictDecimal(step);
  if (start === null) {
    return { ok: false, error: t("Faixa inválida: início '{value}' não é um número em MHz.", { value: String(startMhz ?? "").trim() }) };
  }
  if (end === null) {
    return { ok: false, error: t("Faixa inválida: fim '{value}' não é um número em MHz.", { value: String(endMhz ?? "").trim() }) };
  }
  if (stepVal === null) {
    return { ok: false, error: t("Faixa inválida: passo '{value}' não é um número.", { value: String(step ?? "").trim() }) };
  }
  for (const [label, v] of [[t("início"), start], [t("fim"), end]]) {
    if (v < 1 || v > 6000) {
      return { ok: false, error: t("Faixa inválida: {label} deve estar entre 1 e 6000 MHz.", { label }) };
    }
  }
  if (start >= end) {
    return { ok: false, error: t("Faixa inválida: o início deve ser menor que o fim.") };
  }
  const stepHz = Math.round(stepVal);
  if (!(stepHz > 0)) {
    return { ok: false, error: t("Faixa inválida: o passo deve ser maior que zero.") };
  }
  const startHz = Math.round(start * 1e6);
  const endHz = Math.round(end * 1e6);
  const channelCount = Math.floor((endHz - startHz) / stepHz) + 1;
  const maxChannels = ScannerController.MAX_RANGE_CHANNELS;
  if (channelCount > maxChannels) {
    return {
      ok: false,
      error: t("Faixa muito grande: {n} canais (máximo {max}). Aumente o passo ou reduza a faixa.", { n: formatNumber(channelCount), max: formatNumber(maxChannels) }),
      channelCount,
    };
  }
  return { ok: true, startHz, endHz, stepHz, channelCount };
}
