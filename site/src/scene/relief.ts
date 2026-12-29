// Bin the actual map once. The separable kernel gives each neighbourhood
// a continuous hill that still follows the measured density at its position.
export function mapRelief(points: Uint16Array) {
  const w = 129,
    h = 97;
  const bins = new Float32Array(w * h);
  for (let i = 0; i < points.length; i += 3) {
    const x = Math.round((points[i] * (w - 1)) / 65535),
      y = Math.round((points[i + 1] * (h - 1)) / 65535);
    bins[y * w + x]++;
  }
  const kernel = [1, 4, 6, 4, 1],
    horizontal = bins.slice();
  for (let y = 2; y < h - 2; y++)
    for (let x = 2; x < w - 2; x++) {
      horizontal[y * w + x] = kernel.reduce((s, k, j) => s + k * bins[y * w + x + j - 2], 0) / 16;
    }
  for (let y = 2; y < h - 2; y++)
    for (let x = 2; x < w - 2; x++) {
      bins[y * w + x] =
        Math.log1p(kernel.reduce((s, k, j) => s + k * horizontal[(y + j - 2) * w + x], 0) / 16) *
        0.39;
    }
  return (x: number, y: number) => {
    const u = (x / 15 + 0.5) * (w - 1),
      v = (y / 10 + 0.5) * (h - 1);
    if (u < 2 || u >= w - 3 || v < 2 || v >= h - 3) return 0;
    const col = Math.floor(u),
      row = Math.floor(v),
      dx = u - col,
      dy = v - row,
      i = row * w + col;
    return (
      (1 - dy) * ((1 - dx) * bins[i] + dx * bins[i + 1]) +
      dy * ((1 - dx) * bins[i + w] + dx * bins[i + w + 1])
    );
  };
}
