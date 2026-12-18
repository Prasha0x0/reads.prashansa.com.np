import type { FusionParams, ProfileBook, Reason } from "./types.ts";

export interface WeightedBook { id: number; weight: number }
export interface VectorTable {
  rows: number;
  cols: number;
  values: Int8Array;
  scales: Float32Array;
}

export interface FusionData extends VectorTable {
  dim: number;
  inverse: Float32Array;
  cf: Map<number, { ids: Uint32Array; weights: Float32Array }>;
  pop: Float32Array;
}

/** Multipliers for individual source terms in this scoring pass. */
export interface ReasonWeights { cf: number; text: number }

const f32 = Math.fround;
const shelfWeight = { read: 4, current: 3, to_read: 2, dnf: -1 } as const;
const ratingWeight = [0, -1, 0.2, 0.4, 0.8, 1];

export function profileWeights(books: ProfileBook[], n: number,
                               mode: FusionParams["weights"] = "rating", minWeight = 2): WeightedBook[] {
  const weights = new Map<number, number>();
  for (const b of books) {
    if (!Number.isInteger(b.id) || b.id < 0 || b.id >= n) continue;
    const split = b.rating > 0 ? b.rating : shelfWeight[b.shelf];
    const weight = mode === "binary" ? Number(split >= minWeight) :
      split === -1 ? -1 : ratingWeight[split];
    weights.set(b.id, f32(weight));
  }
  return Array.from(weights, ([id, weight]) => ({ id, weight })).sort((a, b) => a.id - b.id);
}

export function prepare(table: VectorTable, dim: number, pop: Float32Array): FusionData {
  const { rows, cols, values, scales } = table;
  if (pop.length !== rows || scales.length !== rows || values.length !== rows * cols ||
      !Number.isInteger(dim) || dim < 1 || dim > cols) throw new Error("Inconsistent fusion shape");
  const inverse = new Float32Array(rows);
  for (let i = 0; i < rows; i++) {
    const offset = i * cols;
    let square = 0;
    for (let j = 0; j < dim; j++) square += values[offset + j] ** 2;
    inverse[i] = square && scales[i] ? Math.sign(scales[i]) / Math.sqrt(square) : 0;
  }
  return { ...table, dim, pop, inverse, cf: new Map() };
}

function standardize(x: Float32Array, mask: Uint8Array | undefined, out: Float32Array) {
  let sum = 0, count = 0;
  for (let i = 0; i < x.length; i++) {
    if (!mask || mask[i]) { sum += x[i]; count++; }
  }
  const mean = count ? sum / count : 0;
  let squares = 0;
  for (let i = 0; i < x.length; i++) if (!mask || mask[i]) squares += (x[i] - mean) ** 2;
  const inv = squares ? Math.sqrt(count / squares) : 0;
  for (let i = 0; i < x.length; i++) out[i] = !mask || mask[i] ? (x[i] - mean) * inv : 0;
  return inv;
}

export function norm(x: Float32Array, mask?: Uint8Array, out = new Float32Array(x.length)) {
  standardize(x, mask, out);
  return out;
}

export function dotRows(data: FusionData, a: number, b: number) {
  let sum = 0;
  const start = a * data.cols, other = b * data.cols;
  for (let j = 0; j < data.dim; j++) sum += data.values[start + j] * data.values[other + j];
  return f32(sum * data.inverse[a] * data.inverse[b]);
}

function inverseLength(vector: Float32Array, dim: number) {
  let square = 0;
  for (let j = 0; j < dim; j++) square += vector[j] ** 2;
  return square ? 1 / Math.sqrt(square) : 0;
}

export function dotVector(data: FusionData, vector: Float32Array, out: Float32Array,
                          factor = inverseLength(vector, data.dim)) {
  const { rows, cols, dim, inverse, values } = data;
  for (let i = 0; i < rows; i++) {
    const offset = i * cols;
    let dot = 0;
    for (let j = 0; j < dim; j++) dot += vector[j] * values[offset + j];
    out[i] = dot * inverse[i] * factor;
  }
  return out;
}

/** At the first validation grid weight, one popularity IQR spans the pool's score range. */
function adjustGems(scores: Float32Array, prior: Float32Array, strength: number) {
  const ids = topK(scores, 200);
  if (ids.length < 2) return;
  const popularity = ids.map(id => prior[id]).sort((a, b) => a - b);
  const last = ids.length - 1;
  const high = popularity[last];
  const low = popularity[0];
  if (high === low) return;
  const iqr = popularity[Math.floor(3 * last / 4)] - popularity[Math.floor(last / 4)];
  const base = ids.map(id => scores[id]);
  const range = base[0] - base[last];
  const slope = (strength / 0.25) * (range || 1) / (iqr || high - low);
  const center = (high + low) / 2;

  // Give the tail the same deduction as the most popular shortlisted work.
  // It keeps its order and cannot jump the shortlist as the slider moves.
  const tailPenalty = slope * (high - center);
  for (let i = 0; i < scores.length; i++) scores[i] -= tailPenalty;
  ids.forEach((id, i) => { scores[id] = base[i] - slope * (prior[id] - center); });
}

