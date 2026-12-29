// Web Audio continuous player with ring buffer (AudioWorklet + ScriptProcessor fallback)

const WORKLET_CODE = `
class RingBufferProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.capacity = 48000;
    this.buf = new Float32Array(this.capacity);
    this.readPos = 0;
    this.writePos = 0;
    this.available = 0;
    this.port.onmessage = (e) => {
      const chunk = e.data;
      if (!chunk || !chunk.length) return;
      for (let i = 0; i < chunk.length; i++) {
        if (this.available >= this.capacity) {
          this.readPos = (this.readPos + 1) % this.capacity;
          this.available--;
        }
        this.buf[this.writePos] = chunk[i];
        this.writePos = (this.writePos + 1) % this.capacity;
        this.available++;
      }
    };
  }
  process(_inputs, outputs) {
    const out = outputs[0][0];
    if (!out) return true;
    for (let i = 0; i < out.length; i++) {
      if (this.available > 0) {
        out[i] = this.buf[this.readPos];
        this.readPos = (this.readPos + 1) % this.capacity;
        this.available--;
      } else {
        out[i] = 0;
      }
    }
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
    this._fallbackBuf = new Float32Array(48000);
    this._fbRead = 0;
    this._fbWrite = 0;
    this._fbAvail = 0;
  }

  async start() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx({ sampleRate: this.sampleRate });
      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = this.muted ? 0 : this.volume;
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
            outputChannelCount: [1],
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
    this.scriptNode = this.ctx.createScriptProcessor(2048, 0, 1);
    this.scriptNode.onaudioprocess = (ev) => {
      const out = ev.outputBuffer.getChannelData(0);
      for (let i = 0; i < out.length; i++) {
        if (this._fbAvail > 0) {
          out[i] = this._fallbackBuf[this._fbRead];
          this._fbRead = (this._fbRead + 1) % this._fallbackBuf.length;
          this._fbAvail--;
        } else {
          out[i] = 0;
        }
      }
    };
    this.scriptNode.connect(this.gainNode);
  }

  push(samples) {
    if (!samples || samples.length === 0 || !this.ctx) return;
    if (this.workletNode) {
      const copy = new Float32Array(samples);
      this.workletNode.port.postMessage(copy, [copy.buffer]);
    } else if (this.scriptNode) {
      const cap = this._fallbackBuf.length;
      for (let i = 0; i < samples.length; i++) {
        if (this._fbAvail >= cap) {
          this._fbRead = (this._fbRead + 1) % cap;
          this._fbAvail--;
        }
        this._fallbackBuf[this._fbWrite] = samples[i];
        this._fbWrite = (this._fbWrite + 1) % cap;
        this._fbAvail++;
      }
    }
  }

  setVolume(vol) {
    this.volume = Math.max(0, Math.min(1, Number(vol)));
    if (this.gainNode) {
      this.gainNode.gain.value = this.muted ? 0 : this.volume;
    }
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.gainNode) {
      this.gainNode.gain.value = this.muted ? 0 : this.volume;
    }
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
    this._fbRead = 0;
    this._fbWrite = 0;
    this._fbAvail = 0;
  }
}
