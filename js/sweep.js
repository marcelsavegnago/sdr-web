// Band sweep: hops through a range with the whole received band, without demodulating,
// and lists what stands out from the noise. SweepAnalyzer runs in the DSP worker, because
// a busy page makes the USB drop the radio; the rest only handles its small summaries.
import { FFT } from "./dsp.js";

export const SETTLE_SEC = 0.1; // after a hop: blocks of the previous frequency are still on their way
const TARGET_BIN_HZ = 1_200;
const OWNED_BAND = 0.375; // of the sample rate, each side: flat part of the radio's filter
const CENTER_SHIFT_HZ = 100_000;
const MAX_REACH = 0.47; // still usable, with a worse level
const CHUNK_HZ = 750_000; // the noise floor is measured in pieces this wide
const DC_BINS = 3; // each side of the center, hidden by the radio's own spike
const IMAGE_DB = 25; // a radio mirrors strong signals around the center, much weaker
const BAND_EDGE_DB = 20; // below the peak: where a signal is considered to end
const JOIN_HZ = 6_000; // gaps inside one signal
const RISE_DB = 6; // a second signal on the skirt of a stronger one must rise this much
const SPLATTER_HZ = 1_200_000;
const SEGMENTS = 8; // of each spectrum, to notice what fills all of it
const CLICK_RISE = 1.6; // over the usual power
const BRIEF_ROOM_DB = 3.5; // over the highest point that noise alone reaches
const LONE_POINT_DB = 6; // more, for something brief and as narrow as a peak of noise
const TRACE_COLUMNS = 48; // per step, for the drawing of the whole range

const FM = [87_500_000, 108_000_000];
const inAviation = (hz) => hz >= 118_000_000 && hz < 137_000_000;
const inFm = (hz) => hz >= FM[0] && hz <= FM[1];

export const SWEEP_RATES = Object.freeze({ hackrf: 8_000_000, rtlsdr: 2_400_000, demo: 2_400_000 });

/** What the band is used for in Brazil, or "". It says nothing about who is transmitting. */
export function bandOf(hz) {
  const within = (...ranges) => ranges.some(([a, b]) => hz >= a * 1e6 && hz <= b * 1e6);
  if (within([87.5, 108])) return "rádio FM";
  if (within([118, 137])) return "aviação";
  if (within([137, 138])) return "satélites";
  if (within([156, 162.05])) return "marítimo";
  if (within([433.05, 434.79], [902, 907.5], [915, 928], [2400, 2483.5])) return "uso livre";
  if (within([50, 54], [144, 148], [430, 440])) return "radioamador";
  if (within([470, 698])) return "TV digital";
  if (within([703, 803], [824, 894], [1805, 1880], [2110, 2170])) return "telefonia celular";
  if (within([1089, 1091])) return "ADS-B";
  return "";
}

/**
 * Steps { centerHz, lowHz, highHz } that cover the range. The radio does not see the exact
 * center of what it receives, so each stretch is heard twice, from two centers.
 */
export function planSweep({ startHz, endHz, sampleRate, minHz = 1_000_000, maxHz = 6_000_000_000 }) {
  const from = Math.max(startHz, minHz);
  const to = Math.min(endHz, maxHz);
  const width = 2 * OWNED_BAND * sampleRate;
  const steps = [];
  if (!(to > from)) return steps;
  for (let low = from; low < to; low += width) {
    for (const shift of [-CENTER_SHIFT_HZ, CENTER_SHIFT_HZ]) {
      // Pushed back at the ends of what the radio tunes, where both would be the same
      const centerHz = Math.round(Math.max(minHz + (shift > 0 ? shift : 0), Math.min(maxHz + (shift < 0 ? shift : 0), low + width / 2 + shift)));
      steps.push({ centerHz, lowHz: low, highHz: Math.min(to, low + width) });
    }
  }
  return steps;
}

export function fftSizeFor(sampleRate) {
  return 2 ** Math.max(9, Math.min(14, Math.ceil(Math.log2(sampleRate / TARGET_BIN_HZ))));
}

