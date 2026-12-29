import test from "node:test";
import assert from "node:assert/strict";
import { WakeLock } from "../js/wake-lock.js";

const flush = () => new Promise((r) => setImmediate(r));

function setup() {
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const locks = [];
  const api = {
    refuse: false,
    async request() {
      if (this.refuse) throw new Error("NotAllowedError");
      const lock = new EventTarget();
      lock.release = async () => lock.dispatchEvent(new Event("release"));
      locks.push(lock);
      return lock;
    },
  };
  const show = async (visibilityState) => {
    doc.visibilityState = visibilityState;
    if (visibilityState === "hidden") await locks.at(-1)?.release(); // as browsers do
    doc.dispatchEvent(new Event("visibilitychange"));
    await flush();
  };
  return { api, locks, show, wake: new WakeLock({ api, doc }) };
}

test("The computer is kept awake only while wanted, and again when the page is back", async () => {
  const { wake, locks, show } = setup();
  await show("visible");
  assert.equal(locks.length, 0);
  wake.set(true);
  wake.set(true);
  await flush();
  assert.equal(wake.active, true);
  assert.equal(locks.length, 1);
  await show("hidden");
  assert.equal(wake.active, false);
  await show("visible");
  assert.equal(wake.active, true);
  assert.equal(locks.length, 2);
  wake.set(false);
  await flush();
  assert.equal(wake.active, false);
});

test("A lock granted after reception stopped is given back, and a refusal is harmless", async () => {
  const { wake, api, show } = setup();
  wake.set(true);
  wake.set(false);
  await flush();
  assert.equal(wake.active, false);
  api.refuse = true;
  wake.set(true);
  await flush();
  assert.equal(wake.active, false);
  api.refuse = false;
  await show("visible");
  assert.equal(wake.active, true);
  new WakeLock({ api: undefined, doc: undefined }).set(true); // browser without the feature
});
