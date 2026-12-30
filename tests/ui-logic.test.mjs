import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { planTuning, isAdsbFrequency } from "../js/tuning.js";
import { RecordingLibrary } from "../js/recordings.js";
import { loadRadarReference, parseRadarReference, saveRadarReference } from "../js/radar-ref.js";
import { loadSettings, sanitizeSettings, saveSettings } from "../js/settings.js";
import { DEFAULT_RADAR_REF, AdsbTracker, encodeAdsbDf17, parseAdsbFrame } from "../js/adsb.js";
import { MemoryStore } from "../js/memories.js";
import { encodeAx25AprsFrame, parseAprsPosition, parseAx25Frame } from "../js/decoders.js";

const memoryStorage = () => {
  const map = new Map();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
};
const near = (a, b, tol = 1e-3) => assert.ok(Math.abs(a - b) < tol, `${a} vs ${b}`);

test("planTuning tunes the HackRF and the scanner beside the channel, and keeps the center for small moves", () => {
  const base = { centerFreqHz: 100_000_000, sampleRate: 2_000_000, deviceType: "hackrf" };
  assert.deepEqual(planTuning({ ...base, targetHz: 145e6 }), {
    freqHz: 145e6, centerFreqHz: 145_200_000, offsetHz: -200_000, keepCenter: false,
  });
  assert.equal(planTuning({ ...base, deviceType: "rtlsdr", targetHz: 145e6 }).offsetHz, 0);
  assert.equal(planTuning({ ...base, targetHz: 1090e6 }).offsetHz, 0);
  assert.deepEqual(planTuning({ ...base, targetHz: 100_500_000, keepOffset: true }), {
    freqHz: 100_500_000, centerFreqHz: 100e6, offsetHz: 500_000, keepCenter: true,
  });
  assert.equal(planTuning({ ...base, targetHz: 100_900_000, keepOffset: true }).keepCenter, false);
  const scan = planTuning({ ...base, deviceType: "rtlsdr", targetHz: 145e6, fromScanner: true });
  assert.equal(scan.centerFreqHz + scan.offsetHz, 145e6);
  assert.equal(scan.offsetHz, -200_000);
  // No offset for ADS-B or past the top of the tuner range
  assert.equal(planTuning({ ...base, targetHz: 1090e6, fromScanner: true }).offsetHz, 0);
  assert.equal(planTuning({ ...base, deviceType: "rtlsdr", targetHz: 1766e6, fromScanner: true }).offsetHz, 0);
  assert.equal(planTuning({ ...base, targetHz: 10 }).freqHz, 1_000_000);
  assert.ok(isAdsbFrequency(1_090_400_000) && !isAdsbFrequency(1_091_000_000));
});

test("RecordingLibrary bounds automatic clips, keeps manual ones and frees memory", () => {
  const revoked = [];
  const lib = new RecordingLibrary({ maxAutoBytes: 250, revokeUrl: (u) => revoked.push(u) });
  const rec = (id, trigger) => ({ id, trigger, sizeBytes: 100, url: `blob:${id}` });
  lib.add(rec(1, "manual"));
  lib.add(rec(2, "scanner"));
  lib.add(rec(3, "squelch"));
  assert.deepEqual(revoked, []);
  lib.add(rec(4, "scanner"));
  assert.deepEqual(lib.items.map((r) => r.id), [4, 3, 1]);
  assert.deepEqual(revoked, ["blob:2"]);
  assert.equal(lib.discarded, 1);
  assert.equal(lib.remove(1), true);
  assert.equal(lib.remove(1), false);
  lib.clear();
  assert.deepEqual(revoked, ["blob:2", "blob:1", "blob:4", "blob:3"]);
  assert.equal(lib.totalBytes, 0);
});

