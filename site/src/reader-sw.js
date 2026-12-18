// The reader writes decoded, verified bytes to Cache Storage itself.
// Claim this namespace before the model and navigation fetch handlers run.
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin && url.pathname.startsWith('/models/shared/reader/')) {
    event.stopImmediatePropagation();
    event.respondWith(fetch(event.request, { cache: 'no-store' }));
  }
});
