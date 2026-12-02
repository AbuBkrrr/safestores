// Keeps DiiL Autos opening with no internet: the app's own files are saved
// the first time they load. Data goes through the app's own offline store.
const CACHE = 'diil-v4';
// '/' is the public landing page; the staff app's page is kept as '/app-shell'.
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/manifest.webmanifest', '/icon.svg']).then(() => fetch('/home').then((r) => r.ok && c.put('/app-shell', r))))); });
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/') || u.pathname.startsWith('/download/')) return;
  if (e.request.mode === 'navigate') {
    const key = u.pathname === '/' ? '/landing' : '/app-shell';
    e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(key, copy)); } return r; })
      .catch(() => caches.match(key).then((hit) => hit || caches.match('/app-shell'))));
    return;
  }
  e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); } return r; })));
});

// Alerts that arrive even when the app is closed or the phone is locked.
self.addEventListener('push', (e) => {
  let d = {}; try { d = e.data.json(); } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'DiiL Autos', {
    body: d.body || '', icon: '/icon.svg', badge: '/icon.svg', tag: d.tag || 'diil', renotify: true,
    requireInteraction: true, // stays on the screen until someone taps it
    vibrate: [600, 200, 600, 200, 600, 200, 1000], data: { url: d.url || '/' },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const w = list.find((c) => new URL(c.url).origin === location.origin);
    if (w) { w.navigate(url).catch(() => {}); return w.focus(); }
    return self.clients.openWindow(url);
  }));
});
