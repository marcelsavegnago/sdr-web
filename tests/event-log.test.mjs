import test from "node:test";
import assert from "node:assert/strict";
import { DecodeEvents, EventLog, eventsToCsv } from "../js/event-log.js";

const memoryStore = () => {
  const disk = new Map();
  return {
    disk,
    full: false,
    all: async () => [...disk.values()].map((ev) => ({ ...ev })),
    async putAll(evs) {
      if (this.full) throw new Error("QuotaExceededError");
      for (const ev of evs) disk.set(ev.id, { ...ev });
    },
    removeAll: async (ids) => ids.forEach((id) => disk.delete(id)),
    clear: async () => disk.clear(),
  };
};
const makeLog = (options = {}) => {
  const clock = { t: 1_000_000 };
  const log = new EventLog({ now: () => clock.t, setTimer: () => 1, ...options });
  return { log, clock };
};

test("EventLog keeps events between visits, except those not received by the station", async () => {
  const store = memoryStore();
  const { log, clock } = makeLog({ store });
  const ev = log.add({ type: "aircraft", text: "E48C1A" });
  log.add({ type: "aircraft", text: "DEMO" }, false);
  await log.flush();
  log.update(ev, { detail: "Voo ABC123" });
  await log.flush();
  const next = makeLog({ store }).log;
  clock.t += 1;
  next.add({ type: "radio", text: "Recepção iniciada", at: clock.t }); // before loading ends
  await next.load();
  assert.deepEqual(next.items.map((e) => [e.text, e.detail]), [["E48C1A", "Voo ABC123"], ["Recepção iniciada", undefined]]);
  await next.clear();
  log.update(ev, { detail: "x" });
  assert.equal(store.disk.size, 0);
});

test("Events still being written when the page closes come back in the next visit", async () => {
  const store = memoryStore();
  const kept = new Map();
  const rescue = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) };
  const { log } = makeLog({ store, rescue });
  const plane = log.add({ type: "aircraft", text: "E48C1A" });
  await log.flush();
  const { putAll } = store;
  store.putAll = () => new Promise(() => {}); // the browser never finishes these writes
  log.update(plane, { detail: "Voo ABC123" });
  log.flush();
  log.add({ type: "radio", text: "Página fechada" });
  log.add({ type: "aircraft", text: "DEMO" }, false);
  log.closing();

  store.putAll = putAll;
  const next = makeLog({ store, rescue }).log;
  await next.load();
  const expected = [["E48C1A", "Voo ABC123"], ["Página fechada", undefined]];
  assert.deepEqual(next.items.map((e) => [e.text, e.detail]), expected);
  await next.flush();
  assert.equal(kept.size, 0);
  assert.deepEqual([...store.disk.values()].map((e) => [e.text, e.detail]), expected);
});

test("EventLog reports a full disk and saves later", async () => {
  const store = memoryStore();
  const { log } = makeLog({ store });
  store.full = true;
  log.add({ type: "acars", text: "a" });
  await log.flush();
  assert.equal(log.saveFailed, true);
  store.full = false;
  log.add({ type: "acars", text: "b" });
  await log.flush();
  assert.equal(log.saveFailed, false);
  assert.equal(store.disk.size, 2);
});

test("EventLog drops the oldest events past its limit, on disk too", async () => {
  const store = memoryStore();
  const { log, clock } = makeLog({ store, max: 100 });
  for (let i = 0; i < 1000; i++) {
    clock.t++;
    log.add({ type: "aprs", text: String(i) });
    if (i % 10 === 0) await log.flush();
  }
  await log.flush();
  assert.ok(log.items.length <= 100 && log.items.length >= 98);
  assert.equal(log.items.at(-1).text, "999");
  assert.equal(store.disk.size, log.items.length);
});

test("EventLog search matches every word, ignoring accents, with type and period", () => {
  const { log, clock } = makeLog();
  log.add({ type: "rds", text: "RADIO SÃO JOÃO", freqHz: 92_300_000 });
  clock.t += 5000;
  log.add({ type: "aircraft", text: "E48C1A", detail: "Voo ABC123", freqHz: 1_090_000_000 });
  const texts = (q) => log.search(q).map((e) => e.text);
  assert.deepEqual(texts(), ["E48C1A", "RADIO SÃO JOÃO"]);
  assert.deepEqual(texts({ query: "sao 92,3" }), ["RADIO SÃO JOÃO"]);
  assert.deepEqual(texts({ query: "aviao abc" }), ["E48C1A"]);
  assert.deepEqual(texts({ query: "aviao 92,3" }), []);
  assert.deepEqual(texts({ type: "rds" }), ["RADIO SÃO JOÃO"]);
  assert.deepEqual(texts({ sinceMs: clock.t - 1000 }), ["E48C1A"]);
});

test("An aircraft is one event per visit and gains its callsign later", () => {
  const { log, clock } = makeLog();
  const events = new DecodeEvents(log);
  const ctx = { freqHz: 1_090_000_000, mode: "AM", source: "HackRF One", keep: true };
  const hear = (extra) => events.decoded({ adsbFrames: [{ icao: "E48C1A", ...extra }] }, ctx);
  for (let i = 0; i < 100; i++) {
    clock.t += 60_000; // heard every minute for longer than the quiet time
    hear(i === 5 ? { callsign: "ABC123 " } : {});
  }
  assert.deepEqual(log.items.map((e) => [e.text, e.detail]), [["E48C1A", "Voo ABC123"]]);
  clock.t += 11 * 60_000;
  hear();
  assert.equal(log.items.length, 2);
});

test("A station keeps the most complete name received", () => {
  const { log } = makeLog();
  const events = new DecodeEvents(log);
  const ctx = { freqHz: 99_500_000, mode: "WFM", source: "HackRF One", keep: true };
  for (const ps of ["", "SD", "SD  WE", "SDR WEB", "  R WEB", ""]) {
    events.decoded({ rds: { synced: true, pi: "4B1A", ps } }, ctx);
  }
  assert.deepEqual(log.items.map((e) => [e.text, e.detail]), [["SDR WEB", "PI 4B1A"]]);
});

test("CSV export quotes text and defuses spreadsheet formulas", () => {
  const csv = eventsToCsv([{ at: 0, type: "acars", freqHz: 131_550_000, mode: "AM", text: '=HYPERLINK("x")', detail: "a,b", source: "HackRF One" }]);
  assert.equal(csv.split("\r\n")[1], '"1970-01-01T00:00:00.000Z","ACARS","131.550000","AM","\'=HYPERLINK(""x"")","a,b","HackRF One"');
});
