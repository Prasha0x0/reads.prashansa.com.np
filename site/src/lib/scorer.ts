import { readCfRow, readHeader, readPca64, readPop, readVec, readVec64, readVecScale } from "./artifacts.ts";
import { fusedOffset, LinTS, seedStream } from "./bandit.ts";
import { dotRows, dotVector, explain, fusedScores, mmr, prepare, profileWeights, topK } from "./fusion.ts";
import type { FusionData, WeightedBook } from "./fusion.ts";
import { createManifestClient, fileRecord, ManifestChanged } from "./manifest.ts";
import type { ScoreBody, ScoreReply, ScoreRequest } from "./scorer-protocol.ts";
import type { FileRecord, Manifest, ModelVersion, ProfileBook, Version } from "./types.ts";

type Context = {
  manifest: Manifest;
  version: Version;
  model: ModelVersion;
  files: Map<string, ArrayBuffer>;
  pop?: Float32Array;
  prefix?: FusionData;
  full?: FusionData;
  pca?: ReturnType<typeof readPca64>;
  features: Map<number, Float32Array>;
};

/** Dispatch serially. Each command owns all progress, errors and passes bearing its req. */
export function createScorer(send: (msg: ScoreReply) => void, request?: typeof fetch,
                             pickMask?: (manifest: Manifest) => Promise<Uint8Array | undefined>) {
  const client = createManifestClient(request);
  let context: Context | undefined;
  let selected: Version | null = null;
  let profile: ProfileBook[] = [];
  let allowRefresh = true;
  let req = 0;
  const feedback = new Map<number, 0 | 1>();
  let nextSeed: ReturnType<typeof seedStream> | undefined;

  function post(body: ScoreBody) {
    send({ ...body, req, built: context?.manifest.built ?? null });
  }

  async function model() {
    if (context) return context;
    const manifest = await client.loadManifest();
    const version = selected ?? (Object.keys(manifest.versions) as Version[])
      .find(v => manifest.versions[v]?.default);
    if (!version || !manifest.versions[version]) throw new Error("Version unavailable");
    context = { manifest, version, model: manifest.versions[version]!, files: new Map(), features: new Map() };
    return context;
  }

  async function bytes(c: Context, r: FileRecord) {
    let buf = c.files.get(r.path);
    if (!buf) {
      buf = await client.fetchVerified(r, c.manifest, allowRefresh);
      c.files.set(r.path, buf);
      post({ type: "progress", what: r.path, bytes: buf.byteLength, total: r.bytes });
    }
    return buf;
  }

  async function vectors(c: Context, short: boolean) {
    const cached = short ? c.prefix : c.full;
    if (cached) return cached;
    const record = (group: string) => fileRecord(c.manifest, group, c.version);
    const n = c.manifest.catalogue.n;
    if (!c.pop) {
      const raw = readPop(await bytes(c, record("pop")));
      if (raw.length !== n) throw new Error("Popularity row count mismatch");
      const factor = Math.fround(c.model.pop_max / 65535);
      c.pop = Float32Array.from(raw, x => x * factor);
    }
    if (short) {
      const table = readVec64(await bytes(c, record("vec64")));
      c.prefix = prepare(table, 64, c.pop);
      return c.prefix;
    }

    const scales = readVecScale(await bytes(c, record("vecscale")));
    const cols = c.model.dim;
    const parts = [...c.model.files.vec].sort((a, b) => a.start! - b.start!);
    const values = new Int8Array(n * cols);
    let start = 0;
    for (const part of parts) {
      const v = readVec(await bytes(c, part));
      if (part.start !== start || part.rows !== v.rows || v.cols !== cols) {
        throw new Error("Vector shard shape mismatch");
      }
      values.set(v.values, start * cols);
      start += v.rows;
    }
    if (start !== n) throw new Error("Incomplete vector table");
    c.full = prepare({ rows: n, cols, scales, values }, c.model.params.dim, c.pop);
    for (const part of parts) c.files.delete(part.path);
    return c.full;
  }

  async function neighbours(c: Context, id: number) {
    const part = fileRecord(c.manifest, "cf", c.version, id);
    const buf = await bytes(c, part);
    const h = readHeader(buf, "cf");
    if (h.rows !== part.rows || h.cols !== c.manifest.catalogue.n) throw new Error("CF shape mismatch");
    return readCfRow(buf, id - part.start!);
  }

  function feature(c: Context, id: number) {
    const known = c.features.get(id);
    if (known) return known;
    const pca = c.pca!, full = c.full!;
    const offset = id * full.cols;
    const result = new Float32Array(64);
    const centered = new Float32Array(full.cols);
    for (let j = 0; j < full.cols; j++) {
      centered[j] = full.values[offset + j] * full.scales[id] - pca.mean[j];
    }
    for (let i = 0; i < 64; i++) {
      let sum = 0;
      for (let j = 0; j < full.cols; j++) sum += centered[j] * pca.components[i * full.cols + j];
      result[i] = sum;
    }
    c.features.set(id, result);
    return result;
  }

  async function learned(c: Context, scores: Float32Array) {
    const ids = topK(scores, 2000);
    if (!ids.length) return;
    if (!c.pca) {
      const pca = readPca64(await bytes(c, fileRecord(c.manifest, "pca64", c.version)));
      if (pca.cols !== c.model.dim) throw new Error("PCA width mismatch");
      c.pca = pca;
    }
    const features = new Float32Array(ids.length * 64);
    ids.forEach((id, i) => features.set(feature(c, id), i * 64));
    const offset = fusedOffset(ids.map(id => scores[id]));
    const policy = new LinTS(64, c.model.params.prior_prec, c.model.params.noise, nextSeed?.());
    for (const [id, reward] of feedback) policy.update(feature(c, id), reward === 1 ? 1 : -1);
    const sampled = policy.sample(features, offset);
    scores.fill(-Infinity);
    ids.forEach((id, i) => { if (!feedback.has(id)) scores[id] = sampled[i]; });
  }

  async function recommend(c: Context, p: WeightedBook[], msg: Extract<ScoreRequest, {type: "recommend"}>) {
    const { settings } = msg;
    const mask = await pickMask?.(c.manifest);
    for (const pass of [1, 2] as const) {
      const d = await vectors(c, pass === 1);
      if (pass === 2) {
        for (const b of p) {
          if (b.weight && !d.cf.has(b.id)) d.cf.set(b.id, await neighbours(c, b.id));
        }
      }
      const params = pass === 1 ? { ...c.model.params, dim: 64, w_cf: 0 } : c.model.params;
      const weights = { cf: 0, text: 0 };
      const scores = fusedScores(p, d, params, settings.gems, mask, weights);
      if (pass === 2 && feedback.size) await learned(c, scores);
      const ids = mmr(undefined, scores, d, 1 - 0.7 * settings.varied, settings.k);
      const picks = ids.map(id => ({ id, score: scores[id], reasons: explain(id, p, d, weights) }));
      post({ type: "picks", pass, thin: p.length < 5, picks });
    }
  }

  async function handle(msg: ScoreRequest) {
    if (msg.type === "init") {
      if (selected !== msg.version) {
        selected = msg.version;
        context = undefined;
        feedback.clear();
      }
      if (msg.seed !== undefined) nextSeed = seedStream(msg.seed);
    }
    const c = await model();
    if ("built" in msg && msg.built !== undefined && msg.built !== c.manifest.built) {
      throw new Error("The catalogue changed. Reload this search.");
    }
    const n = c.manifest.catalogue.n;
    if ("id" in msg && (!Number.isInteger(msg.id) || msg.id < 0 || msg.id >= n)) {
      throw new Error("Book outside catalogue");
    }
    switch (msg.type) {
      case "init":
        post({ type: "ready" });
        break;
      case "recommend":
        profile = msg.profile;
        await recommend(c, profileWeights(profile, n, c.model.params.weights, c.model.params.min_weight), msg);
        break;
      case "feedback":
        feedback.set(msg.id, msg.reward);
        post({ type: "feedback" });
        break;
      case "similar": {
        const scores = new Float32Array(n).fill(-Infinity);
        if (msg.kind === "cf") {
          const row = await neighbours(c, msg.id);
          row.ids.forEach((id, i) => { scores[id] = row.weights[i]; });
        } else {
          const d = await vectors(c, false);
          for (let i = 0; i < n; i++) scores[i] = dotRows(d, i, msg.id);
        }
        scores[msg.id] = -Infinity;
        const picks = topK(scores, msg.k).map(id => ({ id, score: scores[id], reasons: [] }));
        post({ type: "similar", id: msg.id, kind: msg.kind, picks });
        break;
      }
      case "vibe": {
        const full = await vectors(c, false);
        const dim = Math.min(msg.vector.length, full.cols);
        if (!dim) throw new Error("Empty vibe vector");
        const d = dim === full.dim ? full : prepare(full, dim, full.pop);
        const p = profileWeights(profile, n, c.model.params.weights, c.model.params.min_weight);
        const scores = dotVector(d, msg.vector, new Float32Array(n));
        for (const b of p) scores[b.id] = -Infinity;
        post({ type: "picks", pass: 2, thin: p.length < 5,
          picks: topK(scores, msg.k).map(id => ({ id, score: scores[id], reasons: [] })) });
      }
    }
  }

  let queue = Promise.resolve();
  return (msg: ScoreRequest) => {
    queue = queue.then(async () => {
      req = msg.req;
      allowRefresh = true;
      try {
        try { await handle(msg); }
        catch (error) {
          if (!(error instanceof ManifestChanged)) throw error;
          context = undefined;
          feedback.clear();
          allowRefresh = false;
          await handle(msg);
        }
      } catch (error) {
        post({ type: "error", what: error instanceof Error ? error.message : String(error), retry: true });
      }
    });
    return queue;
  };
}
