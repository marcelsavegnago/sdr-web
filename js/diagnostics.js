// Reception health: counts the samples lost between the antenna and the DSP.
//
// Three sources, from the most to the least precise:
//  - blocks discarded here because the DSP was late (exact);
//  - overruns reported by the HackRF firmware (exact count, unknown total size);
//  - samples that should have arrived by now and did not (estimated from the clock).

const WINDOW_MS = 5000;
// USB queues hold up to ~0.38 s, so a smaller delay is not a loss yet.
const LATE_SEC = 0.4;
// Radio and computer clocks differ by a few dozen ppm: that is not a loss either.
const CLOCK_TOLERANCE = 200e-6;

export class RxMonitor {
  constructor({ now = () => performance.now(), onLoss = () => {} } = {}) {
    this._now = now;
    this.onLoss = onLoss;
    this.reset(0, false);
  }

  /** timed: the source is a real radio, whose samples must keep up with the clock. */
  reset(sampleRate, timed) {
    this.timed = timed;
    this.startedAt = this._now();
    this.stoppedAt = null;
    this.receivedPairs = 0;
    this.droppedPairs = 0;
    this.dropEvents = 0;
    this.latePairs = 0;
    this.lateEvents = 0;
    this.overruns = 0;
    this.longestOverrunBytes = 0;
    this._dropping = false;
    this._firmwareCount = 0;
    this.restartClock(sampleRate);
  }

  /** Call when the sample rate changes: the expected count starts over. */
  restartClock(sampleRate) {
    this.sampleRate = sampleRate;
    this._t0 = null;
    this._count = 0;
    this._baseline = null;
  }

  stop() {
    if (this.stoppedAt === null) this.stoppedAt = this._now();
  }

  addBlock(pairs) {
    const t = this._now();
    this.receivedPairs += pairs;
    if (this._t0 === null) {
      this._t0 = t; // this first block was captured before the clock started
      this._windowStart = t;
      this._windowMin = Infinity;
      return;
    }
    this._count += pairs;
    this._windowMin = Math.min(this._windowMin, this._behind(t));
    this.tick(t);
  }

  _behind(t) {
    return ((t - this._t0) / 1000) * this.sampleRate - this._count;
  }

  /** Also call it periodically, so that a radio that went silent is noticed. */
  tick(t = this._now()) {
    if (this._t0 === null || this.stoppedAt !== null || t - this._windowStart < WINDOW_MS) return;
    const behind = Math.min(this._windowMin, this._behind(t));
    const slack = ((t - this._windowStart) / 1000) * this.sampleRate * CLOCK_TOLERANCE;
    this._windowStart = t;
    this._windowMin = Infinity;
    if (!this.timed) return;
    if (this._baseline === null || behind < this._baseline + slack) {
      this._baseline = behind;
      return;
    }
    this._baseline += slack;
    const late = behind - this._baseline;
    if (late < this.sampleRate * LATE_SEC) return;
    this._baseline = behind;
    this.latePairs += Math.round(late);
    this.lateEvents++;
    this.onLoss(`${(late / this.sampleRate).toFixed(2)} s de sinal não chegou do rádio`);
  }

  /** The DSP was busy and this block was discarded. Consecutive ones are a single event. */
  dropped(pairs) {
    this.droppedPairs += pairs;
    if (!this._dropping) this.dropEvents++;
    this._dropping = true;
  }

  accepted() {
    this._dropping = false;
  }

  /** Firmware counters, cumulative since reception started. */
  firmware({ overruns, longestBytes }) {
    // The firmware starts over when reception restarts.
    const added = overruns >= this._firmwareCount ? overruns - this._firmwareCount : overruns;
    this._firmwareCount = overruns;
    if (!added) return;
    this.overruns += added;
    this.longestOverrunBytes = Math.max(this.longestOverrunBytes, longestBytes);
    this.onLoss(`${added} estouro(s) de buffer informado(s) pelo HackRF`);
  }

  get events() {
    // An overrun usually also shows up as late samples: do not count it twice.
    return this.dropEvents + Math.max(this.overruns, this.lateEvents);
  }

  snapshot() {
    const t = this.stoppedAt ?? this._now();
    const clockSec = this._t0 === null ? 0 : (t - this._t0) / 1000;
    const expected = this.receivedPairs + this.latePairs;
    return {
      elapsedSec: (t - this.startedAt) / 1000,
      sampleRate: this.sampleRate,
      measuredRate: clockSec >= 5 ? this._count / clockSec : null,
      receivedPairs: this.receivedPairs,
      droppedPairs: this.droppedPairs,
      dropEvents: this.dropEvents,
      latePairs: this.latePairs,
      lateEvents: this.lateEvents,
      overruns: this.overruns,
      longestOverrunBytes: this.longestOverrunBytes,
      events: this.events,
      lossPct: expected ? (100 * (this.droppedPairs + this.latePairs)) / expected : 0,
    };
  }
}

const pt = (n, digits = 0) => n.toLocaleString("pt-BR", { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** One line about a stretch of reception, from RxMonitor.snapshot(). */
export function summaryText(s) {
  const min = Math.floor(s.elapsedSec / 60);
  const time = min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : min ? `${min} min` : `${Math.floor(s.elapsedSec)} s`;
  const ms = (pairs) => pt((1000 * pairs) / s.sampleRate);
  const losses = [];
  if (s.dropEvents) losses.push(`${ms(s.droppedPairs)} ms descartados no computador em ${s.dropEvents} falha(s)`);
  if (s.lateEvents) losses.push(`cerca de ${ms(s.latePairs)} ms perdidos no USB em ${s.lateEvents} falha(s)`);
  if (s.overruns) losses.push(`${s.overruns} estouro(s) no HackRF`);
  const rate = s.measuredRate ? `, a ${pt(s.measuredRate / 1e6, 3)} MSPS` : "";
  return `${time} de recepção${rate}, ${losses.join(", ") || "sem perdas"}`;
}
