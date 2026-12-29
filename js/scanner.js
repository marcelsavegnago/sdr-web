// Automatic Memory & Range Scanner Controller with Squelch Hold, Skip & Hit Log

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
      return { ok: false, reason: "Nenhum canal habilitado para varredura." };
    }
    this._channels = channels;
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
    this._emitState();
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
    this._emitState();
  }

  clearHits() {
    this.hits = [];
    this._emitState();
  }

  skipCurrent() {
    if (!this.running) return false;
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
    for (let step = 1; step <= n; step++) {
      const nextIdx = (this._index + step) % n;
      const ch = this._channels[nextIdx];
      if (!this._skipped.has(this._channelKey(ch))) {
        this._index = nextIdx;
        this._enteredAt = now;
        this._activeHit = null;
        this._squelchClosedAt = null;
        this.state = "scanning";
        this.callbacks.onTune(ch);
        this._emitState();
        return true;
      }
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
    const cur = this.getCurrentChannel();
    if (!cur) return;

    const squelchOpen = Boolean(metrics.squelchOpen);
    const snrDb = Number.isFinite(metrics.snrDb) ? metrics.snrDb : 0;

    if (squelchOpen) {
      if (!this._activeHit) {
        this._activeHit = {
          startedAt: now,
          peakSnrDb: snrDb,
          target: cur,
        };
        this.state = "holding";
        if (this.config.autoRecord) {
          this._recordingForHit = true;
          this.callbacks.onRecordStart(cur);
        }
        this._emitState();
      } else {
        if (snrDb > this._activeHit.peakSnrDb) {
          this._activeHit.peakSnrDb = snrDb;
        }
      }
      this._squelchClosedAt = null;
      return;
    }

    // Squelch closed
    if (this._activeHit) {
      if (this._squelchClosedAt === null) {
        this._squelchClosedAt = now;
      }
      if (now - this._squelchClosedAt >= this.config.holdMs) {
        this._finalizeHit(now);
        this._advance(now);
      }
      return;
    }

    if (now - this._enteredAt >= this.config.dwellMs) {
      this._advance(now);
    }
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
      hitCount: this.hits.length,
    };
  }

  _emitState() {
    this.callbacks.onStateChange(this.getStatus());
  }
}
