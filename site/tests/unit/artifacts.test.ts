import assert from "node:assert/strict";
import test from "node:test";
import { lookupIdMap, readCfRow, readHeader, readVec64 } from "../../src/lib/artifacts.ts";

function table(code: number, dtype: number, rows: number, cols: number, bytes: number) {
  const buf = new ArrayBuffer(32 + bytes);
  new Uint8Array(buf).set(new TextEncoder().encode("PUSTAK01"));
  const v = new DataView(buf);
  v.setUint16(8, code, true);
  v.setUint16(10, dtype, true);
  v.setUint32(12, rows, true);
  v.setUint32(16, cols, true);
  return buf;
}

test("header_rejects_bad_magic", () => {
  const buf = table(3, 1, 1, 64, 66);
  new Uint8Array(buf)[3] = 0;
  assert.throws(() => readHeader(buf), /magic/i);
  assert.throws(() => readVec64(table(3, 1, 2, 64, 66)));
  assert.throws(() => readVec64(table(1, 1, 1, 64, 64)));
  assert.throws(() => readVec64(table(3, 2, 1, 64, 66)));
});

test("leb128_roundtrip", () => {
  const buf = table(4, 6, 2, 50000, 12 + 10 + 1);
  const v = new DataView(buf);
  v.setUint32(36, 10, true);
  v.setUint16(40, 0x3c00, true);
  new Uint8Array(buf, 44).set([3, 0, 172, 2, 128, 128, 1, 255, 51, 102, 0]);
  const row = readCfRow(buf, 0);
  assert.deepEqual([...row.ids], [0, 300, 16684]);
  assert.deepEqual(row.weights, Float32Array.of(1, 0.2, 0.4));
  assert.equal(readCfRow(buf, 1).ids.length, 0);
  v.setUint32(36, 9, true);
  assert.throws(() => readCfRow(buf, 0));
});

test("nonempty CF rows can have an underflowed maximum", () => {
  const buf = table(4, 6, 1, 3, 11);
  new Uint8Array(buf, 38).set([2, 0, 2, 255, 17]);
  assert.deepEqual(readCfRow(buf, 0), {
    ids: Uint32Array.of(0, 2), weights: Float32Array.of(0, 0),
  });
  new DataView(buf).setUint16(36, 0xbc00, true);
  assert.throws(() => readCfRow(buf, 0), /maximum/);
});

test("idmap_lookup", () => {
  const buf = table(6, 7, 2, 2, 24);
  const v = new DataView(buf);
  const key = 2n ** 63n + 1n;
  v.setBigUint64(32, key, true);
  v.setBigUint64(40, key + 2n, true);
  v.setUint32(48, 16, true);
  v.setUint32(52, 0, true);
  assert.equal(lookupIdMap(buf, key), 16);
  assert.equal(lookupIdMap(buf, key + 2n), 0);
  assert.equal(lookupIdMap(buf, key + 1n), -1);
});
