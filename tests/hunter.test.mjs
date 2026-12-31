import test from "node:test";
import assert from "node:assert/strict";
import { Findings, Hunter, PLACES, ROUND, guessFromSweep, guessFromVisit, isCandidate, readDecoded } from "../js/hunter.js";

const signal = (mhz, widthKhz = 12, extra = {}) => ({
  kind: "signal",
  freqHz: mhz * 1e6,
  lowHz: mhz * 1e6 - widthKhz * 500,
  highHz: mhz * 1e6 + widthKhz * 500,
  aboveDb: 20,
  brief: false,
  ...extra,
});
const visit = { freqHz: 169_550_000, mode: "NFM", bandwidthHz: 12_500 };

test("The band and the shape of a signal tell what it probably is, and nothing more", () => {
  assert.equal(guessFromSweep(signal(95.512, 150)).freqHz, 95_500_000);
  assert.equal(guessFromSweep(signal(95.5, 150)).kind, "fm");
  assert.equal(guessFromSweep(signal(95.5, 150, { brief: true })), null);
  assert.equal(guessFromSweep(signal(780, 20_000, { kind: "wide" })).kind, "cell");
  assert.equal(guessFromSweep(signal(521, 5_600, { kind: "wide" })).kind, "tv");
  assert.equal(guessFromSweep(signal(1508, 4_000, { kind: "wide" })), null);
  assert.equal(guessFromSweep(signal(920, 9_000, { kind: "group" })).kind, "wireless");
  assert.equal(guessFromVisit(121_500_000, false), "unknown"); // a steady carrier is usually interference
  assert.equal(guessFromVisit(121_500_000, true), "aviation");
  assert.equal(guessFromVisit(169_550_000, true), "unknown");
});

test("Only channels are visited: not lines, broad signals nor the bands of cell phones and TV", () => {
  assert.ok(isCandidate(signal(169.55)));
  assert.ok(!isCandidate(signal(169.55, 1)));
  assert.ok(isCandidate(signal(121.5, 1, { brief: true })));
  assert.ok(!isCandidate(signal(144, 12, { kind: "line" })));
  assert.ok(!isCandidate(signal(780)));
  assert.ok(!isCandidate(signal(169.55, 80)));
});

test("What a decoder read replaces a guess on the same channel, and a later guess does not undo it", () => {
  const f = new Findings();
  f.add("unknown", "unknown", visit, 1);
  f.add("dmr", "confirmed", { ...visit, freqHz: visit.freqHz + 2_000, code: 1 }, 2);
  assert.deepEqual([...f.kinds.keys()], ["dmr"]);
  f.add("unknown", "unknown", visit, 3);
  f.add("analog", "confirmed", { ...visit, subtone: "CTCSS 123.0 Hz" }, 4); // its data may look like one
  const [item] = f.kinds.get("dmr").items.values();
  assert.deepEqual([f.size, item.certainty, item.freqHz, item.code, item.count, item.lastAt], [1, "confirmed", visit.freqHz, 1, 4, 4]);
  // The name of a station stays when a later message comes without it
  f.add("fm", "probable", { id: "1", freqHz: 1 }, 5);
  f.add("fm", "confirmed", { id: "1", freqHz: 1, name: "RADIO" }, 6);
  f.add("fm", "probable", { id: "1", freqHz: 1, name: "" }, 7);
  const [station] = f.kinds.get("fm").items.values();
  assert.deepEqual([station.name, station.certainty, station.count], ["RADIO", "confirmed", 3]);
});

test("Pagers and digital radios bring technical data only", () => {
  const found = readDecoded(
    {
      pocsagMessages: [{ address: 1234, type: "alpha", text: "secret" }],
      dmr: { receiving: true, colorCode: 1, calls: "secret" },
      digital: { p25: { status: { receiving: true, code: 0x293, talker: "secret" } }, nxdn: { status: { receiving: false, code: 1 } } },
    },
    { subtone: { type: "CTCSS", label: "x", stable: true } },
    visit
  );
  assert.deepEqual(found.map((f) => f.kind), ["pager", "dmr", "p25"]);
  assert.doesNotMatch(JSON.stringify(found), /secret|1234/);
});

