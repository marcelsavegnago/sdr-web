// Waits for a radio that was lost (loose cable, USB reset) and connects it again.
// WebUSB lists the radios the user already allowed, so no chooser is needed. A radio
// without a serial number loses that permission when unplugged: the user has to connect it.

const POLL_MS = 2000;
const MAX_DELAY_MS = 60_000;
const STABLE_MS = 30_000;

export const sameRadio = (a, b) =>
  a === b ||
  (a.vendorId === b.vendorId && a.productId === b.productId && (a.serialNumber || "") === (b.serialNumber || ""));

export class Reconnector {
  /**
   * connect(usbDevice, lost) resolves to true when the radio is receiving again.
   * Attempts on a radio that is present but fails get further apart, up to one a minute.
   */
  constructor({
    usb,
    connect,
    onChange = () => {},
    now = () => Date.now(),
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (id) => clearTimeout(id),
  }) {
    Object.assign(this, { usb, connect, onChange, now, setTimer, clearTimer });
    this.lost = null; // { type, device, … } while waiting
    this.count = 0;
    this.last = null; // { at, downMs, replugged } of the last reconnection
    this._timer = null;
    this._failures = 0;
    this._busy = false;
    usb?.addEventListener?.("connect", ({ device }) => {
      if (!this.lost) return;
      // Tells a radio that left the USB (cable, power, reset) from a mere transfer error
      if (device && sameRadio(device, this.lost.device)) this.lost.replugged = true;
      this._failures = 0;
      this._schedule(500); // the radio needs a moment after being plugged in
    });
  }

  get available() {
    return typeof this.usb?.getDevices === "function";
  }

  start(lost) {
    if (!this.available) return false;
    // A radio that keeps dropping right after connecting counts as failing
    if (!this.last || this.now() - this.last.at > STABLE_MS) this._failures = 0;
    else this._failures++;
    this.lost = { ...lost, since: this.now() };
    this._schedule();
    this.onChange();
    return true;
  }

  cancel() {
    this.clearTimer(this._timer);
    if (!this.lost) return;
    this.lost = null;
    this.onChange();
  }

  /** The user connected a radio: count from zero. */
  reset() {
    this.cancel();
    this.count = 0;
    this.last = null;
    this._failures = 0;
  }

  _schedule(ms = Math.min(MAX_DELAY_MS, POLL_MS * 2 ** this._failures)) {
    this.clearTimer(this._timer);
    this._timer = this.setTimer(() => this._try(), ms);
  }

  async _try() {
    const lost = this.lost;
    if (!lost || this._busy) return;
    this._busy = true;
    let ok = false;
    try {
      const found = (await this.usb.getDevices()).find((d) => sameRadio(d, lost.device));
      if (found && this.lost === lost) {
        ok = await this.connect(found, lost);
        if (!ok) this._failures++;
      }
    } catch {
      this._failures++;
    } finally {
      this._busy = false;
    }
    if (ok && this.lost === lost) {
      this.lost = null;
      this.count++;
      this.last = { at: this.now(), downMs: this.now() - lost.since, replugged: Boolean(lost.replugged) };
    } else if (this.lost) {
      this._schedule();
    }
    this.onChange();
  }
}
