// FT8 receiver: amateur stations on short waves, 15-second periods, dozens in one voice channel.
// The channel is taken straight from the I/Q samples, whatever is being listened to.
// Written from "The FT4 and FT8 Communication Protocols" (QEX, July/August 2020), and measured
// against WSJT-X with the recordings of ft8_lib. Includes the encoder that makes the Demo and
// test signals. 100% RX-only: nothing here transmits.
import {
  CODE_BITS, DATA_BITS, PARITY_CHECKS, CallBook, crcMatches, encodeCodeword, gridToPosition, isPlausibleCall,
  packMessage, parityOfDataBits, unpackMessage,
} from "./ft8-message.js";

/** Dial frequencies in use around the world, in upper sideband. */
export const FT8_DIALS_HZ = Object.freeze([
  1_840_000, 3_573_000, 5_357_000, 7_074_000, 10_136_000, 14_074_000, 18_100_000, 21_074_000,
  24_915_000, 28_074_000, 50_313_000, 144_174_000,
]);
const DIAL_TOLERANCE_HZ = 100;

export const isFt8Dial = (freqHz) => FT8_DIALS_HZ.some((dial) => Math.abs(dial - freqHz) <= DIAL_TOLERANCE_HZ);

export const PERIOD_SEC = 15;
const SYMBOLS = 79;
const SYMBOL_SEC = 0.16;
const TONES = 8;
const TONE_HZ = 6.25;
const COSTAS = [3, 1, 4, 0, 6, 5, 2]; // sent at the start, middle and end to announce the signal
const COSTAS_AT = [0, 36, 72];
const GRAY = [0, 1, 3, 2, 5, 6, 4, 7]; // tone of each three bits
const START_DELAY_SEC = 0.5; // transmissions start half a second into the period

// The channel, as I/Q samples around its middle
const RATE = 3200;
const CHANNEL_MIDDLE_HZ = 1600;
const LOWEST_HZ = 100;
const HIGHEST_HZ = 3050; // of the lowest tone
const SYMBOL = RATE * SYMBOL_SEC;
const SIGNAL = SYMBOLS * SYMBOL;

const DATA_SYMBOLS = Array.from({ length: SYMBOLS }, (_, i) => i).filter((i) => !COSTAS_AT.some((at) => i >= at && i < at + 7));

// --- Error correction ---

const CHECK_BITS = PARITY_CHECKS.map((bits) => Uint8Array.from(bits));
const EDGE_START = [];
let edgeCount = 0;
for (const bits of CHECK_BITS) {
  EDGE_START.push(edgeCount);
  edgeCount += bits.length;
}
const EDGE_BIT = Uint8Array.from(CHECK_BITS.flatMap((bits) => Array.from(bits)));
const toCheck = new Float32Array(edgeCount);
const toBit = new Float32Array(edgeCount);
const total = new Float32Array(CODE_BITS);

/** Belief propagation. llr: how sure each bit is, positive for one. Returns the codeword or null. */
function beliefPropagation(llr, iterations = 25) {
  const code = new Uint8Array(CODE_BITS);
  toBit.fill(0);
  let bestUnmet = Infinity;
  let sinceBest = 0;
  for (let pass = 0; pass <= iterations; pass++) {
    total.set(llr);
    for (let e = 0; e < edgeCount; e++) total[EDGE_BIT[e]] += toBit[e];
    for (let b = 0; b < CODE_BITS; b++) code[b] = total[b] > 0 ? 1 : 0;
    let unmet = 0;
    for (const bits of CHECK_BITS) {
      let sum = 0;
      for (const b of bits) sum ^= code[b];
      unmet += sum;
    }
    if (unmet === 0) return code;
    if (unmet < bestUnmet) {
      bestUnmet = unmet;
      sinceBest = 0;
    } else if (++sinceBest >= 6 && pass >= 10 && unmet > 15) return null; // going nowhere
    for (let c = 0; c < CHECK_BITS.length; c++) {
      const start = EDGE_START[c];
      const end = start + CHECK_BITS[c].length;
      let product = 1;
      for (let e = start; e < end; e++) {
        const t = Math.tanh((toBit[e] - total[EDGE_BIT[e]]) / 2);
        toCheck[e] = Math.abs(t) < 1e-6 ? 1e-6 : t;
        product *= toCheck[e];
      }
      for (let e = start; e < end; e++) {
        const others = Math.max(-0.999999, Math.min(0.999999, product / toCheck[e]));
        toBit[e] = -Math.log((1 + others) / (1 - others));
      }
    }
  }
  return null;
}

/**
 * Ordered statistics: takes the 91 most certain independent bits as right, tries again with
 * each one and each pair of them inverted, and keeps the codeword closest to what was received.
 */
