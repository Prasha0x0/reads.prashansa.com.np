import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createManifestClient, IntegrityError, ManifestChanged } from "../../src/lib/manifest.ts";
import { createScorer } from "../../src/lib/scorer.ts";
import type { ScoreCommand, ScoreReply } from "../../src/lib/scorer-protocol.ts";
import type { ProfileBook } from "../../src/lib/types.ts";

const root = new URL("../fixtures/parity/", import.meta.url);
const settings = { gems: 0.25, varied: 0, k: 50 };
const profile: ProfileBook[] = [0, 1, 2, 3, 4].map(id => ({
  id, source: "pick", shelf: "read", rating: id === 2 ? 1 : 5,
}));

function harness() {
  const log: string[] = [];
  const events: ScoreReply[] = [];
  const faults = { path: "", corrupt: false, change: false };
  const request: typeof fetch = async (input, init) => {
    const path = String(input).slice("/models/".length);
    log.push(path);
    if (path === "manifest.json") {
      assert.equal(init?.cache, "no-store");
      if (faults.change && log.indexOf(path) !== log.length - 1) {
        faults.path = "";
        const m = JSON.parse(await readFile(new URL(path, root), "utf8"));
        return Response.json({ ...m, built: "next" });
      }
    }
    if (faults.path && path.includes(faults.path)) {
      if (!faults.corrupt) return new Response(null, { status: 503 });
      const data = new Uint8Array(await readFile(new URL(path, root)));
      data[data.length - 1] ^= 1;
      return new Response(data);
    }
    return new Response(new Uint8Array(await readFile(new URL(path, root))));
  };
  const run = createScorer(e => {
    events.push(e);
    if (e.type === "picks") log.push(`pass${e.pass}`);
  }, request);
  let req = 0;
  const dispatch = (msg: ScoreCommand) => run({ ...msg, req: ++req });
  const recommend = (books = profile) => dispatch({ type: "recommend", profile: books, settings });
  const picks = () => events.filter(e => e.type === "picks");
  return { log, events, dispatch, recommend, faults, picks, request };
}

test("first_pass_uses_vec64_only", async () => {
  const h = harness();
  await h.dispatch({ type: "init", version: null });
  await h.recommend();
  const first = h.log.indexOf("pass1");
  assert.ok(first > 0);
  assert.ok(h.log.slice(0, first).some(url => url.includes("/vec64.")));
  assert.ok(h.log.slice(0, first).some(url => url.includes("/pop.")));
  assert.ok(!h.log.slice(0, first).some(url => /\/(?:cf|vec|vecscale)\./.test(url)));
  assert.ok(h.log.slice(first).some(url => url.includes("/cf.")));
  assert.ok(h.events.every(e => e.req === (e.type === "ready" ? 1 : 2) && e.built));
});

test("second_pass_replaces_list_whole", async () => {
  const h = harness();
  await h.recommend();
  const picks = h.picks();
  assert.deepEqual(picks.map(e => e.pass), [1, 2]);
  for (const e of picks) {
    assert.equal(e.picks.length, 50);
    assert.equal(new Set(e.picks.map(p => p.id)).size, 50);
  }
  assert.notDeepEqual(picks[0].picks.map(p => p.id), picks[1].picks.map(p => p.id));
});

test("thin_profile_flag", async () => {
  const h = harness();
  await h.recommend([...profile.slice(0, 4), { ...profile[4], id: 10000 }]);
  await h.recommend();
  assert.deepEqual(h.picks().map(e => e.thin), [true, true, false, false]);
});

test("shard_failure_reports_error_and_keeps_loaded_data", async () => {
  const h = harness();
  h.faults.path = "/cf.";
  await h.recommend();
  assert.deepEqual(h.picks().map(e => e.pass), [1]);
  assert.ok(h.events.some(e => e.type === "error" && e.req === 1 && e.built && e.retry));
  const end = h.log.length;
  h.faults.path = "";
  await h.recommend();
  assert.deepEqual(h.picks().map(e => e.pass), [1, 1, 2]);
  assert.ok(!h.log.slice(end).some(url => /\/(?:vec|vec64|vecscale|pop)\./.test(url)));
});

test("manifest_hash_mismatch_reloads_once", async () => {
  const h = harness();
  const client = createManifestClient(h.request);
  const m = await client.loadManifest();
  const r = m.versions.open!.files.pop[0];
  h.faults.path = r.path;
  h.faults.corrupt = true;
  await assert.rejects(client.fetchVerified(r), IntegrityError);
  assert.deepEqual(h.log, ["manifest.json", r.path, "manifest.json", r.path]);
});

test("implicit manifest pins reject a release change", async () => {
  const h = harness();
  const client = createManifestClient(h.request);
  const r = (await client.loadManifest()).versions.open!.files.pop[0];
  Object.assign(h.faults, { path: r.path, change: true, corrupt: true });
  await assert.rejects(client.fetchVerified(r), ManifestChanged);
  assert.deepEqual(h.log, ["manifest.json", r.path, "manifest.json"]);
});

test("refinement restarts with a fresh prefix on release change", async () => {
  const h = harness();
  Object.assign(h.faults, { path: "/cf.", change: true, corrupt: true });
  await h.recommend();
  const picks = h.picks();
  assert.deepEqual(picks.map(e => [e.req, e.pass]), [[1, 1], [1, 1], [1, 2]]);
  assert.notEqual(picks[0].built, "next");
  assert.deepEqual(picks.slice(1).map(e => e.built), ["next", "next"]);
});

test("feedback and lookups cannot complete a queued recommendation", async () => {
  const h = harness();
  await h.recommend();
  await Promise.all([
    h.dispatch({ type: "feedback", id: 7, reward: 1 }),
    h.dispatch({ type: "similar", id: 2, kind: "cf", k: 3 }),
    h.recommend(),
  ]);
  assert.deepEqual(h.events.filter(e => e.req === 2).map(e => e.type), ["feedback"]);
  const replies = h.events.filter(e => e.req === 3 && e.type !== "progress");
  assert.deepEqual(replies.map(e => e.type), ["similar"]);
  assert.deepEqual(h.picks().map(e => e.req), [1, 1, 4, 4]);
});

test("version_switch_keeps_profile", async () => {
  const h = harness();
  await h.recommend();
  await h.dispatch({ type: "init", version: "goodreads" });
  await h.recommend();
  const lists = h.picks();
  assert.deepEqual(lists.map(e => e.pass), [1, 2, 1, 2]);
  assert.ok(!lists[3].thin && lists[3].picks.every(p => !profile.some(b => b.id === p.id)));
  assert.notDeepEqual(lists[1].picks, lists[3].picks);
});
