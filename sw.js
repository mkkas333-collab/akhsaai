/* عامل الخدمة: يجعل التطبيق يعمل دون إنترنت ويجلب آخر تحديث عند الاتصال.
   عند كل تحديث للتطبيق: غيّر رقم VERSION ليظهر للمستخدم تنبيه «وصل تحديث». */
const VERSION = 'v1.5.0';
const CACHE = 'akhsaai-' + VERSION;
const SHELL = ['./', 'index.html', 'app.css', 'app.js', 'drawers.js', 'sync.js', 'import.js', 'vendor/xlsx.full.min.js', 'ai.js', 'vendor/anthropic-sdk.min.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('akhsaai-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin) {
    // الشبكة أولًا ليصل كل تعديل فورًا، ثم النسخة المحفوظة إن لم يتوفر إنترنت
    e.respondWith(fetch(req, { cache: 'no-cache' }).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('index.html'))));
  } else if (url.host.includes('fonts.googleapis.com') || url.host.includes('fonts.gstatic.com')) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      const copy = res.clone(); caches.open('akhsaai-fonts').then((c) => c.put(req, copy)); return res;
    })));
  }
});