function orderedStatistics(llr) {
  const parity = parityOfDataBits();
  const order = Array.from(llr, (_, i) => i).sort((a, b) => Math.abs(llr[b]) - Math.abs(llr[a]));
  const words = 6;
  const rows = Array.from({ length: DATA_BITS }, (_, bit) => {
    const row = new Uint32Array(words);
    order.forEach((from, k) => {
      const value = from < DATA_BITS ? (from === bit ? 1 : 0) : parity[bit][from - DATA_BITS];
      if (value) row[k >> 5] |= 1 << (k & 31);
    });
    return row;
  });
  const chosen = [];
  const others = [];
  for (let k = 0; k < CODE_BITS; k++) {
    const rank = chosen.length;
    let pivot = rank;
    while (pivot < DATA_BITS && !((rows[pivot][k >> 5] >>> (k & 31)) & 1)) pivot++;
    if (pivot >= DATA_BITS) {
      others.push(k);
      continue;
    }
    [rows[rank], rows[pivot]] = [rows[pivot], rows[rank]];
    const own = rows[rank];
    for (let r = 0; r < DATA_BITS; r++) {
      if (r === rank || !((rows[r][k >> 5] >>> (k & 31)) & 1)) continue;
      for (let w = 0; w < words; w++) rows[r][w] ^= own[w];
    }
    chosen.push(k);
  }

  // Only the other 83 bits change with the choice. The cost of each group of 8 comes from a table.
  const groups = Math.ceil(others.length / 8);
  const packed = rows.map((row) => {
    const out = new Uint8Array(groups);
    others.forEach((k, i) => {
      if ((row[k >> 5] >>> (k & 31)) & 1) out[i >> 3] |= 1 << (i & 7);
    });
    return out;
  });
  const cost = new Float32Array(groups * 256);
  for (let g = 0; g < groups; g++) {
    for (let v = 1; v < 256; v++) {
      const low = 31 - Math.clz32(v & -v);
      const k = others[g * 8 + low];
      cost[g * 256 + v] = cost[g * 256 + (v & (v - 1))] + (k === undefined ? 0 : Math.abs(llr[order[k]]));
    }
  }
  const base = new Uint8Array(groups); // where the first guess differs from what was received
  others.forEach((k, i) => {
    if (llr[order[k]] > 0) base[i >> 3] |= 1 << (i & 7);
  });
  chosen.forEach((k, r) => {
    if (llr[order[k]] > 0) for (let g = 0; g < groups; g++) base[g] ^= packed[r][g];
  });
  const flipCost = chosen.map((k) => Math.abs(llr[order[k]]));
  const costOf = (word) => {
    let sum = 0;
    for (let g = 0; g < groups; g++) sum += cost[g * 256 + word[g]];
    return sum;
  };
  let best = costOf(base);
  let flips = [];
  const one = new Uint8Array(groups);
  for (let a = DATA_BITS - 1; a >= 0; a--) {
    if (flipCost[a] >= best) break; // the more certain ones cost even more
    for (let g = 0; g < groups; g++) one[g] = base[g] ^ packed[a][g];
    const single = flipCost[a] + costOf(one);
    if (single < best) {
      best = single;
      flips = [a];
    }
    for (let b = a - 1; b >= 0; b--) {
      let sum = flipCost[a] + flipCost[b];
      if (sum >= best) break;
      const other = packed[b];
      for (let g = 0; g < groups && sum < best; g++) sum += cost[g * 256 + (one[g] ^ other[g])];
      if (sum < best) {
        best = sum;
        flips = [a, b];
      }
    }
  }
  const code = new Uint8Array(CODE_BITS);
  chosen.forEach((k, r) => {
    const value = (llr[order[k]] > 0 ? 1 : 0) ^ (flips.includes(r) ? 1 : 0);
    if (value) for (let i = 0; i < CODE_BITS; i++) code[order[i]] ^= (rows[r][i >> 5] >>> (i & 31)) & 1;
  });
  return code;
}

// --- Signals in the channel ---

const FFT_SIZE = 1024; // two symbols long, zeros in the second: a bin every 3.125 Hz
const BIN_HZ = RATE / FFT_SIZE;
const HOP = SYMBOL / 4;
const HOPS_PER_SYMBOL = 4;

const FFT_COS = Float32Array.from({ length: FFT_SIZE / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / FFT_SIZE));
const FFT_SIN = Float32Array.from({ length: FFT_SIZE / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / FFT_SIZE));
const FFT_ORDER = Uint16Array.from({ length: FFT_SIZE }, (_, i) => parseInt(i.toString(2).padStart(10, "0").split("").reverse().join(""), 2));

