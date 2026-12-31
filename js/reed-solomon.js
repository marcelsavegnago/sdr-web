// Reed-Solomon codes over GF(256), or a smaller field, shared by the decoders that use them. Polynomials and
// codewords have the lowest power first, so a systematic codeword starts with its parity.

export class ReedSolomon {
  /**
   * fieldPolynomial: with its x^8 term. The roots are a^firstRoot and the ones that follow,
   * where a is the element x raised to rootStep. symbolBits: 8, or less for a smaller field,
   * whose polynomial then has the term of that power.
   */
  constructor({ fieldPolynomial, firstRoot = 0, parityBytes, rootStep = 1, symbolBits = 8 }) {
    this.parityBytes = parityBytes;
    this.firstRoot = firstRoot;
    this.order = 2 ** symbolBits - 1;
    this.exp = new Uint8Array(2 * this.order);
    this.log = new Uint8Array(this.order + 1);
    for (let i = 0, x = 1; i < this.order; i++) {
      this.exp[i] = this.exp[i + this.order] = x;
      this.log[x] = i;
      for (let k = 0; k < rootStep; k++) x = (x << 1) ^ (x >> (symbolBits - 1) ? fieldPolynomial : 0);
    }
    this.generator = Array.from({ length: parityBytes }, (_, i) => [this._power(firstRoot + i), 1]).reduce((g, root) => this._polyMul(g, root), [1]);
  }

  _power(n) {
    return this.exp[((n % this.order) + this.order) % this.order];
  }

  _mul(a, b) {
    return a && b ? this.exp[this.log[a] + this.log[b]] : 0;
  }

  _divide(a, b) {
    return a ? this.exp[this.log[a] + this.order - this.log[b]] : 0;
  }

  _polyMul(a, b, maxTerms = a.length + b.length - 1) {
    const out = new Uint8Array(Math.min(maxTerms, a.length + b.length - 1));
    for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length && i + j < out.length; j++) out[i + j] ^= this._mul(a[i], b[j]);
    return out;
  }

  _polyAt(poly, x) {
    let y = 0;
    for (let i = poly.length - 1; i >= 0; i--) y = this._mul(y, x) ^ poly[i];
    return y;
  }

  parity(data) {
    const { parityBytes: count, generator } = this;
    const rest = new Uint8Array(count);
    for (let i = data.length - 1; i >= 0; i--) {
      const feedback = data[i] ^ rest[count - 1];
      for (let k = count - 1; k > 0; k--) rest[k] = rest[k - 1] ^ this._mul(feedback, generator[k]);
      rest[0] = this._mul(feedback, generator[0]);
    }
    return rest;
  }

  /**
   * Corrects a codeword (parity first, highest powers left out when they are zero) in place.
   * erasures: positions known to be doubtful, which cost half of an unknown error.
   * Returns how many bytes changed, or -1 when there are too many errors.
   */
  correct(word, erasures = []) {
    const count = this.parityBytes;
    const syndromes = Uint8Array.from({ length: count }, (_, i) => this._polyAt(word, this._power(this.firstRoot + i)));
    if (syndromes.every((s) => s === 0)) return 0;

    // Berlekamp-Massey, starting from the doubtful positions
    const known = erasures.length;
    let locator = erasures.reduce((p, at) => this._polyMul(p, [1, this._power(at)]), Uint8Array.of(1));
    let previous = locator;
    let size = known;
    for (let n = known; n < count; n++) {
      let gap = 0;
      for (let i = 0; i < locator.length && i <= n; i++) gap ^= this._mul(locator[i], syndromes[n - i]);
      previous = Uint8Array.of(0, ...previous);
      if (gap === 0) continue;
      const next = new Uint8Array(Math.max(locator.length, previous.length));
      next.set(locator);
      for (let i = 0; i < previous.length; i++) next[i] ^= this._mul(gap, previous[i]);
      if (2 * size <= n + known) {
        size = n + known + 1 - size;
        previous = locator.map((v) => this._divide(v, gap));
      }
      locator = next;
    }
    while (locator.length > 1 && locator.at(-1) === 0) locator = locator.subarray(0, -1);
    const degree = locator.length - 1;
    if (degree !== size || 2 * (degree - known) + known > count) return -1;

    const evaluator = this._polyMul(syndromes, locator, count);
    const slope = locator.map((_, i) => (i % 2 === 0 && i + 1 < locator.length ? locator[i + 1] : 0)); // derivative
    const fixes = [];
    for (let at = 0; at < word.length; at++) {
      const inverse = this._power(-at);
      if (this._polyAt(locator, inverse) !== 0) continue;
      const divisor = this._polyAt(slope, inverse);
      if (divisor === 0) return -1;
      fixes.push([at, this._mul(this._power(at * (1 - this.firstRoot)), this._divide(this._polyAt(evaluator, inverse), divisor))]);
    }
    if (fixes.length !== degree) return -1; // some would be outside of the word
    let changed = 0;
    for (const [at, value] of fixes) {
      word[at] ^= value;
      if (value) changed++;
    }
    return changed;
  }
}