function percentile(values, p) {
  const sorted = Float32Array.from(values).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

/** Regions of level that rise above floor + threshold: [{ first, last, peak }] in bins. */
export function findRegions(level, floor, threshold, from, to, joinBins) {
  const out = [];
  const above = (i) => level[i] > floor[i] + threshold;
  const split = (a, b) => {
    let peak = -1;
    for (let i = a; i <= b; i++) if (above(i) && (peak < 0 || level[i] > level[peak])) peak = i;
    if (peak < 0) return;
    const cut = level[peak] - BAND_EDGE_DB;
    const grow = (dir, limit) => {
      let edge = peak;
      for (let i = peak + dir; dir * (limit - i) >= 0 && Math.abs(i - edge) <= joinBins + 1; i += dir) {
        if (level[i] > cut && above(i)) edge = i;
      }
      return edge;
    };
    const first = grow(-1, a);
    const last = grow(1, b);
    out.push({ first, last, peak });
    // Down the skirt, until something rises again
    const beyond = (edge, dir, limit) => {
      let lowest = level[edge];
      for (let i = edge + dir; dir * (limit - i) >= 0; i += dir) {
        lowest = Math.min(lowest, level[i]);
        if (above(i) && level[i] > lowest + RISE_DB) return i;
      }
      return null;
    };
    const right = beyond(last, 1, b);
    if (right !== null) split(right, b);
    const left = beyond(first, -1, a);
    if (left !== null) split(a, left);
  };
  for (let i = from; i <= to; i++) {
    if (!above(i)) continue;
    let end = i;
    for (let j = i + 1; j <= to && j - end <= joinBins + 1; j++) if (above(j)) end = j;
    split(i, end);
    i = end;
  }
  return out;
}

/** Adds up the spectra of one step at a time and summarizes it when enough was heard. */
export class SweepAnalyzer {
  constructor() {
    this.seq = null;
    this.fft = null;
  }

  _begin(step, sampleRate) {
    const size = fftSizeFor(sampleRate);
    if (this.fft?.size !== size) {
      this.fft = new FFT(size);
      this.windowPower = this.fft._window.reduce((sum, w) => sum + w, 0) ** 2;
      this.sum = new Float64Array(size);
      this.max = new Float32Array(size);
    }
    this.seq = step.seq;
    this.sampleRate = sampleRate;
    this.sum.fill(0);
    this.max.fill(0);
    this.frames = 0;
    this.received = 0;
    this.usual = null;
    this.clip = 0;
    this.blocks = 0;
    this.skip = Math.round(SETTLE_SEC * sampleRate);
    this.done = false;
  }

  /**
   * A click from a switch, a motor or a power supply fills the whole spectrum for an instant,
   * and would look like hundreds of brief signals. ADS-B does the same on a narrow radio.
   */
  _isClick(re, im, step) {
    const { size } = this.fft;
    const width = size / SEGMENTS;
    const usual = (this.usual ??= new Float32Array(SEGMENTS));
    const values = (this.sampled ??= new Float32Array(64));
    let risen = 0;
    for (let s = 0; s < SEGMENTS; s++) {
      for (let i = 0; i < values.length; i++) {
        const k = s * width + Math.floor((i * width) / values.length);
        values[i] = re[k] * re[k] + im[k] * im[k];
      }
      values.sort();
      const median = values[values.length >> 1];
      if (!usual[s]) usual[s] = median;
      else if (median > CLICK_RISE * usual[s]) risen++;
      // Follows the usual level in small steps, whatever the size of a click
      usual[s] *= median > usual[s] ? 1.02 : 0.98;
    }
    return risen >= 0.75 * SEGMENTS && !(step.lowHz <= 1_091_000_000 && step.highHz >= 1_089_000_000);
  }

  /** step: { seq, centerHz, lowHz, highHz, dwellMs, thresholdDb }. Returns the summary once per step.
   * busy: blocks are piling up, so only half of the spectra are computed. */
  push(iq, sampleRate, clipRatio, step, busy = false) {
    if (step.seq !== this.seq || sampleRate !== this.sampleRate) this._begin(step, sampleRate);
    if (this.done) return null;
    const pairs = iq.length >>> 1;
    if (this.skip >= pairs) {
      this.skip -= pairs;
      return null;
    }
    const { fft, sum, max } = this;
    const { size, _re: re, _im: im } = fft;
    for (let at = this.skip; at + size <= pairs; at += busy ? 2 * size : size) {
      fft.transform(iq, at);
      const click = this._isClick(re, im, step);
      for (let i = 0; i < size; i++) {
        const p = re[i] * re[i] + im[i] * im[i];
        sum[i] += p;
        if (!click && p > max[i]) max[i] = p;
      }
      this.frames++;
    }
    this.received += pairs - this.skip;
    this.skip = 0;
    this.clip += clipRatio;
    this.blocks++;
    if (!this.frames || this.received < (step.dwellMs / 1000) * sampleRate) return null;
    this.done = true;
    return this._summary(step);
  }

  _summary(step) {
    const { sum, max, frames, sampleRate, windowPower } = this;
    const N = this.fft.size;
    const meanDb = new Float32Array(N);
    const maxDb = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const src = (i + N / 2) & (N - 1);
      meanDb[i] = 10 * Math.log10(sum[src] / frames / windowPower + 1e-14);
      maxDb[i] = 10 * Math.log10(max[src] / windowPower + 1e-14);
    }
    const a = N / 2 - DC_BINS - 1;
    const b = N / 2 + DC_BINS + 1;
    for (const db of [meanDb, maxDb]) {
      for (let i = a + 1; i < b; i++) db[i] = db[a] + ((db[b] - db[a]) * (i - a)) / (b - a);
    }
    return {
      seq: step.seq,
      centerHz: step.centerHz,
      lowHz: step.lowHz,
      highHz: step.highHz,
      sampleRate,
      clipPct: (100 * this.clip) / this.blocks,
      spectrumDb: meanDb,
      ...analyzeSpectra({ meanDb, maxDb, frames, sampleRate, step }),
    };
  }
}

