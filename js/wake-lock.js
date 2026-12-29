// Keeps the computer and its screen awake while a radio is being received.

export class WakeLock {
  constructor({ api = globalThis.navigator?.wakeLock, doc = globalThis.document } = {}) {
    this._api = api;
    this._doc = doc;
    this._wanted = false;
    this._lock = null;
    this._asking = false;
    // The browser takes the lock back whenever the page is hidden.
    doc?.addEventListener("visibilitychange", () => this._sync());
  }

  get active() {
    return Boolean(this._lock);
  }

  /** Cheap to call repeatedly. */
  set(wanted) {
    if (wanted === this._wanted) return;
    this._wanted = wanted;
    this._sync();
  }

  async _sync() {
    if (!this._api || this._asking) return;
    if (!this._wanted) {
      const lock = this._lock;
      this._lock = null;
      await lock?.release().catch(() => {});
      return;
    }
    if (this._lock || this._doc.visibilityState !== "visible") return;
    this._asking = true;
    try {
      const lock = await this._api.request("screen");
      this._lock = lock;
      lock.addEventListener("release", () => {
        if (this._lock === lock) this._lock = null;
      });
    } catch {
      // Refused, e.g. low battery: reception goes on, and showing the page again retries
    } finally {
      this._asking = false;
    }
    if (!this._wanted) this._sync(); // changed while asking
  }
}
