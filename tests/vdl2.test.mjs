import test from "node:test";
import assert from "node:assert/strict";
import { ChannelTuner, DspEngine } from "../js/dsp.js";
import { DemoSDRDevice } from "../js/demo.js";
import { DecodeEvents, EventLog } from "../js/event-log.js";
import { ReedSolomon } from "../js/reed-solomon.js";
import {
  Vdl2ChannelReceiver, Vdl2Decoder, encodeStationExchange, encodeVdl2Burst, encodeVdl2Frame, extractFrames, frameCrc, generateVdl2Signal, parseVdl2Frame, readHeader, writeHeader,
} from "../js/vdl2.js";

const RATE = 50_000;
const ACARS = { registration: "PR-GXA", flight: "GL1420", label: "H1", blockId: "4", msgNo: "D01A", text: "TEST POS 123" };
const messageFrame = (length = 12) => encodeVdl2Frame({ from: "E48C10", to: "2A0001", acars: { ...ACARS, text: "TEST POS 123 ".repeat(80).slice(0, length) } });

function noiseSource(seed) {
  const next = () => ((seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0) + 0.5) / 2 ** 32;
  return () => Math.sqrt(-2 * Math.log(next())) * Math.cos(2 * Math.PI * next());
}

/** The signal with a frequency error and noise, with silence around it. snrDb: in the 10.5 kHz of the symbols. */
function received(signal, { rate = RATE, offsetHz = 0, snrDb = 30, seed = 1, padding = 3000 } = {}) {
  const noise = noiseSource(seed);
  const power = signal.reduce((sum, v) => sum + v * v, 0) / (signal.length / 2);
  const sigma = Math.sqrt(((power / 10 ** (snrDb / 10)) * (rate / 10_500)) / 2);
  const out = new Float32Array(signal.length + 4 * padding).map(() => sigma * noise());
  for (let n = 0; n < signal.length / 2; n++) {
    const phase = 1 + (2 * Math.PI * offsetHz * n) / rate;
    const [cos, sin] = [Math.cos(phase), Math.sin(phase)];
    out[2 * (n + padding)] += signal[2 * n] * cos - signal[2 * n + 1] * sin;
    out[2 * (n + padding) + 1] += signal[2 * n] * sin + signal[2 * n + 1] * cos;
  }
  return out;
}

function receive(iq, rate = RATE, block = 1554) {
  const receiver = new Vdl2ChannelReceiver();
  receiver.setSampleRate(rate);
  const out = [];
  for (let i = 0; i < iq.length; i += block) out.push(...receiver.process(iq.subarray(i, i + block)));
  return out;
}

const parsed = (bursts) => bursts.flatMap((b) => b.frames).map(parseVdl2Frame);

test("Reed-Solomon with the first root of VDL2 corrects 3 wrong bytes, or 6 that are pointed out", () => {
  const code = new ReedSolomon({ fieldPolynomial: 0x187, firstRoot: 120, parityBytes: 6 });
  const data = Uint8Array.from({ length: 249 }, (_, i) => (i * 91 + 7) & 0xff);
  const sent = Uint8Array.of(...code.parity(data), ...data);
  const damaged = (places) => sent.map((byte, at) => (places.includes(at) ? byte ^ (at + 1 || 1) : byte));
  const three = damaged([0, 77, 253]);
  assert.equal(code.correct(three), 3);
  assert.deepEqual(three, sent);
  const places = [1, 5, 60, 111, 200, 250];
  assert.equal(code.correct(damaged(places.slice(0, 4))), -1);
  const six = damaged(places);
  assert.equal(code.correct(six, places), 6);
  assert.deepEqual(six, sent);
});

test("VDL2 frames: addresses, ACARS text and airports of a ground station", () => {
  assert.equal(frameCrc(Buffer.from("123456789")), 0x906e); // CRC-16/X.25
  const { acars, ...frame } = parseVdl2Frame(messageFrame());
  assert.deepEqual(frame, { from: "E48C10", fromKind: "aircraft", to: "2A0001", toKind: "ground", type: "INFO", size: frame.size, onGround: false });
  const { mode, ack, moreBlocks, ...text } = acars;
  assert.deepEqual(text, { ...ACARS, blockId: "4" });

  const station = parseVdl2Frame(encodeVdl2Frame({ from: "2A0001", fromKind: "ground", to: "FFFFFF", toKind: "all", type: "XID", info: encodeStationExchange({ airports: ["SBAA", "SBBB"], location: { lat: -15.5, lon: -47.3 }, frequenciesHz: [136_975_000, 136_650_000] }) }));
  assert.deepEqual([station.location, station.frequenciesHz], [{ lat: -15.5, lon: -47.3 }, [136_975_000, 136_650_000]]);
  assert.deepEqual([station.fromKind, station.toKind, station.type, station.airports], ["ground", "all", "XID", ["SBAA", "SBBB"]]);
  const answer = parseVdl2Frame(encodeVdl2Frame({ from: "E48C10", to: "2A0001", type: "RR", onGround: true }));
  assert.deepEqual([answer.type, answer.size, answer.onGround], ["RR", 0, true]);
});

