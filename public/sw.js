/* Telesure WACRM service worker (R5 M2): push notifications only.
 * Nothing is cached, so no customer data is stored on the device. */

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { title: 'Telesure WACRM', body: event.data ? event.data.text() : '' };
  }
  const title = data.title || 'Telesure WACRM';
  const url = typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/inbox';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      // Skip the alert when that chat is already open on a focused screen.
      if (data.conversationId) {
        const open = windows.some(
          (w) => w.focused && w.url.includes('/inbox') && w.url.includes(encodeURIComponent(data.conversationId)),
        );
        if (open) return undefined;
      }
      return self.registration.showNotification(title, {
        body: data.body || '',
        tag: data.tag || undefined,
        renotify: Boolean(data.tag),
        icon: '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
        data: { url },
      });
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/inbox';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      for (const w of windows) {
        if (new URL(w.url).origin === self.location.origin && 'focus' in w) {
          return w.navigate(url).then((c) => (c || w).focus());
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
