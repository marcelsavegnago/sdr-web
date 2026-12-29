import test from "node:test";
import assert from "node:assert/strict";
import { HackRFDevice } from "../js/hackrf.js";
import { RTLSDRDevice, r820tRfBand } from "../js/rtlsdr.js";
import { blocksFor, streamBulkIn } from "../js/usb-stream.js";

const flush = () => new Promise((r) => setImmediate(r));

function createStreamUsb() {
  return {
    opened: true,
    pending: [],
    maxPending: 0,
    submitted: 0,
    halts: 0,
    writes: [],
    transferIn() {
      this.submitted++;
      return new Promise((resolve, reject) => {
        this.pending.push({ resolve, reject });
        this.maxPending = Math.max(this.maxPending, this.pending.length);
      });
    },
    async controlTransferOut(setup, data) {
      this.writes.push({ ...setup, data: data ? Array.from(data) : [] });
      return { status: "ok" };
    },
    async controlTransferIn(_setup, len) {
      return { status: "ok", data: new DataView(new Uint8Array(len).fill(0xff).buffer) };
    },
    async clearHalt() {
      assert.equal(this.pending.length, 0, "clear the halt only after all queued transfers settle");
      this.halts++;
    },
    complete(value) {
      this.pending.shift().resolve({ status: "ok", data: new DataView(new Uint8Array([value, value]).buffer) });
    },
  };
}

for (const [name, Radio, minDepth] of [["HackRF", HackRFDevice, 4], ["RTL-SDR", RTLSDRDevice, 8]]) {
  test(`${name} keeps several USB reads queued and delivers blocks in order`, async () => {
    const usb = createStreamUsb();
    const radio = new Radio(usb);
    const got = [];
    await radio.startRx((iq) => got.push(iq[0]));
    const depth = usb.pending.length;
    assert.ok(depth >= minDepth, `queue depth ${depth}`);

    // A burst of completions, as after a main-thread stall
    for (let i = 1; i <= depth; i++) usb.complete(i);
    await flush();
    assert.equal(got.length, depth);
    assert.deepEqual(got, [...got].sort((a, b) => a - b));
    assert.equal(usb.pending.length, depth, "queue is refilled");
    assert.equal(usb.maxPending, depth);

    const stopping = radio.stopRx();
    while (usb.pending.length) usb.complete(9);
    await stopping;
    assert.equal(got.length, depth, "no data after stop");
    const submitted = usb.submitted;
    await flush();
    assert.equal(usb.submitted, submitted, "no new reads after stop");
  });

  test(`${name} recovers from a stalled endpoint and reports a lost device once`, async () => {
    const usb = createStreamUsb();
    const radio = new Radio(usb);
    const got = [];
    const errors = [];
    await radio.startRx((iq) => got.push(iq[0]), (err) => errors.push(err.message));
    const depth = usb.pending.length;
    for (const { resolve } of usb.pending.splice(0)) resolve({ status: "stall" });
    await flush();
    assert.equal(usb.halts, 1);
    assert.equal(usb.pending.length, depth);
    usb.complete(5);
    await flush();
    assert.equal(got.length, 1);

    for (const { reject } of usb.pending.splice(0)) reject(new Error("device lost"));
    await flush();
    assert.deepEqual(errors, ["device lost"]);
    assert.equal(usb.pending.length, 0);
    await radio.stopRx();
  });
}

test("RTL-SDR selects the R820T input filter for each frequency", async () => {
  // Values from librtlsdr's freq_ranges table, indexed by LO frequency
  assert.deepEqual(r820tRfBand(30e6), { openDrain: 0x08, rfMux: 0x02, trackingFilter: 0xdf });
  assert.deepEqual(r820tRfBand(74.9e6), { openDrain: 0x08, rfMux: 0x02, trackingFilter: 0x58 });
  assert.deepEqual(r820tRfBand(103e6), { openDrain: 0x00, rfMux: 0x02, trackingFilter: 0x34 });
  assert.deepEqual(r820tRfBand(147e6), { openDrain: 0x00, rfMux: 0x02, trackingFilter: 0x14 });
  assert.deepEqual(r820tRfBand(437e6), { openDrain: 0x00, rfMux: 0x41, trackingFilter: 0x00 });
  assert.deepEqual(r820tRfBand(1093e6), { openDrain: 0x00, rfMux: 0x40, trackingFilter: 0x00 });

  const usb = createStreamUsb();
  const radio = new RTLSDRDevice(usb);
  const tunerReg = (reg) =>
    usb.writes.filter((w) => w.value === 0x34 && w.data.length === 2 && w.data[0] === reg).at(-1)?.data[1];
  await radio.setFrequency(144_390_000);
  assert.equal(tunerReg(0x1b), 0x14);
  assert.equal(tunerReg(0x1a) & 0xc3, 0x02);
  await radio.setFrequency(1_090_000_000);
  assert.equal(tunerReg(0x1b), 0x00);
  assert.equal(tunerReg(0x1a) & 0xc3, 0x40);
  await radio.setFrequency(60_000_000);
  assert.equal(tunerReg(0x1b), 0x7b);
  assert.equal(tunerReg(0x17) & 0x08, 0x08);
});

test("HackRF antenna power is off by default, needs reception and goes off before the radio stops", async () => {
  const usb = createStreamUsb();
  const sent = [];
  usb.controlTransferOut = async ({ request, value }) => {
    sent.push([request, value]);
    return { status: "ok" };
  };
  const radio = new HackRFDevice(usb);
  radio._opened = true;
  await assert.rejects(radio.setAntennaPower(true), /durante a recepção/);
  await radio.startRx(() => {});
  assert.deepEqual(sent, [[1, 1]]);
  await radio.setAntennaPower(true);
  const stopping = radio.stopRx();
  await flush();
  while (usb.pending.length) usb.complete(0);
  await stopping;
  assert.deepEqual(sent, [[1, 1], [23, 1], [23, 0], [1, 0]]);
  assert.equal(radio.antennaPower, false);
});

test("The USB queue holds the same time of signal at any rate, and follows a change", async () => {
  assert.equal(blocksFor(0.25, 2_000_000, 32768, 16), 16);
  assert.equal(blocksFor(0.25, 8_000_000, 32768, 16), 62);
  assert.equal(blocksFor(0.25, undefined, 32768, 16), 16);

  let depth = 4;
  let active = true;
  const waiting = [];
  const seen = [];
  const device = { transferIn: () => new Promise((resolve) => waiting.push(resolve)) };
  const deliver = async (n) => {
    waiting.shift()({ status: "ok", data: new DataView(new Uint8Array([n]).buffer) });
    await new Promise((r) => setTimeout(r));
  };
  const loop = streamBulkIn({
    device, transferBytes: 512, queueDepth: () => depth, isActive: () => active, onData: (b) => seen.push(b[0]),
  });
  assert.equal(waiting.length, 4);
  depth = 7;
  await deliver(1);
  assert.equal(waiting.length, 7);
  depth = 2;
  for (let n = 2; n <= 7; n++) await deliver(n);
  assert.equal(waiting.length, 2, "shrinks as transfers complete");
  active = false;
  await deliver(8);
  await deliver(9);
  await loop;
  assert.deepEqual(seen, [1, 2, 3, 4, 5, 6, 7]);
});
