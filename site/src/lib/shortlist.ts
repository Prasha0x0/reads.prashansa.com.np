export const shortlistLimit = 10;

export function validWork(value: string) {
  return /^OL[1-9][0-9]*W$/u.test(value) && value.trim() === value;
}

export function shortlistKeys(hash: string) {
  if (!hash.startsWith('#w=')) return [];
  return [...new Set(hash.slice(3).split(',').filter(validWork))];
}

export function shortlistLink(origin: string, works: Iterable<string>) {
  const keys = [...new Set(works)].filter(validWork).slice(0, shortlistLimit);
  return new URL(`/list/#w=${keys.join(',')}`, origin).href;
}
