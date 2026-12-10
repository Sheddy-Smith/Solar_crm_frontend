// Malwa Solar CRM — PWA service worker (installability + asset refresh only).
//
// IMPORTANT: Do NOT intercept navigations. Cloudflare / bot checks / HTTP errors
// must reach the browser. A previous SW that wrapped navigations caused a fake
// "Connection needed" screen while Wi‑Fi was fine, and stuck installed PWAs.
//
// BUILD_ID is stamped at `vite build` time (see vite.config.js).

const BUILD_ID = '__MALWA_BUILD_ID__';
const VERSION = 'malwa-solar-crm-' + BUILD_ID;
const RUNTIME_CACHE = VERSION + '-runtime';
const APP_CACHE_PREFIX = 'malwa-solar-crm-';

self.addEventListener('install', (event) => {
  // Drop any previous generation immediately.
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('message', (event) => {
  const data = event && event.data;
  if (!data || data.type !== 'SKIP_WAITING') return;
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(APP_CACHE_PREFIX) && key !== RUNTIME_CACHE)
          .map((key) => caches.delete(key)),
      );
      // Aggressively clear legacy caches from malwa-solar-crm-v* workers.
      await Promise.all(
        keys
          .filter((key) => key.startsWith('malwa-solar-crm-v') || key === 'malwa-solar-crm-v90-runtime')
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

function isApiRequest(url) {
  return /\/api\//.test(url.pathname);
}

function isPassthrough(url) {
  const path = url.pathname;
  return (
    path.includes('/downloads/') ||
    path.includes('/.well-known/') ||
    /\/sw(?:-[\da-f]+)?\.js$/i.test(path) ||
    path.endsWith('/build-id.json') ||
    path.endsWith('/version.json') ||
    path.endsWith('/recover.html')
  );
}

function isBuildAsset(url) {
  const path = url.pathname;
  return path.includes('/assets/') || path.includes('/icons/');
}

function isScriptOrStyle(url) {
  return /\.(?:js|mjs|css)$/i.test(url.pathname);
}

self.addEventListener('push', (event) => {
  let payload = { title: 'Malwa Solar CRM', body: '', url: '/', tag: 'malwa-crm' };
  try {
    if (event.data) {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    }
  } catch {
    try {
      payload.body = event.data ? event.data.text() : '';
    } catch {
      /* ignore */
    }
  }
  const title = payload.title || 'Malwa Solar CRM';
  const options = {
    body: payload.body || '',
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
    tag: payload.tag || 'malwa-crm',
    data: { url: payload.url || '/' },
    renotify: true,
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification && event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    (async () => {
      const allClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of allClients) {
        if ('focus' in client) {
          await client.focus();
          if ('navigate' in client) {
            try {
              await client.navigate(targetUrl);
              return;
            } catch {
              /* fall through */
            }
          }
          client.postMessage({ type: 'MALWA_NOTIFICATION_CLICK', url: targetUrl });
          return;
        }
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow(targetUrl);
      }
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never touch navigations — browser talks to the network / Cloudflare directly.
  if (request.mode === 'navigate' || request.destination === 'document') return;

  if (isApiRequest(url) || isPassthrough(url)) return;

  if (!isBuildAsset(url)) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(RUNTIME_CACHE);

      // SPA hosts sometimes return index.html (text/html) for missing hashed
      // assets. Never cache or serve that as JS/CSS — it crashes the app with
      // "Unexpected token '<'".
      const isUsableAsset = (response, expectScriptOrStyle) => {
        if (!response || !response.ok) return false;
        if (!expectScriptOrStyle) return true;
        const type = String(response.headers.get('content-type') || '').toLowerCase();
        if (type.includes('text/html') || type.includes('application/xhtml')) return false;
        return true;
      };

      if (isScriptOrStyle(url)) {
        const fetchAsset = () => fetch(request, { credentials: 'same-origin' });
        try {
          let response = await fetchAsset();
          // One quick retry — deploy races / brief Hostinger blips used to surface
          // as "Failed to load script .../polyfills-*.js" in Bug Reports.
          if (!response || !response.ok) {
            try { response = await fetchAsset(); } catch (retryErr) { /* fall through */ }
          }
          if (isUsableAsset(response, true)) {
            cache.put(request, response.clone());
            return response;
          }
          // HTML / 404 masquerading as JS — drop any poisoned cache entry.
          try { await cache.delete(request); } catch (e) { /* ignore */ }
          if (response) return response;
        } catch (e) {
          /* try cache */
        }
        const cached = await cache.match(request);
        if (cached && isUsableAsset(cached, true)) return cached;
        if (cached) {
          try { await cache.delete(request); } catch (e2) { /* ignore */ }
        }
        // Prefer a hard miss over a stub body — lets the page recover on reload
        // instead of executing "/* missing */" as a module.
        return Response.error();
      }

      const cached = await cache.match(request);
      if (cached) return cached;
      try {
        const response = await fetch(request, { credentials: 'same-origin' });
        if (isUsableAsset(response, false)) cache.put(request, response.clone());
        return response;
      } catch (e) {
        return new Response('', { status: 503, statusText: 'Offline' });
      }
    })(),
  );
});
