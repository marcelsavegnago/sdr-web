// ES Module Web Worker for zero-copy SDR DSP & Live Decoders processing
import { DspEngine } from "./dsp.js";
import { SweepAnalyzer } from "./sweep.js";

const engine = new DspEngine(48_000, 2048);
const sweep = new SweepAnalyzer();

self.onmessage = (event) => {
  const msg = event.data;
  if (!msg || !msg.type) return;

  if (msg.type === "config") {
    engine.configure(msg.config || {});
    return;
  }

  if (msg.type === "resetSquelch") {
    engine.resetSquelch();
    return;
  }

  if (msg.type === "resetPeak") {
    engine.resetPeakHold();
    return;
  }

  if (msg.type === "resetDecoders") {
    engine.resetDecoders(msg.which || "all");
    return;
  }

  if (msg.type === "reset") {
    engine.reset();
    return;
  }

  if (msg.type === "sweep") {
    // Always answered: the page counts the blocks still waiting here
    const result = sweep.push(msg.iq, msg.sampleRate, msg.clipRatio || 0, msg.step, msg.busy);
    self.postMessage({ type: "sweep", result }, result ? [result.spectrumDb.buffer] : []);
    return;
  }

  if (msg.type === "iq") {
    const iq = msg.iq;
    if (!iq || !iq.length) return;
    const res = engine.processBlock(iq, msg.sampleRate, msg.clipRatio || 0);
    const transfer = [res.spectrumDb.buffer, res.audio.buffer];
    if (res.audioRight) transfer.push(res.audioRight.buffer);
    for (const ch of res.channels) if (ch.audio) transfer.push(ch.audio.buffer);
    if (res.peakDb) transfer.push(res.peakDb.buffer);
    if (res.decoded) {
      for (const strip of res.decoded.lrptStrips) transfer.push(strip.pixels.buffer);
      if (res.decoded.sstvRows && res.decoded.sstvRows.length) {
        for (const r of res.decoded.sstvRows) {
          if (r && r.rgba && r.rgba.buffer) transfer.push(r.rgba.buffer);
        }
      }
      if (res.decoded.noaaLines && res.decoded.noaaLines.length) {
        for (const l of res.decoded.noaaLines) {
          if (l && l.line && l.line.buffer) transfer.push(l.line.buffer);
        }
      }
    }
    self.postMessage(
      {
        type: "result",
        spectrumDb: res.spectrumDb,
        peakDb: res.peakDb,
        audio: res.audio,
        audioRight: res.audioRight,
        channels: res.channels,
        centerFreqHz: engine.centerFreqHz,
        decoded: res.decoded,
        metrics: res.metrics,
        tuneSeq: res.metrics.tuneSeq,
      },
      transfer
    );
  }
};
