// Served as /sw.js. The build fills in the product name: see web/vite/brand-shell.ts.
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  if (!event.data) return;
  let data = { title: __BRAND_NAME__, body: 'An item needs your decision.', url: '/' };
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

function sendOpenCardWithAck(client, targetUrl, timeoutMs = 450) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      done(Boolean(event.data && event.data.ok));
    };
    try {
      client.postMessage({ type: 'OPEN_CARD_URL', url: targetUrl }, [channel.port2]);
    } catch {
      clearTimeout(timer);
      done(false);
    }
  });
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windowClients) => {
      for (const client of windowClients) {
        if (!client.url.startsWith(self.location.origin) || !('focus' in client)) continue;
        let pathname = '/';
        try {
          pathname = new URL(client.url).pathname;
        } catch {
          continue;
        }
        // Only target the app's own page (not API/media tabs lacking the app listener).
        if (pathname !== '/' && pathname !== '/index.html') continue;
        const acked = await sendOpenCardWithAck(client, targetUrl);
        if (acked) {
          await client.focus();
          return;
        }
      }
      return self.clients.openWindow(targetUrl);
    })
  );
});
