// Plays a SigMF capture as if it were a radio: same block size and pace as live reception.
import { DATATYPES } from "./sigmf.js";

const BLOCK_PAIRS = 32768;
const READ_BLOCKS = 32;
// After a longer pause (hidden tab, busy computer) continue from there instead of rushing.
const MAX_BEHIND_MS = 1500;

export class ReplayDevice {
  constructor(capture, { loop = false, onEnd = () => {}, now = () => performance.now() } = {}) {
    this.type = "replay";
    this.name = capture.name;
    this.capture = capture;
    this.sampleRate = capture.sampleRate;
    this.frequency = capture.freqHz;
    this.loop = loop;
    this.onEnd = onEnd;
    this.positionSec = 0;
    this._now = now;
    this._session = null;
  }

  async open() {}

  async startRx(onSamples, onError) {
    const session = (this._session = {});
    this._run(session, onSamples).catch((err) => {
      if (this._session === session) onError?.(err);
    });
  }

  /** onSamples returns false when the DSP is busy: the block waits, it is never dropped. */
  async _run(session, onSamples) {
    const { blob, pairs, datatype, sampleRate } = this.capture;
    const { bytesPerPair, toFloat } = DATATYPES[datatype];
    const active = () => this._session === session;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let pos = 0;
    let due = this._now();

    while (active()) {
      const end = Math.min(pairs, pos + BLOCK_PAIRS * READ_BLOCKS);
      const buf = new Uint8Array(await blob.slice(pos * bytesPerPair, end * bytesPerPair).arrayBuffer());
      const first = pos;
      while (pos < end && active()) {
        const wait = due - this._now();
        if (wait > 1) {
          await sleep(wait);
          continue;
        }
        if (wait < -MAX_BEHIND_MS) due = this._now();
        const n = Math.min(BLOCK_PAIRS, end - pos);
        const from = (pos - first) * bytesPerPair;
        const { iq, clipRatio } = toFloat(buf.subarray(from, from + n * bytesPerPair));
        while (active() && onSamples(iq, sampleRate, clipRatio) === false) await sleep(4);
        pos += n;
        due += (n / sampleRate) * 1000;
        this.positionSec = pos / sampleRate;
      }
      if (pos >= pairs) {
        if (!this.loop) break;
        pos = 0;
      }
    }
    if (active()) {
      this._session = null;
      this.onEnd();
    }
  }

  async stopRx() {
    this._session = null;
  }

  async close() {
    this._session = null;
  }
}
