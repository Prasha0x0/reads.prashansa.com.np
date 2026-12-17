declare const PRECACHE: readonly string[];
declare const CACHE_VERSION: string;

interface InstallEvent extends Event {
  waitUntil(work: Promise<unknown>): void;
}

interface RequestEvent extends InstallEvent {
  request: Request;
  respondWith(work: Promise<Response>): void;
}

interface WorkerScope {
  location: Location;
  clients: { claim(): Promise<void> };
  addEventListener(type: 'install' | 'activate', listener: (event: InstallEvent) => void): void;
  addEventListener(type: 'fetch', listener: (event: RequestEvent) => void): void;
}

const scope = globalThis as unknown as WorkerScope;
const prefix = 'pustak-site-';
const cacheName = prefix + CACHE_VERSION;
const shell = new Set(PRECACHE);

scope.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(PRECACHE.map(path => new Request(path, { cache: 'reload' })));
  })());
});

scope.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(prefix) && key !== cacheName)
      .map(key => caches.delete(key)));
    await scope.clients.claim();
  })());
});

async function stored(key: string) {
  try {
    return await caches.match(key, { cacheName });
  } catch {
    return undefined;
  }
}

async function save(key: string, response: Response) {
  if (response.status !== 200 || response.type !== 'basic') return;
  try {
    const cache = await caches.open(cacheName);
    await cache.put(key, response.clone());
  } catch {
    // Storage may be full or disabled. The network response is still usable.
  }
}

async function networkFirst(request: Request, key: string, saveHere: boolean) {
  try {
    const response = await fetch(request, { cache: 'no-store' });
    if (response.status >= 500) return (await stored(key)) ?? response;
    if (saveHere) await save(key, response);
    return response;
  } catch (error) {
    const cached = await stored(key);
    if (cached) return cached;
    throw error;
  }
}

async function cacheFirst(request: Request) {
  if (request.cache !== 'reload' && request.cache !== 'no-store') {
    const cached = await stored(request.url);
    if (cached) return cached;
  }
  const response = await fetch(request);
  await save(request.url, response);
  return response;
}

scope.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== scope.location.origin ||
      request.headers.has('range')) return;

  const path = url.pathname;
  if (path === '/models/manifest.json' || path === '/manifest.webmanifest') {
    event.respondWith(networkFirst(request, path, !url.search));
  } else if (request.mode === 'navigate' || request.destination === 'document') {
    // Book ids are query parameters. All book pages use the same static shell.
    event.respondWith(networkFirst(request, path, shell.has(path) && !url.search));
  } else if (!url.search && (shell.has(path) ||
      /^\/models\/(?:shared|open|goodreads)\/(?:query\/)?[\w-]+\.[a-f0-9]{10}(?:\.\d+)*\.(?:bin|json)$/.test(path))) {
    event.respondWith(cacheFirst(request));
  }
});

export {};
