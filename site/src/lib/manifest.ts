import type { FileRecord, Manifest, MoodSpace, ReaderManifest, Version } from "./types.ts";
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

export function manifestRecords(m: Manifest): FileRecord[] {
  return [
    ...m.catalogue.files,
    ...Object.values(m.versions).flatMap(v => Object.values(v.files).flat()),
    ...Object.values(m.mood?.files ?? {}).flat(),
    ...Object.values(m.reader?.books ?? {}),
  ];
}

const modelPath = /^(?:shared|open|goodreads)\/(?:query\/)?[\w-]+\.[a-f0-9]{10}(?:\.\d+)*\.(?:bin|json)$|^(?:open|goodreads)\/map\.[a-f0-9]{10}\.png$/;
const moodPath = /^shared\/query\/[\w-]+\.[a-f0-9]{10}(?:\.\d+)*\.(?:bin|json)$/;
const readerPath = /^shared\/reader\/book\.[a-f0-9]{10}\.json$/;

function validRecord(record: FileRecord, path: RegExp) {
  return record && typeof record.path === "string" && path.test(record.path) &&
    typeof record.sha256 === "string" && /^[0-9a-f]{64}$/.test(record.sha256) &&
    record.path.split("/").pop()!.split(".")[1] === record.sha256.slice(0, 10) &&
    Number.isSafeInteger(record.bytes) && record.bytes >= 0 && record.bytes <= 20 * 1024 * 1024;
}

function validateReader(reader: ReaderManifest) {
  if (!reader || reader.schema !== 1 || !Array.isArray(reader.runs) ||
      !reader.runs.every(id => typeof id === "string" && id.trim()) ||
      !reader.books || typeof reader.books !== "object" || Array.isArray(reader.books)) {
    throw new Error("Invalid reader manifest");
  }
  for (const [work, book] of Object.entries(reader.books)) {
    if (!/^OL\d+W$/.test(work) || !validRecord(book, readerPath) ||
        book.bytes === 0 || book.bytes > 1048576 ||
        typeof book.title !== "string" || !book.title.trim() ||
        !Number.isSafeInteger(book.words) || book.words < 0) {
      throw new Error("Invalid reader file record");
    }
  }
}

function validateMood(mood: MoodSpace, n: number) {
  function check(ok: unknown): asserts ok {
    if (!ok) throw new Error("Invalid mood manifest");
  }
  const { dim, pca_dims: dims, files } = mood;
  check(Number.isSafeInteger(dim) && dim > 0 && Number.isSafeInteger(dims) &&
    (dims === 0 || dims === dim));
  check(typeof mood.variant === "string" && mood.variant.trim() && Array.isArray(mood.runs) &&
    mood.runs.every(id => typeof id === "string" && id.trim()));
  if ("quantization" in mood) check(mood.quantization === "int8-float16");
  if ("vector_sha256" in mood) {
    check(typeof mood.vector_sha256 === "string" && /^[0-9a-f]{64}$/.test(mood.vector_sha256));
  }
  check(files && typeof files === "object" && !Array.isArray(files));
  const groups = ["query", "moodvec", "moodscale", ...(dims ? ["moodpca"] : [])];
  check(groups.length === Object.keys(files).length);
  for (const group of groups) {
    check(Array.isArray(files[group]) && files[group].length > 0);
    for (const record of files[group]) check(validRecord(record, moodPath));
  }
  const transformer = mood.variant === "t1";
  const required = ["query", "tokenizer", "emb", "scale"];
  if (transformer) required.push("dense", "dense-scale", "norm");
  const roles = transformer ? required : [...required, "weights"];
  const encoder = new Map<string, FileRecord>();
  for (const r of files.query) {
    const role = basename(r);
    const shard = transformer && /^emb-[1-9][0-9]*$/.test(role);
    check((roles.includes(role) || shard) && !encoder.has(role));
    const ext = role === "query" || role === "tokenizer" ? "json" : "bin";
    check(r.path === `shared/query/${role}.${r.sha256.slice(0, 10)}.${ext}` && r.bytes > 0);
    encoder.set(role, r);
  }
  for (const role of required) check(encoder.has(role));
  const vocab = (encoder.get("scale")!.bytes - 32) / 2;
  check(Number.isInteger(vocab) && vocab > 0);
  // A large t1 embedding table arrives in parts: emb, emb-1, emb-2 ...
  let embBytes = 0;
  for (const [role, r] of encoder) if (role === "emb" || /^emb-[1-9][0-9]*$/.test(role)) embBytes += r.bytes - 32;
  const width = embBytes / vocab;
  check(Number.isInteger(width) && width >= dim && (dims > 0 || width === dim));
  if (encoder.has("weights")) check(encoder.get("weights")!.bytes === 32 + 2 * vocab);
  if (transformer) {
    check(vocab <= 100000);
    for (const [role, stride] of [["dense", width], ["dense-scale", 2], ["norm", 2 * width]] as const) {
      const size = encoder.get(role)!.bytes - 32;
      check(size > 0 && size % stride === 0);
    }
  }

  function one(group: string, bytes: number) {
    const [r] = files[group];
    check(files[group].length === 1 && r.bytes === bytes &&
      r.path === `shared/query/${group}.${r.sha256.slice(0, 10)}.bin`);
  }
  one("moodscale", 32 + 2 * n);
  if (dims) one("moodpca", 32 + 4 * width * (dims + 1));
  let next = 0;
  const paths = new Set<string>();
  for (const r of [...files.moodvec].sort((a, b) => Number(a.start) - Number(b.start))) {
    check(basename(r) === "moodvec" && r.path.endsWith(".bin") && !paths.has(r.path));
    check(r.start === next && Number.isSafeInteger(r.rows) && r.rows! > 0 &&
      r.bytes === 32 + r.rows! * dim);
    paths.add(r.path);
    next += r.rows!;
  }
  check(next === n);
}

function validate(m: Manifest) {
  if (m.schema !== 1 || typeof m.built !== "string" || !m.built ||
      !Number.isSafeInteger(m.catalogue?.n) || m.catalogue.n < 0 ||
      !Array.isArray(m.catalogue.files) || !m.versions ||
      Object.values(m.versions).filter(v => v.default).length !== 1) {
    throw new Error("Invalid model manifest");
  }
  const records = [...m.catalogue.files, ...Object.values(m.versions).flatMap(
    v => Object.values(v.files).flat(),
  )];
  if (records.some(record => !validRecord(record, modelPath))) {
    throw new Error("Invalid model file record");
  }
  if (m.mood !== undefined) {
    if (!m.mood || typeof m.mood !== "object") throw new Error("Invalid mood manifest");
    validateMood(m.mood, m.catalogue.n);
  }
  if (m.reader !== undefined) validateReader(m.reader);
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
          for (const r of manifestRecords(m)) owners.set(r, m);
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
    if (res.status === 404 || res.status === 410) {
      throw new IntegrityError(`Missing release asset ${r.path}`);
    }
    if (!res.ok) throw new Error(`${r.path} HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    if (buf.byteLength === r.bytes) {
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
      const hex = Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
      if (hex === r.sha256) return buf;
    }
    throw new IntegrityError(`Integrity check failed for ${r.path}`);
  }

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
