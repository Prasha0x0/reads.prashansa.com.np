import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createScorer } from "../../src/lib/scorer.ts";
import { explain, fusedScores, mmr, prepare } from "../../src/lib/fusion.ts";
import { LinTS, ridgePrior, seedStream } from "../../src/lib/bandit.ts";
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

for (const [name, pass, key] of [
  ["parity_topk", 2, "full"], ["parity_first_pass", 1, "first"],
] as const) {
  test(name, async () => {
    const cases: Example[] = JSON.parse(await readFile(new URL("profiles.json", root), "utf8"));
    assert.equal(cases.length, 20);
    const events: ScoreReply[] = [];
    const dispatch = createScorer(e => events.push(e), async path => {
      const data = await readFile(new URL(String(path).slice("/models/".length), root));
      return new Response(new Uint8Array(data));
    });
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

test("ridge prior and posterior use the feature dimension", () => {
  const x = Float32Array.of(1, 0, 0, 2);
  const prior = ridgePrior(x, [2, 5], 2);
  assert.ok(Math.abs(prior[0] - 1) < 1e-12 && Math.abs(prior[1] - 2) < 1e-12);
  const sample = (reward: number) => {
    const policy = new LinTS(2, 1, 1, 71);
    policy.reset(prior);
    policy.update([1, 0], reward);
    return policy.sample(x);
  };
  const a = sample(0), b = sample(1);
  assert.ok(Math.abs(b[0] - a[0] - 0.5) < 1e-12);
  assert.equal(a[1], b[1]);
});