export function fusedScores(profile: WeightedBook[], data: FusionData, params: FusionParams,
                            gems = 0, mask?: Uint8Array, reasons?: ReasonWeights) {
  const { rows, dim, cols, values, inverse } = data;
  const prior = norm(data.pop, mask);
  const active = profile.some(p => p.weight > 0);
  const strength = gems * (params.w_gems ?? 0);
  const adjust = active && strength > 0 && (params.w_cf > 0 || params.w_txt > 0);
  const scores = adjust ? prior.slice() : prior;
  if (reasons) { reasons.cf = 0; reasons.text = 0; }
  if (active) {
    for (let i = 0; i < rows; i++) scores[i] *= f32(params.w_pop);
    const term = new Float32Array(rows);
    function add(weight: number) {
      const inv = standardize(term, mask, term);
      const w = f32(weight);
      for (let i = 0; i < rows; i++) scores[i] += f32(w * term[i]);
      return Math.max(0, w) * inv;
    }
    if (params.w_cf) {
      for (const { id, weight } of profile) {
        const row = data.cf.get(id);
        if (row) for (let j = 0; j < row.ids.length; j++) {
          term[row.ids[j]] += f32(weight * row.weights[j]);
        }
      }
      const multiplier = add(params.w_cf);
      if (reasons) reasons.cf = multiplier;
    }
    if (params.w_txt) {
      const reader = new Float32Array(dim);
      for (const { id, weight } of profile) {
        const offset = id * cols;
        for (let j = 0; j < dim; j++) reader[j] += f32(weight * f32(values[offset + j] * inverse[id]));
      }
      const factor = inverseLength(reader, dim);
      dotVector(data, reader, term, factor);
      const multiplier = add(params.w_txt);
      if (reasons) reasons.text = multiplier * factor;
    }
  } else if (params.weights === "binary" && params.w_cf > 0 && !params.w_txt && !params.w_pop) {
    scores.fill(0);
  }
  if (mask) for (let i = 0; i < rows; i++) if (!mask[i]) scores[i] = -Infinity;
  for (const p of profile) scores[p.id] = -Infinity;
  if (adjust) adjustGems(scores, prior, strength);
  return scores;
}

export function topK(scores: ArrayLike<number>, k: number, candidates?: ArrayLike<number>) {
  const heap = new Uint32Array(Math.max(0, Math.min(k, candidates?.length ?? scores.length)));
  let size = 0;
  const worse = (a: number, b: number) => scores[a] < scores[b] || (scores[a] === scores[b] && a > b);
  if (!heap.length) return [];
  for (let i = 0; i < (candidates?.length ?? scores.length); i++) {
    const id = candidates ? candidates[i] : i;
    if (!Number.isFinite(scores[id])) continue;
    if (size < heap.length) {
      let pos = size++;
      while (pos > 0) {
        const parent = (pos - 1) >>> 1;
        if (!worse(id, heap[parent])) break;
        heap[pos] = heap[parent];
        pos = parent;
      }
      heap[pos] = id;
    } else if (worse(heap[0], id)) {
      let pos = 0;
      while (2 * pos + 1 < size) {
        let child = 2 * pos + 1;
        if (child + 1 < size && worse(heap[child + 1], heap[child])) child++;
        if (!worse(heap[child], id)) break;
        heap[pos] = heap[child];
        pos = child;
      }
      heap[pos] = id;
    }
  }
  return Array.from(heap.subarray(0, size)).sort((a, b) => scores[b] - scores[a] || a - b);
}

export function mmr(cands: ArrayLike<number> | undefined, scores: Float32Array, data: FusionData,
                    lam: number, k: number) {
  const ids = topK(scores, Math.max(200, 2 * k), cands);
  const count = Math.min(k, ids.length);
  if (lam === 1 || count < 2) return ids.slice(0, count);
  const relevance = norm(Float32Array.from(ids, id => scores[id]));
  const similarity = new Float32Array(ids.length).fill(-Infinity);
  const used = new Uint8Array(ids.length);
  const selected: number[] = [];
  let best = 0;
  while (selected.length < count) {
    const chosen = ids[best];
    selected.push(chosen);
    used[best] = 1;
    if (selected.length === count) break;
    let maximum = -Infinity;
    for (let j = 0; j < ids.length; j++) {
      if (used[j]) continue;
      similarity[j] = Math.max(similarity[j], dotRows(data, chosen, ids[j]));
      const objective = f32(f32(f32(lam) * relevance[j]) - f32(f32(1 - lam) * similarity[j]));
      if (objective > maximum) { best = j; maximum = objective; }
    }
  }
  return selected;
}

/** Rank positive source contributions using the multipliers from fusedScores. */
export function explain(id: number, profile: WeightedBook[], data: FusionData,
                        weights: ReasonWeights, top = 3): Reason[] {
  const reasons: Reason[] = [];
  for (const p of profile) {
    if (weights.cf > 0) {
      const row = data.cf.get(p.id);
      const j = row?.ids.indexOf(id) ?? -1;
      const amount = j < 0 ? 0 : weights.cf * f32(p.weight * row!.weights[j]);
      if (amount > 0) reasons.push({ book: p.id, kind: "cf", amount });
    }
    if (weights.text > 0) {
      const amount = weights.text * f32(p.weight * dotRows(data, p.id, id));
      if (amount > 0) reasons.push({ book: p.id, kind: "text", amount });
    }
  }
  return reasons.sort((a, b) => b.amount - a.amount || a.book - b.book ||
    (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0)).slice(0, Math.max(0, top));
}
