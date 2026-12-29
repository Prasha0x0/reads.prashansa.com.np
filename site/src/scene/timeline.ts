export const duration = 24;
export function ease(start: number, end: number, time: number) {
  const x = Math.min(1, Math.max(0, (time - start) / (end - start)));
  return x * x * (3 - 2 * x);
}
export function timeline(seconds: number) {
  const t = ((seconds % duration) + duration) % duration;
  const end = 1 - ease(21, 24, t);
  return {
    t,
    light: 0.05 + 0.95 * ease(0, 3.15, t) * end,
    labels: [1.65, 2.3, 3].map((start) => ease(start, start + 0.6, t) * end),
    glide: ease(0, 5.8, t) * end,
    shelf: ease(5, 10, t) * end,
    search: ease(10.5, 15, t),
    paper: ease(10.5, 12, t) * (1 - ease(15, 17, t)),
    picks: ease(14, 18.8, t) * end,
    reason: ease(18.8, 19.5, t) * end,
  };
}
