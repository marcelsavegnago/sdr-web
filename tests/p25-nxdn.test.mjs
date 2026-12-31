// P25 and NXDN identifiers. The reference values come from TIA-102.BAAA (network identifier) and
// from the NXDN Forum TS 1-A (sizes of the numbers of a location).
import test from "node:test";
import assert from "node:assert/strict";
import { DemoSDRDevice } from "../js/demo.js";
import { DmrDecoder } from "../js/dmr.js";
import { DspEngine } from "../js/dsp.js";
import { DecodeEvents, EventLog } from "../js/event-log.js";
import { NxdnDecoder, decodeMessage, encodeMessage, generateNxdnSignal, nxdnCall, readLocation } from "../js/nxdn.js";
import { P25Decoder, decodeCallMessage, decodeControlBlock, decodeNid, encodeControlBlock, encodeNid, generateP25Signal, p25Call } from "../js/p25.js";

/** The same noise in every run. */
function noise(seed = 1) {
  let x = seed;
  const uniform = () => (x = (x * 16807) % 2147483647) / 2147483647;
  return () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
}

function receive(decoder, signal, { level = 0, offset = 0, block = 1536 } = {}) {
  const random = noise();
  const calls = [];
  const packets = [];
  const states = [];
  for (let at = 0; at < signal.length; at += block) {
    calls.push(...decoder.process(signal.slice(at, at + block).map((v) => v * 0.4 + offset + level * random()), 438_200_000));
    packets.push(...decoder.packets);
    states.push(decoder.getStatus());
  }
  return { calls, packets, states, status: states.at(-1) };
}

const P25_NETWORK = { wacn: 0xabcde, system: 0x123, rfss: 1, site: 4 };
const control = (n, network) => Array(n).fill({ kind: "control", network });
const repeated = (n, frame) => Array(n).fill(frame);
const SILENCE = new Float32Array(48_000);

test("The network identifier of P25 agrees with the standard, with up to 11 wrong bits", () => {
  const known = [[0x293, 0x0, "29300F3B5DF801C2"], [0x293, 0x5, "293555EF2C653436"], [0x293, 0xa, "293ABA93BEC26A2A"], [0x293, 0xf, "293FE047CF5F5FDE"], [0xfff, 0xf, "FFFFFFFFFFFFFFFF"]];
  for (const [nac, duid, hex] of known) {
    const bits = encodeNid(nac, duid);
    assert.equal(BigInt(`0b${bits.join("")}`), BigInt(`0x${hex}`));
    for (let i = 0; i < 11; i++) bits[(i * 17) % 63] ^= 1;
    assert.deepEqual(decodeNid(bits), { nac, duid });
  }
});

test("Damaged messages are repaired, and refused when they are beyond repair", () => {
  const random = noise(5);
  const message = [0x3b, 0, 0, 1, 2, 3, 4, 5, 6, 7];
  const levels = encodeControlBlock(message).map((d) => [1, 3, -1, -3][d]);
  assert.deepEqual([...decodeControlBlock(levels.map((x) => x + 0.8 * random()))].slice(0, 10), message);
  assert.equal(decodeControlBlock(levels.map(() => 3 * random())), null);

  for (const [name, size] of [["link", 26], ["half", 80], ["data", 184], ["control", 155]]) {
    const bits = Array.from({ length: size }, (_, i) => (i * 7) % 5 & 1);
    const sent = encodeMessage(name, bits).map((b) => (b ? -1 : 1));
    assert.deepEqual(decodeMessage(name, sent.map((x) => x + 0.4 * random())), bits, name);
  }
  assert.equal(decodeMessage("control", Array.from({ length: 300 }, () => random())), null);
});

test("The number of an NXDN network has three possible sizes", () => {
  const bits = (text) => [...text.replaceAll(" ", "")].map(Number);
  assert.deepEqual(readLocation(bits("00 0000101010 000000000011")), { system: 42, site: 3 });
  assert.deepEqual(readLocation(bits("10 00000000101010 00000011")), { system: 42, site: 3 });
  assert.deepEqual(readLocation(bits("01 00000000000101010 00011")), { system: 42, site: 3 });
  assert.equal(readLocation(bits("11 0000101010 000000000011")), null);
});

