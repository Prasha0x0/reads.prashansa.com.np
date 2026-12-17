export const extent = 65535;

export interface View {
  width: number;
  height: number;
  x: number;
  y: number;
  zoom: number;
}

export type Point = [number, number];

export function pixelsPerUnit(view: View): number {
  return 0.92 * Math.min(view.width, view.height) * view.zoom / extent;
}

export function toScreen(view: View, x: number, y: number): Point {
  const scale = pixelsPerUnit(view);
  return [
    view.width / 2 + (x - view.x) * scale,
    view.height / 2 - (y - view.y) * scale,
  ];
}

export function toWorld(view: View, x: number, y: number): Point {
  const scale = pixelsPerUnit(view);
  return [
    view.x + (x - view.width / 2) / scale,
    view.y - (y - view.height / 2) / scale,
  ];
}

export class PickingGrid {
  private points: Uint16Array;
  private heads = new Int32Array(128 * 128).fill(-1);
  private next: Int32Array;

  constructor(points: Uint16Array) {
    if (points.length % 3 !== 0) throw new Error('Incomplete map point');
    this.points = points;
    this.next = new Int32Array(points.length / 3);
    for (let id = 0; id < this.next.length; id++) {
      const offset = id * 3;
      const cell = (points[offset] >> 9) + 128 * (points[offset + 1] >> 9);
      this.next[id] = this.heads[cell];
      this.heads[cell] = id;
    }
  }

  nearest(view: View, sx: number, sy: number, radius: number): number {
    if (radius < 0 || view.width <= 0 || view.height <= 0) return -1;
    const [x, y] = toWorld(view, sx, sy);
    const reach = radius / pixelsPerUnit(view);
    const left = Math.max(0, Math.floor((x - reach) / 512));
    const right = Math.min(127, Math.floor((x + reach) / 512));
    const top = Math.max(0, Math.floor((y - reach) / 512));
    const bottom = Math.min(127, Math.floor((y + reach) / 512));
    let best = -1;
    let distance = reach * reach;
    for (let row = top; row <= bottom; row++) {
      for (let col = left; col <= right; col++) {
        for (let id = this.heads[row * 128 + col]; id >= 0; id = this.next[id]) {
          const dx = this.points[id * 3] - x;
          const dy = this.points[id * 3 + 1] - y;
          const squared = dx * dx + dy * dy;
          if (squared < distance || (squared === distance && (best < 0 || id < best))) {
            best = id;
            distance = squared;
          }
        }
      }
    }
    return best;
  }
}