test("RecordingLibrary restores saved recordings and tells which ones are only in memory", async () => {
  const disk = new Map([["a", { id: "a", trigger: "manual", sizeBytes: 5, timestamp: new Date(1000), blob: "A" }]]);
  let full = false;
  const store = {
    all: async () => [...disk.values()],
    put: async (r) => {
      if (full) throw new Error("QuotaExceededError");
      disk.set(r.id, r);
    },
    remove: async (id) => void disk.delete(id),
  };
  const lib = new RecordingLibrary({ store, createUrl: (b) => `blob:${b}`, revokeUrl: () => {} });
  const rec = (id, ms) => ({ id, trigger: "squelch", sizeBytes: 5, timestamp: new Date(ms), blob: id, url: `blob:${id}` });
  const saving = lib.add(rec("b", 2000)); // before the saved ones are loaded
  assert.equal(lib.unsaved, 1);
  await saving;
  await lib.load();
  assert.deepEqual(lib.items.map((r) => [r.id, r.url, r.saved]), [["b", "blob:b", true], ["a", "blob:A", true]]);
  assert.equal("url" in disk.get("b"), false, "object URLs do not outlive the page");
  full = true;
  await lib.add(rec("c", 3000));
  assert.equal(lib.unsaved, 1);
  lib.remove("a");
  assert.deepEqual([...disk.keys()], ["b"]);
  lib.clear();
  assert.equal(disk.size, 0);
});

test("Radar reference is validated, saved and restored", () => {
  assert.equal(parseRadarReference("91", "0").ok, false);
  assert.equal(parseRadarReference("10", "abc").ok, false);
  assert.equal(parseRadarReference("", "0").ok, false);
  const { ref } = parseRadarReference("38,7742", "-9.1342", " Lisboa ");
  assert.deepEqual(ref, { lat: 38.7742, lon: -9.1342, label: "Lisboa" });
  const storage = memoryStorage();
  assert.deepEqual(loadRadarReference(storage), { ...DEFAULT_RADAR_REF });
  saveRadarReference(storage, ref);
  assert.deepEqual(loadRadarReference(storage), ref);
  saveRadarReference(storage, null);
  assert.deepEqual(loadRadarReference(storage), { ...DEFAULT_RADAR_REF });
});

test("AdsbTracker never places an aircraft from a single ambiguous frame", () => {
  const frame = (lat, lon, isOdd, t) =>
    parseAdsbFrame(encodeAdsbDf17({ icao: "4951CE", kind: "position", lat, lon, altitudeFt: 30_000, isOdd }), t);
  const tracker = new AdsbTracker();
  tracker.update(frame(38.77, -9.13, false, 1_000));
  assert.equal(tracker.getAircraft(1_000)[0].lat, null);
  tracker.update(frame(38.77, -9.13, true, 1_500));
  // Later single frames refine the known position
  tracker.update(frame(38.8, -9.1, false, 20_000));
  const ac = tracker.getAircraft(20_000)[0];
  near(ac.lat, 38.8);
  near(ac.lon, -9.1);
  assert.ok(ac.trail.every((p) => Math.abs(p.lat - 38.78) < 0.1), "trail stays in Lisbon");
});

test("APRS compressed and Mic-E positions match the APRS 1.0.1 examples", () => {
  // Chapter 9: 49 30.00 N, 72 45.00 W
  const comp = parseAprsPosition("=/5L!!<*e7> sTComment");
  near(comp.lat, 49.5);
  near(comp.lon, -72.75);
  assert.equal(comp.symbol, "/>");
  assert.equal(comp.comment, "Comment");
  near(parseAprsPosition("@092345z/5L!!<*e7>{?!").lat, 49.5);

  // Chapter 10: 33 25.64 N, 112 07.74 W, 20 knots, course 251
  // ("V" carries the same latitude digit as the spec's "6", plus the +100 degree flag)
  near(parseAprsPosition('`(_fn"Oj/', "S32U6T").lon, -(12 + 7.74 / 60));
  const mice = parseAprsPosition('`(_fn"Oj/', "S32UVT");
  near(mice.lat, 33 + 25.64 / 60);
  near(mice.lon, -(112 + 7.74 / 60));
  assert.equal(mice.speedKt, 20);
  assert.equal(mice.courseDeg, 251);
  assert.equal(mice.symbol, "/j");

  // Southern and western hemispheres, through a whole AX.25 frame: 21 08.18 S, 47 46.60 W
  const info = "`" + String.fromCharCode(47 + 28, 46 + 28, 60 + 28, 28, 28, 28) + ">/";
  const pkt = parseAx25Frame(encodeAx25AprsFrame({ src: "PY2ABC-9", dst: "2108" + "1X", path: [], info }));
  near(pkt.position.lat, -(21 + 8.18 / 60));
  near(pkt.position.lon, -(47 + 46.6 / 60));

  assert.equal(parseAprsPosition('`(_fn"Oj/', "APRS"), null);
  assert.equal(parseAprsPosition(">status text"), null);
  assert.equal(parseAprsPosition("!hello world, no position here"), null);
});