test("A frame needs flags around it and a check that matches", () => {
  const FLAG = [0, 1, 1, 1, 1, 1, 1, 0];
  const frame = [...messageFrame()];
  const crc = frameCrc(frame);
  const bitsOf = (bytes) => {
    const out = [];
    let ones = 0;
    for (const byte of bytes) {
      for (let b = 0; b < 8; b++) {
        const bit = (byte >> b) & 1;
        out.push(bit);
        ones = bit ? ones + 1 : 0;
        if (ones === 5) out.push((ones = 0));
      }
    }
    return out;
  };
  const good = bitsOf([...frame, crc & 0xff, crc >> 8]);
  assert.deepEqual(extractFrames([...FLAG, ...good, ...FLAG, ...good, ...FLAG]).map((f) => [...f]), [frame, frame]);
  const bad = good.slice();
  bad[100] ^= 1;
  assert.equal(extractFrames([...FLAG, ...bad, ...FLAG]).length, 0);
  assert.equal(extractFrames([...FLAG, ...good]).length, 0);
});

test("The header has the check of ICAO Annex 10, which corrects one wrong bit", () => {
  // The four ones in this length select the columns 14, 15, 17 and 19 of the matrix
  assert.deepEqual(writeHeader(120), [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1]);
  const burst = encodeVdl2Burst([messageFrame()]);
  const length = readHeader(burst);
  assert.ok(length > 300);
  for (let at = 0; at < 25; at++) assert.equal(readHeader(burst.map((bit, n) => (n === at ? bit ^ 1 : bit))), length, `bit ${at}`);
});

test("Bursts of any length are read, with a frequency error and several frames together", () => {
  // Short blocks have less check, and long bursts several blocks interleaved
  for (const [length, offsetHz] of [[0, -1500], [20, 1500], [60, 700], [200, -300], [900, 40]]) {
    const [message] = parsed(receive(received(generateVdl2Signal([messageFrame(length)], RATE), { offsetHz, seed: length + 1 })));
    assert.equal(message?.acars?.registration, "PR-GXA", `${length} characters`);
    assert.equal(message.acars.text.length, "TEST POS 123 ".repeat(80).slice(0, length).trim().length);
  }
  const inverted = received(generateVdl2Signal([messageFrame()], RATE), { offsetHz: 800 }).map((v, i) => (i % 2 ? -v : v));
  assert.equal(parsed(receive(inverted))[0]?.acars?.registration, "PR-GXA");
  const both = parsed(receive(received(generateVdl2Signal([messageFrame(), encodeVdl2Frame({ from: "E48C10", to: "2A0001", type: "RR" })], RATE))));
  assert.deepEqual(both.map((m) => m.type), ["INFO", "RR"]);
});

test("Weak bursts are corrected, and noise gives nothing", () => {
  let read = 0;
  let corrected = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const bursts = receive(received(generateVdl2Signal([messageFrame(150)], RATE), { offsetHz: 90 * seed - 900, snrDb: 16.5, seed }));
    if (parsed(bursts)[0]?.acars?.registration === "PR-GXA") read++;
    corrected += Math.max(0, bursts[0]?.corrected ?? 0);
  }
  assert.ok(read >= 16, `${read} of 20`);
  assert.ok(corrected > 5, `${corrected} bytes corrected`);
  const noise = noiseSource(5);
  assert.equal(receive(new Float32Array(2 * 20 * RATE).map(() => 0.1 * noise())).length, 0);
});

test("Bursts too weak to be read are noticed, once each, and other signals are not", () => {
  let unread = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const bursts = receive(received(generateVdl2Signal([messageFrame(150)], RATE), { offsetHz: 90 * seed - 900, snrDb: 12, seed }));
    assert.ok(bursts.length <= 1);
    unread += bursts.filter((b) => !b.frames.length).length;
  }
  assert.ok(unread >= 16, `${unread} of 20`);
  assert.deepEqual(receive(received(generateVdl2Signal([messageFrame(150)], RATE))).map((b) => b.frames.length), [1]);
  // Pulses of noise and a carrier that comes and goes
  const noise = noiseSource(9);
  const others = new Float32Array(2 * 20 * RATE);
  for (let n = 0; n < others.length / 2; n++) {
    const pulse = n % 25_000 < 2500 ? 1 : 0.05;
    const carrier = n % 50_000 > 30_000 ? 1 : 0;
    others[2 * n] = pulse * noise() + carrier * Math.cos(0.4 * n);
    others[2 * n + 1] = pulse * noise() + carrier * Math.sin(0.4 * n);
  }
  assert.equal(receive(others).length, 0);
});

