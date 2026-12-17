import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createScorer } from "../../src/lib/scorer.ts";
import { explain, prepare } from "../../src/lib/fusion.ts";
import { LinTS, ridgePrior } from "../../src/lib/bandit.ts";
import type { PickSettings, ProfileBook, ScorerOutput } from "../../src/lib/types.ts";

const root = new URL("../fixtures/parity/", import.meta.url);

interface Example {
  profile: ProfileBook[];
  settings: PickSettings;
  first: number[];
  full: number[];
}

for (const [name, pass, key] of [
  ["parity_topk", 2, "full"], ["parity_first_pass", 1, "first"],
] as const) {
  test(name, async () => {
    const cases: Example[] = JSON.parse(await readFile(new URL("profiles.json", root), "utf8"));
    assert.equal(cases.length, 20);
    const events: ScorerOutput[] = [];
    const dispatch = createScorer(e => events.push(e), async path => {
      const data = await readFile(new URL(String(path).slice("/models/".length), root));
      return new Response(new Uint8Array(data));
    });
    for (const [index, entry] of cases.entries()) {
      events.length = 0;
      await dispatch({ type: "recommend", profile: entry.profile, settings: entry.settings });
      assert.deepEqual(events.filter(e => e.type === "error"), []);
      const msg = events.find(e => e.type === "picks" && e.pass === pass);
      assert.ok(msg?.type === "picks");
      assert.deepEqual(msg.picks.map(p => p.id), entry[key], `profile ${index}`);
    }
  });
}

test("explain_sums", () => {
  const d = prepare({ rows: 3, cols: 2, values: Int8Array.of(1, 0, -1, 0, 1, 0),
    scales: Float32Array.of(1, 1, 1) }, 2, new Float32Array(3));
  d.cf.set(0, { ids: Uint32Array.of(2), weights: Float32Array.of(0.5) });
  const p = [{ id: 0, weight: 1 }, { id: 1, weight: -0.5 }];
  const reasons = explain(2, p, d);
  assert.deepEqual(reasons, [
    { book: 0, kind: "text", amount: 1 }, { book: 0, kind: "cf", amount: 0.5 },
    { book: 1, kind: "text", amount: 0.5 },
  ]);
  assert.equal(reasons.reduce((total, r) => total + r.amount, 0), 2);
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
