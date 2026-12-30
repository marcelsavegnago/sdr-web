import test from "node:test";
import assert from "node:assert/strict";
import { DspEngine } from "../js/dsp.js";
import { encodeSstvImage, generateSstvTestPattern } from "../js/sstv.js";
import { ORBITS_MAX_AGE_MS, ORBITS_RETRY_MS, OrbitStore, PassFollower, SATELLITES, compassIndex, findPasses, lookAt, parseElements, toSatrec } from "../js/satellites.js";

const PLACE = { lat: -15, lon: -47 };
const CSV = [
  "OBJECT_NAME,OBJECT_ID,EPOCH,MEAN_MOTION,ECCENTRICITY,INCLINATION,RA_OF_ASC_NODE,ARG_OF_PERICENTER,MEAN_ANOMALY,EPHEMERIS_TYPE,CLASSIFICATION_TYPE,NORAD_CAT_ID,ELEMENT_SET_NO,REV_AT_EPOCH,BSTAR,MEAN_MOTION_DOT,MEAN_MOTION_DDOT",
  "ISS (ZARYA),1998-067A,2026-12-29T12:00:00.123456,15.49,.0007,51.63,120.5,80.25,279.9,0,U,25544,999,54000,.00018,.0001,0",
].join("\r\n");
const NOON = Date.parse("2026-12-29T12:00:00Z");
const satrec = toSatrec(parseElements(CSV, 25544));

test("Passes match Skyfield and the reference SGP4 for the same elements", () => {
  // [start, peak, end, highest elevation, azimuth at the start and at the end, Doppler factor at the start]
  const reference = [
    ["15:50:56.9", "15:53:56.5", "15:56:56.9", 3.55, 23.4, 91.3, 1.000012169],
    ["17:24:56.2", "17:30:21.7", "17:35:52.2", 65.21, 318.1, 146.2, 1.000022934],
    ["19:05:07.9", "19:07:32.1", "19:09:57.2", 2.03, 248.5, 195.8, 1.000009368],
  ];
  const passes = findPasses(satrec, PLACE, NOON, 8, 0);
  assert.equal(passes.length, reference.length);
  reference.forEach(([start, peak, end, elevation, from, to, doppler], i) => {
    const p = passes[i];
    for (const [got, want] of [[p.start, start], [p.peak, peak], [p.end, end]]) {
      assert.ok(Math.abs(got - Date.parse(`2026-12-29T${want}Z`)) < 1000, `${new Date(got).toISOString()} ${want}`);
    }
    assert.ok(Math.abs(p.maxElevation - elevation) < 0.02);
    assert.ok(Math.abs(p.startAzimuth - from) < 0.2 && Math.abs(p.endAzimuth - to) < 0.2);
    // 437.55 MHz: within 20 Hz
    assert.ok(Math.abs(lookAt(satrec, PLACE, p.start).doppler - doppler) * 437.55e6 < 20);
  });
  assert.equal(findPasses(satrec, PLACE, NOON, 8).length, 1, "only the ones above 10 degrees");
});

test("A pass that is going on is found with its real start", () => {
  const [full] = findPasses(satrec, PLACE, NOON, 8);
  const [going] = findPasses(satrec, PLACE, full.peak, 1);
  assert.ok(Math.abs(going.start - full.start) < 1000 && Math.abs(going.end - full.end) < 1000);
  assert.equal(findPasses(satrec, PLACE, full.end + 5000, 1).length, 0);
});

test("Directions and the list of satellites are sound", () => {
  assert.deepEqual([0, 22, 23, 90, 225, 337, 338, 359.9].map(compassIndex), [0, 0, 1, 2, 5, 7, 0, 0]);
  for (const s of SATELLITES) for (const c of s.channels) assert.ok(c.freqHz > 100e6 && c.freqHz < 500e6 && c.mode && c.bandwidthHz);
  assert.equal(new Set(SATELLITES.map((s) => s.id)).size, SATELLITES.length);
});

test("Anything that is not the asked satellite is refused", () => {
  assert.equal(parseElements(CSV, 1), null);
  assert.equal(parseElements("No GP data found", 25544), null);
  assert.equal(parseElements("<html>blocked</html>\n<p>", 25544), null);
  assert.equal(parseElements(CSV.replace("15.49", "x"), 25544), null);
});

test("Orbits are kept, renewed when old, and an error stops the requests for a while", async () => {
  const map = new Map();
  const storage = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) };
  const urls = [];
  let now = NOON;
  let answer = async (url) => (urls.push(url), CSV);
  const create = () => new OrbitStore({ storage, now: () => now, fetchText: (url) => answer(url) });
  const store = create();
  assert.equal(await store.refresh([25544]), true);
  assert.deepEqual(urls, ["https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=csv"]);
  await store.refresh([25544]);
  assert.equal(urls.length, 1, "still new");

  const next = create();
  assert.equal(next.get(25544).NORAD_CAT_ID, "25544", "saved");
  now += ORBITS_MAX_AGE_MS + 1;
  let failures = 0;
  answer = async () => {
    failures++;
    throw new Error("HTTP 403");
  };
  assert.equal(await next.refresh([25544, 57172]), false);
  assert.equal(failures, 1, "the second is not asked after an error");
  assert.ok(next.get(25544), "the old one still serves");
  assert.equal(await create().refresh([25544]), false);
  assert.equal(failures, 1, "not even after reloading the page");
  now += ORBITS_RETRY_MS + 1;
  await create().refresh([25544]);
  assert.equal(failures, 2);
});