/** A radio whose decoders find DMR on one channel; the time passes with the blocks. */
function setup({ limits = [1e6, 6e9], signals = [signal(169.55), signal(150)], fail } = {}) {
  let now = 0;
  const log = [];
  const saved = { freqHz: 99_500_000 };
  const hunter = new Hunter({
    now: () => now,
    clock: () => now,
    radio: {
      save: () => saved,
      begin: async () => log.push("begin"),
      limits: () => limits,
      sweepRate: () => 8_000_000,
      tune: async (v) => {
        if (fail) throw new Error("USB");
        log.push(v.freqHz);
        return true;
      },
      end: async (s, restore) => log.push(["end", s, restore]),
    },
    sweepRadio: { begin: async () => {}, tune: async () => {}, end: async () => {} },
    onError: (err) => log.push(err.message),
  });
  const pump = async () => {
    for (let i = 0; i < 6; i++) await null;
    await new Promise((r) => setImmediate(r));
    now += 100;
    const step = hunter.sweep.current;
    if (step) {
      const here = signals.filter((s) => s.freqHz >= step.lowHz && s.freqHz < step.highHz);
      hunter.sweep.handle({ seq: step.seq, signals: here.map((s) => ({ ...s, levelDb: -50 })), chunks: [], clipPct: 0 });
    } else if (hunter.visit) {
      const { freqHz } = hunter.visit;
      const busy = signals.some((s) => s.freqHz === freqHz);
      hunter.observe({ dmr: { receiving: freqHz === 169_550_000, colorCode: 1 } }, { squelchOpen: busy });
    }
  };
  return { hunter, log, pump, saved, get now() { return now; } };
}

test("A round looks at the usual places, sweeps, visits what stands out and goes on", async () => {
  const s = setup();
  await s.hunter.start();
  while (s.hunter.round < 2) await s.pump();
  for (const p of PLACES) assert.ok(s.log.includes(p.freqHz), `${p.freqHz}`);
  assert.ok(s.log.includes(169_550_000) && s.log.includes(150_000_000));
  assert.equal(s.hunter.findings.kinds.get("dmr").items.size, 1);
  assert.equal(s.hunter.findings.kinds.get("unknown").items.size, 1);
  // Decoded a moment ago: the time goes to the others
  while (s.hunter.round < 3) await s.pump();
  assert.equal(s.log.filter((l) => l === 169_550_000).length, 1);
  assert.equal(s.log.filter((l) => l === 150_000_000).length, 2);
  await s.hunter.stop();
  assert.deepEqual(s.log.at(-1), ["end", s.saved, true]);
  assert.equal(s.hunter.active, false);
  const length = s.log.length;
  await s.pump();
  assert.equal(s.log.length, length);
});

test("The radio is given back whatever the moment of the stop", async () => {
  for (const blocks of [0, 1, 3, 20, 60, 200, 700]) {
    const s = setup();
    const starting = s.hunter.start();
    if (blocks) await starting;
    for (let i = 0; i < blocks; i++) await s.pump();
    await s.hunter.stop({ restore: false });
    assert.deepEqual(s.log.at(-1), ["end", s.saved, false], `${blocks}`);
    for (let i = 0; i < 5; i++) await s.pump();
    assert.ok(!s.hunter.active && s.log.at(-1)[0] === "end", `${blocks}`);
  }
});

test("A radio that fails ends the hunt and says why; one that reaches nothing does not loop", async () => {
  const s = setup({ fail: true, signals: [] });
  await s.hunter.start();
  for (let i = 0; i < 100 && s.hunter.active; i++) await s.pump();
  assert.equal(s.log.at(-1), "USB");
  assert.equal(s.hunter.active, false);
  const far = setup({ limits: [2e9, 3e9] });
  await far.hunter.start();
  for (let i = 0; i < 20; i++) await far.pump();
  assert.equal(far.hunter.active, false);
  assert.equal(ROUND.filter((r) => r === null).length, 1);
});
