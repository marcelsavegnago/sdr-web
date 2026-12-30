// Dedicated HiDPI Spectrum + Waterfall Renderer with Zoom/Pan, Draggable Passband & 4 Palettes
import { MODE_CONFIG, clampBandwidth } from "./dsp.js";
import { memoryText } from "./memories.js";

const PALETTE_STOPS = {
  classic: [
    [0.0, 4, 10, 24],
    [0.22, 12, 38, 104],
    [0.45, 14, 118, 184],
    [0.65, 34, 211, 238],
    [0.82, 250, 204, 21],
    [0.94, 249, 115, 22],
    [1.0, 255, 255, 255],
  ],
  viridis: [
    [0.0, 68, 1, 84],
    [0.25, 59, 82, 139],
    [0.5, 33, 145, 140],
    [0.75, 94, 201, 98],
    [1.0, 253, 231, 37],
  ],
  turbo: [
    [0.0, 48, 18, 59],
    [0.2, 65, 69, 171],
    [0.4, 38, 166, 225],
    [0.6, 123, 232, 84],
    [0.8, 249, 185, 56],
    [0.92, 228, 69, 27],
    [1.0, 122, 4, 3],
  ],
  magma: [
    [0.0, 0, 0, 4],
    [0.22, 45, 17, 95],
    [0.45, 114, 31, 129],
    [0.68, 183, 55, 121],
    [0.86, 241, 96, 93],
    [0.95, 254, 175, 120],
    [1.0, 252, 253, 191],
  ],
};

function buildLut(stops) {
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let s0 = stops[0];
    let s1 = stops[stops.length - 1];
    for (let k = 0; k < stops.length - 1; k++) {
      if (t >= stops[k][0] && t <= stops[k + 1][0]) {
        s0 = stops[k];
        s1 = stops[k + 1];
        break;
      }
    }
    const span = Math.max(1e-6, s1[0] - s0[0]);
    const u = (t - s0[0]) / span;
    lut[i * 3] = Math.round(s0[1] + (s1[1] - s0[1]) * u);
    lut[i * 3 + 1] = Math.round(s0[2] + (s1[2] - s0[2]) * u);
    lut[i * 3 + 2] = Math.round(s0[3] + (s1[3] - s0[3]) * u);
  }
  return lut;
}

export const WATERFALL_PALETTES = Object.freeze({
  classic: buildLut(PALETTE_STOPS.classic),
  viridis: buildLut(PALETTE_STOPS.viridis),
  turbo: buildLut(PALETTE_STOPS.turbo),
  magma: buildLut(PALETTE_STOPS.magma),
});