function fft(re, im) {
  for (let size = 2; size <= FFT_SIZE; size *= 2) {
    const half = size / 2;
    const stride = FFT_SIZE / size;
    for (let start = 0; start < FFT_SIZE; start += size) {
      for (let k = 0; k < half; k++) {
        const a = start + k;
        const b = a + half;
        const c = FFT_COS[k * stride];
        const s = FFT_SIN[k * stride];
        const tr = re[b] * c - im[b] * s;
        const ti = re[b] * s + im[b] * c;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}

const COLUMNS = Math.floor((HIGHEST_HZ - LOWEST_HZ) / BIN_HZ) + 2 * TONES + 1;
const FIRST_BIN = Math.round((LOWEST_HZ - CHANNEL_MIDDLE_HZ) / BIN_HZ);

/** Power over time (one row every quarter of a symbol) and frequency (one column per bin). */
function* spectrogram(i, q, firstSample, rows) {
  const power = new Float32Array(rows * COLUMNS);
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  for (let row = 0; row < rows; row++) {
    const start = firstSample + row * HOP;
    for (let k = 0; k < FFT_SIZE; k++) {
      const from = FFT_ORDER[k];
      const inside = from < SYMBOL && start + from >= 0 && start + from < i.length;
      re[k] = inside ? i[start + from] : 0;
      im[k] = inside ? q[start + from] : 0;
    }
    fft(re, im);
    for (let c = 0; c < COLUMNS; c++) {
      const bin = (FIRST_BIN + c + FFT_SIZE) % FFT_SIZE;
      power[row * COLUMNS + c] = re[bin] * re[bin] + im[bin] * im[bin];
    }
    if (row % 16 === 15) yield;
  }
  return power;
}

const MAX_LIKELY = 220; // candidates to be studied at the usual time of the period
const MAX_OTHERS = 60; // and at any other
const MIN_SYNC = 1.45; // power in the expected tones over the average of the others

/** Places where the three groups of announcing tones seem to be, the clearest first. */
function* findCandidates(power, starts, isLikely) {
  const found = [];
  const columns = COLUMNS - 2 * TONES;
  let before = new Float32Array(starts);
  let current = new Float32Array(starts);
  let after = new Float32Array(starts);
  const scoreColumn = (c, out) => {
    for (let s = 0; s < starts; s++) {
      let best = 0;
      let tone = 0;
      let all = 0;
      const groups = [];
      for (const at of COSTAS_AT) {
        let groupTone = 0;
        let groupAll = 0;
        for (let k = 0; k < 7; k++) {
          const row = (s + (at + k) * HOPS_PER_SYMBOL) * COLUMNS + c;
          groupTone += power[row + 2 * COSTAS[k]];
          for (let t = 0; t < 7; t++) groupAll += power[row + 2 * t];
        }
        tone += groupTone;
        all += groupAll;
        groups.push(groupTone, groupAll);
      }
      const ratio = (t, a) => (a > t ? (6 * t) / (a - t) : 0);
      best = ratio(tone, all);
      // One group may be under another station or in a fade
      best = Math.max(best, 0.9 * ratio(tone - groups[0], all - groups[1]), 0.9 * ratio(tone - groups[4], all - groups[5]));
      out[s] = best;
    }
  };
  scoreColumn(0, current);
  for (let c = 0; c < columns; c++) {
    if (c + 1 < columns) scoreColumn(c + 1, after);
    else after.fill(0);
    for (let s = 0; s < starts; s++) {
      const score = current[s];
      if (score < MIN_SYNC) continue;
      const isPeak =
        score >= (current[s - 1] ?? 0) && score > (current[s + 1] ?? 0) &&
        score >= before[s] && score > after[s];
      if (isPeak) found.push({ row: s, freqHz: LOWEST_HZ + c * BIN_HZ, score });
    }
    [before, current, after] = [current, after, before];
    if (c % 32 === 31) yield;
  }
  found.sort((a, b) => b.score - a.score);
  const likely = found.filter((c) => isLikely(c.row * HOP)).slice(0, MAX_LIKELY);
  const others = found.filter((c) => !isLikely(c.row * HOP)).slice(0, MAX_OTHERS);
  return [...likely, ...others];
}

// Each candidate is studied at a much lower rate, with its tones around zero
const NARROW_RATE = 200;
const NARROW_SYMBOL = NARROW_RATE * SYMBOL_SEC;
const NARROW_FACTOR = RATE / NARROW_RATE;
const NARROW_MARGIN = 16;
const NARROW_LENGTH = SYMBOLS * NARROW_SYMBOL + 2 * NARROW_MARGIN;
const NARROW_TAPS = (() => {
  const length = 6 * NARROW_FACTOR + 1;
  const mid = (length - 1) / 2;
  const cutoff = 80 / RATE;
  const taps = Float32Array.from({ length }, (_, n) => {
    const t = n - mid;
    const sinc = t === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * t) / (Math.PI * t);
    return sinc * (0.5 + 0.5 * Math.cos((Math.PI * t) / (mid + 1)));
  });
  const sum = taps.reduce((a, b) => a + b, 0);
  return taps.map((t) => t / sum);
})();
const MIDDLE_TONE_HZ = 3.5 * TONE_HZ;

/** The samples around one candidate; the signal starts at NARROW_MARGIN. */
function narrow(i, q, start, freqHz) {
  const step = (-2 * Math.PI * (freqHz + MIDDLE_TONE_HZ - CHANNEL_MIDDLE_HZ)) / RATE;
  const reach = (NARROW_TAPS.length - 1) / 2;
  const first = start - NARROW_MARGIN * NARROW_FACTOR - reach;
  const length = NARROW_LENGTH * NARROW_FACTOR + 2 * reach;
  const mixedI = new Float32Array(length);
  const mixedQ = new Float32Array(length);
  const stepCos = Math.cos(step);
  const stepSin = Math.sin(step);
  let cos = 1;
  let sin = 0;
  for (let k = 0; k < length; k++) {
    const at = first + k;
    if (at >= 0 && at < i.length) {
      mixedI[k] = i[at] * cos - q[at] * sin;
      mixedQ[k] = i[at] * sin + q[at] * cos;
    }
    const next = cos * stepCos - sin * stepSin;
    sin = cos * stepSin + sin * stepCos;
    cos = next;
    if ((k & 1023) === 1023) {
      cos = Math.cos(step * (k + 1));
      sin = Math.sin(step * (k + 1));
    }
  }
  const outI = new Float32Array(NARROW_LENGTH);
  const outQ = new Float32Array(NARROW_LENGTH);
  for (let n = 0; n < NARROW_LENGTH; n++) {
    let sumI = 0;
    let sumQ = 0;
    const from = n * NARROW_FACTOR;
    // The filter is symmetric
    for (let k = 0, m = from, last = from + 2 * reach; k < reach; k++, m++, last--) {
      sumI += NARROW_TAPS[k] * (mixedI[m] + mixedI[last]);
      sumQ += NARROW_TAPS[k] * (mixedQ[m] + mixedQ[last]);
    }
    sumI += NARROW_TAPS[reach] * mixedI[from + reach];
    sumQ += NARROW_TAPS[reach] * mixedQ[from + reach];
    outI[n] = sumI;
    outQ[n] = sumQ;
  }
  return { i: outI, q: outQ };
}

/** Amplitude of one tone (counted from the lowest) during one symbol. */
function toneAt(samples, start, tone, fineHz, out) {
  const step = (-2 * Math.PI * ((tone - 3.5) * TONE_HZ + fineHz)) / NARROW_RATE;
  const stepCos = Math.cos(step);
  const stepSin = Math.sin(step);
  // The phase is counted from the start of the signal, so that symbols can be added together
  const phase = step * (start - NARROW_MARGIN);
  let cos = Math.cos(phase);
  let sin = Math.sin(phase);
  let re = 0;
  let im = 0;
  for (let k = Math.max(0, -start); k < NARROW_SYMBOL && start + k < NARROW_LENGTH; k++) {
    const a = samples.i[start + k];
    const b = samples.q[start + k];
    re += a * cos - b * sin;
    im += a * sin + b * cos;
    const next = cos * stepCos - sin * stepSin;
    sin = cos * stepSin + sin * stepCos;
    cos = next;
  }
  out[0] = re;
  out[1] = im;
}

const amplitude = new Float64Array(2);

function syncPower(samples, shift, fineHz) {
  let sum = 0;
  for (const at of COSTAS_AT) {
    for (let k = 0; k < 7; k++) {
      toneAt(samples, NARROW_MARGIN + shift + (at + k) * NARROW_SYMBOL, COSTAS[k], fineHz, amplitude);
      sum += amplitude[0] ** 2 + amplitude[1] ** 2;
    }
  }
  return sum;
}

/** Best start and frequency near those of a candidate. */
function refine(samples) {
  let best = { power: -1, shift: 0, fineHz: 0 };
  const attempt = (shift, fineHz) => {
    const power = syncPower(samples, shift, fineHz);
    if (power > best.power) best = { power, shift, fineHz };
  };
  for (let shift = -10; shift <= 10; shift += 2) attempt(shift, 0);
  const { shift } = best;
  for (let fineHz = -2.5; fineHz <= 2.5; fineHz += 0.5) attempt(shift, fineHz);
  const { fineHz } = best;
  for (let near = shift - 3; near <= shift + 3; near++) attempt(near, fineHz);
  return best;
}

const TONE_BITS = GRAY.reduce((bits, tone, value) => ((bits[tone] = value), bits), new Uint8Array(TONES));

/** Amplitudes of the 8 tones in each of the 79 symbols. */
function readSymbols(samples, shift, fineHz) {
  const re = new Float32Array(SYMBOLS * TONES);
  const im = new Float32Array(SYMBOLS * TONES);
  for (let s = 0; s < SYMBOLS; s++) {
    for (let tone = 0; tone < TONES; tone++) {
      toneAt(samples, NARROW_MARGIN + shift + s * NARROW_SYMBOL, tone, fineHz, amplitude);
      re[s * TONES + tone] = amplitude[0];
      im[s * TONES + tone] = amplitude[1];
    }
  }
  return { re, im };
}

/** How sure each bit is, reading `together` symbols at a time as one, which helps while the phase holds. */
function bitCertainty({ re, im }, together) {
  const llr = new Float32Array(CODE_BITS);
  const count = 3 * together;
  const ones = new Float32Array(count);
  const zeros = new Float32Array(count);
  for (const half of [0, 1]) {
    for (let g = 0; g < 29; g += together) {
      const used = Math.min(together, 29 - g);
      const bits = 3 * used;
      ones.fill(-Infinity);
      zeros.fill(-Infinity);
      for (let value = 0; value < 1 << bits; value++) {
        let sumRe = 0;
        let sumIm = 0;
        for (let k = 0; k < used; k++) {
          const at = DATA_SYMBOLS[29 * half + g + k] * TONES + GRAY[(value >> (3 * (used - 1 - k))) & 7];
          sumRe += re[at];
          sumIm += im[at];
        }
        const level = Math.sqrt(sumRe * sumRe + sumIm * sumIm);
        for (let b = 0; b < bits; b++) {
          const side = (value >> (bits - 1 - b)) & 1 ? ones : zeros;
          if (level > side[b]) side[b] = level;
        }
      }
      for (let b = 0; b < bits; b++) llr[3 * (29 * half + g) + b] = ones[b] - zeros[b];
    }
  }
  return normalize(llr);
}

const LLR_SPREAD = 2.8;

function normalize(llr) {
  let sum = 0;
  for (const x of llr) sum += x * x;
  const scale = LLR_SPREAD / Math.sqrt(sum / llr.length || 1);
  for (let b = 0; b < llr.length; b++) llr[b] *= scale;
  return llr;
}

const CQ_BITS = packMessage("CQ K1ABC FN42").subarray(0, 29);

/** Tones of the 79 symbols of a codeword. */
export function codewordToTones(code) {
  const tones = new Uint8Array(SYMBOLS);
  for (const at of COSTAS_AT) tones.set(COSTAS, at);
  DATA_SYMBOLS.forEach((s, d) => (tones[s] = GRAY[(code[3 * d] << 2) | (code[3 * d + 1] << 1) | code[3 * d + 2]]));
  return tones;
}

// Each change of tone is smoothed by a Gaussian filter: this is the resulting pulse, three symbols long
const erf = (x) => {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x < 0 ? -y : y;
};
const PULSE_WIDTH = Math.PI * Math.sqrt(2 / Math.log(2)) * 2;
const pulseAt = (t) => (erf(PULSE_WIDTH * (t + 0.5)) - erf(PULSE_WIDTH * (t - 0.5))) / 2;

/** Phase of a transmission, in radians, with the lowest tone at freqHz. */
function signalPhase(tones, freqHz, rate) {
  const symbol = rate * SYMBOL_SEC;
  const length = Math.round(SYMBOLS * symbol);
  const pulse = Float64Array.from({ length: Math.round(3 * symbol) }, (_, k) => pulseAt((k + 0.5) / symbol - 1.5));
  const toneOf = new Float64Array(length);
  for (let s = -1; s <= SYMBOLS; s++) {
    const tone = tones[Math.max(0, Math.min(SYMBOLS - 1, s))];
    const from = Math.round((s - 1) * symbol);
    for (let k = Math.max(0, -from); k < pulse.length && from + k < length; k++) toneOf[from + k] += tone * pulse[k];
  }
  const phase = new Float64Array(length);
  let sum = 0;
  for (let k = 0; k < length; k++) {
    phase[k] = sum;
    sum += (2 * Math.PI * (freqHz + TONE_HZ * toneOf[k])) / rate;
  }
  return phase;
}

const FADE_WINDOW = 1024; // samples: how fast the strength of a signal may change

/** The signal with its own modulation removed, summed over each symbol. */
function symbolSums(i, q, cos, sin, start) {
  const re = new Float64Array(SYMBOLS);
  const im = new Float64Array(SYMBOLS);
  const first = Math.max(0, -start);
  const end = Math.min(SIGNAL, i.length - start);
  for (let k = first; k < end; k++) {
    const s = Math.floor(k / SYMBOL);
    re[s] += i[start + k] * cos[k] + q[start + k] * sin[k];
    im[s] += q[start + k] * cos[k] - i[start + k] * sin[k];
  }
  return { re, im };
}

/** Takes a decoded signal out of the samples, so that weaker ones under it can be read. */
function subtract(i, q, tones, roughStart, roughHz) {
  let phase = signalPhase(tones, roughHz - CHANNEL_MIDDLE_HZ, RATE);
  const n = phase.length;
  let cos = Float64Array.from(phase, Math.cos);
  let sin = Float64Array.from(phase, Math.sin);
  // What is left of a strong signal depends on how exact its start and frequency are
  let start = roughStart;
  let bestPower = -1;
  let sums = null;
  for (const step of [8, 3, 1]) {
    const middle = start;
    for (const at of bestPower < 0 ? [middle, middle - step, middle + step] : [middle - step, middle + step]) {
      const tried = symbolSums(i, q, cos, sin, at);
      let power = 0;
      for (let s = 0; s < SYMBOLS; s++) power += tried.re[s] ** 2 + tried.im[s] ** 2;
      if (power > bestPower) [bestPower, start, sums] = [power, at, tried];
    }
  }
  let turnRe = 0;
  let turnIm = 0;
  for (let s = 1; s < SYMBOLS; s++) {
    turnRe += sums.re[s] * sums.re[s - 1] + sums.im[s] * sums.im[s - 1];
    turnIm += sums.im[s] * sums.re[s - 1] - sums.re[s] * sums.im[s - 1];
  }
  const drift = Math.atan2(turnIm, turnRe) / SYMBOL; // radians per sample
  if (Math.abs(drift) < (2 * Math.PI) / RATE) {
    phase = phase.map((p, k) => p + drift * k);
    cos = phase.map(Math.cos);
    sin = phase.map(Math.sin);
  }
  const re = new Float64Array(n + 1); // running sums of the signal with its own modulation removed
  const im = new Float64Array(n + 1);
  for (let k = 0; k < n; k++) {
    const at = start + k;
    const inside = at >= 0 && at < i.length;
    re[k + 1] = re[k] + (inside ? i[at] * cos[k] + q[at] * sin[k] : 0);
    im[k + 1] = im[k] + (inside ? q[at] * cos[k] - i[at] * sin[k] : 0);
  }
  for (let k = 0; k < n; k++) {
    const at = start + k;
    if (at < 0 || at >= i.length) continue;
    const from = Math.max(0, k - FADE_WINDOW / 2);
    const to = Math.min(n, k + FADE_WINDOW / 2);
    const a = (re[to] - re[from]) / (to - from);
    const b = (im[to] - im[from]) / (to - from);
    i[at] -= a * cos[k] - b * sin[k];
    q[at] -= a * sin[k] + b * cos[k];
  }
}

const SNR_BANDWIDTH_HZ = 2500; // of a voice channel, as the other programs count it
const NOISE_QUANTILE = 0.3; // other stations raise the rest
const MIN_COSTAS_HITS = 7; // of 21
const MAX_WRONG_BITS = 38; // of 174: farther than this, chance finds a codeword too

/** Reads one candidate. Returns null when nothing trustworthy is there. */
function* decodeCandidate(i, q, candidate, firstSample, book) {
  const coarse = firstSample + candidate.row * HOP;
  const samples = narrow(i, q, coarse, candidate.freqHz);
  const { shift, fineHz } = refine(samples);
  const symbols = readSymbols(samples, shift, fineHz);
  let hits = 0;
  const powerOf = (s, tone) => symbols.re[s * TONES + tone] ** 2 + symbols.im[s * TONES + tone] ** 2;
  for (const at of COSTAS_AT) {
    for (let k = 0; k < 7; k++) {
      let strongest = 0;
      for (let tone = 1; tone < TONES; tone++) if (powerOf(at + k, tone) > powerOf(at + k, strongest)) strongest = tone;
      if (strongest === COSTAS[k]) hits++;
    }
  }
  if (hits < MIN_COSTAS_HITS) return null;

  yield;
  const certainties = [1, 2, 3].map((together) => bitCertainty(symbols, together));
  certainties.push(normalize(certainties[0].map((x, b) => x + certainties[1][b] + certainties[2][b])));
  const accept = (code, deep) => {
    if (!code || !crcMatches(code) || code.every((b) => b === 0)) return null;
    let wrong = Infinity;
    for (const llr of certainties) {
      let count = 0;
      for (let b = 0; b < CODE_BITS; b++) if (llr[b] > 0 !== (code[b] === 1)) count++;
      wrong = Math.min(wrong, count);
    }
    if (wrong > MAX_WRONG_BITS) return null;
    const message = unpackMessage(code, book);
    if (!message) return null;
    if (deep && !isTrustworthy(message)) return null;
    return { message, code, wrong };
  };
  let read = null;
  for (const llr of certainties) if ((read = accept(beliefPropagation(llr), false))) break;
  if (!read) {
    for (const llr of [certainties[3], certainties[0]]) {
      yield;
      if ((read = accept(orderedStatistics(llr), true))) break;
    }
  }
  if (!read) {
    yield;
    // Perhaps a general call, whose first bits are known
    const llr = Float32Array.from(certainties[3]);
    CQ_BITS.forEach((bit, b) => (llr[b] = bit ? 20 : -20));
    [0, 0, 1].forEach((bit, k) => (llr[74 + k] = bit ? 20 : -20));
    read = accept(beliefPropagation(llr), true) || accept(orderedStatistics(llr), true);
  }
  if (!read) return null;

  const tones = codewordToTones(read.code);
  let signal = 0;
  for (let s = 0; s < SYMBOLS; s++) signal += powerOf(s, tones[s]) / SYMBOLS;
  return {
    message: read.message,
    wrong: read.wrong,
    hits,
    tones,
    power: signal,
    start: coarse + shift * NARROW_FACTOR,
    freqHz: candidate.freqHz + fineHz,
  };
}

/** A second look at what was only found by trying many codewords. */
const isTrustworthy = (message) => message.calls.length > 0 && message.calls.every((call) => isPlausibleCall(call));

/** The announcing tones come three times, so a signal also seems to start one or two groups away. */
const isEcho = ({ row, freqHz }, found) =>
  Array.from(found.values()).some((s) => {
    const symbols = Math.abs(row - s.row) / HOPS_PER_SYMBOL;
    return Math.abs(freqHz - s.freqHz) < TONE_HZ && (Math.abs(symbols - 36) < 1 || Math.abs(symbols - 72) < 1);
  });

/** Noise power in one tone around a frequency, from what remains after the signals are taken out. */
function noiseAround(power, firstRow, freqHz) {
  const middle = Math.round((freqHz - LOWEST_HZ) / BIN_HZ);
  const levels = [];
  for (let c = Math.max(0, middle - 60); c < Math.min(COLUMNS, middle + 76); c++) {
    let sum = 0;
    for (let s = 0; s < SYMBOLS; s++) sum += power[(firstRow + s * HOPS_PER_SYMBOL) * COLUMNS + c];
    levels.push(sum / SYMBOLS);
  }
  levels.sort((x, y) => x - y);
  return levels[Math.floor(levels.length * NOISE_QUANTILE)];
}

/**
 * Reads every signal that starts in a stretch of the channel, the strong ones first; what lies
 * under them appears when they are taken out. i and q are changed. It is a generator, so that
 * the caller can spread the work: each step takes a few milliseconds.
 * known: { tones, start, freqHz } of signals read before that are also in the samples.
 * isLikely: whether transmissions usually start there, in samples after firstStart.
 */
export function* decodeStretch(i, q, firstStart, lastStart, { book = new CallBook(), known = [], isLikely = () => true, passes = 3 } = {}) {
  for (const { tones, start, freqHz } of known) {
    subtract(i, q, tones, start, freqHz);
    yield;
  }
  const found = new Map(); // text -> result
  let fresh = 0;
  const starts = Math.floor((lastStart - firstStart) / HOP) + 1;
  const rows = starts + SYMBOLS * HOPS_PER_SYMBOL;
  let power = null;
  for (let pass = 0; ; pass++) {
    power = yield* spectrogram(i, q, firstStart, rows);
    if (pass === passes || (pass > 0 && fresh === 0)) break;
    fresh = 0;
    for (const candidate of yield* findCandidates(power, starts, isLikely)) {
      if (isEcho(candidate, found)) continue;
      yield;
      const result = yield* decodeCandidate(i, q, candidate, firstStart, book);
      if (!result) continue;
      const { message, tones, ...signal } = result;
      subtract(i, q, tones, signal.start, signal.freqHz);
      if (found.has(message.text)) continue;
      for (const call of message.calls) book.add(call);
      found.set(message.text, { ...message, ...signal, tones, row: candidate.row });
      fresh++;
    }
  }
  return Array.from(found.values(), ({ power: signal, row, ...result }) => {
    const noise = noiseAround(power, row, result.freqHz) / NARROW_FACTOR ** 2;
    const ratio = Math.max(1e-3, signal / noise - 1) * (TONE_HZ / SNR_BANDWIDTH_HZ);
    return { ...result, snrDb: Math.max(-24, Math.round(10 * Math.log10(ratio))) };
  });
}

// --- Receiver ---

const KEEP_SEC = 32;
const DECODE_AT_SEC = 14.6; // of each period: by then, transmissions up to 1.4 s late have ended
const FILTER_PHASES = 256;
const MAX_LOAD = 0.3; // part of the time of each block that reading the messages may take

/** Brings I/Q samples from any rate to RATE, removing what is outside of the channel. */
class ChannelResampler {
  configure(inputRate) {
    if (inputRate === this.inputRate) return;
    this.inputRate = inputRate;
    this.reach = Math.ceil((1.7 * inputRate) / 300); // from 1450 Hz, all, to 1750 Hz, nothing
    const cutoff = 1600 / inputRate;
    this.phases = Array.from({ length: FILTER_PHASES }, (_, p) => {
      const taps = Float32Array.from({ length: 2 * this.reach }, (_, k) => {
        const t = k - this.reach + 1 - p / FILTER_PHASES;
        const sinc = Math.abs(t) < 1e-9 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * t) / (Math.PI * t);
        return sinc * (0.5 + 0.5 * Math.cos((Math.PI * t) / (this.reach + 1)));
      });
      const sum = taps.reduce((a, b) => a + b, 0);
      return taps.map((x) => x / sum);
    });
    this.reset();
  }

  reset() {
    this.pending = new Float32Array(2 * (this.reach - 1)); // zeros before the first sample
    this.at = 0; // of the next output, in input samples from the first one that has its whole filter
  }

  process(iq) {
    const { reach, phases } = this;
    const input = new Float32Array(this.pending.length + iq.length);
    input.set(this.pending);
    input.set(iq, this.pending.length);
    const step = this.inputRate / RATE;
    const available = (input.length >> 1) - 2 * reach;
    const out = [];
    let at = this.at;
    for (; at <= available; at += step) {
      let first = Math.floor(at);
      let phase = Math.round((at - first) * FILTER_PHASES);
      if (phase === FILTER_PHASES) {
        phase = 0;
        first++;
        if (first > available) break;
      }
      const taps = phases[phase];
      let re = 0;
      let im = 0;
      for (let k = 0; k < taps.length; k++) {
        re += taps[k] * input[2 * (first + k)];
        im += taps[k] * input[2 * (first + k) + 1];
      }
      out.push(re, im);
    }
    const used = Math.max(0, Math.min(input.length >> 1, Math.floor(at)));
    this.pending = input.slice(2 * used);
    this.at = at - used;
    return out;
  }
}

const median = (list) => list.slice().sort((a, b) => a - b)[list.length >> 1];

/**
 * Listens to the channel all the time and reads it once per period. The start of each
 * transmission is searched along the whole period, so a wrong clock only delays the result.
 */
export class Ft8Decoder {
  constructor(tuner) {
    this.tuner = tuner;
    this.resampler = new ChannelResampler();
    this.book = new CallBook();
    this.reset();
  }

  reset() {
    this.tuner.reset();
    this.resampler.inputRate = 0;
    this.size = KEEP_SEC * RATE;
    this.i ??= new Float32Array(this.size);
    this.q ??= new Float32Array(this.size);
    this.written = 0;
    this.epoch = null; // time of the first sample, in seconds
    this.period = null;
    this.searched = -RATE; // starts up to here were already tried
    this.job = null;
    this.recent = [];
    this.usualDelay = 0;
    this.periods = 0;
    this.lastCount = 0;
  }

  /** offsetHz: from the center of the I/Q samples to the dial frequency. Returns the messages just read. */
  process(iq, sampleRate, offsetHz, { now = Date.now(), dialHz = 0, budgetMs = null } = {}) {
    if (dialHz !== this.dialHz || sampleRate !== this.sampleRate) {
      this.dialHz = dialHz;
      this.sampleRate = sampleRate;
      this.reset();
    }
    const slice = this.tuner.process(iq, sampleRate, offsetHz + CHANNEL_MIDDLE_HZ, 12_800, 1_600, 6_400);
    this.resampler.configure(slice.rate);
    const samples = this.resampler.process(slice.iq);
    for (let k = 0; k < samples.length; k += 2) {
      const at = this.written++ % this.size;
      this.i[at] = samples[k];
      this.q[at] = samples[k + 1];
    }

    const epoch = now / 1000 - this.written / RATE;
    // Blocks arrive a little early or late; a larger difference means that samples were lost
    if (this.epoch === null || Math.abs(epoch - this.epoch) > 0.5) this.epoch = epoch;
    else this.epoch += 0.02 * (epoch - this.epoch);

    const period = Math.floor((this.epoch + this.written / RATE - DECODE_AT_SEC - this.usualDelay) / PERIOD_SEC);
    this.period ??= period;
    if (period > this.period && !this.job) {
      this.period = period;
      this._startReading();
    }
    return this._work(budgetMs ?? (MAX_LOAD * 1000 * iq.length) / 2 / sampleRate);
  }

  _startReading() {
    const last = this.written - SIGNAL - RATE / 10;
    const first = Math.max(this.searched + HOP, this.written - this.size + NARROW_MARGIN * NARROW_FACTOR);
    if (last - first < SYMBOL) return;
    this.searched = first + Math.floor((last - first) / HOP) * HOP;
    const from = Math.max(0, first - SYMBOL);
    const length = this.written - from;
    const i = new Float32Array(length);
    const q = new Float32Array(length);
    for (let k = 0; k < length; k++) {
      i[k] = this.i[(from + k) % this.size];
      q[k] = this.q[(from + k) % this.size];
    }
    // Everybody starts at about the same time: by this clock, or by the last stations heard
    const isLikely = (start) => {
      const delay = this.epoch + (first + start) / RATE - START_DELAY_SEC - this.usualDelay;
      return Math.abs(delay - Math.round(delay / PERIOD_SEC) * PERIOD_SEC) < 2;
    };
    const known = this.recent.map(({ tones, freqHz, at }) => ({ tones, freqHz, start: at - from })).filter(({ start }) => start + SIGNAL > 0);
    const steps = decodeStretch(i, q, first - from, this.searched - from, { book: this.book, known, isLikely });
    this.job = { from, epoch: this.epoch, steps };
  }

  _work(budgetMs) {
    if (!this.job) return [];
    const end = performance.now() + budgetMs;
    let step;
    do {
      step = this.job.steps.next();
    } while (!step.done && performance.now() < end);
    if (!step.done) return [];
    const { from, epoch } = this.job;
    this.job = null;
    const messages = [];
    const recent = [];
    for (const { start, freqHz, calls, tones, ...rest } of step.value) {
      const at = from + start;
      recent.push({ text: rest.text, tones, freqHz, at });
      // The same signal, at the border of two readings
      if (this.recent.some((r) => r.text === rest.text && Math.abs(r.at - at) < 2 * RATE)) continue;
      const seconds = epoch + at / RATE - START_DELAY_SEC;
      const period = Math.round(seconds / PERIOD_SEC) * PERIOD_SEC;
      messages.push({ ...rest, audioHz: Math.round(freqHz), delaySec: seconds - period, dialHz: this.dialHz, timestamp: period * 1000 });
    }
    this.recent = recent;
    if (messages.length >= 3) this.usualDelay = median(messages.map((m) => m.delaySec));
    this.periods++;
    this.lastCount = messages.length;
    return messages.sort((a, b) => a.audioHz - b.audioHz);
  }

  getStatus() {
    return { periods: this.periods, lastCount: this.lastCount, reading: this.job !== null };
  }
}

/** What is known about each station, from the messages received. */
export class Ft8Tracker {
  constructor({ ttlMs = 60 * 60_000 } = {}) {
    this.ttlMs = ttlMs;
    this.clear();
  }

  get size() {
    return this._map.size;
  }

  clear() {
    this._map = new Map();
    this._delays = [];
  }

  update({ from, grid, text, snrDb, dialHz, audioHz, delaySec, timestamp }) {
    this._delays.push(delaySec);
    if (this._delays.length > 60) this._delays.shift();
    if (!from) return null;
    let s = this._map.get(from);
    if (!s) {
      s = { call: from, grid: null, lat: null, lon: null, count: 0 };
      this._map.set(from, s);
    }
    Object.assign(s, { text, snrDb, dialHz, audioHz, lastSeen: timestamp });
    s.count++;
    const place = grid && gridToPosition(grid);
    if (place) Object.assign(s, { grid, ...place });
    return s;
  }

  /** Seconds that this computer's clock seems ahead of the stations, or null when few were heard. */
  getClockError() {
    if (this._delays.length < 8) return null;
    return median(this._delays);
  }

  /** The last heard first. */
  getStations(now = Date.now()) {
    for (const [call, s] of this._map) if (now - s.lastSeen > this.ttlMs) this._map.delete(call);
    return Array.from(this._map.values(), (s) => ({ ...s })).sort((a, b) => b.lastSeen - a.lastSeen || b.snrDb - a.snrDb);
  }
}

// --- Encoder, only for the simulated signal and the tests ---

/** Phase of a transmission in radians, sample by sample, with the lowest tone at audioHz. */
export function generateFt8Phase(text, audioHz, sampleRate) {
  return signalPhase(codewordToTones(encodeCodeword(packMessage(text))), audioHz, sampleRate);
}
