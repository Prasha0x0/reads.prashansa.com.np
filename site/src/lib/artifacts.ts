const kinds = [
  "", "vec", "vecscale", "vec64", "cf", "isbn", "gr", "pop", "map", "pca64",
  "emb", "scale", "weights", "pca",
] as const;

type Kind = Exclude<typeof kinds[number], "">;
const dtypes = [0, 1, 2, 1, 6, 7, 7, 3, 3, 4, 1, 2, 2, 4];
const magic = new TextEncoder().encode("PUSTAK01");

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new RangeError(message);
}

export function readHeader(buf: ArrayBuffer, expected?: Kind) {
  check(buf.byteLength >= 32, "Incomplete header");
  const view = new DataView(buf);
  for (let i = 0; i < magic.length; i++) check(view.getUint8(i) === magic[i], "Bad magic");
  for (let i = 20; i < 32; i++) check(view.getUint8(i) === 0, "Reserved header byte");
  const code = view.getUint16(8, true);
  const kind = kinds[code];
  const dtype = view.getUint16(10, true);
  check(kind && (!expected || kind === expected) && dtype === dtypes[code], "Bad kind or dtype");
  const rows = view.getUint32(12, true);
  const cols = view.getUint32(16, true);
  let bytes: number;
  switch (kind) {
    case "cf":
      check(buf.byteLength >= 32 + 7 * rows, "Truncated CF table");
      check(rows ? view.getUint32(32, true) === 0 : buf.byteLength === 32, "Bad CF start");
      return { kind, dtype, rows, cols };
    case "vec":
    case "emb":
      check(cols > 0, "Empty vector dimension");
      bytes = rows * cols;
      break;
    case "vec64":
      check(cols === 64, "Bad prefix width");
      bytes = rows * 66;
      break;
    case "isbn":
    case "gr":
      check(cols === 2, "Bad id map width");
      bytes = rows * 12;
      break;
    case "pca64":
      check(rows === 64 && cols > 0, "Bad PCA shape");
      bytes = 65 * cols * 4;
      break;
    case "pca":
      check(rows > 0 && cols > 0 && rows <= cols, "Bad PCA shape");
      bytes = (rows + 1) * cols * 4;
      break;
    case "map":
      check(cols === 3, "Bad map width");
      bytes = 6 * rows;
      break;
    default:
      check(cols === 1, "Bad scalar width");
      bytes = 2 * rows;
  }
  check(buf.byteLength === 32 + bytes, "Inconsistent payload length");
  return { kind, dtype, rows, cols };
}

function half(bits: number) {
  const exponent = (bits >>> 10) & 31;
  const fraction = bits & 1023;
  check(exponent !== 31, "Nonfinite half precision value");
  const magnitude = exponent ? (1024 + fraction) * 2 ** (exponent - 25) : fraction * 2 ** -24;
  return bits & 32768 ? -magnitude : magnitude;
}

function halves(buf: ArrayBuffer, offset: number, rows: number) {
  const view = new DataView(buf);
  const values = new Float32Array(rows);
  for (let i = 0; i < rows; i++) values[i] = half(view.getUint16(offset + 2 * i, true));
  return values;
}

export function readVec(buf: ArrayBuffer) {
  const { rows, cols } = readHeader(buf, "vec");
  return { rows, cols, values: new Int8Array(buf, 32) };
}

export function readVecScale(buf: ArrayBuffer) {
  return halves(buf, 32, readHeader(buf, "vecscale").rows);
}

export function readVec64(buf: ArrayBuffer) {
  const { rows, cols } = readHeader(buf, "vec64");
  const end = rows * cols;
  return { rows, cols, values: new Int8Array(buf, 32, end), scales: halves(buf, 32 + end, rows) };
}

