"""Encode and decode the binary tables used by the site."""

from __future__ import annotations

import struct
from collections.abc import Iterator
from pathlib import Path

import numpy as np
from scipy.sparse import csr_matrix

HEADER = struct.Struct("<8sHHII12s")
MAGIC = b"PUSTAK01"
TARGET = 16 << 20
LIMIT = 20 << 20

# kind, primary dtype
TYPES = {
    "vec": (1, 1), "vecscale": (2, 2), "vec64": (3, 1), "cf": (4, 6),
    "isbn": (5, 7), "gr": (6, 7), "pop": (7, 3), "map": (8, 3),
    "pca64": (9, 4), "emb": (10, 1), "scale": (11, 2), "weights": (12, 2),
    "pca": (13, 4),
}


def pack(kind: str, rows: int, cols: int, payload: bytes) -> bytes:
    return HEADER.pack(MAGIC, *TYPES[kind], rows, cols, bytes(12)) + payload


def unpack(data: bytes, kind: str) -> tuple[int, int, memoryview]:
    if len(data) < HEADER.size:
        raise ValueError("Incomplete binary header")
    magic, code, dtype, rows, cols, reserved = HEADER.unpack_from(data)
    if (magic, code, dtype, reserved) != (MAGIC, *TYPES[kind], bytes(12)):
        raise ValueError(f"Invalid {kind} header")
    return rows, cols, memoryview(data)[HEADER.size:]