function fakeRadio() {
  const radio = {
    freqHz: 99_500_000,
    log: [],
    canStart: true,
    ready: () => radio.canStart,
    save: () => ({ freqHz: radio.freqHz }),
    tune: async (channel, hz) => (radio.log.push("tune"), (radio.freqHz = hz), true),
    shift: (hz) => (radio.freqHz = hz),
    holds: (channel, hz) => radio.freqHz === hz,
    restore: async (saved) => (radio.log.push("restore"), (radio.freqHz = saved.freqHz)),
  };
  return radio;
}
const candidate = (start, end) => ({ sat: { id: 1 }, channel: {}, pass: { start, end, peak: (start + end) / 2 }, freqAt: (ms) => 437_550_000 - ms });

test("A pass is followed from start to end, and the radio goes back to what it was", async () => {
  const radio = fakeRadio();
  const ends = [];
  const f = new PassFollower({ radio, onEnd: (cur, reason) => ends.push(reason) });
  const pass = candidate(1000, 5000);
  await f.tick(500, [pass]);
  assert.equal(f.current, null);
  await f.tick(1000, [pass]);
  assert.equal(radio.freqHz, 437_549_000);
  await f.tick(3000, [pass]);
  assert.equal(radio.freqHz, 437_547_000);
  await f.tick(5000, []);
  assert.equal(radio.freqHz, 99_500_000);
  assert.deepEqual([radio.log, ends], [["tune", "restore"], ["over"]]);
});

test("The user wins: tuning by hand ends the pass, which is not taken again", async () => {
  const radio = fakeRadio();
  const ends = [];
  const f = new PassFollower({ radio, onEnd: (cur, reason) => ends.push(reason) });
  const pass = candidate(1000, 5000);
  await f.tick(1500, [pass]);
  radio.freqHz = 145_000_000;
  await f.tick(2000, [pass]);
  await f.tick(2500, [pass]);
  assert.equal(radio.freqHz, 145_000_000);
  assert.deepEqual(ends, ["user"]);
  // Asked by hand, it is
  assert.equal(await f.start(pass, 3000), true);
  await f.stop();
  assert.equal(radio.freqHz, 145_000_000);
  await f.tick(3500, [pass]);
  assert.equal(f.current, null);
});

test("Without a radio nothing starts, and the pass is taken as soon as there is one", async () => {
  const radio = fakeRadio();
  radio.canStart = false;
  const f = new PassFollower({ radio });
  await f.tick(1500, [candidate(1000, 5000)]);
  assert.equal(f.current, null);
  radio.canStart = true;
  await f.tick(2000, [candidate(1000, 5000)]);
  assert.ok(f.current);
});

test("An SSTV image survives the Doppler correction, which moves the tuning while it arrives", () => {
  const fs = 240_000;
  const seconds = 9;
  const pattern = generateSstvTestPattern(320, 240);
  const audio = encodeSstvImage("robot36", 320, 240, pattern, 48_000);
  const receive = (shiftAt) => {
    const engine = new DspEngine(48_000, 1024);
    const rows = [];
    let phase = 0;
    const block = fs / 20;
    for (let b = 0; b < seconds * 20; b++) {
      const now = b / 20;
      const step = Math.floor(now * 2) / 2; // the app corrects twice a second
      engine.configure({ mode: "NFM", bandwidthHz: 16_000, centerFreqHz: 437_500_000, offsetHz: 50_000 + shiftAt(step), squelchAuto: true, decoderMode: "auto" });
      const iq = new Int8Array(block * 2);
      for (let i = 0; i < block; i++) {
        const time = now + i / fs;
        const sound = audio[Math.floor(time * 48_000)] || 0;
        phase += (2 * Math.PI * (50_000 + shiftAt(time) + 3500 * sound)) / fs;
        iq[i * 2] = Math.round(60 * Math.cos(phase));
        iq[i * 2 + 1] = Math.round(60 * Math.sin(phase));
      }
      rows.push(...engine.processBlock(iq, fs, 0).decoded.sstvRows);
    }
    return rows;
  };
  const still = receive(() => 0);
  const moving = receive((time) => 400 - 170 * time); // the fastest change, right overhead
  assert.ok(still.length > 30, String(still.length));
  assert.ok(Math.abs(moving.length - still.length) <= 2);
  let sum = 0;
  let n = 0;
  for (let r = 2; r < Math.min(still.length, moving.length); r++) {
    for (let i = 0; i < still[r].rgba.length; i++, n++) sum += Math.abs(still[r].rgba[i] - moving[r].rgba[i]);
  }
  assert.ok(sum / n < 4, `average difference ${sum / n} of 255`);
});