test("P25: the network, calls with their marks and data, also with noise and frequency error", () => {
  const signal = generateP25Signal(0x5a1, [
    ...control(6, P25_NETWORK),
    ...p25Call(4),
    { kind: "endWithLink", network: P25_NETWORK },
    { kind: "data", header: [0x20, 0x30, 0, 0, 0, 1, 2, 0, 0, 0] },
    ...p25Call(3, { call: "individual", encryption: "aes256", emergency: true }),
    ...repeated(6, { kind: "end" }),
  ]);
  for (const options of [{}, { level: 0.3, offset: 0.15 }, { offset: -0.2, block: 700 }]) {
    const { calls, packets, states, status } = receive(new P25Decoder(), signal, options);
    assert.equal(status.code, 0x5a1);
    assert.deepEqual(status.network, P25_NETWORK);
    assert.equal(status.controlChannel, true);
    assert.deepEqual(calls.map((c) => [c.call, c.encryption, c.emergency]), [["group", null, false], ["individual", "aes256", true]]);
    assert.ok(Math.abs(calls[0].seconds - 1.44) < 0.05, `${calls[0].seconds}`);
    assert.deepEqual(packets.map((p) => p.kind), ["location"]);
    for (const activity of ["control", "voice", "idle"]) assert.ok(states.some((s) => s.activity === activity), activity);
  }
});

test("P25: the network may be told only during the calls", () => {
  const { status } = receive(new P25Decoder(), generateP25Signal(0x293, [...p25Call(2), ...repeated(5, { kind: "endWithLink", network: P25_NETWORK })]));
  assert.deepEqual(status.network, { ...P25_NETWORK, wacn: null });
  assert.equal(status.controlChannel, false);
});

test("P25: both parts of the number of the network may come at the end of the calls", () => {
  const { status } = receive(new P25Decoder(), generateP25Signal(0x293, [0, 1, 0, 1, 0, 1, 0].map((i) => ({ kind: "endWithLink", network: P25_NETWORK, wide: i === 1 }))));
  assert.deepEqual(status.network, P25_NETWORK);
});

test("P25: a network told only once, or with a reserved number, is not shown", () => {
  const other = { wacn: 0x99000, system: 0x111, rfss: 9, site: 9 };
  const wide = (network) => ({ kind: "endWithLink", network, wide: true });
  const lone = receive(new P25Decoder(), generateP25Signal(0x293, [wide(other), ...repeated(6, { kind: "end" })])).status;
  assert.equal(lone.code, 0x293);
  assert.equal(lone.network, null);
  const reserved = receive(new P25Decoder(), generateP25Signal(0x293, repeated(6, wide({ ...other, system: 0 })))).status;
  assert.equal(reserved.network, null);
  const mixed = receive(new P25Decoder(), generateP25Signal(0x293, [...control(4, P25_NETWORK), wide(other), ...control(3, P25_NETWORK)])).status;
  assert.deepEqual(mixed.network, P25_NETWORK);
});

test("P25: the control channel, whose messages have a check, tells the network at once", () => {
  const frames = [...repeated(4, { kind: "end" }), ...control(1, P25_NETWORK), ...repeated(4, { kind: "end" })];
  assert.deepEqual(receive(new P25Decoder(), generateP25Signal(0x293, frames)).status.network, P25_NETWORK);
});

test("P25: noise in place of the messages of a call is not taken for one", () => {
  const random = noise(3);
  const words = (count, size) => Array.from({ length: count }, () => Math.floor(Math.abs(random()) * 1e6) % 2 ** size);
  for (let i = 0; i < 300; i++) assert.equal(decodeCallMessage("link", words(24, 10)), null);
  for (let i = 0; i < 300; i++) assert.equal(decodeCallMessage("cipher", words(24, 10)), null);
  for (let i = 0; i < 100; i++) assert.equal(decodeCallMessage("end", words(12, 24)), null);
});

test("NXDN: both speeds, the network, calls with their marks and data", () => {
  const frames = [
    ...control(6, { system: 42, site: 3 }),
    ...nxdnCall(4),
    { kind: "idle" },
    { kind: "data", message: [0x38, 0, 0x20, 0, 1, 0, 2, 0, 0] },
    ...nxdnCall(3, { call: "individual", encryption: "aes", emergency: true }),
    ...repeated(4, { kind: "idle" }),
  ];
  for (const rate of [4800, 9600]) {
    for (const options of [{}, { level: 0.2, offset: 0.1 }, { offset: -0.1, block: 700 }]) {
      const { calls, packets, states, status } = receive(new NxdnDecoder(), generateNxdnSignal(17, frames, rate), options);
      assert.equal(status.code, 17);
      assert.equal(status.rate, rate);
      assert.equal(status.source, "repeater");
      assert.deepEqual(status.network, { system: 42, site: 3 });
      assert.deepEqual(calls.map((c) => [c.call, c.encryption, c.emergency]), [["group", null, false], ["individual", "aes", true]]);
      assert.ok(Math.abs(calls[0].seconds - (16 * 384) / rate) < 0.05, `${calls[0].seconds}`);
      assert.deepEqual(packets.map((p) => p.kind), ["short"]);
      for (const activity of ["control", "voice", "data", "idle"]) assert.ok(states.some((s) => s.activity === activity), activity);
    }
  }
});