/** What stands out in one step: narrow signals, the floor of each piece and the points to draw. */
export function analyzeSpectra({ meanDb, maxDb, frames, sampleRate, step }) {
  const N = meanDb.length;
  const binHz = sampleRate / N;
  const { centerHz, lowHz, highHz, thresholdDb } = step;
  const hzOf = (bin) => centerHz + (bin - N / 2) * binHz;
  const binOf = (hz) => Math.round(N / 2 + (hz - centerHz) / binHz);
  // More than the step, so that a signal on its edge is seen whole and next to its neighbors
  const from = N / 2 - Math.floor(MAX_REACH * N);
  const to = N - from;

  const count = Math.max(1, Math.round(((to - from) * binHz) / CHUNK_HZ));
  const size = (to - from + 1) / count;
  const chunks = [];
  for (let c = 0; c < count; c++) {
    const first = Math.round(from + c * size);
    const last = Math.round(from + (c + 1) * size) - 1;
    chunks.push({
      lowHz: Math.max(lowHz, hzOf(first)),
      highHz: Math.min(highHz, hzOf(last + 1)),
      floorDb: percentile(meanDb.subarray(first, last + 1), 0.3),
    });
  }
  const floor = new Float32Array(N);
  for (let i = from; i <= to; i++) {
    const x = Math.max(0, Math.min(count - 1, (i - from) / size - 0.5));
    const c = Math.min(count - 1, Math.floor(x));
    const next = Math.min(count - 1, c + 1);
    floor[i] = chunks[c].floorDb + (x - c) * (chunks[next].floorDb - chunks[c].floorDb);
  }

  const join = Math.round(JOIN_HZ / binHz);
  const describe = (level, { first, last, peak }) => {
    let weight = 0;
    let moment = 0;
    const margin = last - first <= 4 ? 1 : 0; // a pure carrier spreads over its neighbors
    for (let i = first - margin; i <= last + margin; i++) {
      const p = Math.max(0, 10 ** (level[i] / 10) - 10 ** (floor[i] / 10));
      weight += p;
      moment += p * i;
    }
    return {
      freqHz: Math.round(hzOf(weight ? moment / weight : peak)),
      lowHz: Math.round(hzOf(first - 0.5)),
      highHz: Math.round(hzOf(last + 0.5)),
      levelDb: level[peak],
      aboveDb: level[peak] - floor[peak],
      line: last - first <= 4, // as narrow as this analysis can tell
      cut: first <= from || last >= to,
    };
  };
  const isImage = (level, { peak }) => level[(N - peak) & (N - 1)] > level[peak] + IMAGE_DB;

  let signals = [];
  for (const region of findRegions(meanDb, floor, thresholdDb, from, to, join)) {
    if (isImage(meanDb, region)) continue;
    const s = describe(meanDb, region);
    // The points of a broadcast station come and go with its audio: that is not a short transmission
    const brief = s.highHz - s.lowHz < 30_000 && maxDb[region.peak] - meanDb[region.peak] > 12;
    signals.push({ ...s, brief, topDb: maxDb[region.peak], level: meanDb, peak: region.peak });
  }
  // Highest point that noise alone reaches in so many spectra. It is counted from the average
  // right there, because the noise is not flat.
  const noisePeakDb = 10 * Math.log10(Math.log(frames * (to - from + 1) * 100));
  const briefDb = noisePeakDb + BRIEF_ROOM_DB + Math.max(0, thresholdDb - 8);
  const local = new Float32Array(N);
  const half = Math.min(32, (to - from) >> 1);
  for (let i = from, sum = 0, first = from, end = from; i <= to; i++) {
    while (end <= Math.min(to, i + half)) sum += meanDb[end++];
    while (first < i - half) sum -= meanDb[first++];
    local[i] = Math.max(floor[i], sum / (end - first));
  }
  const steady = signals.slice();
  for (const region of findRegions(maxDb, local, noisePeakDb + 1, from, to, join)) {
    if (isImage(maxDb, region)) continue;
    const s = describe(maxDb, region);
    const known = steady.some(
      (o) =>
        (s.lowHz <= o.highHz + 10_000 && s.highHz >= o.lowHz - 10_000) ||
        (Math.abs(s.freqHz - o.freqHz) < 200_000 && o.topDb > s.levelDb + 25) // splatter of a strong one
    );
    if (!known) signals.push({ ...s, brief: true, topDb: s.levelDb, level: maxDb, peak: region.peak, weak: maxDb[region.peak] - local[region.peak] < briefDb + (s.line ? LONE_POINT_DB : 0) });
  }

  // A strong transmitter that switches on and off, or is overmodulated, leaves weaker traces
  // at the same distance on both sides
  const isSplatter = (s) =>
    signals.some((o) => {
      const distance = s.peak - o.peak;
      if (o.topDb < s.topDb + 25 || Math.abs(distance) * binHz > SPLATTER_HZ) return false;
      const other = o.peak - distance;
      if (other < from || other > to) return true; // the other side is out of sight
      let best = -Infinity;
      for (let i = Math.max(from, other - join); i <= Math.min(to, other + join); i++) best = Math.max(best, s.level[i] - floor[i]);
      return best >= 0.6 * s.aboveDb;
    });
  signals = signals.filter((s) => !isSplatter(s)).map(({ level, peak, ...s }) => s);

  const trace = [];
  const firstOwned = Math.max(from, binOf(lowHz));
  const owned = Math.min(to, binOf(highHz)) - firstOwned + 1;
  const columns = Math.min(TRACE_COLUMNS, owned);
  for (let c = 0; c < columns; c++) {
    let mean = -Infinity;
    let top = -Infinity;
    const end = firstOwned + Math.floor(((c + 1) * owned) / columns);
    for (let i = firstOwned + Math.floor((c * owned) / columns); i < end; i++) {
      mean = Math.max(mean, meanDb[i]);
      top = Math.max(top, maxDb[i]);
    }
    trace.push({ hz: lowHz + ((c + 0.5) * (highHz - lowHz)) / columns, meanDb: mean, maxDb: top });
  }

  return {
    chunks: chunks.filter((c) => c.highHz > c.lowHz),
    signals: signals.filter((s) => s.highHz >= lowHz && s.lowHz <= highHz && (s.cut || (s.freqHz >= lowHz - 10_000 && s.freqHz <= highHz + 10_000))),
    trace,
  };
}

