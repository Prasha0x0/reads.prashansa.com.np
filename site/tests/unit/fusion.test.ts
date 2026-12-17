import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createScorer } from "../../src/lib/scorer.ts";
import { explain, fusedScores, mmr, prepare, profileWeights } from "../../src/lib/fusion.ts";
import { fusedOffset, LinTS, seedStream } from "../../src/lib/bandit.ts";
import type { ScoreReply } from "../../src/lib/scorer-protocol.ts";
import type { FusionParams, PickSettings, ProfileBook, Reason } from "../../src/lib/types.ts";

const root = new URL("../fixtures/parity/", import.meta.url);

interface Example {
  profile: ProfileBook[];
  settings: PickSettings;
  first: number[];
  full: number[];
  firstReasons: Reason[];
  fullReasons: Reason[];
}

for (const [version, filename] of [
  ["open", "profiles.json"], ["goodreads", "profiles-binary.json"],
] as const) {
  for (const [name, pass, key] of [
    ["parity_topk", 2, "full"], ["parity_first_pass", 1, "first"],
  ] as const) {
    test(`${name} ${version}`, async () => {
      const cases: Example[] = JSON.parse(await readFile(new URL(filename, root), "utf8"));
      assert.equal(cases.length, 20);
      const events: ScoreReply[] = [];
      const dispatch = createScorer(e => events.push(e), async path => {
        const data = await readFile(new URL(String(path).slice("/models/".length), root));
        return new Response(new Uint8Array(data));
      });
      await dispatch({ type: "init", req: 0, version });
      assert.deepEqual(events.filter(e => e.type === "error"), []);
      for (const [index, entry] of cases.entries()) {
        events.length = 0;
        await dispatch({ type: "recommend", req: index + 1, profile: entry.profile, settings: entry.settings });
        assert.deepEqual(events.filter(e => e.type === "error"), []);
        const msg = events.find(e => e.type === "picks" && e.pass === pass);
        assert.ok(msg?.type === "picks");
        assert.deepEqual(msg.picks.map(p => p.id), entry[key], `profile ${index}`);
        const expected = pass === 1 ? entry.firstReasons : entry.fullReasons;
        const reasons = msg.picks[0].reasons;
        assert.deepEqual(reasons.map(r => [r.book, r.kind]), expected.map(r => [r.book, r.kind]));
        reasons.forEach((r, j) => assert.ok(Math.abs(r.amount - expected[j].amount) < 1e-4));
      }
    });
  }
}

test("ratings and shelves use the split encoding before weighting", () => {
  const books: ProfileBook[] = [
    { id: 0, shelf: "dnf", rating: 0, source: "import" },
    { id: 1, shelf: "read", rating: 2, source: "import" },
    { id: 2, shelf: "current", rating: 0, source: "import" },
    { id: 3, shelf: "read", rating: 0, source: "import" },
    { id: 4, shelf: "to_read", rating: 5, source: "import" },
    { id: 5, shelf: "to_read", rating: 0, source: "import" },
  ];
  assert.deepEqual(profileWeights(books, 6).map(b => b.weight),
    [-1, 0.2, 0.4, 0.8, 1, 0.2].map(Math.fround));
  assert.deepEqual(profileWeights(books, 6, "binary", 3).map(b => b.weight), [0, 0, 1, 1, 1, 0]);
});

test("explanation uses pass weights and candidate dispersion", () => {
  const d = prepare({ rows: 3, cols: 2, values: Int8Array.of(1, 0, -1, 0, 1, 0),
    scales: Float32Array.of(1, 1, 1) }, 2, new Float32Array(3));
  d.cf.set(0, { ids: Uint32Array.of(2), weights: Float32Array.of(0.5) });
  const p = [{ id: 0, weight: 1 }, { id: 1, weight: -0.5 }];
  const params: FusionParams = { cf: "rp3beta", k_neigh: 1, dim: 2, w_cf: 1, w_txt: 0.1, w_pop: 0 };
  const weights = { cf: 0, text: 0 };
  fusedScores(p, d, params, 0, undefined, weights);
  const r = explain(2, p, d, weights);
  assert.deepEqual(r.map(r => [r.book, r.kind]), [[0, "cf"], [0, "text"], [1, "text"]]);
  assert.ok(Math.abs(r[0].amount - 3 / Math.sqrt(2)) < 1e-6);
  assert.ok(Math.abs(r[1].amount - 0.1 / Math.sqrt(2)) < 1e-6);
  fusedScores(p, d, { ...params, w_txt: 0 }, 0, undefined, weights);
  assert.deepEqual(explain(2, p, d, weights).map(r => r.kind), ["cf"]);
  fusedScores(p, d, params, 0, Uint8Array.of(0, 0, 1), weights);
  assert.deepEqual(explain(2, p, d, weights), []);
});

test("MMR includes twice the requested count for large requests", () => {
  const rows = 520;
  const values = new Int8Array(rows).fill(1);
  values.fill(-1, 499);
  const scores = Float32Array.from(values, (_, i) => -i);
  const data = prepare({ rows, cols: 1, values, scales: new Float32Array(rows).fill(1) },
    1, new Float32Array(rows));
  assert.equal(mmr(undefined, scores, data, 1, 250).length, 250);
  assert.deepEqual(mmr(undefined, scores, data, 0, 250).slice(0, 2), [0, 499]);
});

test("session seed advances between policy rebuilds", () => {
  const first = seedStream(42), replay = seedStream(42);
  const draw = (seed: number) => new LinTS(1, 1, 1, seed).sample([1])[0];
  const samples = [draw(first()), draw(first())];
  assert.notEqual(samples[0], samples[1]);
  assert.deepEqual(samples, [draw(replay()), draw(replay())]);
});

test("Thompson adds a sampled feature score to each fused offset", () => {
  const features = [1, 0, 0, 2];
  const offset = fusedOffset([8, 2]);
  assert.deepEqual(Array.from(offset), [1, -1]);
  assert.deepEqual(Array.from(fusedOffset([7, 7])), [0, 0]);
  const draw = new LinTS(2, 2, 0.5, 71).sample(features);
  const sampled = new LinTS(2, 2, 0.5, 71).sample(features, offset);
  assert.deepEqual(Array.from(sampled), Array.from(draw, (v, i) => v + offset[i]));
  const afterFeedback = (y: number) => {
    const policy = new LinTS(2, 2, 0.5, 71);
    policy.update([1, 0], y);
    return policy.sample(features, offset);
  };
  const liked = afterFeedback(1), disliked = afterFeedback(-1);
  // Posterior precision is 2 + 4 along the observed axis. The shared draw cancels.
  assert.ok(Math.abs(liked[0] - disliked[0] - 8 / 6) < 1e-12);
  assert.equal(liked[1], disliked[1]);
});
