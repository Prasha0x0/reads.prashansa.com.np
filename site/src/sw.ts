declare const PRECACHE: readonly string[];
declare const CACHE_VERSION: string;

interface LifetimeEvent extends Event {
  waitUntil(work: Promise<unknown>): void;
}
interface FetchEvent extends LifetimeEvent {
  request: Request;
  respondWith(work: Promise<Response>): void;
}
interface Scope {
  location: Location;
  clients: { claim(): Promise<void> };
  addEventListener(type: 'install' | 'activate', fn: (event: LifetimeEvent) => void): void;
  addEventListener(type: 'fetch', fn: (event: FetchEvent) => void): void;
}

const scope = globalThis as unknown as Scope;
const shellPrefix = 'pustak-site-';
const shellCache = shellPrefix + CACHE_VERSION;
const modelPrefix = 'pustak-model-';
const manifestCache = 'pustak-manifests';
const manifestPath = '/models/manifest.json';
const previousKey = '/models/.previous-manifest';
const pages = new Set(PRECACHE.filter(path => path.endsWith('/') || path.endsWith('.html')));

function suitable(path: string, response: Response): boolean {
  if (!response.ok || response.status === 206 || response.redirected || response.type !== 'basic') {
    return false;
  }
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? '';
  if (pages.has(path) || path.endsWith('.html')) return mime === 'text/html';
  if (/\.(json|webmanifest)$/.test(path)) return mime === 'application/json' || mime.endsWith('+json');
  if (path.endsWith('.bin')) return /^(application\/(octet-stream|x-binary)|binary\/octet-stream)$/.test(mime);
  if (path.endsWith('.js') || path.endsWith('.mjs')) return /^(text|application)\/(java|ecma)script$/.test(mime);
  if (path.endsWith('.css')) return mime === 'text/css';
  if (path.endsWith('.woff2')) return mime === 'font/woff2' || mime === 'application/font-woff2';
  if (path.endsWith('.woff')) return mime === 'font/woff' || mime === 'application/font-woff';
  if (path.endsWith('.svg')) return mime === 'image/svg+xml';
  if (path.endsWith('.png')) return mime === 'image/png';
  if (/\.jpe?g$/.test(path)) return mime === 'image/jpeg';
  if (path.endsWith('.webp')) return mime === 'image/webp';
  return false;
}

function cached(name: string, path: string) {
  return caches.match(path, { cacheName: name }).catch(() => undefined);
}

async function save(name: string, path: string, response: Response) {
  if (!suitable(path, response)) return;
  await (await caches.open(name)).put(path, response.clone());
}

interface Release {
  built: string;
  previous?: string;
  paths: Set<string>;
}

function release(value: unknown): Release | undefined {
  if (!value || typeof value !== 'object' || !('built' in value) ||
      typeof value.built !== 'string' || !value.built) return;
  const paths = new Set<string>();
  function collect(node: unknown) {
    if (!node || typeof node !== 'object') return;
    if ('path' in node && typeof node.path === 'string') {
      paths.add(new URL(node.path, new URL('/models/', scope.location.origin)).pathname);
    } else {
      Object.values(node).forEach(collect);
    }
  }
  for (const [key, node] of Object.entries(value)) if (key !== 'previous') collect(node);
  const previous = 'previous' in value ? value.previous : undefined;
  return {
    built: value.built, paths,
    previous: typeof previous === 'string' ? previous :
      previous && typeof previous === 'object' && 'built' in previous &&
      typeof previous.built === 'string' ? previous.built : undefined,
  };
}

async function storedRelease(key: string) {
  const response = await cached(manifestCache, key);
  return response ? release(await response.json()) : undefined;
}

let current: Release | undefined;
let previous: Release | undefined;
let initialized = false;
let pending = Promise.resolve();

function ordered<T>(fn: () => Promise<T>) {
  const result = pending.then(fn);
  pending = result.then(() => {}, () => {});
  return result;
}

async function initialize() {
  if (initialized) return;
  [current, previous] = await Promise.all([storedRelease(manifestPath), storedRelease(previousKey)]);
  initialized = true;
}

async function prune() {
  const keep = new Set([current?.built, current?.previous ?? previous?.built]);
  for (const name of await caches.keys()) {
    if (name.startsWith(modelPrefix) && !keep.has(name.slice(modelPrefix.length))) {
      await caches.delete(name);
    }
  }
}

async function remember(response: Response) {
  if (!suitable(manifestPath, response)) return;
  const next = release(await response.clone().json());
  if (!next) return;
  await initialize();
  const cache = await caches.open(manifestCache);
  if (current?.built !== next.built) {
    const old = await cache.match(manifestPath);
    if (old && current && (!next.previous || next.previous === current.built)) {
      await cache.put(previousKey, old);
      previous = current;
    } else if (!next.previous || previous?.built !== next.previous) {
      await cache.delete(previousKey);
      previous = undefined;
    }
  }
  await cache.put(manifestPath, response.clone());
  current = next;
  await prune();
}

scope.addEventListener('install', event => {
  event.waitUntil(Promise.all(PRECACHE.map(async path => {
    const response = await fetch(path, { cache: 'reload' });
    if (!suitable(path, response)) throw new Error(`Could not cache ${path}`);
    await save(shellCache, path, response);
  })));
});

scope.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(shellPrefix) && name !== shellCache) await caches.delete(name);
    }
    await ordered(async () => { await initialize(); await prune(); });
    await scope.clients.claim();
  })());
});

async function networkFirst(request: Request, path: string) {
  const manifest = path === manifestPath;
  let response: Response;
  try {
    response = await fetch(request, { cache: 'no-store' });
  } catch (error) {
    const fallback = await cached(manifest ? manifestCache : shellCache, path);
    if (fallback) return fallback;
    throw error;
  }
  try {
    if (manifest) await ordered(() => remember(response));
    else if (!new URL(request.url).search) await save(shellCache, path, response);
  } catch {
    // Quota and storage errors must leave the network response usable.
  }
  return response;
}

function owner(path: string) {
  if (current?.paths.has(path)) return current.built;
  if (previous?.paths.has(path) && (!current?.previous || current.previous === previous.built)) {
    return previous.built;
  }
}

async function cacheFirst(request: Request, path: string, model: boolean) {
  const built = model ? await ordered(async () => { await initialize(); return owner(path); })
    .catch(() => undefined) : undefined;
  const name = model ? built && modelPrefix + built : shellCache;
  if (name && request.cache !== 'reload' && request.cache !== 'no-store') {
    const hit = await cached(name, path);
    if (hit) return hit;
  }
  const response = await fetch(request);
  if (name) {
    await ordered(async () => {
      if (!model || owner(path) === built) await save(name, path, response);
    }).catch(() => {});
  }
  return response;
}

scope.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== scope.location.origin || request.headers.has('range')) return;
  const path = url.pathname;
  if (pages.has(path) || path === manifestPath || path === '/manifest.webmanifest') {
    event.respondWith(networkFirst(request, path));
  } else if (!url.search && (path.startsWith('/_astro/') || path === '/favicon.svg' ||
      path.startsWith('/icons/') || /^\/models\/(?:shared|open|goodreads)\/.+\.(json|bin)$/.test(path))) {
    event.respondWith(cacheFirst(request, path, path.startsWith('/models/')));
  }
});

export {};