const WIDE_DB = 5; // over the usual floor of the surroundings
const WIDE_MIN_HZ = 1_400_000;
const AROUND_HZ = 40_000_000;
const COMB_MIN = 5; // evenly spaced lines
const HOUSE_CLOCKS_HZ = [1_000_000, 6_144_000]; // computers, USB and digital audio: their harmonics are everywhere
const CLOCK_LINE_HZ = 20_000; // the lines of the radio itself may be this wide
const GROUP_MIN = 6; // brief signals
const GROUP_GAP_HZ = 1_000_000;
const WIDE_EDGE_DB = 4; // broad signals start and end at once; uneven noise rises little by little

/** The same signal seen by more than one step becomes one. */
function mergeSignals(signals) {
  const out = [];
  for (const s of [...signals].sort((a, b) => a.lowHz - b.lowHz)) {
    const last = out.at(-1);
    // In the FM band, a quiet station leaves its pilot and data apart from the carrier
    const sameStation = last && inFm(s.freqHz) && inFm(last.freqHz) && Math.abs(s.freqHz - last.freqHz) < 90_000;
    if (last && (s.lowHz <= last.highHz || sameStation)) {
      const best = s.levelDb > last.levelDb ? s : last;
      const joined = sameStation || s.cut || last.cut;
      out[out.length - 1] = {
        ...best,
        brief: s.brief && last.brief,
        line: s.line && last.line && !sameStation,
        weak: false, // seen twice
        lowHz: joined ? Math.min(s.lowHz, last.lowHz) : best.lowHz,
        highHz: joined ? Math.max(s.highHz, last.highHz) : best.highHz,
      };
    } else out.push({ ...s });
  }
  return out;
}

