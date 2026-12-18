import { toScreen, type View } from './picking.ts';

export interface Cluster {
  id: number;
  label: string;
  count: number;
  center: [number, number];
  terms?: string[];
}

interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface Target {
  button: HTMLButtonElement;
  x: number;
  y: number;
  width: number;
  height: number;
}

function intersects(a: Bounds, b: Bounds) {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

function clamp(value: number, low: number, high: number) {
  return Math.max(low, Math.min(value, high));
}

function nearestBox(target: Target, view: View, obstacles: Bounds[]): Bounds | undefined {
  const { x, y, width, height } = target;
  const maxLeft = Math.floor(view.width - width);
  const maxTop = Math.floor(view.height - height);
  if (width <= 0 || height <= 0 || maxLeft < 0 || maxTop < 0) return;

  const anchorLeft = x - width / 2;
  const anchorTop = y - height / 2;
  const left = clamp(Math.round(anchorLeft), 0, maxLeft);
  const top = clamp(Math.round(anchorTop), 0, maxTop);
  const centered = { left, top, right: left + width, bottom: top + height };
  if (!obstacles.some(box => intersects(centered, box))) return centered;

  // The available horizontal gaps change only when a target edge passes an obstacle.
  // Check the closest row and the first clear CSS pixel on either side of each obstacle.
  const rows = new Set([top]);
  for (const box of obstacles) {
    rows.add(clamp(Math.floor(box.top - height), 0, maxTop));
    rows.add(clamp(Math.ceil(box.bottom), 0, maxTop));
  }
  const byDistance = [...rows].sort((a, b) => Math.abs(a - anchorTop) - Math.abs(b - anchorTop));
  const byLeft = [...obstacles].sort((a, b) => a.left - b.left);

  let best: Bounds | undefined;
  let bestDistance = Infinity;
  for (const row of byDistance) {
    const dySquared = (row - anchorTop) ** 2;
    if (dySquared > bestDistance) break;

    let start = 0;
    const considerGap = (end: number) => {
      if (start > end) return;
      const column = clamp(left, start, end);
      const distance = (column - anchorLeft) ** 2 + dySquared;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = { left: column, top: row, right: column + width, bottom: row + height };
      }
    };

    for (const box of byLeft) {
      if (box.top >= row + height || box.bottom <= row || box.right <= start) continue;
      considerGap(Math.min(maxLeft, Math.floor(box.left - width)));
      start = Math.max(start, Math.ceil(box.right));
      if (start > maxLeft) break;
    }
    considerGap(maxLeft);
  }
  return best;
}

function arrange(targets: Target[], view: View, readers: Bounds[], limit: number) {
  const positions = new Map<HTMLButtonElement, Bounds>();
  const labels: Bounds[] = [];
  for (const target of targets) {
    if (positions.size >= limit) break;
    let box = nearestBox(target, view, readers.concat(labels));
    if (!box && readers.length) box = nearestBox(target, view, labels);
    if (!box) continue;
    positions.set(target.button, box);
    // Leave clearance between hit targets, including fractional text widths.
    labels.push({ left: box.left - 2, top: box.top - 2, right: box.right + 2, bottom: box.bottom + 2 });
  }
  return positions;
}

export function cleanLabel(text: string) {
  return text.trim().replace(/[\s,.;:!?،؛。，、！？：；…]+$/u, '').trimEnd();
}

export function placeLabels(layer: HTMLElement, clusters: Cluster[], select: (id: number) => void) {
  const entries = [...clusters].sort((a, b) => b.count - a.count || a.id - b.id).map(cluster => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'map-cluster-target';
    button.dataset.cluster = String(cluster.id);
    const caption = document.createElement('span');
    caption.dir = 'auto';
    caption.textContent = cleanLabel(cluster.label) || `Cluster ${cluster.id + 1}`;
    button.append(caption);
    button.addEventListener('click', () => select(cluster.id));
    return { cluster, button };
  });
  layer.replaceChildren(...entries.map(entry => entry.button));

  let current: View | undefined;
  let readerPoints: ReadonlyArray<readonly [number, number]> = [];

  function layout() {
    const view = current;
    if (!view || view.width <= 0 || view.height <= 0) return;

    const readers: Bounds[] = [];
    for (const [x, y] of readerPoints) {
      if (x < -10 || x > view.width + 10 || y < -10 || y > view.height + 10) continue;
      readers.push({ left: x - 10, right: x + 10, top: y - 10, bottom: y + 10 });
    }

    const targets: Target[] = [];
    for (const { cluster, button } of entries) {
      const [x, y] = toScreen(view, cluster.center[0], cluster.center[1]);
      if (x < 0 || x > view.width || y < 0 || y > view.height) continue;
      // Layout dimensions stay measurable while a crowded button is scaled out of view.
      targets.push({ button, x, y, width: button.offsetWidth, height: button.offsetHeight });
    }

    const initialLimit = view.width < 480 ? 3 : clamp(Math.floor(view.width / 140), 4, 10);
    const limit = initialLimit + Math.floor(Math.log2(Math.max(1, view.zoom)) * initialLimit);
    let positions = arrange(targets, view, readers, limit);
    const focused = targets.find(target => target.button === document.activeElement);
    if (focused && !positions.has(focused.button)) {
      positions = arrange([focused, ...targets.filter(target => target !== focused)], view, readers, limit);
    }

    const onMap = new Set(targets.map(target => target.button));
    for (const { button } of entries) {
      const eligible = onMap.has(button);
      const box = positions.get(button);
      button.tabIndex = eligible ? 0 : -1;
      button.style.visibility = eligible ? 'visible' : 'hidden';
      button.toggleAttribute('data-crowded', !box);
      if (box) {
        button.style.left = `${box.left}px`;
        button.style.top = `${box.top}px`;
      }
    }
  }

  for (const { button } of entries) {
    button.addEventListener('focus', layout);
    button.addEventListener('blur', layout);
  }
  return (view: View, points: ReadonlyArray<readonly [number, number]> = []) => {
    current = view;
    readerPoints = points;
    layout();
  };
}
