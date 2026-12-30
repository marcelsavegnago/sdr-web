// Web Audio continuous stereo player with ring buffer (AudioWorklet + ScriptProcessor fallback)

const CAPACITY = 48_000; // samples per channel

/** Stereo ring buffer: the oldest samples give way, and silence fills what is missing. */
class StereoRing {
  constructor(capacity) {
    this.capacity = capacity;
    this.left = new Float32Array(capacity);
    this.right = new Float32Array(capacity);
    this.clear();
  }

  clear() {
    this.readPos = 0;
    this.writePos = 0;
    this.available = 0;
  }

  write(left, right) {
    for (let i = 0; i < left.length; i++) {
      if (this.available >= this.capacity) {
        this.readPos = (this.readPos + 1) % this.capacity;
        this.available--;
      }
      this.left[this.writePos] = left[i];
      this.right[this.writePos] = right[i];
      this.writePos = (this.writePos + 1) % this.capacity;
      this.available++;
    }
  }

  read(left, right) {
    for (let i = 0; i < left.length; i++) {
      const has = this.available > 0;
      left[i] = has ? this.left[this.readPos] : 0;
      if (right) right[i] = has ? this.right[this.readPos] : 0;
      if (has) {
        this.readPos = (this.readPos + 1) % this.capacity;
        this.available--;
      }
    }
  }
}

// The worklet runs in another context, so it receives the source of the class above
const WORKLET_CODE = `
const StereoRing = ${StereoRing};
class RingBufferProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ring = new StereoRing(${CAPACITY});
    this.port.onmessage = ({ data }) => this.ring.write(data.left, data.right || data.left);
  }
  process(_inputs, outputs) {
    const [left, right] = outputs[0];
    if (left) this.ring.read(left, right);
    return true;
  }
}
registerProcessor("sdr-ring-buffer", RingBufferProcessor);
`;

export class AudioPlayer {
  constructor(sampleRate = 48_000) {
    this.sampleRate = sampleRate;
    this.ctx = null;
    this.gainNode = null;
    this.workletNode = null;
    this.scriptNode = null;
    this.volume = 0.7;
    this.muted = false;
    this.paused = false;
    this._fallbackRing = new StereoRing(CAPACITY);
  }

  async start() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx({ sampleRate: this.sampleRate });
      this.gainNode = this.ctx.createGain();
      this._applyGain();
      this.gainNode.connect(this.ctx.destination);

      if (this.ctx.audioWorklet && typeof Blob !== "undefined") {
        try {
          const blob = new Blob([WORKLET_CODE], { type: "application/javascript" });
          const url = URL.createObjectURL(blob);
          await this.ctx.audioWorklet.addModule(url);
          URL.revokeObjectURL(url);
          this.workletNode = new AudioWorkletNode(this.ctx, "sdr-ring-buffer", {
            numberOfInputs: 0,
            numberOfOutputs: 1,
            outputChannelCount: [2],
          });
          this.workletNode.connect(this.gainNode);
        } catch {
          this._setupFallback();
        }
      } else {
        this._setupFallback();
      }
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
  }

  _setupFallback() {
    this.scriptNode = this.ctx.createScriptProcessor(2048, 0, 2);
    this.scriptNode.onaudioprocess = (ev) => {
      this._fallbackRing.read(ev.outputBuffer.getChannelData(0), ev.outputBuffer.getChannelData(1));
    };
    this.scriptNode.connect(this.gainNode);
  }

  /** right is only needed when it differs from left. */
  push(samples, right = null) {
    if (!samples || samples.length === 0 || !this.ctx) return;
    if (this.workletNode) {
      const msg = { left: new Float32Array(samples), right: right && new Float32Array(right) };
      this.workletNode.port.postMessage(msg, right ? [msg.left.buffer, msg.right.buffer] : [msg.left.buffer]);
    } else if (this.scriptNode) {
      this._fallbackRing.write(samples, right || samples);
    }
  }

  setVolume(vol) {
    this.volume = Math.max(0, Math.min(1, Number(vol)));
    this._applyGain();
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    this._applyGain();
  }

  /** Silences this computer only: whoever listens from afar goes on. */
  setPaused(paused) {
    this.paused = Boolean(paused);
    this._applyGain();
  }

  _applyGain() {
    if (this.gainNode) this.gainNode.gain.value = this.muted || this.paused ? 0 : this.volume;
  }

  /** The received audio as a stream, not affected by the volume. Call release() when done. */
  capture() {
    const source = this.workletNode || this.scriptNode;
    const destination = this.ctx.createMediaStreamDestination();
    source.connect(destination);
    return { stream: destination.stream, release: () => source.disconnect(destination) };
  }

  /** Plays a stream with the volume of the app. Returns the function that stops it. */
  playStream(stream) {
    // Chrome only delivers a remote stream to Web Audio while a media element plays it too
    const element = new Audio();
    element.muted = true;
    element.srcObject = stream;
    element.play().catch(() => {});
    const source = this.ctx.createMediaStreamSource(stream);
    source.connect(this.gainNode);
    return () => {
      source.disconnect();
      element.srcObject = null;
    };
  }

  async stop() {
    if (this.workletNode) {
      try { this.workletNode.disconnect(); } catch {}
      this.workletNode = null;
    }
    if (this.scriptNode) {
      try { this.scriptNode.disconnect(); } catch {}
      this.scriptNode = null;
    }
    if (this.ctx) {
      try { await this.ctx.close(); } catch {}
      this.ctx = null;
      this.gainNode = null;
    }
    this._fallbackRing.clear();
  }
}