/** Stretches where the floor itself is higher than around: broad signals, as from cell towers. */
function findWide(unsorted) {
  const all = [...unsorted].sort((a, b) => a.lowHz - b.lowHz);
  // One piece for each stretch of frequency, whichever step heard it
  const chunks = [];
  for (const c of all) {
    const last = chunks.at(-1);
    if (last && c.lowHz < (last.lowHz + last.highHz) / 2) last.floorDb = Math.min(last.floorDb, c.floorDb);
    else chunks.push({ ...c });
  }
  const out = [];
  let run = null;
  // Level of the nearest pieces outside the run; the first or last piece of the sweep has none
  const edge = (index, dir) => {
    const inside = Math.max(chunks[index].floorDb, chunks[index - dir]?.floorDb ?? -Infinity);
    const outside = [chunks[index + dir], chunks[index + 2 * dir]].filter(Boolean).map((c) => c.floorDb);
    return outside.length ? inside - Math.min(...outside) : Infinity;
  };
  const close = (next) => {
    if (run && run.highHz - run.lowHz >= WIDE_MIN_HZ && edge(run.index, -1) >= WIDE_EDGE_DB && edge(next - 1, 1) >= WIDE_EDGE_DB) {
      const { index, ...wide } = run;
      out.push(wide);
    }
    run = null;
  };
  let first = 0;
  let end = 0;
  for (const [index, c] of chunks.entries()) {
    const mid = (c.lowHz + c.highHz) / 2;
    while (chunks[first].lowHz < mid - AROUND_HZ) first++;
    while (end < chunks.length && chunks[end].lowHz <= mid + AROUND_HZ) end++;
    const near = chunks.slice(first, end).map((o) => o.floorDb);
    const aboveDb = c.floorDb - percentile(near, 0.25);
    if (aboveDb < WIDE_DB) {
      close(index);
      continue;
    }
    run ??= { index, lowHz: c.lowHz, highHz: c.highHz, levelDb: c.floorDb, aboveDb };
    run.highHz = Math.max(run.highHz, c.highHz);
    if (aboveDb > run.aboveDb) Object.assign(run, { levelDb: c.floorDb, aboveDb });
  }
  close(chunks.length);
  return out;
}

