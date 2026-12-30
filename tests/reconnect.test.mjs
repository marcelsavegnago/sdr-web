import test from "node:test";
import assert from "node:assert/strict";
import { Reconnector } from "../js/reconnect.js";

const radio = (serialNumber) => ({ vendorId: 1, productId: 2, serialNumber });

/** Virtual clock: run(ms) fires the timers due in that time. */
function setup(connect) {
  let t = 0;
  let timer = null;
  const usb = { devices: [], getDevices: async () => usb.devices };
  const r = new Reconnector({
    usb,
    connect,
    now: () => t,
    setTimer: (fn, ms) => (timer = { fn, at: t + ms }),
    clearTimer: (id) => { if (timer === id) timer = null; },
  });
  const run = async (ms) => {
    const end = t + ms;
    while (timer && timer.at <= end) {
      t = timer.at;
      const { fn } = timer;
      timer = null;
      await fn();
    }
    t = end;
  };
  return { r, usb, run };
}

test("Reconnector waits for the same radio and reports the downtime", async () => {
  const connected = [];
  const { r, usb, run } = setup(async (d, lost) => connected.push([d.serialNumber, lost.type]) > 0);
  assert.equal(r.start({ type: "hackrf", device: radio("A") }), true);
  usb.devices = [radio("B")];
  await run(3_600_000);
  assert.deepEqual(connected, []);
  usb.devices.push(radio("A"));
  await run(2000);
  assert.deepEqual(connected, [["A", "hackrf"]]);
  assert.equal(r.lost, null);
  assert.equal(r.count, 1);
  assert.equal(r.last.downMs, 3_602_000);
  await run(60_000);
  assert.equal(connected.length, 1);
});

test("Reconnector spaces out failing attempts without giving up, and can be cancelled", async () => {
  let attempts = 0;
  const { r, usb, run } = setup(async () => (attempts++, false));
  usb.devices = [radio("A")];
  r.start({ type: "hackrf", device: radio("A") });
  await run(60_000);
  assert.ok(attempts >= 4 && attempts <= 6, `${attempts} attempts in the first minute`);
  attempts = 0;
  await run(3_600_000);
  assert.ok(attempts >= 58 && attempts <= 61, `${attempts} attempts in an hour`);
  attempts = 0;
  r.cancel();
  await run(3_600_000);
  assert.equal(attempts, 0);
});

test("A radio that drops right after every reconnection is not hammered", async () => {
  let attempts = 0;
  const { r, usb, run } = setup(async () => (attempts++, true));
  usb.devices = [radio("A")];
  for (let i = 0; i < 6; i++) {
    r.start({ type: "hackrf", device: radio("A") });
    await run(70_000 * (i === 5) + 2000 * 2 ** i);
  }
  assert.equal(attempts, 6);
  assert.equal(r.count, 6);
});

test("Without getDevices there is nothing to wait for", () => {
  const r = new Reconnector({ usb: undefined, connect: async () => true });
  assert.equal(r.start({ type: "hackrf", device: radio("A") }), false);
  assert.equal(r.lost, null);
});

test("Reconnector tells a radio that left the USB from a transfer error", async () => {
  const usb = Object.assign(new EventTarget(), { devices: [radio("A")], getDevices: async () => usb.devices });
  const timers = [];
  const r = new Reconnector({ usb, connect: async () => true, setTimer: (fn) => timers.push(fn), clearTimer: () => {} });
  const plug = (serial) => usb.dispatchEvent(Object.assign(new Event("connect"), { device: radio(serial) }));
  r.start({ type: "hackrf", device: radio("A") });
  plug("B");
  await timers.at(-1)();
  assert.equal(r.last.replugged, false);
  r.start({ type: "hackrf", device: radio("A") });
  plug("A");
  await timers.at(-1)();
  assert.equal(r.last.replugged, true);
});