test("Saved APRS preset moves to the Brazilian frequency, unless the user changed it", () => {
  const old = { id: "mem-aprs-br", mode: "NFM", bandwidthHz: 12_500, group: "Digital" };
  for (const [name, freqHz, expected] of [
    ["APRS Brasil", 144_390_000, 145_570_000],
    ["Meu APRS", 144_390_000, 144_390_000],
    ["APRS Brasil", 144_800_000, 144_800_000],
  ]) {
    const store = new MemoryStore({ storage: { getItem: () => JSON.stringify([{ ...old, name, freqHz }]), setItem() {} } });
    assert.equal(store.getById("mem-aprs-br").freqHz, expected);
    assert.equal(store.getById("mem-aprs-demo").freqHz, 144_390_000);
  }
});

test("Saved ISS image preset moves to the current frequency, unless the user changed it", () => {
  const old = { id: "mem-iss-sstv", mode: "NFM", bandwidthHz: 12_500, group: "Satélites" };
  for (const [name, freqHz, expected] of [
    ["ISS SSTV 145.800 MHz", 145_800_000, 437_550_000],
    ["Minha ISS", 145_800_000, 145_800_000],
  ]) {
    const store = new MemoryStore({ storage: { getItem: () => JSON.stringify([{ ...old, name, freqHz }]), setItem() {} } });
    assert.equal(store.getById("mem-iss-sstv").freqHz, expected);
  }
});

test("Saved NOAA 19 preset is relabelled as Demo only, unless the user renamed it", () => {
  const old = { id: "mem-noaa-19", freqHz: 137_100_000, mode: "NFM", bandwidthHz: 38_000, group: "Satélites" };
  for (const [name, expected] of [
    ["NOAA 19 APT 137.100 MHz", "NOAA APT 137.100 MHz (só Demo)"],
    ["Meu satélite", "Meu satélite"],
  ]) {
    const storage = memoryStorage();
    storage.setItem("sdr-web-memories-v1", JSON.stringify([{ ...old, name }]));
    const store = new MemoryStore({ storage });
    assert.equal(store.getById("mem-noaa-19").name, expected);
    assert.equal(store.getAll().filter((m) => m.freqHz === 137_100_000).length, 1);
  }
});

test("Service worker caches every application module", async () => {
  const sw = await readFile(new URL("../sw.js", import.meta.url), "utf8");
  for (const file of await readdir(new URL("../js/", import.meta.url), { recursive: true })) {
    if (!file.endsWith(".js")) continue; // a folder
    assert.ok(sw.includes(`"./js/${file}"`), `${file} missing from sw.js`);
  }
});

test("Settings are validated entry by entry, saved and restored", () => {
  const data = new Map();
  const storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  const good = { freqHz: 146_520_000, mode: "NFM", bandwidthHz: 12_500, volume: 30, squelchDb: -50, minDb: -120, maxDb: -20 };
  saveSettings(storage, good);
  assert.deepEqual(loadSettings(storage), good);
  assert.deepEqual(
    sanitizeSettings({ freqHz: "x", mode: "toString", bandwidthHz: 9, volume: 300, palette: "magma", minDb: -50, maxDb: -55 }),
    { palette: "magma" }
  );
  assert.deepEqual(sanitizeSettings(null), {});
  assert.deepEqual(loadSettings(null), {});
});

test("A removed memory is restored to its position only once", () => {
  const store = new MemoryStore({ storage: null });
  const before = store.getAll();
  const mem = before[2];
  store.remove(mem.id);
  assert.equal(store.restore(mem, 2), true);
  assert.deepEqual(store.getAll(), before);
  assert.equal(store.restore(mem, 2), false);
});
