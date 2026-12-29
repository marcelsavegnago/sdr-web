// Finished WAV recordings kept in memory for this session.
// Automatic clips (scanner / squelch) are bounded: past the limit the oldest ones
// are released. Manual recordings are only removed by the user.

export const AUTO_RECORDINGS_MAX_BYTES = 200 * 1024 * 1024;

export class RecordingLibrary {
  constructor({
    maxAutoBytes = AUTO_RECORDINGS_MAX_BYTES,
    revokeUrl = (url) => URL.revokeObjectURL(url),
    onChange = () => {},
  } = {}) {
    this.maxAutoBytes = maxAutoBytes;
    this.revokeUrl = revokeUrl;
    this.onChange = onChange;
    this.items = []; // newest first
    this.discarded = 0;
  }

  get totalBytes() {
    return this.items.reduce((sum, rec) => sum + rec.sizeBytes, 0);
  }

  add(rec) {
    this.items.unshift(rec);
    let autoBytes = 0;
    this.items = this.items.filter((r) => {
      if (r.trigger === "manual") return true;
      autoBytes += r.sizeBytes;
      if (r === rec || autoBytes <= this.maxAutoBytes) return true;
      this.revokeUrl(r.url);
      this.discarded++;
      return false;
    });
    this.onChange();
  }

  remove(id) {
    const rec = this.items.find((r) => r.id === id);
    if (!rec) return false;
    this.items = this.items.filter((r) => r !== rec);
    this.revokeUrl(rec.url);
    this.onChange();
    return true;
  }

  clear() {
    for (const rec of this.items) this.revokeUrl(rec.url);
    this.items = [];
    this.discarded = 0;
    this.onChange();
  }
}
