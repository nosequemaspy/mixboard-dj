const CACHE_NAME = 'mixboard-v5';
const OFFLINE_CACHE = 'mixboard-offline';

/** Fetch with timeout — falls back to cache if network doesn't respond in time */
function fetchWithTimeout(request, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
    fetch(request)
      .then(r => { clearTimeout(timer); resolve(r); })
      .catch(e => { clearTimeout(timer); reject(e); });
  });
}

self.addEventListener('install', (event) => {
  // Pre-cache app shell so the page loads without server
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache =>
      cache.addAll(['/'])
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME && k !== OFFLINE_CACHE).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Audio streams → cache-first (instant if cached offline)
  if (url.pathname.startsWith('/api/audio/stream/') ||
      url.pathname.startsWith('/api/audio/stem-by-type/')) {
    event.respondWith(
      caches.open(OFFLINE_CACHE).then(cache =>
        cache.match(new Request(url.pathname), { ignoreSearch: true })
          .then(cached => cached || fetch(event.request))
      )
    );
    return;
  }

  // Session list → network-first with timeout, fallback to offline cache
  if (url.pathname === '/api/sessions' && event.request.method === 'GET') {
    event.respondWith(
      fetchWithTimeout(event.request, 3000)
        .then(response => {
          const clone = response.clone();
          caches.open(OFFLINE_CACHE).then(cache =>
            cache.put(new Request('/api/sessions'), clone)
          );
          return response;
        })
        .catch(() =>
          caches.open(OFFLINE_CACHE).then(cache =>
            cache.match(new Request('/api/sessions'))
          ).then(cached =>
            cached || new Response(JSON.stringify([]), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            })
          )
        )
    );
    return;
  }

  // Session data → network-first with timeout, update cache, fallback to cache
  if (url.pathname.match(/^\/api\/sessions\/\d+$/)) {
    event.respondWith(
      fetchWithTimeout(event.request, 3000)
        .then(response => {
          // Always cache session data so it's available offline
          const clone = response.clone();
          caches.open(OFFLINE_CACHE).then(cache =>
            cache.put(new Request(url.pathname), clone)
          );
          return response;
        })
        .catch(() =>
          caches.open(OFFLINE_CACHE).then(cache =>
            cache.match(new Request(url.pathname))
          ).then(cached =>
            cached || new Response(
              JSON.stringify({ detail: 'Session not available offline' }),
              { status: 503, headers: { 'Content-Type': 'application/json' } }
            )
          )
        )
    );
    return;
  }

  // All other API/WebSocket requests → pass through (no cache)
  if (url.pathname.startsWith('/api/') || url.pathname === '/ws') {
    return;
  }

  // For navigation requests, try network with timeout, fall back to cache
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetchWithTimeout(event.request, 3000)
        .then(response => {
          const clone = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put('/', clone));
          return response;
        })
        .catch(() => caches.match('/'))
    );
    return;
  }

  // For assets (JS, CSS with hash in filename): network first with timeout, cache fallback
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      fetchWithTimeout(event.request, 3000)
        .then(response => {
          if (response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }
});
