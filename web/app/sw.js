/**
 * sw.js - Service Worker para Organizador de Pastoral 2.0 (PWA en iOS y Web)
 */

const CACHE_NAME = 'pastoral-pwa-v2.8.0';
const FIREBASE_SDK_CACHE = 'pastoral-firebase-sdk-v10.12.0';
const VALID_CACHES = new Set([CACHE_NAME, FIREBASE_SDK_CACHE]);
const MAX_APP_CACHE_ENTRIES = 64;

const FIREBASE_SDK_URLS = [
  'https://www.gstatic.com/firebasejs/10.12.0/firebase-app-compat.js',
  'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth-compat.js',
  'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore-compat.js'
];

const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './styles-base.css?v=2.8.0',
  './styles.css?v=2.8.0',
  './app-core.js?v=2.8.0',
  './app.js?v=2.8.0',
  './pastoral-firebase.js?v=2.8.0',
  './pastoral-undo.js?v=2.8.0',
  './pastoral-projector.js?v=2.8.0',
  './projector.html',
  './projector-receiver.js',
  './pastoral-batch-import.js?v=2.8.0',
  './pastoral-docx.js?v=2.8.0',
  './pastoral-chat-extract.js?v=2.8.0',
  './pastoral-exports.js?v=2.8.0',
  './pastoral-attendance.js?v=2.8.0',
  './pastoral-finance.js?v=2.8.0',
  './pastoral-collab-notify.js?v=2.8.0',
  './pastoral-dashboard-cards.js?v=2.8.0',
  './pastoral-community-ui.js?v=2.8.0',
  './pastoral-idb-store.js?v=2.8.0',
  './pastoral-pwa-adapter.js?v=2.8.0',
  './markdown.js?v=2.8.0',
  './pastoral-logger.js?v=2.8.0',
  './liturgical.js?v=2.8.0',
  './song-data.js?v=2.8.0',
  './liturgical-templates.js?v=2.8.0',
  './pdf.min.js?v=2.8.0',
  './pdf.worker.min.js?v=2.8.0',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './icons/screenshot-desktop.png',
  './icons/screenshot-mobile.png'
];

function isFirebaseSdkUrl(url) {
  return FIREBASE_SDK_URLS.includes(url);
}

function isSameOriginAsset(url) {
  try {
    const parsed = new URL(url);
    return self.location && parsed.origin === self.location.origin;
  } catch (_) {
    return false;
  }
}

function isCacheableResponse(res) {
  return Boolean(res && (res.status === 200 || res.type === 'opaque'));
}

async function trimCache(cacheName, maxEntries) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length <= maxEntries) return;
    const excess = keys.length - maxEntries;
    for (let i = 0; i < excess; i++) {
      await cache.delete(keys[i]);
    }
  } catch (_) {}
}

async function precacheLocalAssets() {
  const cache = await caches.open(CACHE_NAME);
  try {
    await cache.addAll(ASSETS_TO_CACHE);
  } catch (err) {
    console.warn('[PWA] Precaching partial fallback:', err);
    await Promise.allSettled(
      ASSETS_TO_CACHE.map(async (asset) => {
        try {
          const res = await fetch(asset);
          if (res && res.status === 200) {
            await cache.put(asset, res);
          }
        } catch (_) {}
      })
    );
  }
}

async function precacheFirebaseSdk() {
  try {
    const cache = await caches.open(FIREBASE_SDK_CACHE);
    await Promise.allSettled(
      FIREBASE_SDK_URLS.map(async (sdkUrl) => {
        const cached = await cache.match(sdkUrl);
        if (cached) return;
        let res = null;
        try {
          res = await fetch(sdkUrl, { mode: 'cors', credentials: 'omit' });
        } catch (_) {
          try {
            res = await fetch(sdkUrl, { mode: 'no-cors' });
          } catch (_err2) {}
        }
        if (isCacheableResponse(res)) {
          await cache.put(sdkUrl, res);
        }
      })
    );
  } catch (err) {
    console.warn('[PWA] Firebase SDK precache warning:', err);
  }
}