export class SpectrumView {
  constructor(spectrumCanvas, waterfallCanvas, callbacks = {}) {
    this.specCanvas = spectrumCanvas;
    this.wfCanvas = waterfallCanvas;
    this.specCtx = spectrumCanvas.getContext("2d");
    this.wfCtx = waterfallCanvas.getContext("2d", { willReadFrequently: false });

    this.callbacks = callbacks;

    // View parameters
    this.centerFreqHz = 99_500_000;
    this.sampleRate = 1_024_000;
    this.offsetHz = 0;
    this.mode = "WFM";
    this.bandwidthHz = 180_000;
    this.squelchDb = -70;
    this.squelchAuto = false; // no line: the threshold follows the noise
    this.minDb = -115;
    this.maxDb = -15;
    this.palette = "classic";
    this.peakHold = false;

    // Zoom & pan
    this.zoom = 1; // 1..16
    this.panOffsetHz = 0; // center of visible window relative to centerFreqHz

    // Latest spectrum data
    this._binsDb = null;
    this._peakDb = null;
    this._dirtyWaterfall = false;

    // Pointer interaction state
    this._dragMode = null; // null | "tune" | "bw-left" | "bw-right" | "squelch" | "pan"
    this._dragStartX = 0;
    this._dragStartPan = 0;
    this._pointers = new Map(); // active touches, shared by both canvases: id -> { x, y }
    this._pinch = null; // { dist, zoom, anchorHz } while two fingers are down
    this._touchStart = null; // settings to restore if the first finger turns out to be a pinch
    this._hover = null; // { x, y, freqHz, db }
    this._rulerHeight = 22;
    this.memories = [];
    this._markerRects = [];

    // Waterfall offscreen buffer (logical pixels for smooth scrolling)
    this._wfWidth = 0;
    this._wfHeight = 0;
    this._wfImageData = null;

    this._rafId = null;
    this._bindEvents();
    this.resize();
    // The canvases also change size when badges, banners or panels around them do.
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(() => this.resize());
      observer.observe(this.specCanvas.parentElement);
      observer.observe(this.wfCanvas.parentElement);
    }
    this.startLoop();
  }

  getVisibleSpanHz() {
    return this.sampleRate / this.zoom;
  }

  getVisibleBoundsHz() {
    const halfFs = this.sampleRate * 0.5;
    const halfSpan = this.getVisibleSpanHz() * 0.5;
    const maxPan = Math.max(0, halfFs - halfSpan);
    this.panOffsetHz = Math.max(-maxPan, Math.min(maxPan, this.panOffsetHz));
    return {
      minOffsetHz: this.panOffsetHz - halfSpan,
      maxOffsetHz: this.panOffsetHz + halfSpan,
    };
  }

  offsetToX(offsetHz, width) {
    const { minOffsetHz, maxOffsetHz } = this.getVisibleBoundsHz();
    return ((offsetHz - minOffsetHz) / (maxOffsetHz - minOffsetHz)) * width;
  }

  xToOffset(x, width) {
    const { minOffsetHz, maxOffsetHz } = this.getVisibleBoundsHz();
    return minOffsetHz + (x / Math.max(1, width)) * (maxOffsetHz - minOffsetHz);
  }

  dbToY(db, plotHeight) {
    const norm = (db - this.minDb) / Math.max(1, this.maxDb - this.minDb);
    const clamped = Math.max(0, Math.min(1, norm));
    return plotHeight - clamped * plotHeight;
  }

  yToDb(y, plotHeight) {
    const norm = 1 - y / Math.max(1, plotHeight);
    return this.minDb + norm * (this.maxDb - this.minDb);
  }

  getPassbandOffsets() {
    const cfg = MODE_CONFIG[this.mode] || MODE_CONFIG.NFM;
    if (cfg.side === "upper") {
      return { leftHz: this.offsetHz, rightHz: this.offsetHz + this.bandwidthHz };
    }
    if (cfg.side === "lower") {
      return { leftHz: this.offsetHz - this.bandwidthHz, rightHz: this.offsetHz };
    }
    return {
      leftHz: this.offsetHz - this.bandwidthHz * 0.5,
      rightHz: this.offsetHz + this.bandwidthHz * 0.5,
    };
  }

  setState(partial) {
    if (typeof partial.centerFreqHz === "number") this.centerFreqHz = partial.centerFreqHz;
    if (typeof partial.sampleRate === "number") {
      this.sampleRate = partial.sampleRate;
      this.getVisibleBoundsHz();
    }
    if (typeof partial.offsetHz === "number") this.offsetHz = partial.offsetHz;
    if (partial.mode) this.mode = partial.mode;
    if (typeof partial.bandwidthHz === "number") this.bandwidthHz = partial.bandwidthHz;
    if (typeof partial.squelchDb === "number") this.squelchDb = partial.squelchDb;
    if (typeof partial.squelchAuto === "boolean") this.squelchAuto = partial.squelchAuto;
    if (typeof partial.minDb === "number") this.minDb = partial.minDb;
    if (typeof partial.maxDb === "number") this.maxDb = partial.maxDb;
    if (partial.palette && WATERFALL_PALETTES[partial.palette]) {
      this.palette = partial.palette;
    }
    if (typeof partial.peakHold === "boolean") this.peakHold = partial.peakHold;
    if (Array.isArray(partial.memories)) this.memories = partial.memories;
  }

  setZoom(newZoom, anchorOffsetHz = null) {
    const clamped = Math.max(1, Math.min(16, newZoom));
    if (clamped === this.zoom) return this.zoom;
    const prevSpan = this.getVisibleSpanHz();
    const anchor = anchorOffsetHz !== null ? anchorOffsetHz : this.offsetHz;
    const rel = (anchor - this.panOffsetHz) / prevSpan;
    this.zoom = clamped;
    const nextSpan = this.getVisibleSpanHz();
    this.panOffsetHz = anchor - rel * nextSpan;
    this.getVisibleBoundsHz();
    this.callbacks.onZoomChange?.(this.zoom);
    return this.zoom;
  }

  zoomIn() {
    return this.setZoom(this.zoom * 1.5);
  }

  zoomOut() {
    return this.setZoom(this.zoom / 1.5);
  }

  resetZoom() {
    this.panOffsetHz = 0;
    return this.setZoom(1);
  }

  clearWaterfall() {
    if (!this.wfCtx || !this.wfCanvas.width || !this.wfCanvas.height) return;
    this.wfCtx.fillStyle = "#060b12";
    this.wfCtx.fillRect(0, 0, this.wfCanvas.width, this.wfCanvas.height);
  }

  /** Remove the live trace; the waterfall history stays. */
  clearSpectrum() {
    this._binsDb = null;
    this._peakDb = null;
    this._dirtyWaterfall = false;
  }

  pushSpectrum(binsDb, peakDb = null) {
    this._binsDb = binsDb;
    this._peakDb = peakDb;
    this._dirtyWaterfall = true;
  }

  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    const sRect = this.specCanvas.getBoundingClientRect();
    if (sRect.width > 0 && sRect.height > 0) {
      const targetW = Math.round(sRect.width * dpr);
      const targetH = Math.round(sRect.height * dpr);
      if (this.specCanvas.width !== targetW || this.specCanvas.height !== targetH) {
        this.specCanvas.width = targetW;
        this.specCanvas.height = targetH;
      }
    }

    const wRect = this.wfCanvas.getBoundingClientRect();
    if (wRect.width > 0 && wRect.height > 0) {
      const targetW = Math.max(1, Math.round(wRect.width));
      const targetH = Math.max(1, Math.round(wRect.height));
      if (this.wfCanvas.width !== targetW || this.wfCanvas.height !== targetH) {
        // Resizing erases a canvas: carry the history over.
        let history = null;
        if (this._wfWidth && this._wfHeight) {
          history = document.createElement("canvas");
          history.width = this._wfWidth;
          history.height = this._wfHeight;
          history.getContext("2d").drawImage(this.wfCanvas, 0, 0);
        }
        this.wfCanvas.width = targetW;
        this.wfCanvas.height = targetH;
        this._wfWidth = targetW;
        this._wfHeight = targetH;
        this._wfImageData = this.wfCtx.createImageData(targetW, 1);
        this.clearWaterfall();
        if (history) this.wfCtx.drawImage(history, 0, 0, targetW, history.height);
      }
    }
  }

  startLoop() {
    if (this._rafId !== null) return;
    const tick = () => {
      this._renderSpectrum();
      if (this._dirtyWaterfall && this._binsDb) {
        this._renderWaterfallRow(this._binsDb);
        this._dirtyWaterfall = false;
      }
      this._rafId = requestAnimationFrame(tick);
    };
    this._rafId = requestAnimationFrame(tick);
  }

  destroy() {
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  _startPinch(rect) {
    const [a, b] = [...this._pointers.values()];
    const start = this._touchStart;
    // Undo what the first finger changed before the second one landed
    if (start && start.offsetHz !== this.offsetHz) {
      this.offsetHz = start.offsetHz;
      this.callbacks.onOffsetChange?.(start.offsetHz);
    }
    if (start && start.bandwidthHz !== this.bandwidthHz) {
      this.bandwidthHz = start.bandwidthHz;
      this.callbacks.onBandwidthChange?.(start.bandwidthHz);
    }
    if (start && start.squelchDb !== this.squelchDb) {
      this.squelchDb = start.squelchDb;
      this.callbacks.onSquelchChange?.(start.squelchDb);
    }
    this._dragMode = null;
    this._hover = null;
    this._pinch = {
      dist: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)),
      zoom: this.zoom,
      anchorHz: this.xToOffset((a.x + b.x) / 2 - rect.left, rect.width),
    };
  }

  _movePinch(rect) {
    const [a, b] = [...this._pointers.values()];
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    this.setZoom((this._pinch.zoom * dist) / this._pinch.dist);
    // Keep the frequency that was between the fingers between them
    const mid = ((a.x + b.x) / 2 - rect.left) / Math.max(1, rect.width);
    this.panOffsetHz = this._pinch.anchorHz - (mid - 0.5) * this.getVisibleSpanHz();
    this.getVisibleBoundsHz();
  }

  _bindEvents() {
    const onPointerDown = (canvas, e) => {
      if (e.pointerType === "touch") {
        this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this._pointers.size === 1) {
          this._touchStart = {
            x: e.clientX,
            y: e.clientY,
            offsetHz: this.offsetHz,
            bandwidthHz: this.bandwidthHz,
            squelchDb: this.squelchDb,
          };
        } else {
          canvas.setPointerCapture?.(e.pointerId);
          if (this._pointers.size === 2) this._startPinch(canvas.getBoundingClientRect());
          return;
        }
      }
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const isSpec = canvas === this.specCanvas;
      const plotH = isSpec ? rect.height - this._rulerHeight : rect.height;

      // Memory marker click on top of spectrum
      if (isSpec && this._markerRects.length > 0) {
        for (const r of this._markerRects) {
          if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) {
            if (e.pointerType === "touch") {
              // Wait for the finger to lift: it may be the start of a pinch
              this._dragMode = "tap";
              this._tapMemory = r.mem;
              canvas.setPointerCapture?.(e.pointerId);
            } else {
              this.callbacks.onMemoryClick?.(r.mem);
            }
            return;
          }
        }
      }

      // Ruler drag or Shift+drag -> pan
      if (e.shiftKey || (isSpec && y > plotH)) {
        this._dragMode = "pan";
        this._dragStartX = x;
        this._dragStartPan = this.panOffsetHz;
        canvas.setPointerCapture?.(e.pointerId);
        return;
      }

      // Check passband edges for bandwidth drag
      const { leftHz, rightHz } = this.getPassbandOffsets();
      const xL = this.offsetToX(leftHz, rect.width);
      const xR = this.offsetToX(rightHz, rect.width);
      const edgeTol = 8;

      if (Math.abs(x - xL) <= edgeTol) {
        this._dragMode = "bw-left";
        canvas.setPointerCapture?.(e.pointerId);
        return;
      }
      if (Math.abs(x - xR) <= edgeTol) {
        this._dragMode = "bw-right";
        canvas.setPointerCapture?.(e.pointerId);
        return;
      }

      // Check squelch line drag on spectrum
      if (isSpec && !this.squelchAuto) {
        const sqY = this.dbToY(this.squelchDb, plotH);
        if (Math.abs(y - sqY) <= 7) {
          this._dragMode = "squelch";
          canvas.setPointerCapture?.(e.pointerId);
          return;
        }
      }

      // Default: tune offset
      canvas.setPointerCapture?.(e.pointerId);
      if (e.pointerType === "touch") {
        this._dragMode = "tap";
        this._tapMemory = null;
        return;
      }
      this._dragMode = "tune";
      this._applyTuneAtX(x, rect.width);
    };

    const onPointerMove = (canvas, e) => {
      const rect = canvas.getBoundingClientRect();
      if (this._pointers.has(e.pointerId)) {
        this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this._pinch) {
          if (this._pointers.size === 2) this._movePinch(rect);
          return;
        }
        const start = this._touchStart;
        if (this._dragMode === "tap" && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 6) {
          this._dragMode = "tune";
        }
      }
      const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
      const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
      const isSpec = canvas === this.specCanvas;
      const plotH = isSpec ? rect.height - this._rulerHeight : rect.height;

      const hoverOffset = this.xToOffset(x, rect.width);
      this._hover = {
        x,
        y,
        isSpec,
        freqHz: this.centerFreqHz + hoverOffset,
        db: isSpec ? this.yToDb(Math.min(y, plotH), plotH) : null,
      };

      if (!this._dragMode) {
        // Update cursor hint
        const { leftHz, rightHz } = this.getPassbandOffsets();
        const xL = this.offsetToX(leftHz, rect.width);
        const xR = this.offsetToX(rightHz, rect.width);
        const sqY = isSpec && !this.squelchAuto ? this.dbToY(this.squelchDb, plotH) : -999;

        const overMarker =
          isSpec &&
          this._markerRects.some((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);
        if (overMarker) {
          canvas.style.cursor = "pointer";
        } else if (isSpec && y > plotH) {
          canvas.style.cursor = this.zoom > 1 ? "grab" : "crosshair";
        } else if (Math.abs(x - xL) <= 8 || Math.abs(x - xR) <= 8) {
          canvas.style.cursor = "ew-resize";
        } else if (isSpec && Math.abs(y - sqY) <= 7) {
          canvas.style.cursor = "ns-resize";
        } else {
          canvas.style.cursor = "crosshair";
        }
        return;
      }

      if (this._dragMode === "pan") {
        const dx = x - this._dragStartX;
        const hzPerPx = this.getVisibleSpanHz() / Math.max(1, rect.width);
        this.panOffsetHz = this._dragStartPan - dx * hzPerPx;
        this.getVisibleBoundsHz();
        return;
      }

      if (this._dragMode === "squelch" && isSpec) {
        const db = Math.round(Math.max(-110, Math.min(-15, this.yToDb(y, plotH))));
        this.squelchDb = db;
        this.callbacks.onSquelchChange?.(db);
        return;
      }

      if (this._dragMode === "bw-left" || this._dragMode === "bw-right") {
        const cursorOffset = this.xToOffset(x, rect.width);
        const cfg = MODE_CONFIG[this.mode] || MODE_CONFIG.NFM;
        let nextBw;
        if (cfg.side === "upper") {
          nextBw = this._dragMode === "bw-right" ? cursorOffset - this.offsetHz : this.bandwidthHz;
        } else if (cfg.side === "lower") {
          nextBw = this._dragMode === "bw-left" ? this.offsetHz - cursorOffset : this.bandwidthHz;
        } else {
          nextBw = Math.abs(cursorOffset - this.offsetHz) * 2;
        }
        const clamped = clampBandwidth(this.mode, nextBw);
        this.bandwidthHz = clamped;
        this.callbacks.onBandwidthChange?.(clamped);
        return;
      }

      if (this._dragMode === "tune") {
        this._applyTuneAtX(x, rect.width);
      }
    };

    const onPointerUp = (canvas, e) => {
      this._pointers.delete(e.pointerId);
      if (this._pinch) {
        // The finger left behind must not start tuning
        if (this._pointers.size === 0) this._pinch = null;
        return;
      }
      if (this._dragMode === "tap" && e.type === "pointerup") {
        const rect = canvas.getBoundingClientRect();
        if (this._tapMemory) this.callbacks.onMemoryClick?.(this._tapMemory);
        else this._applyTuneAtX(e.clientX - rect.left, rect.width);
      }
      if (this._dragMode) {
        this._dragMode = null;
        canvas.releasePointerCapture?.(e.pointerId);
      }
    };

    const onPointerLeave = () => {
      if (!this._dragMode) this._hover = null;
    };

    const onWheel = (canvas, e) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const anchorOffset = this.xToOffset(x, rect.width);
      const factor = e.deltaY < 0 ? 1.25 : 0.8;
      this.setZoom(this.zoom * factor, anchorOffset);
    };

    for (const canvas of [this.specCanvas, this.wfCanvas]) {
      canvas.addEventListener("pointerdown", (e) => onPointerDown(canvas, e));
      canvas.addEventListener("pointermove", (e) => onPointerMove(canvas, e));
      canvas.addEventListener("pointerup", (e) => onPointerUp(canvas, e));
      canvas.addEventListener("pointercancel", (e) => onPointerUp(canvas, e));
      canvas.addEventListener("pointerleave", onPointerLeave);
      canvas.addEventListener("wheel", (e) => onWheel(canvas, e), { passive: false });
    }
  }

  _applyTuneAtX(x, width) {
    const rawOffset = this.xToOffset(x, width);
    const maxOff = this.sampleRate * 0.46;
    const clamped = Math.max(-maxOff, Math.min(maxOff, Math.round(rawOffset / 100) * 100));
    this.offsetHz = clamped;
    this.callbacks.onOffsetChange?.(clamped);
  }

  _renderSpectrum() {
    const canvas = this.specCanvas;
    const ctx = this.specCtx;
    if (!canvas.width || !canvas.height) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.width / dpr;
    const h = canvas.height / dpr;
    const rulerH = this._rulerHeight;
    const plotH = Math.max(20, h - rulerH);

    ctx.save();
    ctx.scale(dpr, dpr);

    // Background
    ctx.fillStyle = "#070d14";
    ctx.fillRect(0, 0, w, h);

    // Horizontal dB grid
    const dbRange = Math.max(10, this.maxDb - this.minDb);
    const dbStep = dbRange > 80 ? 20 : 10;
    const firstDb = Math.ceil(this.minDb / dbStep) * dbStep;
    ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textBaseline = "middle";
    let lastLabelY = Infinity;

    for (let db = firstDb; db <= this.maxDb; db += dbStep) {
      const y = this.dbToY(db, plotH);
      ctx.strokeStyle = "rgba(148, 163, 184, 0.12)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();

      const labelY = Math.max(8, Math.min(plotH - 8, y - 6));
      if (lastLabelY - labelY < 13) continue; // no room on a short screen
      lastLabelY = labelY;
      ctx.fillStyle = "rgba(148, 163, 184, 0.68)";
      ctx.fillText(`${db} dB`, 6, labelY);
    }

    // Vertical frequency grid & ruler
    const { minOffsetHz, maxOffsetHz } = this.getVisibleBoundsHz();
    const spanHz = maxOffsetHz - minOffsetHz;
    const approxTicks = Math.max(3, Math.min(10, Math.floor(w / 105)));
    const rawStep = spanHz / approxTicks;
    const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
    const niceSteps = [1, 2, 2.5, 5, 10];
    let freqStep = mag;
    for (const ns of niceSteps) {
      if (ns * mag >= rawStep) {
        freqStep = ns * mag;
        break;
      }
    }

    const minAbsHz = this.centerFreqHz + minOffsetHz;
    const maxAbsHz = this.centerFreqHz + maxOffsetHz;
    const firstTickHz = Math.ceil(minAbsHz / freqStep) * freqStep;

    // Ruler background
    ctx.fillStyle = "#0b1420";
    ctx.fillRect(0, plotH, w, rulerH);
    ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
    ctx.beginPath();
    ctx.moveTo(0, plotH);
    ctx.lineTo(w, plotH);
    ctx.stroke();

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let f = firstTickHz; f <= maxAbsHz; f += freqStep) {
      const x = this.offsetToX(f - this.centerFreqHz, w);
      if (x < 2 || x > w - 2) continue;

      ctx.strokeStyle = "rgba(148, 163, 184, 0.10)";
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, plotH);
      ctx.stroke();

      ctx.strokeStyle = "rgba(148, 163, 184, 0.45)";
      ctx.beginPath();
      ctx.moveTo(x, plotH);
      ctx.lineTo(x, plotH + 4);
      ctx.stroke();

      const decimals = freqStep < 10_000 ? 4 : freqStep < 100_000 ? 3 : 2;
      ctx.fillStyle = "#94a3b8";
      ctx.fillText((f / 1e6).toFixed(decimals), x, plotH + rulerH * 0.58);
    }
    ctx.textAlign = "left";

    // Passband overlay (draggable edges + center tune marker)
    const { leftHz, rightHz } = this.getPassbandOffsets();
    const xL = this.offsetToX(leftHz, w);
    const xR = this.offsetToX(rightHz, w);
    const xCenter = this.offsetToX(this.offsetHz, w);
    const bwPx = Math.max(4, xR - xL);

    ctx.fillStyle = "rgba(56, 189, 248, 0.16)";
    ctx.fillRect(xL, 0, bwPx, plotH);

    // Passband left/right edge handles
    ctx.strokeStyle = "rgba(56, 189, 248, 0.65)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(xL, 0);
    ctx.lineTo(xL, plotH);
    ctx.moveTo(xR, 0);
    ctx.lineTo(xR, plotH);
    ctx.stroke();

    // Center carrier line
    ctx.strokeStyle = "#f43f5e";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(xCenter, 0);
    ctx.lineTo(xCenter, plotH);
    ctx.stroke();

    // Squelch line
    if (!this.squelchAuto) {
      const sqY = this.dbToY(this.squelchDb, plotH);
      ctx.save();
      ctx.setLineDash([5, 5]);
      ctx.strokeStyle = "rgba(250, 204, 21, 0.78)";
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(0, sqY);
      ctx.lineTo(w, sqY);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = "rgba(250, 204, 21, 0.85)";
      ctx.fillText(`SQ ${this.squelchDb} dB`, w - 76, Math.max(10, Math.min(plotH - 10, sqY - 8)));
    }

    // Draw Peak Hold trace (amber) if active
    if (this.peakHold && this._peakDb && this._peakDb.length) {
      this._drawTrace(ctx, this._peakDb, w, plotH, "rgba(251, 191, 36, 0.72)", null);
    }

    // Draw live spectrum trace + gradient fill
    if (this._binsDb && this._binsDb.length) {
      const grad = ctx.createLinearGradient(0, 0, 0, plotH);
      grad.addColorStop(0, "rgba(56, 189, 248, 0.38)");
      grad.addColorStop(1, "rgba(56, 189, 248, 0.02)");
      this._drawTrace(ctx, this._binsDb, w, plotH, "#38bdf8", grad);
    }

    // Memory bookmark tags along top of spectrum (with 2-row anti-overlap)
    this._markerRects = [];
    if (this.memories && this.memories.length > 0 && plotH > 60) {
      const { minOffsetHz, maxOffsetHz } = this.getVisibleBoundsHz();
      const visible = [];
      for (const mem of this.memories) {
        const off = mem.freqHz - this.centerFreqHz;
        if (off >= minOffsetHz && off <= maxOffsetHz) {
          visible.push({ mem, x: this.offsetToX(off, w) });
        }
      }
      visible.sort((a, b) => a.x - b.x);
      ctx.font = "600 10px ui-sans-serif, system-ui, sans-serif";
      const rowRight = [-999, -999];
      const tagH = 16;
      const padX = 5;

      for (const item of visible) {
        const name = memoryText(item.mem.name);
        const label = name.length > 16 ? name.slice(0, 15) + "…" : name;
        const tagW = Math.ceil(ctx.measureText(label).width) + padX * 2;
        const rx = Math.max(4, Math.min(w - tagW - 4, item.x - tagW * 0.5));
        let row = 0;
        if (rx < rowRight[0] + 4) {
          if (rx >= rowRight[1] + 4) row = 1;
          else continue; // skip crowded marker
        }
        const ry = 4 + row * (tagH + 3);
        rowRight[row] = rx + tagW;

        // Subtle drop-line
        ctx.strokeStyle = "rgba(52, 211, 153, 0.28)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(item.x, ry + tagH);
        ctx.lineTo(item.x, plotH);
        ctx.stroke();

        const isActive = Math.abs(item.mem.freqHz - (this.centerFreqHz + this.offsetHz)) < 1500;
        ctx.fillStyle = isActive ? "rgba(16, 185, 129, 0.26)" : "rgba(15, 23, 42, 0.86)";
        ctx.strokeStyle = isActive ? "#34d399" : "rgba(52, 211, 153, 0.55)";
        ctx.lineWidth = 1;
        ctx.fillRect(rx, ry, tagW, tagH);
        ctx.strokeRect(rx, ry, tagW, tagH);

        ctx.fillStyle = isActive ? "#ecfdf5" : "#a7f3d0";
        ctx.textBaseline = "middle";
        ctx.fillText(label, rx + padX, ry + tagH * 0.54);

        this._markerRects.push({ x: rx, y: ry, w: tagW, h: tagH, mem: item.mem });
      }
      ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
    }

    // Hover crosshair & tooltip
    if (this._hover && this._hover.isSpec && this._hover.y <= plotH) {
      const { x, y, freqHz, db } = this._hover;
      ctx.strokeStyle = "rgba(226, 232, 240, 0.25)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, plotH);
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();

      const label = `${(freqHz / 1e6).toFixed(4)} MHz · ${db.toFixed(1)} dB`;
      const padX = 7;
      const boxW = ctx.measureText(label).width + padX * 2;
      const boxH = 20;
      const bx = Math.min(w - boxW - 6, Math.max(6, x + 10));
      const by = Math.max(6, y - boxH - 8);
      ctx.fillStyle = "rgba(11, 17, 23, 0.9)";
      ctx.strokeStyle = "rgba(56, 189, 248, 0.45)";
      ctx.fillRect(bx, by, boxW, boxH);
      ctx.strokeRect(bx, by, boxW, boxH);
      ctx.fillStyle = "#e2e8f0";
      ctx.fillText(label, bx + padX, by + boxH * 0.52);
    }

    ctx.restore();
  }

  _drawTrace(ctx, bins, w, plotH, strokeColor, fillStyle) {
    const N = bins.length;
    const { minOffsetHz, maxOffsetHz } = this.getVisibleBoundsHz();
    const halfFs = this.sampleRate * 0.5;
    const startFrac = (minOffsetHz + halfFs) / this.sampleRate;
    const endFrac = (maxOffsetHz + halfFs) / this.sampleRate;
    const startBin = Math.max(0, Math.floor(startFrac * (N - 1)));
    const endBin = Math.min(N - 1, Math.ceil(endFrac * (N - 1)));

    ctx.beginPath();
    let started = false;
    const visibleBins = Math.max(1, endBin - startBin);

    if (visibleBins <= w * 1.5) {
      for (let i = startBin; i <= endBin; i++) {
        const off = (i / (N - 1) - 0.5) * this.sampleRate;
        const x = this.offsetToX(off, w);
        const y = this.dbToY(bins[i], plotH);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
    } else {
      // Peak-preserving downsampling per pixel column
      const cols = Math.max(1, Math.floor(w));
      for (let px = 0; px < cols; px++) {
        const b0 = startBin + Math.floor((px / cols) * visibleBins);
        const b1 = Math.min(endBin, startBin + Math.floor(((px + 1) / cols) * visibleBins));
        let maxVal = -140;
        for (let b = b0; b <= b1; b++) {
          if (bins[b] > maxVal) maxVal = bins[b];
        }
        const y = this.dbToY(maxVal, plotH);
        if (!started) {
          ctx.moveTo(px, y);
          started = true;
        } else {
          ctx.lineTo(px, y);
        }
      }
    }

    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 1.35;
    ctx.stroke();

    if (fillStyle) {
      ctx.lineTo(w, plotH);
      ctx.lineTo(0, plotH);
      ctx.closePath();
      ctx.fillStyle = fillStyle;
      ctx.fill();
    }
  }

  _renderWaterfallRow(bins) {
    const w = this._wfWidth;
    const h = this._wfHeight;
    if (!w || !h || !this._wfImageData) return;

    const ctx = this.wfCtx;
    // Scroll existing waterfall down by 1 px
    ctx.drawImage(this.wfCanvas, 0, 0, w, h - 1, 0, 1, w, h - 1);

    const N = bins.length;
    const { minOffsetHz, maxOffsetHz } = this.getVisibleBoundsHz();
    const halfFs = this.sampleRate * 0.5;
    const startFrac = (minOffsetHz + halfFs) / this.sampleRate;
    const spanFrac = (maxOffsetHz - minOffsetHz) / this.sampleRate;
    const lut = WATERFALL_PALETTES[this.palette] || WATERFALL_PALETTES.classic;
    const data = this._wfImageData.data;
    const invRange = 1 / Math.max(1, this.maxDb - this.minDb);

    for (let x = 0; x < w; x++) {
      const f = startFrac + (x / w) * spanFrac;
      const bin = Math.max(0, Math.min(N - 1, Math.floor(f * (N - 1))));
      const norm = Math.max(0, Math.min(1, (bins[bin] - this.minDb) * invRange));
      const idx = Math.round(norm * 255) * 3;
      const p = x * 4;
      data[p] = lut[idx];
      data[p + 1] = lut[idx + 1];
      data[p + 2] = lut[idx + 2];
      data[p + 3] = 255;
    }

    ctx.putImageData(this._wfImageData, 0, 0);
  }
}
