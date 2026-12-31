// DMR identifier. The reference values come from ETSI TS 102 361-1, tables B.11, B.18 and D.2 and figure D.1.
import test from "node:test";
import assert from "node:assert/strict";
import { DspEngine } from "../js/dsp.js";
import { DemoSDRDevice } from "../js/demo.js";
import {
  DmrDecoder, SLOT_TYPES, decodeBlock, decodeEmbeddedLc, decodeShortLc, decodeTrellis, encodeBlock, encodeBurst, encodeRepeater, encodeEmbeddedLc, encodeShortLc,
  encodeTrellis, generateDmrSignal, idleBlock, lcParity, readNetwork, voiceBursts,
} from "../js/dmr.js";
import { DecodeEvents, EventLog } from "../js/event-log.js";

const idle = (n) => Array.from({ length: n }, () => ({ kind: "idle" }));

/** The same noise in every run. */
function noise(seed = 1) {
  let x = seed;
  const uniform = () => (x = (x * 16807) % 2147483647) / 2147483647;
  return () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
}

function receive(signal, { level = 0, offset = 0, decoder = new DmrDecoder(), block = 1536 } = {}) {
  const random = noise();
  const calls = [];
  const states = [];
  const packets = [];
  for (let at = 0; at < signal.length; at += block) {
    const samples = signal.slice(at, at + block).map((v) => v * 0.4 + offset + level * random());
    calls.push(...decoder.process(samples, 438_500_000));
    states.push(decoder.getStatus());
    packets.push(...decoder.packets);
  }
  return { calls, packets, states, status: states.at(-1) };
}

test("The error correction agrees with the standard", () => {
  assert.equal(SLOT_TYPES[0b00011001].toString(2).padStart(20, "0"), "00011001011001001010"); // also seen on the air
  assert.equal(SLOT_TYPES[0b10000000].toString(2).slice(0, 18), "100000000011110110");
  assert.deepEqual([...lcParity([0, 0, 0, 0, 0, 0, 0, 0, 1])], [0x0e, 0x38, 0x40]);
  assert.deepEqual([...lcParity([1, 0, 0, 0, 0, 0, 0, 0, 0])], [0x1c, 0xbc, 0xfd]);

  const sent = encodeBlock(idleBlock());
  const rows = Array.from({ length: 13 }, (_, r) => Array.from({ length: 15 }, (_, c) => sent[((r * 15 + c + 1) * 181) % 196]).join(""));
  assert.equal(rows[0], "000111111110100");
  assert.equal(rows[1], "100000111101101");
  assert.equal(rows[8], "010100100010101");
  assert.equal(rows[9], "010011100100011");
  assert.equal(rows[12], "010010101110110");
});

test("Damaged blocks are repaired, and refused when they are beyond repair", () => {
  const sent = encodeBlock(idleBlock());
  for (const i of [3, 50, 51, 52, 120, 190]) sent[i] ^= 1;
  assert.deepEqual(decodeBlock(sent), idleBlock());
  const random = noise(7);
  let accepted = 0;
  for (let n = 0; n < 200; n++) if (decodeBlock(Array.from({ length: 196 }, () => (random() > 0 ? 1 : 0)))) accepted++;
  assert.ok(accepted < 10, `${accepted} of 200 blocks of noise accepted`);

  const lc = [0, 0, 1, 0, ...Array.from({ length: 24 }, (_, i) => (i * 5) % 3 & 1)];
  const parts = encodeShortLc(lc);
  parts[2][4] ^= 1;
  assert.deepEqual(decodeShortLc(parts), lc);
});

test("The network and the site depend on the size of the network", () => {
  assert.deepEqual(readNetwork([0, 1, 0, 1, 0, 1, 0, 1, 0, 0, 0, 0, 1, 1]), { model: "small", net: 42, site: 3 });
  assert.deepEqual(readNetwork([1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1]), { model: "huge", net: 2, site: 5 });
});