def ranges(rows: int, row_bytes: int, limit: int = LIMIT) -> Iterator[tuple[int, int]]:
    """Balance whole rows across parts, with the header in the byte budget."""
    if not 32 < limit <= LIMIT or row_bytes <= 0 or rows < 0:
        raise ValueError("Invalid shard dimensions or limit")
    capacity = (min(TARGET, limit) - HEADER.size) // row_bytes
    if capacity == 0:
        raise ValueError("One row exceeds the shard budget")
    count = max(1, (rows + capacity - 1) // capacity)
    for part in range(count):
        yield rows * part // count, rows * (part + 1) // count


def vector_bytes(q: np.ndarray, scales: np.ndarray | None = None) -> bytes:
    q = np.asarray(q)
    if q.ndim != 2 or q.dtype != np.int8:
        raise ValueError("Expected an int8 matrix")
    if scales is None:
        return pack("vec", *q.shape, q.tobytes())
    if q.shape[1] != 64 or np.shape(scales) != (len(q),):
        raise ValueError("Expected 64 coordinates and one scale per row")
    return pack("vec64", *q.shape, q.tobytes() + np.asarray(scales, dtype="<f2").tobytes())


def write_vec(path: Path, q: np.ndarray, scales: np.ndarray | None = None) -> None:
    path.write_bytes(vector_bytes(q, scales))


def read_vec(path: Path, *, prefix: bool = False) -> np.ndarray | tuple[np.ndarray, np.ndarray]:
    rows, cols, payload = unpack(path.read_bytes(), "vec64" if prefix else "vec")
    if len(payload) != rows * (cols + 2 * prefix) or (prefix and cols != 64):
        raise ValueError("Invalid vector payload")
    matrix = np.frombuffer(payload, "i1", rows * cols).reshape(rows, cols)
    if prefix:
        return matrix, np.frombuffer(payload, "<f2", rows, rows * cols)
    return matrix


def read_pca(data: bytes) -> tuple[np.ndarray, np.ndarray]:
    """Return the components (one row each) and the mean of a `pca` table."""
    rows, cols, payload = unpack(data, "pca")
    if not 0 < rows <= cols or len(payload) != 4 * (rows + 1) * cols:
        raise ValueError("Invalid PCA payload")
    values = np.frombuffer(payload, "<f4").reshape(rows + 1, cols)
    return values[:rows], values[rows]


def idmap_bytes(keys: np.ndarray, ids: np.ndarray, kind: str = "isbn") -> bytes:
    keys, ids = np.asarray(keys), np.asarray(ids)
    if kind not in ("isbn", "gr") or keys.ndim != 1 or ids.shape != keys.shape:
        raise ValueError("Expected parallel id map columns")
    for col, maximum in ((keys, 2**64 - 1), (ids, 2**32 - 1)):
        if col.size and (col.dtype.kind not in "iu" or col.min() < 0 or int(col.max()) > maximum):
            raise ValueError("Id map value outside the wire type")
    order = np.argsort(keys, kind="stable")
    keys = keys[order].astype("<u8")
    if np.any(keys[1:] == keys[:-1]):
        raise ValueError("Duplicate id map key")
    return pack(kind, len(keys), 2, keys.tobytes() + ids[order].astype("<u4").tobytes())


def write_idmap(path: Path, keys: np.ndarray, ids: np.ndarray, kind: str = "isbn") -> None:
    path.write_bytes(idmap_bytes(keys, ids, kind))


def read_idmap(path: Path, kind: str = "isbn") -> tuple[np.ndarray, np.ndarray]:
    rows, cols, payload = unpack(path.read_bytes(), kind)
    if cols != 2 or len(payload) != 12 * rows:
        raise ValueError("Invalid id map length")
    keys = np.frombuffer(payload, "<u8", rows)
    if np.any(keys[1:] <= keys[:-1]):
        raise ValueError("Id map keys must increase")
    return keys, np.frombuffer(payload, "<u4", rows, rows * 8)


def _row(ids: np.ndarray, values: np.ndarray) -> tuple[bytes, float]:
    if len(ids) > 255:
        raise ValueError("A CF row exceeds 255 neighbours")
    maximum = float(values.max(initial=0))
    if maximum > 65504 or (maximum and np.float16(maximum) == 0):
        raise ValueError("CF row maximum is outside the half precision range")
    encoded = bytearray([len(ids)])
    last = 0
    for item in ids:
        delta = int(item) - last
        last = int(item)
        while delta >= 128:
            encoded.append((delta & 127) | 128)
            delta >>= 7
        encoded.append(delta)
    if maximum:
        encoded.extend(np.rint(values.astype(np.float64) / maximum * 255).astype("u1").tobytes())
    return bytes(encoded), maximum


def csr_parts(matrix: csr_matrix, limit: int = LIMIT) -> Iterator[tuple[int, bytes]]:
    matrix = csr_matrix(matrix, copy=True)
    matrix.sum_duplicates()
    matrix.eliminate_zeros()
    matrix.sort_indices()
    if not 32 < limit <= LIMIT or not np.isfinite(matrix.data).all():
        raise ValueError("Invalid CF limit or weights")
    if np.any(matrix.data < 0):
        raise ValueError("Unsigned CF format cannot represent a negative neighbour weight")
    body = bytearray()
    offsets: list[int] = []
    maxima: list[float] = []
    start = 0

    def part() -> bytes:
        payload = np.asarray(offsets, "<u4").tobytes() + np.asarray(maxima, "<f2").tobytes()
        return pack("cf", len(offsets), matrix.shape[1], payload + body)

    for row in range(matrix.shape[0]):
        a, b = matrix.indptr[row:row + 2]
        record, maximum = _row(matrix.indices[a:b], matrix.data[a:b])
        size = HEADER.size + 6 + len(record)
        if size > limit:
            raise ValueError("One CF row exceeds the shard budget")
        if offsets and size + 6 * len(offsets) + len(body) > min(TARGET, limit):
            yield start, part()
            offsets.clear()
            maxima.clear()
            body.clear()
            start = row
        offsets.append(len(body))
        maxima.append(maximum)
        body.extend(record)
    if offsets or matrix.shape[0] == 0:
        yield start, part()


def write_csr(path: Path, matrix: csr_matrix) -> None:
    parts = csr_parts(matrix)
    _, first = next(parts)
    if next(parts, None) is not None:
        raise ValueError("Use csr_parts for a matrix with several parts")
    path.write_bytes(first)


def read_csr(path: Path) -> csr_matrix:
    rows, cols, payload = unpack(path.read_bytes(), "cf")
    if len(payload) < 6 * rows:
        raise ValueError("Incomplete CF tables")
    offsets = np.frombuffer(payload, "<u4", rows)
    maxima = np.frombuffer(payload, "<f2", rows, 4 * rows)
    records = payload[6 * rows:]
    ids, weights, indptr = [], [], [0]
    if (rows and offsets[0] != 0) or (not rows and records):
        raise ValueError("Invalid CF data start")
    for row, offset in enumerate(offsets):
        end = int(offsets[row + 1]) if row + 1 < rows else len(records)
        if not int(offset) < end <= len(records):
            raise ValueError("Invalid CF row bounds")
        count = records[int(offset)]
        pos, stop = int(offset) + 1, end - count
        item = 0
        for index in range(count):
            delta = 0
            for shift in range(0, 35, 7):
                if pos >= stop:
                    raise ValueError("Incomplete CF id")
                byte = records[pos]
                pos += 1
                delta |= (byte & 127) << shift
                if byte < 128:
                    break
            else:
                raise ValueError("CF id exceeds uint32")
            item += delta
            if item >= cols or (index and delta == 0):
                raise ValueError("Invalid CF neighbour")
            ids.append(item)
        if pos != stop:
            raise ValueError("Invalid CF weight block")
        weights.extend(float(maxima[row]) * value / 255 for value in records[pos:end])
        indptr.append(len(ids))
    return csr_matrix((weights, ids, indptr), shape=(rows, cols), dtype=np.float32)
