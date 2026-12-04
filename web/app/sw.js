/**
 * sw.js - Service Worker para Organizador de Pastoral 2.0 (PWA en iOS y Web)
 */

const CACHE_NAME = 'pastoral-pwa-v2.7.0';
const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './styles-base.css?v=2.7.0',
  './styles.css?v=2.7.0',
  './app-core.js?v=2.7.0',
  './app.js?v=2.7.0',
  './pastoral-firebase.js?v=2.7.0',
  './pastoral-undo.js?v=2.7.0',
  './pastoral-projector.js?v=2.7.0',
  './pastoral-batch-import.js?v=2.7.0',
  './pastoral-docx.js?v=2.7.0',
  './pastoral-chat-extract.js?v=2.7.0',
  './pastoral-exports.js?v=2.7.0',
  './pastoral-idb-store.js?v=2.7.0',
  './pastoral-pwa-adapter.js?v=2.7.0',
  './markdown.js?v=2.7.0',
  './pastoral-logger.js?v=2.7.0',
  './liturgical.js?v=2.7.0',
  './song-data.js?v=2.7.0',
  './liturgical-templates.js?v=2.7.0',
  './pdf.min.js?v=2.7.0',
  './pdf.worker.min.js?v=2.7.0',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './icons/screenshot-desktop.png',
  './icons/screenshot-mobile.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ASSETS_TO_CACHE).catch((err) => {
        console.warn('[PWA] Precaching warning:', err);
      });
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.action === 'skipWaiting') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (!req || req.method !== 'GET') return;

  const url = req.url || '';
  if (!url.startsWith('http://') && !url.startsWith('https://')) return;

  // No interceptar peticiones a la API de Gemini, OpenRouter, GitHub ni Firebase / Google APIs
  if (url.includes('googleapis.com') || url.includes('openrouter.ai') || url.includes('api.github.com') || url.includes('firebaseio.com') || url.includes('gstatic.com') || url.includes('google.com')) {
    return;
  }

  // Estrategia Network-First: Siempre obtiene la versión más fresca cuando hay internet.
  // Si el usuario está offline, recurre de inmediato a la copia en caché (tolerando query string de versión).
  event.respondWith(
    fetch(req)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200) {
          const responseToCache = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(req, responseToCache);
          });
        }
        return networkResponse;
      })
      .catch(() => {
        return caches.match(req).then((cachedResponse) => {
          if (cachedResponse) return cachedResponse;
          return caches.match(req, { ignoreSearch: true }).then((looseMatch) => {
            if (looseMatch) return looseMatch;
            if (req.mode === 'navigate') {
              return caches.match('./index.html');
            }
          });
        });
      })
  );
});
