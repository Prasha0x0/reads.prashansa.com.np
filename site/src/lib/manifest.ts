import type { FileRecord, Manifest, Version } from "./types.ts";
export type { FileRecord, Manifest } from "./types.ts";

export class IntegrityError extends Error {}
export class ManifestChanged extends IntegrityError {}

function basename(record: FileRecord) {
  return record.path.slice(record.path.lastIndexOf("/") + 1).split(".")[0];
}

export function fileRecord(m: Manifest, group: string, version?: Version | null, id?: number | bigint) {
  const records = (version && m.versions[version]?.files[group]) ||
    m.catalogue.files.filter(r => basename(r) === group);
  const record = records.find(r => {
    if (id === undefined) return true;
    if (r.first !== undefined && r.last !== undefined) {
      const key = BigInt(id);
      const bucket = group === "gr" ? Number(key % 64n) : Number(String(key).slice(3, 5));
      return r.bucket === bucket && key >= BigInt(r.first) && key <= BigInt(r.last);
    }
    return r.start === undefined || (id >= r.start && id < r.start + (r.rows ?? 0));
  });
  if (!record) throw new Error(`Missing ${group} file for ${version ?? "catalogue"} ${id ?? ""}`);
  return record;
}

function validate(m: Manifest) {
  if (m.schema !== 1 || typeof m.built !== "string" || !m.built ||
      !Number.isSafeInteger(m.catalogue?.n) || m.catalogue.n < 0 ||
      !Array.isArray(m.catalogue.files) || !m.versions ||
      Object.values(m.versions).filter(v => v.default).length !== 1) {
    throw new Error("Invalid model manifest");
  }
  for (const record of [...m.catalogue.files, ...Object.values(m.versions).flatMap(
    v => Object.values(v.files).flat(),
  )]) {
    if (!/^(?:shared|open|goodreads)\/(?:query\/)?[\w-]+\.[a-f0-9]{10}(?:\.\d+)*\.(?:bin|json)$|^(?:open|goodreads)\/map\.[a-f0-9]{10}\.png$/.test(record.path) ||
        !/^[0-9a-f]{64}$/.test(record.sha256) || !Number.isSafeInteger(record.bytes) ||
        record.bytes < 0) throw new Error("Invalid model file record");
  }
  return m;
}

export function createManifestClient(request: typeof fetch = (...args) => fetch(...args)) {
  let current: Manifest | undefined;
  let loading: Promise<Manifest> | undefined;
  const owners = new WeakMap<FileRecord, Manifest>();

  async function loadManifest(opts: { force?: boolean } = {}) {
    if (loading) return loading;
    if (current && !opts.force) return current;
    loading = (async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          const response = await request("/models/manifest.json", { cache: "no-store" });
          if (!response.ok) throw new Error(`Manifest HTTP ${response.status}`);
          const m = validate(await response.json() as Manifest);
          for (const r of m.catalogue.files) owners.set(r, m);
          for (const version of Object.values(m.versions)) {
            for (const records of Object.values(version.files)) {
              for (const r of records) owners.set(r, m);
            }
          }
          current = m;
          return m;
        } catch (error) {
          if (attempt === 3) throw error;
        }
      }
    })();
    try { return await loading; } finally { loading = undefined; }
  }

  async function download(r: FileRecord, retry: boolean) {
    const res = await request(`/models/${r.path}`, retry ? { cache: "reload" } : {});
    if (!res.ok) throw new Error(`${r.path} HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    if (buf.byteLength === r.bytes) {
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
      const hex = Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
      if (hex === r.sha256) return buf;
    }
    throw new IntegrityError(`Integrity check failed for ${r.path}`);
  }

  /** Retry the same immutable file. A new release requires a whole-operation restart. */
  async function fetchVerified(record: FileRecord, pinned = owners.get(record), allowRefresh = true) {
    try {
      return await download(record, false);
    } catch (error) {
      if (!(error instanceof IntegrityError) || !allowRefresh) throw error;
      const fresh = await loadManifest({ force: true });
      if (!pinned || fresh.built !== pinned.built) {
        throw new ManifestChanged("The model release changed.");
      }
      return download(record, true);
    }
  }
  return { loadManifest, fetchVerified };
}

export const { loadManifest, fetchVerified } = createManifestClient();
