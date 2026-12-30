import test from "node:test";
import assert from "node:assert/strict";
import { AdsbTracker, encodeAdsbDf17, parseAdsbFrame } from "../js/adsb.js";
import { AntennaTest, compareAntennas } from "../js/antenna-compare.js";
import { Coverage, CoverageStore, coverageToCsv, destination, distanceAndBearing } from "../js/coverage.js";

const HOME = { lat: 10, lon: 20 };
const ac = (icao, bearing, km, fixes, at) => ({ icao, ...destination(HOME.lat, HOME.lon, bearing, km), altitudeFt: 35_000, fixes, lastSeen: at });

test("Distance, bearing and destination agree, also across the date line", () => {
  for (const [lat, lon] of [[10, 20], [-21, 179.8], [60, -179.9]]) {
    for (const bearing of [0, 45, 133, 270, 359]) {
      const p = destination(lat, lon, bearing, 250);
      const back = distanceAndBearing(lat, lon, p.lat, p.lon);
      assert.ok(Math.abs(back.km - 250) < 0.01);
      assert.ok(Math.abs(((back.bearing - bearing + 540) % 360) - 180) < 0.01);
      assert.ok(Math.abs(p.lon) <= 180);
    }
  }
});

test("The chart keeps the farthest confirmed position of each direction", () => {
  const c = new Coverage(HOME);
  assert.equal(c.add(ac("A", 45, 200, 1, 0)), null, "a first position is not confirmed yet");
  assert.ok(Math.abs(c.add(ac("A", 45, 200.2, 2, 1000)) - 200.2) < 0.01);
  assert.equal(c.add(ac("A", 45, 200.2, 2, 1500)), null, "a frame without a new position");
  c.add(ac("A", 45, 199, 3, 5000));
  assert.ok(Math.abs(c.sectors[4].km - 200.2) < 0.01);
  assert.equal(c.farthest.index, 4);
  assert.equal(c.heard, 1);
});

test("A position the aircraft could not have reached is ignored", () => {
  const c = new Coverage(HOME);
  c.add(ac("A", 90, 50, 1, 0));
  c.add(ac("A", 90, 50.1, 2, 1000));
  assert.equal(c.add(ac("A", 200, 400, 3, 2000)), null);
  assert.equal(c.add(ac("A", 90, 50.5, 4, 3000)), null, "compared with the wrong one");
  assert.ok(c.add(ac("A", 90, 50.7, 5, 4000)) > 50);
  assert.equal(c.heard, 1);
  // Too far to be real, even if stable
  c.add(ac("B", 10, 900, 1, 0));
  assert.equal(c.add(ac("B", 10, 900, 2, 1000)), null);
});

test("The tracker counts only frames that bring a position", () => {
  const tracker = new AdsbTracker();
  const send = (spec) => tracker.update(parseAdsbFrame(encodeAdsbDf17({ icao: "E48C1A", ...spec }), 1000));
  assert.equal(send({ kind: "position", altitudeFt: 30_000, ...HOME, isOdd: false }).fixes, 0);
  assert.equal(send({ kind: "position", altitudeFt: 30_000, ...HOME, isOdd: true }).fixes, 1);
  assert.equal(send({ kind: "identification", callsign: "TEST1" }).fixes, 1);
});

function memoryStorage() {
  const map = new Map();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) };
}

test("Each place has its own chart, which survives a reload", () => {
  const storage = memoryStorage();
  const store = new CoverageStore(storage);
  const home = store.at(HOME);
  home.add(ac("A", 45, 200, 1, 1e12));
  home.add(ac("A", 45, 200, 2, 1e12 + 1000));
  assert.equal(store.at({ lat: 10.001, lon: 20 }), home, "a small correction keeps the chart");
  const away = store.at({ lat: 11, lon: 20 });
  assert.equal(away.heard, 0);
  store.save();
  const again = new CoverageStore(storage).at(HOME);
  assert.equal(again.farthest.km, 200);
  assert.equal(again.since, 1e12 + 1000);
  assert.equal(new CoverageStore(null).at(HOME).heard, 0);
  storage.setItem("sdr-web-coverage-v1", '{"places":[{"ref":{"lat":1,"lon":2},"sectors":[1]},null]}');
  assert.equal(new CoverageStore(storage).places.length, 0);
});

test("The exported table has neither the position of the receiver nor times", () => {
  const c = new Coverage(HOME);
  c.add(ac("A", 45, 200, 1, 1e12));
  c.add(ac("A", 45, 200, 2, 1e12));
  const rows = coverageToCsv(c, ["from", "to", "km", "ft"]).split("\r\n");
  assert.equal(rows.length, 37);
  assert.equal(rows[5], "40,50,200,35000");
  assert.equal(rows[1], "0,10,,");
});

const measure = (antenna, counts, seconds = 60) => ({ antenna, seconds, counts: new Map(Object.entries(counts)), farthestKm: null });
const many = (scale, from = 0) => Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`AC${i + from}`, Math.round(scale * (20 + 7 * i))]));

test("A clear difference is reliable only after coming back to the first antenna", () => {
  const two = compareAntennas([measure(0, many(1)), measure(1, many(2))]);
  assert.equal(two.verdict, "likely");
  assert.equal(two.better, 1);
  assert.ok(two.low <= two.ratio && two.ratio <= two.high && two.high < 1);
  assert.equal(compareAntennas([measure(0, many(1)), measure(0, many(1)), measure(1, many(2))]).verdict, "likely");
  assert.equal(compareAntennas([measure(0, many(1)), measure(1, many(2)), measure(0, many(1.1))]).verdict, "reliable");
  // The traffic grew all along: the second visit to A beats B
  assert.notEqual(compareAntennas([measure(0, many(0.3)), measure(1, many(2)), measure(0, many(2.1))]).verdict, "reliable");
});

test("Different aircraft, few aircraft or equal antennas do not produce a winner", () => {
  assert.equal(compareAntennas([measure(0, many(1)), measure(1, many(2, 10))]).verdict, "unclear");
  assert.equal(compareAntennas([measure(0, { A: 300, B: 200 }), measure(1, { A: 30, B: 20 })]).verdict, "few");
  assert.equal(compareAntennas([measure(0, many(1)), measure(1, many(1)), measure(0, many(1))]).verdict, "similar");
  assert.equal(compareAntennas([measure(0, many(1))]).verdict, "incomplete");
  assert.equal(compareAntennas([]).verdict, "incomplete");
  const silent = compareAntennas([measure(0, many(1)), measure(1, {})]);
  assert.deepEqual([silent.verdict, silent.better, silent.ratio], ["likely", 0, null]);
});

test("Measurements of different lengths are compared by rate", () => {
  const r = compareAntennas([measure(0, many(1), 60), measure(1, many(2), 120), measure(0, many(1), 60)]);
  assert.ok(Math.abs(r.ratio - 1) < 0.01);
});

test("A canceled measurement leaves no trace, and the next antenna alternates", () => {
  const t = new AntennaTest();
  assert.equal(t.next, 0);
  t.start(0, "gain 40");
  t.addMessage("A");
  t.cancel();
  assert.equal(t.measurements.length, 0);
  assert.equal(t.radio, null);
  t.addMessage("A"); // between measurements
  t.start(1, "gain 20");
  t.addMessage("A");
  t.addDistance(12);
  t.addDistance(9);
  t.finish(30);
  assert.equal(t.next, 0);
  assert.equal(t.radio, "gain 20");
  assert.equal(t.result().antennas[1].messages, 1);
  assert.equal(t.result().antennas[1].farthestKm, 12);
});
