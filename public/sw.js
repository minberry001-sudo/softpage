const CACHE_NAME = 'softpage-pages-v4';
const BASE_URL = new URL('./', self.location.href);
const SHELL_ASSETS = [
  './', './index.html', './styles.css', './app.js', './browser-storage.js', './browser-parser.js',
  './manifest.json', './icon.svg', './book.pdf', './vendor/pdf.mjs', './vendor/pdf.worker.mjs',
].map((asset) => new URL(asset, BASE_URL).href);

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))));
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(BASE_URL.pathname)) return;
  event.respondWith(caches.match(event.request).then((cached) => cached || fetch(event.request).then((response) => {
    if (response.ok) caches.open(CACHE_NAME).then((cache) => cache.put(event.request, response.clone()));
    return response;
  })));
});