test("A repeater: color code, slots, and how long each voice lasted", () => {
  const signal = generateDmrSignal(encodeRepeater({ colorCode: 9, slots: [idle(60), [...idle(10), ...voiceBursts(4), ...idle(24)]] }));
  for (const options of [{}, { level: 0.12, offset: 0.15 }, { offset: -0.2, block: 700 }]) {
    const { calls, states, status } = receive(signal, options);
    assert.equal(status.colorCode, 9);
    assert.equal(status.source, "repeater");
    assert.equal(status.network, null);
    assert.equal(calls.length, 1, JSON.stringify(calls));
    assert.equal(calls[0].slot, 2);
    assert.equal(calls[0].call, "group");
    assert.ok(Math.abs(calls[0].seconds - 1.44) < 0.1, `${calls[0].seconds}`);
    assert.ok(states.some((s) => s.slots[1].activity === "voice"));
    assert.ok(states.every((s) => s.slots[0].activity === "idle"));
  }
});

test("Each slot is told apart when both are in use", () => {
  const slots = [[...voiceBursts(3), ...idle(20)], [...idle(5), ...voiceBursts(5, "individual"), ...idle(8)]];
  const { calls } = receive(generateDmrSignal(encodeRepeater({ colorCode: 1, slots })));
  assert.deepEqual(calls.map((c) => [c.slot, c.call]), [[1, "group"], [2, "individual"]]);
});

test("A trunked network tells its number, on control and on voice channels", () => {
  const network = { model: "large", net: 11, site: 200 };
  const control = receive(generateDmrSignal(encodeRepeater({ colorCode: 3, network, controlChannel: true, slots: [Array(20).fill({ kind: "aloha" }), []] })));
  assert.deepEqual(control.status.network, network);
  assert.equal(control.status.controlChannel, true);
  assert.equal(control.status.slots[0].activity, "control");
  const voice = receive(generateDmrSignal(encodeRepeater({ colorCode: 3, network, slots: [voiceBursts(3), []] })));
  assert.deepEqual(voice.status.network, network);
  assert.equal(voice.status.controlChannel, false);
});

test("A radio without a repeater, which transmits half of the time", () => {
  for (const [source, expected, slot] of [["mobile", "mobile", null], ["direct1", "direct", 1], ["direct2", "direct", 2]]) {
    const signal = [];
    const random = noise(3);
    for (const burst of voiceBursts(5)) {
      const shape = generateDmrSignal(Uint8Array.from([...encodeBurst({ colorCode: 6, source, ...burst }), ...Array(24).fill(0)]));
      signal.push(...shape, ...Array.from({ length: 1440 }, () => 2 * random())); // noise while nobody transmits
    }
    signal.push(...Array.from({ length: 48_000 }, () => 2 * random()));
    const { calls, states, status } = receive(Float32Array.from(signal));
    const heard = states.find((s) => s.receiving && s.slots.some((x) => x.activity === "voice"));
    assert.equal(heard?.colorCode, 6, source);
    assert.equal(heard.source, expected);
    assert.equal(calls.length, 1, `${source} ${JSON.stringify(calls)}`);
    assert.equal(calls[0].slot, slot);
    assert.ok(Math.abs(calls[0].seconds - 1.8) < 0.15, `${calls[0].seconds}`);
    assert.equal(status.receiving, false);
  }
});

test("Noise is never taken for a DMR signal", () => {
  const { calls, states } = receive(new Float32Array(48_000 * 60), { level: 1 });
  assert.equal(calls.length, 0);
  assert.ok(states.every((s) => !s.receiving && s.colorCode === null));
});

test("A voice sync word alone, as noise may imitate, is not a call", () => {
  const listen = (bursts) => receive(generateDmrSignal(encodeRepeater({ colorCode: 1, slots: [[...idle(8), ...bursts, ...idle(20)], []] })));
  const alone = listen([{ kind: "voice", part: 0 }]);
  assert.equal(alone.calls.length, 0);
  assert.ok(alone.states.every((s) => s.slots[0].activity === "idle"));
  assert.equal(listen(voiceBursts(1).slice(0, 4)).calls.length, 1); // a very short one, but real
});

test("Another frequency starts from zero", () => {
  const decoder = new DmrDecoder();
  assert.equal(receive(generateDmrSignal(encodeRepeater({ colorCode: 2, slots: [idle(10), []] })), { decoder }).status.colorCode, 2);
  decoder.process(new Float32Array(480), 439_000_000);
  assert.equal(decoder.getStatus().colorCode, null);
});

test("Numbers of who is talking never leave the decoder", () => {
  const { calls, status } = receive(generateDmrSignal(encodeRepeater({ colorCode: 1, slots: [voiceBursts(2), []] })));
  assert.deepEqual(Object.keys(calls[0]).sort(), ["call", "colorCode", "emergency", "encryption", "freqHz", "seconds", "slot", "timestamp"]);
  assert.deepEqual(Object.keys(status.slots[0]).sort(), ["activity", "call", "emergency", "encryption"]);
});