/** Lines at constant spacing: switching power supplies and digital circuits, not stations. */
function findCombs(lines) {
  const combs = [];
  const used = new Set();
  for (let i = 0; i < lines.length; i++) {
    if (used.has(lines[i])) continue;
    let best = null;
    for (let j = i + 1; j <= i + 3 && j < lines.length; j++) {
      const spacing = lines[j].freqHz - lines[i].freqHz;
      if (spacing < 15_000 || spacing > 300_000) continue;
      const tolerance = Math.min(3_000, spacing * 0.04);
      const members = [lines[i]];
      let at = i + 1;
      for (let k = 1, missed = 0; missed < 3; k++) {
        // The spacing is refined with the farthest line found
        const last = members.at(-1);
        const step = members.length > 1 ? (last.freqHz - members[0].freqHz) / (k - 1 - missed) : spacing;
        const expected = members[0].freqHz + k * step;
        while (at < lines.length && lines[at].freqHz < expected - tolerance) at++;
        if (at < lines.length && Math.abs(lines[at].freqHz - expected) <= tolerance) {
          members.push(lines[at++]);
          missed = 0;
        } else missed++;
      }
      // Regular channels of brief signals are how frequency hopping works
      const hopping = spacing > 100_000 && members.filter((m) => m.brief).length > members.length / 2;
      if (!hopping && members.length >= COMB_MIN && members.length > (best?.members.length ?? 0)) {
        best = { members, spacingHz: (members.at(-1).freqHz - members[0].freqHz) / Math.round((members.at(-1).freqHz - members[0].freqHz) / spacing) };
      }
    }
    if (!best) continue;
    best.members.forEach((m) => used.add(m));
    combs.push(best);
  }
  return combs;
}

const loudest = (list) => list.reduce((a, b) => (b.aboveDb > a.aboveDb ? b : a));

/**
 * Final list, by frequency: { kind, freqHz, lowHz, highHz, aboveDb, levelDb, brief, count?, spacingHz? }.
 * kind: "signal" | "wide" | "group" (many brief ones) | "line" (a multiple of a usual clock) | "comb".
 * The last two are probably interference made by the radio itself or by devices near the antenna.
 */
export function buildSignalList(steps, { clockHz = 0 } = {}) {
  let signals = mergeSignals(steps.flatMap((s) => s.signals)).filter((s) => !s.weak);
  const out = [];
  for (const wide of findWide(steps.flatMap((s) => s.chunks))) {
    const inside = signals.filter((s) => s.freqHz >= wide.lowHz && s.freqHz <= wide.highHz);
    // Many strong stations side by side also raise the floor
    const stations = inside.filter((s) => !s.brief && s.highHz - s.lowHz >= 50_000).length;
    if (inFm(wide.lowHz) || stations >= Math.max(1, (wide.highHz - wide.lowHz) / 2_000_000)) continue;
    out.push({ ...wide, kind: "wide", freqHz: Math.round((wide.lowHz + wide.highHz) / 2), brief: false });
    signals = signals.filter((s) => !inside.includes(s) || (!s.brief && s.aboveDb > 20));
  }

  const isLine = (s) => s.line && !s.brief;
  for (const { members, spacingHz } of findCombs(signals.filter((s) => s.highHz - s.lowHz <= 25_000))) {
    out.push({ ...loudest(members), kind: "comb", lowHz: members[0].lowHz, highHz: members.at(-1).highHz, count: members.length, spacingHz });
    signals = signals.filter((s) => !members.includes(s));
  }

  const brief = signals.filter((s) => s.brief);
  for (let i = 0; i < brief.length; ) {
    let end = i + 1;
    while (end < brief.length && brief[end].freqHz - brief[end - 1].freqHz < GROUP_GAP_HZ) end++;
    let members = brief.slice(i, end);
    // One that stands out from the others keeps its own line
    const usual = percentile(members.map((s) => s.aboveDb), 0.5);
    members = members.filter((s) => s.aboveDb < usual + 20);
    if (members.length >= GROUP_MIN) {
      out.push({ ...loudest(members), kind: "group", lowHz: members[0].lowHz, highHz: members.at(-1).highHz, count: members.length });
      signals = signals.filter((s) => !members.includes(s));
    }
    i = end;
  }

  for (const s of signals) {
    const isMultiple = (hz) => Math.abs(s.freqHz - hz * Math.round(s.freqHz / hz)) <= Math.max(1_500, s.freqHz * 10e-6);
    // Between transmissions of voice, aviation is a bare carrier, and it uses whole MHz too
    const own = clockHz > 0 && !s.brief && s.highHz - s.lowHz <= CLOCK_LINE_HZ && isMultiple(clockHz);
    const clock = !inAviation(s.freqHz) && (own || (isLine(s) && HOUSE_CLOCKS_HZ.some(isMultiple)));
    out.push({ ...s, kind: clock ? "line" : "signal" });
  }
  return out.sort((a, b) => a.freqHz - b.freqHz);
}

