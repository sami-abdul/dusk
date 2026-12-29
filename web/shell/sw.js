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

const ALERT_BURST_MS = 10000;
let rangAt = 0;
let lastTurn = Promise.resolve();

// An alert has a sound only where the server says so, and several at once ring once. A device that slept gets its
// alerts late, so it asks whether the card still waits. Without an answer in time it rings.
async function rings({ silent, cardId }) {
  if (silent !== false || Date.now() - rangAt < ALERT_BURST_MS) return false;
  try {
    const said = await fetch(`/api/push/may-ring?card=${encodeURIComponent(cardId)}`, { signal: AbortSignal.timeout(1500) });
    if ((await said.json()).ring === false) return false;
  } catch {
    // It rings. A failure that left here would keep back this alert and all after it.
  }
  rangAt = Date.now();
  return true;
}

self.addEventListener('push', (event) => {
  if (!event.data) return;
  let data = { title: __BRAND_NAME__, body: 'An item needs your decision.', url: '/' };
  try {
    data = { ...data, ...event.data.json() };
  } catch {
    data.body = event.data.text();
  }
  const tag = data.tag || 'command-inbox';
  // One after the other, or two that come at once would both ring.
  const turn = (lastTurn = lastTurn.then(() => rings(data)));
  event.waitUntil(
    turn
      .then((loud) =>
        self.registration.showNotification(data.title, {
          body: data.body,
          tag,
          // Without this, one that comes while the last with its tag still stands takes its place unseen.
          renotify: true,
          // Always said outright: where nothing is said, Safari on a Mac shows it without a sound and others with one.
          silent: !loud,
          data: { url: data.url || '/' },
          requireInteraction: false,
        })
      )
      .then(() => Promise.all([tellPages({ type: 'ALERT_SHOWN', tag }), tellServer(data.shown)]))
  );
});

// The page in T3's window waits for this and tells the person itself where it does not come.
async function tellServer(word) {
  if (typeof word !== 'string') return;
  try {
    await fetch('/api/push/shown', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ word }) });
  } catch {
    // Then the person hears of it twice.
  }
}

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