/** A stored maximum can round down to zero even when a row contains neighbours. */
export function readCfRow(buf: ArrayBuffer, localRow: number) {
  const { rows, cols } = readHeader(buf, "cf");
  check(Number.isInteger(localRow) && localRow >= 0 && localRow < rows, "Invalid CF row");
  const view = new DataView(buf);
  const base = 32 + 6 * rows;
  let pos = base + view.getUint32(32 + 4 * localRow, true);
  const end = localRow + 1 === rows ? buf.byteLength :
    base + view.getUint32(36 + 4 * localRow, true);
  check(pos < end && end <= buf.byteLength, "Bad CF offsets");
  const count = view.getUint8(pos++);
  const stop = end - count;
  const maximum = half(view.getUint16(32 + 4 * rows + 2 * localRow, true));
  check(count ? maximum >= 0 : maximum === 0, "Invalid CF maximum");
  const ids = new Uint32Array(count);
  let id = 0;
  for (let i = 0; i < count; i++) {
    let delta = 0;
    for (let shift = 0; ; shift += 7) {
      check(pos < stop && shift <= 28, "Invalid LEB128 delta");
      const byte = view.getUint8(pos++);
      delta += (byte & 127) * 2 ** shift;
      if (byte < 128) break;
    }
    id += delta;
    check((i === 0 || delta > 0) && id < cols, "Invalid CF neighbour");
    ids[i] = id;
  }
  check(pos === stop, "Bad CF weight block");
  const weights = new Float32Array(count);
  for (let i = 0; i < count; i++) weights[i] = view.getUint8(pos++) * maximum / 255;
  return { ids, weights };
}

const maps = new WeakMap<ArrayBuffer, { keys: BigUint64Array; ids: Uint32Array }>();

export function readIdMap(buf: ArrayBuffer) {
  const cached = maps.get(buf);
  if (cached) return cached;
  const { rows, kind } = readHeader(buf);
  check(kind === "isbn" || kind === "gr", "Expected id map");
  const view = new DataView(buf);
  const keys = new BigUint64Array(rows);
  const ids = new Uint32Array(rows);
  for (let i = 0; i < rows; i++) {
    keys[i] = view.getBigUint64(32 + 8 * i, true);
    check(i === 0 || keys[i] > keys[i - 1], "Unsorted id map");
    ids[i] = view.getUint32(32 + 8 * rows + 4 * i, true);
  }
  const result = { keys, ids };
  maps.set(buf, result);
  return result;
}

export function lookupIdMap(buf: ArrayBuffer, key: bigint) {
  const { keys, ids } = readIdMap(buf);
  let lo = 0, hi = keys.length;
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (keys[mid] < key) lo = mid + 1;
    else hi = mid;
  }
  return lo < keys.length && keys[lo] === key ? ids[lo] : -1;
}

function unsigned16(buf: ArrayBuffer, group: "pop" | "map") {
  const { rows, cols } = readHeader(buf, group);
  const view = new DataView(buf);
  const result = new Uint16Array(rows * cols);
  for (let i = 0; i < result.length; i++) result[i] = view.getUint16(32 + 2 * i, true);
  return result;
}

export function readPop(buf: ArrayBuffer) { return unsigned16(buf, "pop"); }
export function readMap(buf: ArrayBuffer) { return unsigned16(buf, "map"); }

export function readPca64(buf: ArrayBuffer) {
  const { cols } = readHeader(buf, "pca64");
  const view = new DataView(buf);
  const values = new Float32Array(65 * cols);
  for (let i = 0; i < values.length; i++) values[i] = view.getFloat32(32 + 4 * i, true);
  return { cols, components: values.subarray(0, 64 * cols), mean: values.subarray(64 * cols) };
}

/** A `pca` table: `rows` components of width `cols`, then the mean. */
export function readPca(buf: ArrayBuffer) {
  const { rows, cols } = readHeader(buf, "pca");
  const view = new DataView(buf);
  const values = new Float32Array((rows + 1) * cols);
  for (let i = 0; i < values.length; i++) {
    values[i] = view.getFloat32(32 + 4 * i, true);
    check(Number.isFinite(values[i]), "Nonfinite PCA value");
  }
  return { rows, cols, components: values.subarray(0, rows * cols), mean: values.subarray(rows * cols) };
}

export function readQueryTable(buf: ArrayBuffer, expected?: "emb" | "scale" | "weights") {
  const { rows, cols, kind } = readHeader(buf, expected);
  check(kind === "emb" || kind === "weights" || kind === "scale", "Expected query table");
  return { kind, rows, cols, values: kind === "emb" ? new Int8Array(buf, 32) : halves(buf, 32, rows) };
}