const hexBytes = (hex) => hex.match(/../g).map((byte) => parseInt(byte, 16));
const hexBits = (hex) => [...hex].flatMap((ch) => [...parseInt(ch, 16).toString(2).padStart(4, "0")].map(Number));

/** What the decoder says of a repeater that sends these control messages. */
function network({ control = [], announcement }) {
  const bursts = [...idle(6), ...control.map((hex) => ({ kind: "control", bytes: hexBytes(hex) })), ...idle(14)];
  const { status } = receive(generateDmrSignal(encodeRepeater({ colorCode: 1, slots: [bursts, []], announcement: announcement && hexBits(announcement) })));
  return [status.system, status.restChannel, status.maker];
}

// Real messages of the makers, published by listeners in the forums of RadioReference (threads
// 209318, 213131, 452566 and 454634). The checks of the standard confirm them.
test("The networks of Motorola and Hytera, and the channel where they wait", () => {
  assert.deepEqual(network({ control: ["BE10C400000000000000"] }), ["capacityPlus", 4, "Motorola"]);
  assert.deepEqual(network({ control: ["BE10EA8066806A000000"] }), ["capacityPlus", 10, "Motorola"]);
  assert.deepEqual(network({ announcement: "F100308" }), ["capacityPlus", 3, "Motorola"]);
  assert.deepEqual(network({ control: ["BB10E40D422232516100", "BE10C300000000000000"] }), ["linkedCapacityPlus", 3, "Motorola"]);
  assert.deepEqual(network({ control: ["0A6820CF000036000000"] }), ["xpt", 2, "Hytera"]);
  assert.deepEqual(network({ control: ["4A6812FF008C00000000"] }), ["xpt", 1, "Hytera"]);
  assert.deepEqual(network({ announcement: "8682000" }), ["xpt", 2, "Hytera"]);
  assert.deepEqual(network({ control: ["0A68100F000000000000".replace("10", "F0")] }), ["xpt", null, "Hytera"]);
  assert.deepEqual(network({}), [null, null, null]);
});

test("Connect Plus tells its network, without a mark of its maker", () => {
  const announcement = hexBits("A077030"); // number 119
  const { status } = receive(generateDmrSignal(encodeRepeater({ colorCode: 1, slots: [idle(30), []], announcement })));
  assert.equal(status.system, "connectPlus");
  assert.deepEqual(status.network, { net: 119, site: null });
  assert.equal(status.controlChannel, true);
});

test("Encrypted calls are marked, with the cipher when it is announced", () => {
  for (const cipher of ["arc4", "des", "aes128", "aes256", "unknown"]) {
    const slots = [[...voiceBursts(3, "group", cipher), ...idle(4), ...voiceBursts(3), ...idle(4)], []];
    const { calls, status } = receive(generateDmrSignal(encodeRepeater({ colorCode: 1, slots })));
    assert.deepEqual(calls.map((c) => c.encryption), [cipher, null]);
    assert.equal(status.slots[0].encryption, null);
  }
  // Nothing but the mark: the beginning of the call was not heard, nor its end
  const middle = voiceBursts(4, "individual", "aes256").filter((b) => b.kind === "voice");
  const { calls } = receive(generateDmrSignal(encodeRepeater({ colorCode: 1, slots: [[...idle(4), ...middle, ...idle(8)], []], announcement: Array(28).fill(0) })));
  assert.deepEqual(calls.map((c) => [c.call, c.encryption]), [["individual", "unknown"]]);
});

const ADDRESSES = [0, 0, 1, 0, 0, 2];
const header = (first, second, eighth = 0x83, ninth = 0) => ({ kind: "dataHeader", bytes: [first, second, ...ADDRESSES, eighth, ninth] });
const chunks = (bytes, size) => Array.from({ length: Math.ceil(bytes.length / size) }, (_, i) => Array.from({ length: size }, (_, k) => bytes[i * size + k] ?? 0));
function ipPacket(port, protocol = 17) {
  const ports = [port >> 8, port & 255];
  return [0x45, 0, 0, 48, 0, 1, 0, 0, 64, protocol, 0, 0, 12, 0, 0, 1, 13, 0, 0, 1, ...ports, ...ports, 0, 28, 0, 0, ...Array(20).fill(0x41)];
}