test("Channels are separated, and only those inside the received band are looked at", () => {
  const center = 136_800_000;
  const rate = 1_024_000;
  assert.equal(Vdl2Decoder.channelsInside(center, 450_000).length, 16);
  assert.deepEqual(Vdl2Decoder.channelsInside(137_100_000, 140_000), [136_975_000]);
  assert.deepEqual(Vdl2Decoder.channelsInside(99_500_000, 450_000), []);
  const senders = [["E40001", 136_650_000], ["E40002", 136_675_000], ["E40003", 136_975_000]];
  const mixed = senders
    .map(([from, hz], seed) => received(generateVdl2Signal([encodeVdl2Frame({ from, to: "2A0001", acars: ACARS })], rate), { rate, offsetHz: hz - center, padding: 60_000, seed: seed + 1 }))
    .reduce((sum, x) => sum.map((v, i) => v + x[i]));
  const decoder = new Vdl2Decoder(() => new ChannelTuner());
  const got = [];
  for (let i = 0; i < mixed.length; i += 65_536) got.push(...decoder.processIq(mixed.subarray(i, i + 65_536), rate, center, 0.44 * rate, 1));
  assert.deepEqual(got.map((m) => [m.from, m.freqHz]).sort(), senders);

  const weak = received(generateVdl2Signal([messageFrame(150)], rate), { rate, offsetHz: 136_975_000 - center, snrDb: 12, padding: 60_000 });
  const unread = [];
  for (let i = 0; i < weak.length; i += 65_536) {
    decoder.processIq(weak.subarray(i, i + 65_536), rate, center, 0.44 * rate, 1);
    unread.push(...decoder.unread);
  }
  assert.deepEqual(unread, [136_975_000]);
});

test("The Demo signal goes through the whole receiver, when VDL2 is asked for or tuned", async () => {
  const run = async (config, freqHz = 136_975_000) => {
    const demo = new DemoSDRDevice();
    demo.sampleRate = 1_024_000;
    await demo.setFrequency(freqHz + 200_000);
    const engine = new DspEngine(48_000, 2048);
    engine.configure({ centerFreqHz: freqHz + 200_000, offsetHz: -200_000, mode: "AM", squelchAuto: true, ...config });
    const got = [];
    for (let n = 0; n < 3.5 * demo.sampleRate; n += 32768) got.push(...engine.processBlock(demo._generateBlock(32768).iq, demo.sampleRate).decoded.vdl2Frames);
    return got;
  };
  const got = await run({});
  assert.deepEqual(got.slice(0, 3).map((m) => m.acars?.registration ?? m.airports.join()), ["PR-GXA", "SBRP,SBSR", "PR-TYB"]);
  assert.equal(got[0].freqHz, 136_975_000);
  assert.equal(got[2].onGround, true);
  assert.equal((await run({ decoderMode: "off" })).length, 0);
  assert.equal((await run({}, 137_100_000)).length, 0);
  assert.ok((await run({ decoderMode: "vdl2" }, 137_100_000)).length >= 3);
});

test("The event log keeps the messages, and stations once per visit", () => {
  const log = new EventLog({ store: null, now: () => 1_000_000 });
  const events = new DecodeEvents(log);
  const station = { ...parseVdl2Frame(encodeVdl2Frame({ from: "2A0001", fromKind: "ground", to: "FFFFFF", toKind: "all", type: "XID", info: encodeStationExchange({ airports: ["SBAA"] }) })), freqHz: 136_975_000 };
  const message = { ...parseVdl2Frame(messageFrame()), freqHz: 136_975_000 };
  const ctx = { freqHz: 136_975_000, mode: "AM", source: "Demo" };
  events.decoded({ vdl2Frames: [station, message] }, ctx);
  events.decoded({ vdl2Frames: [station, message] }, ctx);
  const list = log.search({ type: "vdl2" });
  assert.equal(list.length, 3);
  assert.ok(list.some((ev) => ev.text === "PR-GXA GL1420" && ev.detail === "136.975 MHz · [H1] TEST POS 123"));
  assert.ok(list.some((ev) => ev.text.includes("2A0001") && ev.detail === "136.975 MHz · SBAA"));
});
