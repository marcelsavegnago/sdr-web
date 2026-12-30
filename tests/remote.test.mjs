import test from "node:test";
import assert from "node:assert/strict";
import { R820T_GAINS_DB } from "../js/rtlsdr.js";
import { tuneOpus } from "../js/remote-link.js";
import {
  REMOTE_GAINS, REMOTE_SETTINGS, changedSettings, decodeCode, encodeCode, hasInvite, inviteLink, packLive, parseCommand, parseState, unpackLive,
} from "../js/remote-protocol.js";

const command = (set, extra) => parseCommand(JSON.stringify({ type: "set", seq: 1, set, ...extra }));

test("A code survives the trip inside a link, even with line breaks", async () => {
  const sdp = "v=0\r\n" + "a=candidate:1 1 udp 1 192.0.2.1 5000 typ host\r\n".repeat(20);
  const code = await encodeCode({ type: "offer", id: "abc", sdp });
  const link = inviteLink("https://example.org/sdr-web/?x=1#old", code);
  assert.ok(link.startsWith("https://example.org/sdr-web/?x=1#remote="));
  assert.ok(hasInvite(new URL(link).hash));
  const broken = ` ${link.slice(0, 80)}\n${link.slice(80)} `;
  assert.deepEqual(await decodeCode(broken, "offer"), { type: "offer", id: "abc", sdp, wan: false, compatible: true });
  assert.equal((await decodeCode(await encodeCode({ type: "offer", id: "abc", sdp, wan: true }), "offer")).wan, true);
  assert.equal(await decodeCode(code, "answer"), null);
});

test("Damaged, oversized or foreign codes are refused", async () => {
  const code = await encodeCode({ type: "offer", id: "abc", sdp: "v=0" });
  for (const bad of ["", "hello", code.slice(0, -6), "A".repeat(30_000), "https://example.org/", "<script>"]) {
    assert.equal(await decodeCode(bad, "offer"), null, bad.slice(0, 20));
  }
  const bomb = await encodeCode({ type: "offer", id: "abc", sdp: "a".repeat(5_000_000) });
  assert.ok(bomb.length < 20_000);
  assert.equal(await decodeCode(bomb, "offer"), null);
});

test("A visitor cannot reach the amplifier, the antenna power or anything outside the list", () => {
  const { set } = command({
    freqHz: 99_500_000, mode: "WFM", bandwidthHz: 180_000, lnaGain: 24,
    amp: true, ampEnable: true, antennaPower: true, sampleRate: 8_000_000, ppmHackrf: 100, watch: [{ freqHz: 1e8, mode: "NFM", bandwidthHz: 1e4 }], volume: 100,
  });
  assert.deepEqual(Object.keys(set).sort(), ["bandwidthHz", "freqHz", "lnaGain", "mode"]);
  for (const key of [...REMOTE_SETTINGS, ...REMOTE_GAINS]) assert.doesNotMatch(key, /amp|antenna|bias|power/i);
});

test("Invalid commands and values are dropped", () => {
  for (const bad of ["", "{", "null", "[]", '{"type":"set"}', '{"type":"set","seq":1.5,"set":{}}', "x".repeat(5_000), 7, null]) {
    assert.equal(parseCommand(bad), null);
  }
  assert.deepEqual(command({ freqHz: 1, mode: "constructor", squelchDb: "x", lnaGain: 41, vgaGain: -2, rtlGain: 29, rtlAgc: 1 }).set, {});
  assert.equal(command({ rtlGain: R820T_GAINS_DB.length - 1 }).set.rtlGain, R820T_GAINS_DB.length - 1);
  assert.equal(command({}, { keepOffset: "yes" }).keepOffset, false);
});

test("Only what changed is sent, and the bandwidth goes with its mode", () => {
  const from = { freqHz: 1e8, mode: "NFM", bandwidthHz: 12_500, stereo: true };
  assert.equal(changedSettings(from, { ...from }), null);
  assert.deepEqual(changedSettings(from, { ...from, freqHz: 2e8 }), { freqHz: 2e8 });
  assert.deepEqual(changedSettings(from, { ...from, bandwidthHz: 10_000 }), { mode: "NFM", bandwidthHz: 10_000 });
});

test("The visitor checks the state that arrives", () => {
  const good = { type: "state", ack: 3, set: { mode: "AM", bandwidthHz: 8_000 }, centerFreqHz: 1e8, offsetHz: 0, sampleRate: 2e6, radio: "x".repeat(90), gains: "hackrf", canControl: 1 };
  const state = parseState(JSON.stringify(good));
  assert.equal(state.radio.length, 40);
  assert.equal(state.canControl, false);
  assert.equal(state.station, "");
  assert.equal(parseState(JSON.stringify({ ...good, sampleRate: 0 })), null);
  assert.equal(parseState(JSON.stringify({ ...good, centerFreqHz: null })), null);
});

test("The spectrum keeps its peaks in one byte per bin", () => {
  const metrics = { signalDb: -20.5, snrDb: 40.25, clipPct: 1, squelchOpen: true, stereo: false };
  const spectrum = new Float32Array(4096).fill(-90);
  spectrum[1001] = -25;
  const buffer = packLive(spectrum, { centerFreqHz: 5_999_999_999, sampleRate: 8e6, metrics });
  assert.ok(buffer.byteLength < 2_100);
  const live = unpackLive(buffer);
  assert.deepEqual(live.metrics, metrics);
  assert.equal(live.centerFreqHz, 5_999_999_999);
  assert.equal(live.spectrumDb.length, 2048);
  assert.ok(Math.abs(live.spectrumDb[500] + 25) < 0.6);
  assert.ok(Math.abs(live.spectrumDb[0] + 90) < 0.6);
  assert.equal(unpackLive(new ArrayBuffer(10)), null);
  assert.equal(unpackLive(new ArrayBuffer(100_000)), null);
  assert.equal(unpackLive("text"), null);
});

test("Opus is asked for in stereo, once", () => {
  const sdp = "a=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10;useinbandfec=1\r\n";
  const tuned = tuneOpus(tuneOpus(sdp));
  assert.equal(tuned.match(/[; ]stereo=1/g).length, 1);
  assert.match(tuned, /minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1;maxaveragebitrate=64000\r\n/);
});
