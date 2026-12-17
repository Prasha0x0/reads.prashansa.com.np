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
  addEventListener(type: 'message', fn: (event: MessageEvent & LifetimeEvent) => void): void;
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
  const missingPage = path === '/404.html' && response.status === 404;
  if ((!response.ok && !missingPage) || response.status === 206 || response.type !== 'basic') {
    return false;
  }
  if (response.redirected) {
    const final = new URL(response.url);
    if (!pages.has(path) || final.origin !== scope.location.origin ||
        final.pathname.replace(/\/$/, '') !== path.replace(/\.html$/, '').replace(/\/$/, '')) {
      return false;
    }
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
  const copy = response.clone();
  const value = copy.redirected ? new Response(copy.body, {
    status: copy.status, statusText: copy.statusText, headers: copy.headers,
  }) : copy;
  await (await caches.open(name)).put(path, value);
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
let generation = 0;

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
  event.waitUntil((async () => {
    const settled = await Promise.allSettled(PRECACHE.map(async path => {
      const response = await fetch(path, { cache: 'reload', signal: AbortSignal.timeout(20_000) });
      if (!suitable(path, response)) throw new Error(`Unexpected response ${response.status} at ${response.url}`);
      await save(shellCache, path, response);
    }));
    settled.forEach((result, index) => {
      if (result.status === 'rejected') console.warn('Offline file unavailable', PRECACHE[index], String(result.reason));
    });
  })());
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

scope.addEventListener('message', event => {
  const port = event.ports[0];
  if (!port) return;
  if (event.data === 'precache-status') {
    event.waitUntil((async () => {
      const missing = await Promise.all(PRECACHE.map(async path =>
        await cached(shellCache, path) ? null : path));
      port.postMessage({ missing: missing.filter(Boolean) });
    })());
  } else if (event.data === 'clear-caches') {
    generation++;
    event.waitUntil(ordered(async () => {
      try {
        const names = (await caches.keys()).filter(name => name.startsWith('pustak-'));
        await Promise.all(names.map(name => caches.delete(name)));
        current = previous = undefined;
        initialized = false;
        port.postMessage({ ok: true });
      } catch {
        port.postMessage({ ok: false });
      }
    }));
  }
});

async function networkFirst(request: Request, path: string) {
  const manifest = path === manifestPath;
  const started = generation;
  let response: Response;
  try {
    response = await fetch(request, { cache: 'no-store' });
  } catch (error) {
    const fallback = await cached(manifest ? manifestCache : shellCache, path);
    if (fallback) return fallback;
    throw error;
  }
  await ordered(async () => {
    if (generation !== started) return;
    if (manifest) await remember(response);
    else if (!new URL(request.url).search) await save(shellCache, path, response);
  }).catch(() => {});
  return response;
}

function owner(path: string) {
  if (current?.paths.has(path)) return current.built;
  if (previous?.paths.has(path) && (!current?.previous || current.previous === previous.built)) {
    return previous.built;
  }
}

async function cacheFirst(request: Request, path: string, model: boolean) {
  const started = generation;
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
      if (started === generation && (!model || owner(path) === built)) await save(name, path, response);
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
      path.startsWith('/icons/') || /^\/models\/(?:shared|open|goodreads)\/.+\.(json|bin|png)$/.test(path))) {
    event.respondWith(cacheFirst(request, path, path.startsWith('/models/')));
  }
});

export {};
