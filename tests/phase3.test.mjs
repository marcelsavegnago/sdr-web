import test from "node:test";
import assert from "node:assert/strict";

import {
  adsbCrc24,
  verifyAdsbCrc24,
  encodeAdsbDf17,
  generateAdsbIqBurst,
  parseAdsbFrame,
  AdsbDecoder,
  AdsbTracker,
  DEFAULT_RADAR_REF,
} from "../js/adsb.js";
import {
  acarsCrc16,
  encodeAcarsFrame,
  generateAcarsAudio,
  AcarsDecoder,
} from "../js/acars.js";
import { parseAprsPosition, encodeAx25AprsFrame, parseAx25Frame } from "../js/decoders.js";
import { DspEngine } from "../js/dsp.js";
import { DEFAULT_MEMORIES, MemoryStore, MEMORIES_STORAGE_KEY } from "../js/memories.js";

test("ADS-B CRC-24 and DF17 parser decode TC 1-4 callsign, TC 9-18 altitude+CPR, TC 19 velocity, and reject bad CRC", () => {
  const idBytes = encodeAdsbDf17({
    kind: "identification",
    icao: "E48C10",
    callsign: "GLO1420",
  });
  assert.equal(verifyAdsbCrc24(idBytes), true);
  const idParsed = parseAdsbFrame(idBytes);
  assert.equal(idParsed.icao, "E48C10");
  assert.equal(idParsed.callsign, "GLO1420");

  // Corrupt 1 bit -> must reject
  const bad = idBytes.slice();
  bad[5] ^= 0x04;
  assert.equal(verifyAdsbCrc24(bad), false);
  assert.equal(parseAdsbFrame(bad), null);

  // Position Even & Odd + Velocity
  const targetLat = -21.0254;
  const targetLon = -47.6123;
  const evenBytes = encodeAdsbDf17({
    kind: "position",
    icao: "E48C10",
    altitudeFt: 14_500,
    lat: targetLat,
    lon: targetLon,
    isOdd: false,
  });
  const oddBytes = encodeAdsbDf17({
    kind: "position",
    icao: "E48C10",
    altitudeFt: 14_500,
    lat: targetLat,
    lon: targetLon,
    isOdd: true,
  });
  const velBytes = encodeAdsbDf17({
    kind: "velocity",
    icao: "E48C10",
    speedKt: 285,
    headingDeg: 45,
    vrateFpm: 640,
  });

  // Physical 2 MSPS IQ decode + Tracker CPR global decode
  const dec = new AdsbDecoder();
  const tracker = new AdsbTracker({ refLat: DEFAULT_RADAR_REF.lat, refLon: DEFAULT_RADAR_REF.lon });

  const iq = new Float32Array(4096 * 2);
  // Add low thermal noise
  for (let i = 0; i < iq.length; i++) iq[i] = ((i * 73) % 19 - 9) * 0.001;

  const framesToInject = [idBytes, evenBytes, oddBytes, velBytes, bad];
  for (let f = 0; f < framesToInject.length; f++) {
    const burst = generateAdsbIqBurst(framesToInject[f], { amp: 0.72, carrierOffsetRad: 0.06 });
    const off = 120 + f * 500;
    for (let k = 0; k < burst.length; k++) iq[off * 2 + k] += burst[k];
  }

  const decoded = dec.processIq(iq, 2_000_000, 1_700_000_000_000);
  // Only the 4 valid frames should decode (corrupted frame rejected!)
  assert.equal(decoded.length, 4, `Expected 4 valid ADS-B frames, got ${decoded.length}`);

  for (const fr of decoded) {
    tracker.update(fr, 1_700_000_000_000);
  }
  const acList = tracker.getAircraft(1_700_000_000_000);
  assert.equal(acList.length, 1);
  const ac = acList[0];
  assert.equal(ac.icao, "E48C10");
  assert.equal(ac.callsign, "GLO1420");
  assert.equal(ac.altitudeFt, 14_500);
  assert.ok(Math.abs(ac.lat - targetLat) < 0.005, `Lat mismatch: ${ac.lat} vs ${targetLat}`);
  assert.ok(Math.abs(ac.lon - targetLon) < 0.005, `Lon mismatch: ${ac.lon} vs ${targetLon}`);
  assert.ok(Math.abs(ac.speedKt - 285) <= 2, `Speed mismatch: ${ac.speedKt}`);
  assert.ok(Math.abs(ac.headingDeg - 45) <= 2, `Heading mismatch: ${ac.headingDeg}`);
  assert.equal(ac.vrateFpm, 640);
  assert.ok(ac.trail.length >= 1);

  // TTL expiry
  assert.equal(tracker.getAircraft(1_700_000_100_000).length, 0);
});