test("Data packets are told apart by kind", () => {
  const plain = (port, protocol) => [header(0x02, 0x40), ...chunks(ipPacket(port, protocol), 12).map((bytes) => ({ kind: "data", bytes }))];
  const confirmed = (port, first = 0) => [header(0x03, 0x40), ...chunks(ipPacket(port), 16).map((c, i) => ({ kind: "dataThreeQuarters", bytes: [(first + i) << 1, 0, ...c] }))];
  const compressed = (...start) => [header(0x02, 0x30), { kind: "data", bytes: [0, 1, 0, ...start, ...Array(9 - start.length).fill(0)] }];
  const cases = [
    [plain(4001), ["lrrp"]],
    [plain(4005), ["registration"]],
    [plain(4007), ["text"]],
    [plain(4007, 6), ["other"]],
    [plain(9999), ["other"]],
    [plain(4001).slice(0, 2), ["other"]], // cut short
    [confirmed(4001), ["lrrp"]],
    [confirmed(4007, 1), []], // only the parts sent again
    [compressed(1, 1), ["text"]],
    [compressed(2, 2), ["location"]],
    [compressed(0, 0, 0x0f, 0xa1, 0x0f, 0xa1), ["lrrp"]],
    [[{ kind: "dataHeader", bytes: hexBytes("0D931001A40027115510") }], ["text"]], // real, from Hytera
    [[header(0x00, 0x05)], ["location"]],
    [[header(0x00, 0x05, 0, 0x80)], ["other"]], // supplementary data
    [[header(0x0e, 0xa0)], ["status"]],
    [[header(0x01, 0x40)], []], // an answer
    [[header(0x03, 0x90), header(0x4f, 0x10)], ["other"]], // of a manufacturer, with two headers
  ];
  for (const [bursts, expected] of cases) {
    const signal = generateDmrSignal(encodeRepeater({ colorCode: 1, slots: [[], [...idle(6), ...bursts, ...idle(8)]] }));
    const { packets } = receive(signal, { level: 0.05 });
    assert.deepEqual(packets.map((p) => p.kind), expected, JSON.stringify(bursts[0]));
    assert.ok(packets.every((p) => p.slot === 2 && Object.keys(p).sort().join() === "freqHz,kind,slot,timestamp"));
  }
});

test("The other error corrections of the standard repair the signal", () => {
  const lc = Uint8Array.from([3, 0, 0x40, 1, 2, 3, 200, 5, 255]);
  const parts = encodeEmbeddedLc(lc);
  parts[1][7] ^= 1;
  assert.deepEqual(decodeEmbeddedLc(parts), lc);
  parts[1][15] ^= 1;
  assert.equal(decodeEmbeddedLc(parts), null);

  const bits = Array.from({ length: 144 }, (_, i) => ((i * i) % 7) & 1);
  const sent = encodeTrellis(bits);
  for (const i of [10, 130]) sent[i] ^= 1;
  assert.deepEqual(decodeTrellis(sent), bits);
});

test("The Demo repeater is read through the whole receiver, and logged once", async () => {
  const demo = new DemoSDRDevice();
  demo.sampleRate = 1_024_000;
  await demo.setFrequency(438_600_000);
  const engine = new DspEngine(48_000, 2048);
  engine.configure({ centerFreqHz: 438_600_000, offsetHz: -100_000, mode: "NFM", bandwidthHz: 12_500, squelchDb: -110 });
  const log = new EventLog();
  const events = new DecodeEvents(log);
  const calls = [];
  let dmr;
  for (let i = 0; i < 150; i++) {
    const { decoded } = engine.processBlock(demo._generateBlock(32768).iq, 1_024_000, 0);
    ({ dmr } = decoded);
    calls.push(...decoded.dmrCalls);
    events.decoded(decoded, { freqHz: 438_500_000, mode: "NFM", source: "Demo" });
  }
  assert.equal(dmr.colorCode, 5);
  assert.deepEqual(dmr.network, { model: "small", net: 42, site: 3 });
  assert.equal(calls.length, 1);
  const logged = log.items.filter((ev) => ev.type === "dmr");
  assert.equal(logged.length, 1);
  assert.match(logged[0].detail, /42/);

  engine.configure({ mode: "AM" });
  assert.equal(engine.processBlock(demo._generateBlock(32768).iq, 1_024_000, 0).decoded.dmr, null);
});