async function notifyClientsUpdateReady() {
  if (!self.clients || typeof self.clients.matchAll !== 'function') return;
  try {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    list.forEach((client) => {
      if (client && typeof client.postMessage === 'function') {
        client.postMessage({
          type: 'SW_UPDATE_READY',
          cacheName: CACHE_NAME,
          applyOnNextStart: true
        });
      }
    });
  } catch (_) {}
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    Promise.all([precacheLocalAssets(), precacheFirebaseSdk()])
  );
  // No llamar self.skipWaiting() automáticamente: evita recargar en caliente y perder edición en curso.
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.filter((key) => !VALID_CACHES.has(key)).map((key) => caches.delete(key))
      );
    }).then(() => trimCache(CACHE_NAME, MAX_APP_CACHE_ENTRIES))
  );
});

self.addEventListener('message', (event) => {
  const data = event && event.data;
  if (!data || typeof data !== 'object') return;

  // Solo activar inmediatamente bajo confirmación explícita del usuario
  if (data.action === 'applyUpdate' || (data.action === 'skipWaiting' && data.userConfirmed === true)) {
    self.skipWaiting();
    return;
  }

  // Solicitud automática al instalar: diferir hasta próximo arranque y avisar sin reload abrupto
  if (data.action === 'skipWaiting') {
    if (typeof event.waitUntil === 'function') {
      event.waitUntil(notifyClientsUpdateReady());
    } else {
      notifyClientsUpdateReady();
    }
  }
});

async function handleFirebaseSdkRequest(req) {
  const cache = await caches.open(FIREBASE_SDK_CACHE);
  const cached = await cache.match(req);
  if (cached) return cached;

  const networkResponse = await fetch(req);
  if (isCacheableResponse(networkResponse)) {
    await cache.put(req, networkResponse.clone());
  }
  return networkResponse;
}

async function handleStaleWhileRevalidate(req) {
  const cache = await caches.open(CACHE_NAME);
  const cached = (await cache.match(req)) || (await cache.match(req, { ignoreSearch: true }));

  const networkPromise = fetch(req).then(async (networkResponse) => {
    if (networkResponse && networkResponse.status === 200) {
      await cache.put(req, networkResponse.clone());
      await trimCache(CACHE_NAME, MAX_APP_CACHE_ENTRIES);
    }
    return networkResponse;
  }).catch(() => null);

  if (cached) {
    return cached;
  }
  const fresh = await networkPromise;
  if (fresh) return fresh;
  return new Response('', { status: 504, statusText: 'Offline' });
}

async function handleNavigationRequest(req) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const networkResponse = await fetch(req);
    if (networkResponse && networkResponse.status === 200) {
      await cache.put(req, networkResponse.clone());
    }
    return networkResponse;
  } catch (_) {
    return (
      (await cache.match(req)) ||
      (await cache.match(req, { ignoreSearch: true })) ||
      (await cache.match('./index.html')) ||
      (await cache.match('./'))
    );
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (!req || req.method !== 'GET') return;

  const url = req.url || '';
  if (!url.startsWith('http://') && !url.startsWith('https://')) return;

  // Cache-first seguro para SDK de Firebase (URLs versionadas e inmutables)
  if (isFirebaseSdkUrl(url)) {
    event.respondWith(handleFirebaseSdkRequest(req));
    return;
  }

  // No interceptar peticiones a la API de Gemini, OpenRouter, GitHub ni Firebase / Google APIs
  if (
    url.includes('googleapis.com') ||
    url.includes('openrouter.ai') ||
    url.includes('api.github.com') ||
    url.includes('firebaseio.com') ||
    url.includes('gstatic.com') ||
    url.includes('google.com')
  ) {
    return;
  }

  if (!isSameOriginAsset(url)) {
    return;
  }

  if (req.mode === 'navigate') {
    event.respondWith(handleNavigationRequest(req));
    return;
  }

  event.respondWith(handleStaleWhileRevalidate(req));
});

self.addEventListener('notificationclick', (event) => {
  if (event && event.notification && typeof event.notification.close === 'function') {
    event.notification.close();
  }
  if (!self.clients || typeof self.clients.matchAll !== 'function') return;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client && typeof client.focus === 'function') {
          return client.focus();
        }
      }
      if (typeof self.clients.openWindow === 'function') {
        return self.clients.openWindow('./');
      }
      return undefined;
    })
  );
});
