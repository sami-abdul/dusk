/** A made-up page of Dusk that speaks with T3's window as the real one does, and does only what it is told. */
import http from 'node:http';

/** The address where a build looks for Dusk when nobody named another one. */
export const PORT = 8470;
const PAGE = `<!doctype html><meta charset="utf-8"><title>Made up</title><body style="font:16px system-ui;padding:2rem">A made-up page
<script>
  const from = 'command-inbox:';
  window.heard = [];
  window.tell = (name, more) => parent.postMessage({ type: from + name, ...more }, 't3code://app');
  addEventListener('message', ({ data, origin, source }) => {
    if (source !== parent || origin !== 't3code://app' || !String(data?.type).startsWith(from)) return;
    heard.push(data);
    if (data.type === from + 'there') tell('here', { can: ['places', 'count', 'notices', 'look', 'open'] });
  });
  tell('here', { can: ['places', 'count', 'notices', 'look', 'open'] });
</script>`;

export function madeUpPage() {
  const server = http.createServer((request, answer) => {
    const isPage = new URL(request.url, 'http://x').pathname === '/';
    answer.writeHead(isPage ? 200 : 204, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': 'frame-ancestors t3code://app' }).end(isPage ? PAGE : undefined);
  });
  return new Promise((resolve, reject) => server.once('error', reject).listen(PORT, '127.0.0.1', () => resolve(server)));
}
