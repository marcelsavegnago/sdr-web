// Decodes the captures in tests/captures/ (recorded with a real radio) and checks the result.
import test from "node:test";
import assert from "node:assert/strict";
import { openAsBlob } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { DspEngine } from "../js/dsp.js";
import { DemoSDRDevice } from "../js/demo.js";
import { IqRecorder } from "../js/iq-recorder.js";
import { DATATYPES, openCapture } from "../js/sigmf.js";

const BLOCK_PAIRS = 32768;
const LISTS = ["adsbFrames", "acarsMessages", "aprsPackets", "ismPackets", "aisMessages", "pocsagMessages", "vdl2Frames", "sstvRows", "noaaLines"];

async function decode(file, config = {}) {
  const cap = await openCapture([file]);
  const { bytesPerPair, toFloat } = DATATYPES[cap.datatype];
  const engine = new DspEngine(48_000, 2048);
  engine.configure({
    centerFreqHz: cap.freqHz,
    offsetHz: cap.offsetHz ?? 0,
    squelchDb: -110,
    ...(cap.mode ? { mode: cap.mode, bandwidthHz: cap.bandwidthHz } : {}),
    ...config,
  });
  const got = { rdsPs: "", cwText: "", ...Object.fromEntries(LISTS.map((k) => [k, 0])) };
  for (let pos = 0; pos < cap.pairs; pos += BLOCK_PAIRS) {
    const end = Math.min(cap.pairs, pos + BLOCK_PAIRS);
    const bytes = new Uint8Array(await cap.blob.slice(pos * bytesPerPair, end * bytesPerPair).arrayBuffer());
    const { iq, clipRatio } = toFloat(bytes);
    const { decoded } = engine.processBlock(iq, cap.sampleRate, clipRatio);
    for (const k of LISTS) got[k] += decoded[k].length;
    got.cwText += decoded.cwAppended;
    if (decoded.rds?.ps) got.rdsPs = decoded.rds.ps;
  }
  return got;
}

function check(got, expect) {
  for (const [key, want] of Object.entries(expect)) {
    assert.ok(key in got, `unknown expectation "${key}"`);
    if (typeof want === "number") assert.ok(got[key] >= want, `${key}: ${got[key]}, expected at least ${want}`);
    else assert.ok(got[key].includes(want), `${key}: "${got[key]}", expected "${want}"`);
  }
}

async function recordDemo(freqHz, sampleRate, mode, bandwidthHz, seconds) {
  const demo = new DemoSDRDevice();
  demo.sampleRate = sampleRate;
  await demo.setFrequency(freqHz);
  const rec = new IqRecorder();
  rec.start({ freqHz, sampleRate, datatype: "ci8", source: "Demo", mode, bandwidthHz, offsetHz: 0 });
  while (rec.durationSec < seconds) rec.push(demo._generateBlock(BLOCK_PAIRS).iq);
  const { blob, filename } = rec.stop();
  return new File([blob], filename);
}

test("A recorded Demo signal still decodes after being saved and reopened", async () => {
  check(await decode(await recordDemo(99_500_000, 1_024_000, "WFM", 180_000, 4)), { rdsPs: "SDR WEB" });
  check(await decode(await recordDemo(1_090_000_000, 2_000_000, "AM", 10_000, 2)), { adsbFrames: 3 });
  check(await decode(await recordDemo(161_975_000, 1_024_000, "NFM", 12_500, 4)), { aisMessages: 1 });
  check(await decode(await recordDemo(439_987_500, 1_024_000, "NFM", 12_500, 4)), { pocsagMessages: 1 });
});

const dir = fileURLToPath(new URL("./captures/", import.meta.url));
for (const name of (await readdir(dir)).filter((n) => n.endsWith(".sigmf"))) {
  test(`Real capture ${name}`, async () => {
    const spec = JSON.parse(await readFile(`${dir}${name.replace(/\.sigmf$/, ".json")}`, "utf8"));
    assert.ok(Object.keys(spec.expect || {}).length, "the .json needs at least one expectation");
    const blob = await openAsBlob(dir + name);
    check(await decode(new File([blob], name), spec.config), spec.expect);
  });
}
