import { toScreen } from './picking.ts';
import type { Point, View } from './picking.ts';

export interface Cluster {
  id: number;
  label: string;
  center: Point;
  count: number;
  terms?: string[];
}

export function placeLabels(layer: HTMLElement, clusters: Cluster[]) {
  const labels = [...clusters].sort((a, b) => b.count - a.count || a.id - b.id).map(cluster => {
    const element = document.createElement('span');
    element.textContent = cluster.label;
    layer.append(element);
    return { element, center: cluster.center };
  });
  return (view: View) => {
    const sizes = labels.map(({ element }) => [element.offsetWidth, element.offsetHeight]);
    const boxes: number[][] = [];
    const steps = Math.floor(Math.log2(Math.max(view.zoom, 1)));
    const limit = view.width < 600 ? 3 + steps * 3 : 8 + steps * 4;
    labels.forEach(({ element, center }, index) => {
      const [x, y] = toScreen(view, ...center);
      const [width, height] = sizes[index];
      const left = Math.round(x - width / 2);
      const top = Math.round(y - height - 5);
      const right = left + width;
      const bottom = top + height;
      const visible = boxes.length < limit && left >= 0 && top >= 0 &&
        right <= view.width && bottom <= view.height &&
        !boxes.some(([l, t, r, b]) => left < r + 12 && right > l - 12 && top < b + 8 && bottom > t - 8);
      element.style.visibility = visible ? 'visible' : 'hidden';
      if (visible) {
        element.style.transform = `translate(${left}px, ${top}px)`;
        boxes.push([left, top, right, bottom]);
      }
    });
  };
}
