import test from "node:test";
import assert from "node:assert/strict";
import { RdsDecoder, buildRdsGroups } from "../js/decoders.js";

const GROUP_BITS = 104;
const groups = buildRdsGroups({ pi: 0xb092, ps: "STATION " });
const bits = groups.flat().flatMap((word) => Array.from({ length: 26 }, (_, i) => (word >>> (25 - i)) & 1));

/** Repeatable noise. */
function noiseBits(count) {
  let x = 0x2545f491;
  return Array.from({ length: count }, () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return x & 1;
  });
}

test("RDS does not take noise for a station", () => {
  const dec = new RdsDecoder();
  let pis = 0;
  for (const bit of noiseBits(1187 * 300)) {
    dec._pushBit(bit); // five minutes between stations
    if (dec.pi && dec.synced) pis++;
  }
  assert.equal(pis, 0);
});

test("RDS locks within two blocks and recovers at once from lost samples", () => {
  const dec = new RdsDecoder();
  const seen = new Set();
  const push = (list) => list.forEach((bit) => {
    dec._pushBit(bit);
    if (dec.pi) seen.add(dec.pi);
  });
  push(noiseBits(500));
  push(bits.slice(0, GROUP_BITS * 4));
  assert.ok(dec.groupsDecoded >= 3, `${dec.groupsDecoded} groups`);
  for (let i = 0; i < 20; i++) {
    const before = dec.groupsDecoded;
    push(bits.slice(37 + i, 37 + i + GROUP_BITS * 5)); // the alignment changes every time
    assert.ok(dec.groupsDecoded - before >= 3, `${dec.groupsDecoded - before} of about 4 groups`);
  }
  assert.deepEqual([...seen], ["B092"]);
});
