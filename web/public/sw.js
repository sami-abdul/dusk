self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  if (!event.data) return;
  let data = { title: 'Command Inbox', body: 'An item needs your decision.', url: '/' };
  try {
    data = { ...data, ...event.data.json() };
  } catch {
    data.body = event.data.text();
  }
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      tag: data.tag || 'command-inbox',
      data: { url: data.url || '/' },
      requireInteraction: false,
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windowClients) => {
      for (const client of windowClients) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          await client.focus();
          try {
            // Route in-place without calling client.navigate(), which would hard-reload an
            // already responsive app and interrupt in-flight sends or queued replies.
            client.postMessage({ type: 'OPEN_CARD_URL', url: targetUrl });
            return;
          } catch {
            // Fall through to openWindow if the client could not receive the message.
          }
        }
      }
      return self.clients.openWindow(targetUrl);
    })
  );
});
