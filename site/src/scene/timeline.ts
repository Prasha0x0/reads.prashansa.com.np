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

export function flight(seconds: number, bank: number, index: number) {
  const t = timeline(seconds).t;
  const start = bank ? 14.05 + index * 0.41 : 5.05 + index * 0.34;
  const finish = start + (bank ? 3.05 : 2.73);
  const landed = ease(start, finish, t);
  const f = landed * (1 - ease(21, 24, t));
  const since = Math.max(0, t - finish);
  return {
    f,
    arc: Math.sin(Math.PI * f),
    rebound: Math.exp(-9 * since) * Math.abs(Math.sin(since * 15)) * (1 - ease(21, 24, t)),
  };
}
export function signal(seconds: number, index: number) {
  const t = timeline(seconds).t,
    start = 10.95 + index * 0.6;
  return {
    head: ease(start, start + 2.35, t),
    glow: ease(start + 1.35, start + 2.4, t) * (1 - ease(15.1 + index * 0.4, 17 + index * 0.4, t)),
    strength: ease(start, start + 0.35, t) * (1 - ease(start + 2.05, start + 3.1, t)),
  };
}