test("AcarsDecoder decodes MSK 2400 baud audio with valid CRC-16 and rejects corrupted CRC", () => {
  const frame = encodeAcarsFrame({
    mode: "2",
    registration: "PR-GXA",
    label: "H1",
    blockId: "1",
    msgNo: "M01A",
    flight: "GL1420",
    text: "POS SBRP FL145",
  });
  const audio = generateAcarsAudio(frame, 48_000, 0.75);
  const padded = new Float32Array(audio.length + 4000);
  padded.set(audio, 2000);

  const dec = new AcarsDecoder();
  const out = [];
  for (let i = 0; i < padded.length; i += 1024) {
    out.push(...dec.processAudio(padded.subarray(i, Math.min(padded.length, i + 1024)), 48_000));
  }
  assert.equal(out.length, 1, `Expected 1 ACARS message, got ${out.length}`);
  assert.equal(out[0].registration, "PR-GXA");
  assert.equal(out[0].label, "H1");
  assert.equal(out[0].flight, "GL1420");
  assert.equal(out[0].msgNo, "M01A");
  assert.ok(out[0].text.includes("POS SBRP FL145"));

  // Corrupted CRC must be rejected
  const badFrame = frame.slice();
  badFrame[badFrame.length - 2] ^= 0xff; // flip CRC high byte
  const badAudio = generateAcarsAudio(badFrame, 48_000, 0.75);
  const badPadded = new Float32Array(badAudio.length + 4000);
  badPadded.set(badAudio, 2000);

  const dec2 = new AcarsDecoder();
  const badOut = dec2.processAudio(badPadded, 48_000);
  assert.equal(badOut.length, 0, "Corrupted ACARS CRC should be rejected");
});

test("AcarsDecoder reads on-air tone coding (1200 Hz = bit changed) with noise, clock error and either polarity", () => {
  const frame = encodeAcarsFrame({ text: "POS SBRP FL145" });
  const bits = new Array(128).fill(1); // pre-key
  for (const byte of frame) for (let k = 0; k < 8; k++) bits.push((byte >> k) & 1);
  bits.push(1, 1, 1, 1);

  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());

  for (const polarity of [1, -1]) {
    for (const rate of [48_000, 47_990]) {
      const audio = [];
      for (let i = 0; i < 777; i++) audio.push(0.35 * gauss());
      let phase = 0.4;
      let prev = 1;
      for (const bit of bits) {
        const hz = bit === prev ? 2400 : 1200;
        prev = bit;
        for (let k = 0; k < 20; k++) {
          phase += (2 * Math.PI * hz) / rate;
          audio.push(polarity * 0.7 * Math.sin(phase) + 0.35 * gauss());
        }
      }
      for (let i = 0; i < 200; i++) audio.push(0.35 * gauss());
      const out = new AcarsDecoder().processAudio(Float32Array.from(audio), 48_000);
      assert.equal(out.length, 1, `polarity ${polarity}, rate ${rate}`);
      assert.equal(out[0].registration, "PR-GXA");
    }
  }
});

test("parseAprsPosition extracts lat/lon/symbol/comment from uncompressed APRS payloads", () => {
  const pos1 = parseAprsPosition("!2110.50S/04746.50W-SDR Web Demo APRS");
  assert.ok(pos1);
  assert.ok(Math.abs(pos1.lat - (-21.175)) < 0.001);
  assert.ok(Math.abs(pos1.lon - (-47.775)) < 0.001);
  assert.equal(pos1.symbol, "/-");
  assert.equal(pos1.comment, "SDR Web Demo APRS");

  const pos2 = parseAprsPosition("@092345z2108.18S/04746.60W>Mobile SBRP");
  assert.ok(pos2);
  assert.ok(Math.abs(pos2.lat - (-21.136333)) < 0.001);
  assert.ok(Math.abs(pos2.lon - (-47.776667)) < 0.001);

  assert.equal(parseAprsPosition(">Status message without position"), null);

  // parseAx25Frame attaches position automatically
  const ax = encodeAx25AprsFrame({
    src: "PU2LAB-9",
    dst: "APRS",
    info: "!2110.50S/04746.50W-SBRP",
  });
  const parsed = parseAx25Frame(ax);
  assert.ok(parsed.position);
  assert.ok(Math.abs(parsed.position.lat - (-21.175)) < 0.001);
});

