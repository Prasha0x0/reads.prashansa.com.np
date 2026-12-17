import test from 'node:test';
import assert from 'node:assert/strict';
import { extent, PickingGrid, toScreen, toWorld } from '../../src/components/map/picking.ts';
import type { View } from '../../src/components/map/picking.ts';

const view: View = { width: 800, height: 400, x: 1100, y: 900, zoom: 5 };

test('coordinate transforms round-trip with positive y pointing up', () => {
  for (const zoom of [1, 5, 128]) {
    const camera = { ...view, zoom };
    for (const [x, y] of [[0, 0], [extent, extent], [1100, 900], [1100, 901]]) {
      const [sx, sy] = toScreen(camera, x, y);
      const [wx, wy] = toWorld(camera, sx, sy);
      assert.ok(Math.abs(x - wx) < 1e-8 && Math.abs(y - wy) < 1e-8);
      if (y > view.y) assert.ok(sy < view.height / 2);
    }
  }
});

test('picking checks adjacent cells, zoom, edges and ties', () => {
  const points = Uint16Array.from([508, 512, 3, 513, 510, 1, 513, 510, 2, extent, extent, 0]);
  const grid = new PickingGrid(points);
  assert.equal(grid.nearest(view, ...toScreen(view, 511, 510), 1), 1);
  assert.equal(grid.nearest(view, ...toScreen(view, 507, 511), 1), 0);
  for (const zoom of [1, 9, 64]) {
    const camera = { ...view, zoom };
    const [x, y] = toScreen(camera, extent, extent);
    assert.equal(grid.nearest(camera, x + 4, y, 5), 3);
    assert.equal(grid.nearest(camera, x + 6, y, 5), -1);
  }
  assert.equal(grid.nearest(view, -10000, -10000, 20), -1);
  assert.equal(new PickingGrid(new Uint16Array()).nearest(view, 0, 0, 12), -1);
});
