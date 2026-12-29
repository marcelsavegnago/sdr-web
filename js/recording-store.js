// Recordings kept on disk by the browser (IndexedDB), so they survive closing the page.
// Nothing leaves this computer: the data belongs to this browser and this site.

const DB_NAME = "sdr-web-recordings";
export const RECORDING_KINDS = Object.freeze(["wav", "iq"]);

const done = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

/** kind: "wav" or "iq". Records need a unique `id`; blobs are stored with them. */
export class RecordingStore {
  constructor(kind, { dbName = DB_NAME, kinds = RECORDING_KINDS, idb = globalThis.indexedDB, storage = globalThis.navigator?.storage } = {}) {
    this.kind = kind;
    this._dbName = dbName;
    this._kinds = kinds;
    this._idb = idb;
    this._storage = storage;
    this._db = null;
  }

  _open() {
    this._db ??= (async () => {
      if (!this._idb) throw new Error("IndexedDB indisponível");
      const request = this._idb.open(this._dbName, 1);
      request.onupgradeneeded = () => {
        for (const kind of this._kinds) request.result.createObjectStore(kind, { keyPath: "id" });
      };
      return done(request);
    })();
    this._db.catch(() => (this._db = null)); // allow another try later
    return this._db;
  }

  async _run(mode, action) {
    const tx = (await this._open()).transaction(this.kind, mode);
    const finished = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = tx.onerror = () => reject(tx.error); // disk full, for example
    });
    finished.catch(() => {}); // the request below may report the same failure first
    const request = action(tx.objectStore(this.kind));
    tx.commit?.(); // do not wait for this page: it may be closing
    const result = await done(request);
    await finished;
    return result;
  }

  all() {
    return this._run("readonly", (store) => store.getAll());
  }

  put(rec) {
    return this.putAll([rec]);
  }

  async putAll(recs) {
    if (!recs.length) return;
    await this._run("readwrite", (store) => recs.map((rec) => store.put(rec)).at(-1));
    // Ask the browser not to evict the data when the disk gets full. It may say no.
    this._storage?.persist?.().catch(() => {});
  }

  remove(id) {
    return this.removeAll([id]);
  }

  async removeAll(ids) {
    if (ids.length) await this._run("readwrite", (store) => ids.map((id) => store.delete(id)).at(-1));
  }

  clear() {
    return this._run("readwrite", (store) => store.clear());
  }
}
