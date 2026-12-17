type Vector = ArrayLike<number>;

function diagonal(d: number, value: number) {
  const a = new Float64Array(d * d);
  for (let i = 0; i < d; i++) a[i * d + i] = value;
  return a;
}

function factor(a: Float64Array, d: number) {
  const l = a.slice();
  for (let i = 0; i < d; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = l[i * d + j];
      for (let k = 0; k < j; k++) sum -= l[i * d + k] * l[j * d + k];
      l[i * d + j] = i === j ? Math.sqrt(sum) : sum / l[j * d + j];
    }
  }
  return l;
}

function backward(l: Float64Array, x: Float64Array) {
  const d = x.length;
  for (let i = d - 1; i >= 0; i--) {
    for (let j = i + 1; j < d; j++) x[i] -= l[j * d + i] * x[j];
    x[i] /= l[i * d + i];
  }
  return x;
}

function solve(l: Float64Array, b: Float64Array) {
  const x = b.slice();
  const d = x.length;
  for (let i = 0; i < d; i++) {
    for (let j = 0; j < i; j++) x[i] -= l[i * d + j] * x[j];
    x[i] /= l[i * d + i];
  }
  return backward(l, x);
}

export function ridgePrior(features: Vector, targets: Vector, d = 64) {
  if (features.length !== targets.length * d) throw new Error("Inconsistent ridge dimensions");
  const gram = diagonal(d, 1);
  const rhs = new Float64Array(d);
  for (let row = 0; row < targets.length; row++) {
    const offset = row * d;
    for (let j = 0; j < d; j++) {
      const value = features[offset + j];
      rhs[j] += value * targets[row];
      for (let k = 0; k <= j; k++) gram[j * d + k] += value * features[offset + k];
    }
  }
  return solve(factor(gram, d), rhs);
}

export function fusedOffset(scores: Vector) {
  const offset = Float64Array.from(scores);
  if (!offset.length) return offset;
  const mean = offset.reduce((sum, score) => sum + score, 0) / offset.length;
  const variance = offset.reduce((sum, score) => sum + (score - mean) ** 2, 0) / offset.length;
  const std = Math.sqrt(variance);
  for (let i = 0; i < offset.length; i++) offset[i] = std ? (offset[i] - mean) / std : 0;
  return offset;
}

export function seedStream(seed = crypto.getRandomValues(new Uint32Array(1))[0]) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed;
  };
}

let defaultSeeds: ReturnType<typeof seedStream> | undefined;

export class LinTS {
  readonly d: number;
  readonly priorPrec: number;
  readonly noise: number;
  private seed: number;
  private a: Float64Array;
  private b: Float64Array;

  constructor(d = 64, priorPrec = 1, noise = 1, seed?: number) {
    if (!Number.isInteger(d) || d < 1 || !Number.isFinite(priorPrec) || priorPrec <= 0 ||
        !Number.isFinite(noise) || noise <= 0) throw new Error("Invalid bandit prior");
    this.d = d;
    this.priorPrec = priorPrec;
    this.noise = noise;
    this.seed = seed ?? (defaultSeeds ??= seedStream())();
    this.a = diagonal(d, priorPrec);
    this.b = new Float64Array(d);
  }

  reset(mu0: Vector) {
    if (mu0.length !== this.d || !Array.from(mu0).every(Number.isFinite)) {
      throw new Error("Invalid prior mean");
    }
    this.a = diagonal(this.d, this.priorPrec);
    this.b = Float64Array.from(mu0, v => this.priorPrec * v);
  }

  private uniform() {
    this.seed = (Math.imul(1664525, this.seed) + 1013904223) >>> 0;
    return (this.seed + 0.5) / 4294967296;
  }

  sample(feats: Vector, offset?: Vector) {
    const d = this.d;
    if (feats.length % d || (offset && offset.length !== feats.length / d)) {
      throw new Error("Invalid bandit score dimensions");
    }
    const lower = factor(this.a, d);
    const mean = solve(lower, this.b);
    const z = new Float64Array(d);
    for (let i = 0; i < d; i += 2) {
      const radius = Math.sqrt(-2 * Math.log(this.uniform()));
      const angle = 2 * Math.PI * this.uniform();
      z[i] = radius * Math.cos(angle);
      if (i + 1 < d) z[i + 1] = radius * Math.sin(angle);
    }
    backward(lower, z);
    for (let j = 0; j < d; j++) mean[j] += z[j];
    const scores = new Float64Array(feats.length / d);
    for (let i = 0; i < scores.length; i++) {
      let sum = 0;
      for (let j = 0; j < d; j++) sum += feats[i * d + j] * mean[j];
      scores[i] = (offset?.[i] ?? 0) + sum;
    }
    return scores;
  }

  update(x: Vector, reward: number) {
    const d = this.d;
    if (x.length !== d || !Number.isFinite(reward) || !Array.from(x).every(Number.isFinite)) {
      throw new Error("Invalid feedback");
    }
    const precision = 1 / this.noise ** 2;
    for (let i = 0; i < d; i++) {
      const weighted = x[i] * precision;
      this.b[i] += weighted * reward;
      for (let j = 0; j <= i; j++) this.a[i * d + j] += weighted * x[j];
    }
  }
}