test("Who arrives in the middle of an NXDN call also learns about it", () => {
  const voice = nxdnCall(6, { call: "individual", encryption: "des" }).slice(3, -1);
  const { states } = receive(new NxdnDecoder(), generateNxdnSignal(9, voice));
  assert.ok(states.some((s) => s.activity === "voice" && s.call === "individual" && s.encryption === "des"));
});

test("The end of the signal ends the call", () => {
  for (const [decoder, signal] of [
    [new P25Decoder(), generateP25Signal(1, p25Call(3).slice(0, -1))],
    [new NxdnDecoder(), generateNxdnSignal(1, nxdnCall(3).slice(0, -1))],
  ]) {
    const { calls, status } = receive(decoder, Float32Array.from([...signal, ...SILENCE]), { level: 0.02 });
    assert.equal(calls.length, 1);
    assert.equal(status.receiving, false);
    assert.equal(status.code, 1, "what was heard stays");
    decoder.process(SILENCE, 439_000_000);
    assert.equal(decoder.getStatus().code, null, "another frequency starts from zero");
  }
});

test("Neither noise nor the other systems are taken for P25, NXDN or DMR", () => {
  const signals = {
    noise: [new Float32Array(48_000 * 30), 1],
    p25: [generateP25Signal(0x293, [...control(20, P25_NETWORK), ...p25Call(4)]), 0.05],
    nxdn48: [generateNxdnSignal(5, [...control(20, { system: 1, site: 1 }), ...nxdnCall(4)]), 0.05],
    nxdn96: [generateNxdnSignal(5, [...control(20, { system: 1, site: 1 }), ...nxdnCall(4)], 9600), 0.05],
  };
  const decoders = { p25: P25Decoder, nxdn: NxdnDecoder, dmr: DmrDecoder };
  for (const [name, [signal, level]] of Object.entries(signals)) {
    for (const [system, Decoder] of Object.entries(decoders)) {
      const found = receive(new Decoder(), signal, { level }).states.some((s) => s.receiving);
      assert.equal(found, name.startsWith(system), `${system} in ${name}`);
    }
  }
});

test("Numbers of who is talking never leave the decoders", () => {
  const CALL = ["call", "code", "emergency", "encryption", "freqHz", "seconds", "timestamp"];
  const STATUS = ["activity", "call", "code", "emergency", "encryption", "freqHz", "network", "receiving"];
  const p25 = receive(new P25Decoder(), generateP25Signal(1, [...p25Call(2), ...repeated(3, { kind: "end" })]));
  assert.deepEqual(Object.keys(p25.calls[0]).sort(), CALL);
  assert.deepEqual(Object.keys(p25.status).sort(), [...STATUS, "controlChannel", "phase2"].sort());
  const nxdn = receive(new NxdnDecoder(), generateNxdnSignal(1, [...nxdnCall(2), ...repeated(3, { kind: "idle" })]));
  assert.deepEqual(Object.keys(nxdn.calls[0]).sort(), CALL);
  assert.deepEqual(Object.keys(nxdn.status).sort(), [...STATUS, "channel", "rate", "source"].sort());
});

test("The Demo networks are read through the whole receiver, and logged once", async () => {
  for (const [system, freqHz, text, detail] of [["p25", 438_200_000, "NAC 5A1", "Rede ABCDE.123, local 1-4"], ["nxdn", 438_300_000, "RAN 7", "Rede 42, local 3"]]) {
    const demo = new DemoSDRDevice();
    demo.sampleRate = 1_024_000;
    await demo.setFrequency(438_400_000);
    const engine = new DspEngine(48_000, 2048);
    engine.configure({ centerFreqHz: 438_400_000, offsetHz: freqHz - 438_400_000, mode: "NFM", bandwidthHz: 12_500 });
    const log = new EventLog();
    const events = new DecodeEvents(log);
    let calls = 0;
    for (let i = 0; i < 260; i++) {
      const { decoded } = engine.processBlock(demo._generateBlock(32_768).iq, 1_024_000);
      calls += decoded.digital[system].calls.length;
      events.decoded(decoded, { freqHz });
      // While P25 is there, the others are not looked for: they could only be mistaken
      if (decoded.digital.p25.status.receiving) assert.deepEqual([decoded.digital.nxdn, decoded.dmr], [undefined, null]);
    }
    assert.ok(calls >= 1, system);
    const logged = log.items.filter((e) => e.type === system);
    assert.deepEqual(logged.map((e) => [e.text, e.detail]), [[text, detail]]);
  }
});