/** Mode to listen to a signal found by the sweep. */
export function suggestMode({ freqHz, lowHz, highHz }) {
  if (inFm(freqHz) || (highHz - lowHz >= 90_000 && freqHz < 1_000_000_000)) return "WFM";
  if (freqHz < 30_000_000 || inAviation(freqHz)) return "AM";
  return "NFM";
}

/** Hops from step to step. radio: { begin(), tune(centerHz), end() }, all may be asynchronous. */
export class SweepController {
  constructor({ radio, onChange = () => {}, onError = () => {}, now = () => performance.now() }) {
    Object.assign(this, { radio, onChange, onError, now });
    this.running = false;
    this.steps = [];
    this.results = [];
    this.current = null; // step being heard; null while the radio changes frequency
    this._seq = 0;
    this._ending = null;
    this._work = null;
  }

  /** While true, the samples of the radio belong to the sweep. */
  get active() {
    return this.running || this._ending !== null;
  }

  get progress() {
    return this.steps.length ? this.results.length / this.steps.length : 0;
  }

  /** Estimate, or null while there is nothing to base it on. */
  get remainingMs() {
    const done = this.results.length;
    return done ? ((this.now() - this.startedAt) / done) * (this.steps.length - done) : null;
  }

  async start(steps, { dwellMs, thresholdDb }) {
    if (this.active || !steps.length) return false;
    Object.assign(this, { running: true, steps, results: [], options: { dwellMs, thresholdDb }, startedAt: this.now(), completed: false });
    this.onChange();
    try {
      await (this._work = this.radio.begin());
    } catch (err) {
      await this.stop();
      this.onError(err);
      return false;
    }
    this.startedAt = this.now();
    await this._hop();
    return true;
  }

  async _hop() {
    if (!this.running) return;
    const step = this.steps[this.results.length];
    this.current = null;
    try {
      await (this._work = this.radio.tune(step.centerHz));
    } catch (err) {
      if (!this.running) return;
      await this.stop();
      this.onError(err);
      return;
    }
    if (this.running) this.current = { ...step, ...this.options, seq: ++this._seq };
  }

  /** Summary of a step from the analyzer; late ones are ignored. */
  handle(result) {
    if (!this.running || result.seq !== this.current?.seq) return false;
    this.results.push(result);
    if (this.results.length === this.steps.length) {
      this.completed = true;
      this.stop();
    } else {
      this._hop();
      this.onChange();
    }
    return true;
  }

  /** Resolves when the radio is back where it was. */
  stop() {
    if (this._ending) return this._ending;
    if (!this.running) return Promise.resolve();
    this.running = false;
    this.current = null;
    // A command still on its way to the radio must not land after the restored tuning
    this._ending = Promise.resolve(this._work)
      .catch(() => {})
      .then(() => this.radio.end())
      .catch((err) => this.onError(err))
      .finally(() => {
        this._ending = null;
        this.onChange();
      });
    this.onChange();
    return this._ending;
  }
}
