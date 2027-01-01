import { once } from 'node:events';
import { createServer } from 'node:http';
import { afterEach, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { callOnce } from '../t3-host/pair-client.js';
import { RpcClient } from '../t3-host/rpc-client.js';
import { onLine, SHELL } from './t3-contract.js';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0).reverse()) await stop(); });

const environmentId = 'studio';
const session = { token: 'ticket-holder', scopes: ['orchestration:operate'], expiresAt: Date.now() + 60_000 };
const update = { kind: 'thread.removed', threadId: 'old' };
const answer = { refName: 'topic' };
const chunk = (requestId: string, value: object) => ({ _tag: 'Chunk', requestId, values: [value] });
const together = (stream: string, id: string) => [
  chunk(stream, update), { _tag: 'Exit', requestId: id, exit: { _tag: 'Success', value: answer } }, { _tag: 'Pong' },
];

/** Start each stream with one message, then send the last list and close without waiting for an Ack. */
async function server(last: (stream: string, id: string) => unknown[] = together) {
  const http = createServer((req, res) => res.end(JSON.stringify(req.url === '/.well-known/t3/environment'
    ? { environmentId, label: 'Studio', platform: {}, orchestrationProtocolVersion: 2 } : { ticket: 'ticket' })));
  const sockets = new WebSocketServer({ server: http });
  const acks: string[] = [];
  const extensions: (string | undefined)[] = [];
  const closed = Promise.withResolvers<void>();
  sockets.on('connection', (socket, request) => {
    extensions.push(request.headers['sec-websocket-extensions']);
    let stream = 'other';
    socket.on('close', () => closed.resolve());
    socket.on('message', (data) => {
      const { _tag, id, tag, requestId } = JSON.parse(data.toString());
      if (_tag === 'Ack') return void acks.push(requestId);
      if (_tag !== 'Request') return;
      if (tag === 'subscribeServerConfig') return socket.send(JSON.stringify(chunk(id, { type: 'snapshot', config: {} })));
      if (tag === SHELL) {
        stream = id;
        return socket.send(JSON.stringify(chunk(id, { kind: 'snapshot', snapshot: { threads: [] } })));
      }
      socket.send(JSON.stringify(last(stream, id)));
      socket.close();
    });
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  cleanup.push(async () => {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    await new Promise<void>((resolve) => http.close(() => resolve()));
    expect(extensions).toEqual([undefined]);
  });
  const address = http.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  return { target: { origin: 'http://127.0.0.1:' + address.port, kind: 'local' as const }, acks, closed: closed.promise };
}

async function subscribed(last?: (stream: string, id: string) => unknown[]) {
  const t3 = await server(last);
  const ready = Promise.withResolvers<void>();
  const changes: unknown[] = [];
  const client = new RpcClient({
    target: t3.target, session, environmentId, owner: () => 'person', onEvent() {},
    onList(value, first) { if (!first) changes.push(value); },
    onChange(online) { if (online) ready.resolve(); },
  });
  cleanup.push(() => client.stop());
  client.start();
  await ready.promise;
  return { ...t3, client, changes };
}

it('takes the list update and the answer before the socket closes', async () => {
  const { client, changes, acks, closed } = await subscribed();
  expect(await client.branch('/work')).toBe(answer.refName);
  await closed;
  expect(changes).toEqual([update]);
  expect(acks).toEqual(['1', '2', '2']);
});

it('keeps the answer before a bad entry and ignores what follows the disconnect', async () => {
  const { client, changes } = await subscribed((stream, id) => [together(stream, id)[1], null, chunk(stream, update)]);
  expect(await client.branch('/work')).toBe(answer.refName);
  expect(changes).toEqual([]);
});

it('drops the connection before an answer after a bad entry', async () => {
  const { client, changes } = await subscribed((stream, id) => [null, ...together(stream, id)]);
  expect(await client.branch('/work')).toBeNull();
  expect(changes).toEqual([]);
});

it.each([false, true])('keeps the pairing answer before close, with a bad entry first: %s', async (bad) => {
  const { target } = await server((stream, id) => [...(bad ? [null] : []), ...together(stream, id)]);
  expect(await callOnce(target, session, environmentId, 'peerLinks.pairClient', {}, AbortSignal.timeout(3000))).toEqual({ value: answer });
});

it.each([true, false])('the contract check reads each message in order, acknowledging: %s', async (acknowledges) => {
  const { target, acks, closed } = await server();
  await onLine(target, session.token, async (line) => {
    const stream = line.request(SHELL);
    const id = line.request('vcs.refreshStatus');
    expect(await line.exit(id)).toEqual({ _tag: 'Success', value: answer });
    await line.until('the close', () => line.closed);
    expect(line.frames.slice(1)).toEqual(together(stream, id));
    await closed;
    expect(acks).toEqual(acknowledges ? [stream, stream] : []);
  }, { acknowledges });
});
