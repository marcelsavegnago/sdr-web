// Compares two antennas by the ADS-B messages received with each one, in turns.
//
// The aircraft in the sky change between measurements, and a few close ones send most of the
// messages. So the unit of the statistics is the aircraft, not the message: the interval says
// how much the ratio would change with other aircraft. Coming back to the first antenna tells
// the effect of the antenna from traffic that was just increasing or decreasing.

const MIN_AIRCRAFT = 3;
const MIN_MESSAGES = 50;
const RELIABLE_AIRCRAFT = 6;
const SIMILAR = 1.25; // less than 25% apart is no practical difference

// Student's t, 97.5%, for 1 to 30 degrees of freedom
const T975 = [
  12.71, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131,
  2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042,
];

function totals(measurements) {
  const counts = new Map();
  let messages = 0;
  let seconds = 0;
  let farthestKm = null;
  for (const m of measurements) {
    seconds += m.seconds;
    if (m.farthestKm !== null) farthestKm = Math.max(farthestKm ?? 0, m.farthestKm);
    for (const [icao, n] of m.counts) {
      counts.set(icao, (counts.get(icao) || 0) + n);
      messages += n;
    }
  }
  return { times: measurements.length, seconds, messages, counts, farthestKm, aircraft: counts.size, perMinute: seconds ? (60 * messages) / seconds : 0 };
}

const perSecond = (m) => [...m.counts.values()].reduce((a, b) => a + b, 0) / m.seconds;

/**
 * measurements: [{ antenna: 0 | 1, seconds, counts: Map(icao -> messages), farthestKm }], in order.
 * ratio is antenna 0 over antenna 1, with a 95% interval [low, high].
 * verdict: "incomplete" | "few" | "unclear" | "similar" | "likely" | "reliable".
 */
export function compareAntennas(measurements) {
  const groups = [0, 1].map((antenna) => measurements.filter((m) => m.antenna === antenna));
  const [a, b] = groups.map(totals);
  const icaos = new Set([...a.counts.keys(), ...b.counts.keys()]);
  const switches = measurements.filter((m, i) => i > 0 && m.antenna !== measurements[i - 1].antenna).length;
  const out = { antennas: [a, b], aircraft: icaos.size, switches, ratio: null, low: null, high: null, better: null };
  if (!a.times || !b.times) return { ...out, verdict: "incomplete" };
  if (icaos.size < MIN_AIRCRAFT || a.messages + b.messages < MIN_MESSAGES) return { ...out, verdict: "few" };
  if (!a.messages || !b.messages) return { ...out, better: a.messages ? 0 : 1, verdict: "likely" };

  const ratio = a.perMinute / b.perMinute;
  // Delta method for a ratio of totals, with one term per aircraft
  let sum = 0;
  for (const icao of icaos) sum += ((a.counts.get(icao) || 0) / a.messages - (b.counts.get(icao) || 0) / b.messages) ** 2;
  const n = icaos.size;
  const margin = (T975[n - 2] ?? 1.96) * Math.sqrt((sum * n) / (n - 1));
  Object.assign(out, { ratio, low: ratio * Math.exp(-margin), high: ratio * Math.exp(margin) });

  if (out.low > 1 || out.high < 1) {
    out.better = ratio > 1 ? 0 : 1;
    const worst = Math.min(...groups[out.better].map(perSecond));
    const best = Math.max(...groups[1 - out.better].map(perSecond));
    return { ...out, verdict: switches >= 2 && n >= RELIABLE_AIRCRAFT && worst > best ? "reliable" : "likely" };
  }
  return { ...out, verdict: switches >= 2 && out.low > 1 / SIMILAR && out.high < SIMILAR ? "similar" : "unclear" };
}

/** The measurements in progress. radio: text that changes with anything else that affects reception. */
export class AntennaTest {
  constructor() {
    this.clear();
  }

  clear() {
    this.measurements = [];
    this.current = null;
    this.radio = null;
  }

  start(antenna, radio) {
    this.radio ??= radio;
    this.current = { antenna, seconds: 0, counts: new Map(), farthestKm: null };
  }

  addMessage(icao) {
    if (this.current) this.current.counts.set(icao, (this.current.counts.get(icao) || 0) + 1);
  }

  addDistance(km) {
    if (this.current) this.current.farthestKm = Math.max(this.current.farthestKm ?? 0, km);
  }

  /** seconds: signal actually processed, without what was lost on the way. */
  finish(seconds) {
    this.measurements.push({ ...this.current, seconds });
    this.current = null;
  }

  cancel() {
    this.current = null;
    if (!this.measurements.length) this.radio = null;
  }

  /** Antenna to measure next: the other one, to alternate. */
  get next() {
    return this.measurements.length ? 1 - this.measurements.at(-1).antenna : 0;
  }

  result() {
    return compareAntennas(this.measurements);
  }
}
