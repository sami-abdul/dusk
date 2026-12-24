// Served as /sw.js. The build fills in the product name: see web/vite/brand-shell.ts.
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// Shown when the server does not answer: see web/shell/away.html.
const AWAY_PAGE = __AWAY_PAGE__;
// What answers in place of a stopped program: a proxy such as Tailscale Serve, or the program as it closes.
const AWAY = { 502: 'stopped', 503: 'stopped', 504: 'silent' };
// A computer that sleeps refuses nothing, and a browser waits a minute or longer for its answer.
const PATIENCE_MS = 10000;

function awayPage(why = '') {
  return new Response(AWAY_PAGE.replace('data-away=""', `data-away="${why}"`), {
    status: 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy':
        "default-src 'none'; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
    },
  });
}

// Only opening the app itself. Every other request goes to the network as if this file were not here.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.mode !== 'navigate' || request.destination !== 'document' || request.method !== 'GET') return;
  if (new URL(request.url).pathname.startsWith('/api/')) return;
  event.respondWith(
    Promise.race([
      fetch(request).then((answer) => (AWAY[answer.status] ? awayPage(AWAY[answer.status]) : answer), () => awayPage()),
      new Promise((done) => setTimeout(done, PATIENCE_MS)).then(() => awayPage('silent')),
    ])
  );
});

self.addEventListener('push', (event) => {
  if (!event.data) return;
  let data = { title: __BRAND_NAME__, body: 'An item needs your decision.', url: '/' };
  try {
    data = { ...data, ...event.data.json() };
  } catch {
    data.body = event.data.text();
  }
  const tag = data.tag || 'command-inbox';
  event.waitUntil(
    self.registration
      .showNotification(data.title, {
        body: data.body,
        tag,
        // Without this, one that comes while the last with its tag still stands takes its place in silence.
        renotify: true,
        data: { url: data.url || '/' },
        requireInteraction: false,
      })
      .then(() => tellPages({ type: 'ALERT_SHOWN', tag }))
  );
});

// A page that sent a test says when it came.
async function tellPages(message) {
  for (const page of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) page.postMessage(message);
}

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
