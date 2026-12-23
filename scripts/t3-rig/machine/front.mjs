// What stands in front of a machine's programs, inside its container.
//
// T3 is reached over https on two kinds of address: Tailscale Serve and T3 Connect. Both end the
// TLS connection themselves and pass the request on to T3 over the loopback, so this does the same,
// with a certificate from the rig's own authority. It also lets the rig's door reach Dusk, which
// listens on the loopback alone, as on a normal install.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Transform, pipeline } from 'node:stream';
import './idle.mjs';

const { t3Port, doorAddress, duskPort } = JSON.parse(process.env.RIG_FRONT);

/** Kilobytes a second that leave this machine over https, or 0 for no limit. `slow` in the rig sets it. */
let limit = 0;
setInterval(() => {
  try {
    limit = Number(fs.readFileSync('/rig-agent/slow', 'utf8')) || 0;
  } catch {
    limit = 0;
  }
}, 300);
/** When the line is free again. All connections share it, so the limit is the machine's and not each one's. */
let free = 0;
const slowLine = () => new Transform({
  async transform(chunk, _encoding, done) {
    for (let at = 0; at < chunk.length;) {
      const piece = chunk.subarray(at, at + (limit ? Math.max(256, limit * 100) : chunk.length));
      this.push(piece);
      at += piece.length;
      if (limit) {
        free = Math.max(Date.now(), free) + piece.length / limit;
        await new Promise((resolve) => setTimeout(resolve, free - Date.now()));
      }
    }
    done();
  },
});

/** An alert Dusk hands to a browser's push service, whose name leads here. It is kept as it came, encrypted. */
function keepAlert(req, res) {
  const parts = [];
  req.on('data', (part) => parts.push(part));
  req.on('end', () => {
    const file = `/rig-agent/alerts/${Date.now()}-${randomUUID()}`;
    fs.mkdirSync('/rig-agent/alerts', { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), body: Buffer.concat(parts).toString('base64') }));
    fs.renameSync(file, `${file}.json`);
    res.writeHead(201).end();
  });
}

function pass(req, res) {
  if (req.headers.host?.endsWith('.push.services.mozilla.com')) return keepAlert(req, res);
  const upstream = http.request({
    host: '127.0.0.1', port: t3Port, method: req.method, path: req.url,
    headers: { ...req.headers, 'x-forwarded-proto': 'https', 'x-forwarded-host': req.headers.host ?? '', 'x-forwarded-for': req.socket.remoteAddress ?? '' },
  }, (answer) => {
    res.writeHead(answer.statusCode ?? 502, answer.rawHeaders);
    // Ends the client's connection too when T3 stops halfway through an answer.
    pipeline(answer, slowLine(), res, () => undefined);
  });
  // T3 is stopped or starting: the proxies in front of a real T3 answer 502 then.
  upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  // The client went away: T3 must not go on answering it.
  res.on('close', () => { if (!res.writableFinished) upstream.destroy(); });
  req.pipe(upstream);
}

const front = https.createServer({ key: fs.readFileSync('/rig-tls/key.pem'), cert: fs.readFileSync('/rig-tls/cert.pem') }, pass);
front.on('upgrade', (req, socket, head) => {
  const upstream = net.connect(t3Port, '127.0.0.1', () => {
    const headers = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) headers.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${headers.join('\r\n')}\r\nX-Forwarded-Proto: https\r\n\r\n`);
    if (head.length) upstream.write(head);
    socket.pipe(upstream).pipe(slowLine()).pipe(socket);
  });
  const end = () => { socket.destroy(); upstream.destroy(); };
  // T3 is stopped: the same 502 as for any other request.
  upstream.on('error', () => (upstream.connecting || !upstream.bytesWritten
    ? socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n') : end()));
  socket.on('error', end);
  socket.on('close', end);
});
front.on('clientError', (_error, socket) => socket.destroy());
front.listen(443, '0.0.0.0');

if (duskPort) {
  net.createServer((socket) => {
    const upstream = net.connect(duskPort, '127.0.0.1');
    socket.pipe(upstream).pipe(socket);
    const end = () => { socket.destroy(); upstream.destroy(); };
    socket.on('error', end).on('close', end);
    // Not on its 'close': the pipe ends the socket then, after the last bytes have left.
    upstream.on('error', end);
  }).listen(duskPort, doorAddress);
}