test("DspEngine integrates ADS-B and ACARS decoders and DEFAULT_MEMORIES includes both presets", () => {
  assert.ok(DEFAULT_MEMORIES.some((m) => m.freqHz === 1_090_000_000 && m.adsb === true));
  assert.ok(DEFAULT_MEMORIES.some((m) => m.freqHz === 131_550_000 && m.mode === "AM"));

  const engine = new DspEngine(48_000, 1024);
  engine.configure({ centerFreqHz: 1_090_000_000, adsbEnabled: true, decoderMode: "auto" });
  const idBytes = encodeAdsbDf17({ kind: "identification", icao: "E4912A", callsign: "AZU2841" });
  const burst = generateAdsbIqBurst(idBytes, { amp: 0.72 });
  const iq = new Float32Array(4096 * 2);
  for (let k = 0; k < burst.length; k++) iq[200 * 2 + k] = burst[k];

  const res = engine.processBlock(iq, 2_000_000, 0);
  assert.equal(res.decoded.adsbFrames.length, 1);
  assert.equal(res.decoded.adsbFrames[0].callsign, "AZU2841");
});

test("MemoryStore merges new ADS-B and ACARS presets into saved Phase 2 memories", () => {
  const data = new Map();
  let writes = 0;
  const storage = {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => {
      writes++;
      data.set(k, String(v));
    },
  };
  const isNew = (m) => m.id === "mem-adsb-1090" || m.id === "mem-acars-br";
  const userMem = {
    id: "user-custom-1",
    name: "Meu canal",
    freqHz: 145_500_000,
    mode: "NFM",
    bandwidthHz: 12_500,
    group: "HAM",
    scan: true,
    notes: "Canal salvo pelo usuário",
  };
  const old = DEFAULT_MEMORIES.filter((m) => !isNew(m)).map((m) => ({ ...m }));
  old[0] = { ...old[0], notes: "Nota editada pelo usuário", scan: false };
  old.push(userMem);
  data.set(MEMORIES_STORAGE_KEY, JSON.stringify(old));

  const store = new MemoryStore({ storage });
  const loaded = store.getAll();
  assert.deepEqual(loaded.slice(0, old.length), old);
  assert.equal(loaded.length, old.length + 2);
  assert.equal(loaded.filter((m) => m.id === "mem-adsb-1090").length, 1);
  assert.equal(loaded.filter((m) => m.id === "mem-acars-br").length, 1);
  assert.equal(store.getById("mem-adsb-1090").freqHz, 1_090_000_000);
  assert.equal(store.getById("mem-adsb-1090").adsb, true);
  assert.equal(store.getById("mem-acars-br").freqHz, 131_550_000);
  assert.deepEqual(JSON.parse(data.get(MEMORIES_STORAGE_KEY)), loaded);
  assert.equal(writes, 1);

  // Reloading is idempotent and does not rewrite storage.
  const reloaded = new MemoryStore({ storage });
  assert.deepEqual(reloaded.getAll(), loaded);
  assert.equal(writes, 1);

  // A user-created equivalent preset (same frequency + name) is not duplicated.
  const manualAdsb = { ...DEFAULT_MEMORIES.find((m) => m.id === "mem-adsb-1090"), id: "user-adsb" };
  data.set(MEMORIES_STORAGE_KEY, JSON.stringify([...old, manualAdsb]));
  const deduped = new MemoryStore({ storage });
  assert.equal(deduped.getAll().filter((m) => m.name === "ADS-B 1090 MHz").length, 1);
  assert.deepEqual(deduped.getById("user-adsb"), manualAdsb);
  assert.ok(deduped.getById("mem-acars-br"));
  assert.deepEqual(deduped.getById(userMem.id), userMem);

  deduped.remove("mem-adsb-1090");
  deduped.resetDefaults();
  assert.deepEqual(deduped.getAll(), DEFAULT_MEMORIES.map((m) => ({ ...m })));
  assert.deepEqual(new MemoryStore({ storage }).getAll(), DEFAULT_MEMORIES.map((m) => ({ ...m })));
});

test("ADS-B repairs one wrong bit only for aircraft already received without errors", () => {
  const bytes = encodeAdsbDf17({ icao: 0x4b1a2c, kind: "identification", callsign: "TEST123" });
  const clean = generateAdsbIqBurst(bytes);
  // Weak wrong decision in bit 60: the wrong half is a little higher.
  const damaged = clean.slice();
  const n = (16 + 60 * 2) * 2;
  const one = (bytes[7] >> 3) & 1;
  damaged.fill(0, n, n + 4);
  damaged[n] = one ? 0.2 : 0.4;
  damaged[n + 2] = one ? 0.4 : 0.2;
  const pad = (iq) => { const out = new Float32Array(iq.length + 2048); out.set(iq, 512); return out; };

  const decoder = new AdsbDecoder();
  assert.equal(decoder.processIq(pad(damaged)).length, 0, "unknown aircraft");
  assert.equal(decoder.processIq(pad(clean)).length, 1);
  const [fixed] = decoder.processIq(pad(damaged));
  assert.equal(fixed?.callsign, "TEST123");
  decoder.reset();
  assert.equal(decoder.processIq(pad(damaged)).length, 0, "reset forgets the aircraft");
});
