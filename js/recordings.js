// Finished recordings, newest first: kept in the browser's storage when there is one, in
// memory otherwise. Automatic clips (scanner / squelch) are bounded: past the limit the
// oldest ones are removed. Manual recordings are only removed by the user.

export const AUTO_RECORDINGS_MAX_BYTES = 1024 * 1024 * 1024;

export class RecordingLibrary {
  constructor({
    store = null,
    maxAutoBytes = AUTO_RECORDINGS_MAX_BYTES,
    createUrl = (blob) => URL.createObjectURL(blob),
    revokeUrl = (url) => URL.revokeObjectURL(url),
    onChange = () => {},
  } = {}) {
    this.store = store;
    this.maxAutoBytes = maxAutoBytes;
    this.createUrl = createUrl;
    this.revokeUrl = revokeUrl;
    this.onChange = onChange;
    this.items = [];
    this.discarded = 0;
  }

  get totalBytes() {
    return this.items.reduce((sum, rec) => sum + rec.sizeBytes, 0);
  }

  /** Recordings that will be lost when the page closes. */
  get unsaved() {
    return this.items.filter((r) => !r.saved).length;
  }

  /** Bring back what previous visits saved. */
  async load() {
    if (!this.store) return;
    let saved;
    try {
      saved = await this.store.all();
    } catch {
      return; // no storage: recordings of this visit stay in memory
    }
    const known = new Set(this.items.map((r) => r.id));
    for (const rec of saved) {
      if (!known.has(rec.id)) this.items.push({ ...rec, url: this.createUrl(rec.blob), saved: true });
    }
    this.items.sort((a, b) => b.timestamp - a.timestamp);
    this.onChange();
  }

  /** Resolves when the recording is on disk, or when that failed and it stays in memory. */
  async add(rec) {
    rec.saved = false;
    this.items.unshift(rec);
    let autoBytes = 0;
    for (const r of [...this.items]) {
      if (r.trigger === "manual") continue;
      autoBytes += r.sizeBytes;
      if (r === rec || autoBytes <= this.maxAutoBytes) continue;
      this._drop(r);
      this.discarded++;
    }
    this.onChange();
    if (!this.store) return;
    const { url, saved, ...data } = rec;
    try {
      await this.store.put(data);
    } catch {
      return; // disk full or storage blocked
    }
    rec.saved = true;
    this.onChange();
  }

  _drop(rec) {
    this.items = this.items.filter((r) => r !== rec);
    this.revokeUrl(rec.url);
    this.store?.remove(rec.id).catch(() => {});
  }

  remove(id) {
    const rec = this.items.find((r) => r.id === id);
    if (!rec) return false;
    this._drop(rec);
    this.onChange();
    return true;
  }

  clear() {
    for (const rec of this.items) this._drop(rec);
    this.discarded = 0;
    this.onChange();
  }
}
