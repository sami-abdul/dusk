// A small client for T3's own interface: what T3's web page speaks to its server. The rig uses it
// to make threads and change their state, and the tests use it to see what T3 really holds.
import { randomUUID } from 'node:crypto';

export class T3Error extends Error {
  constructor(tag, cause) {
    super(`T3 refused ${tag}: ${JSON.stringify(cause).slice(0, 600)}`);
    this.tag = tag;
    this.cause = cause;
  }
}

export class T3Client {
  constructor(origin, token) {
    this.origin = origin;
    this.token = token;
    this.next = 0;
    this.open = new Map();
  }

  async connect() {
    const headers = { authorization: `Bearer ${this.token}`, 'x-t3-orchestration-protocol': '2' };
    const answer = await fetch(`${this.origin}/api/auth/websocket-ticket/rpc`, { method: 'POST', headers, signal: AbortSignal.timeout(10_000) });
    if (!answer.ok) throw new Error(`T3 gave no socket ticket: ${answer.status} ${(await answer.text()).slice(0, 200)}`);
    const { ticket } = await answer.json();
    const url = new URL('/ws', this.origin.replace(/^http/, 'ws'));
    url.searchParams.set('wsTicket', ticket);
    url.searchParams.set('orchestrationProtocol', '2');
    url.searchParams.set('clientSurface', 'web');
    const socket = this.socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', () => reject(new Error('T3 closed the socket.')), { once: true });
    });
    socket.addEventListener('message', ({ data }) => this.#receive(JSON.parse(data)));
    socket.addEventListener('close', () => {
      for (const entry of this.open.values()) entry.fail(new Error('T3 closed the socket.'));
      this.open.clear();
    });
    return this;
  }

  #send(frame) {
    this.socket.send(JSON.stringify(frame));
  }

  #receive(frame) {
    for (const one of Array.isArray(frame) ? frame : [frame]) {
      if (one._tag === 'Ping') this.#send({ _tag: 'Pong' });
      if (one._tag === 'Defect') for (const entry of this.open.values()) entry.fail(new Error(`T3 did not understand: ${JSON.stringify(one.defect).slice(0, 400)}`));
      const entry = this.open.get(one.requestId);
      if (!entry) continue;
      if (one._tag === 'Chunk') {
        for (const value of one.values ?? []) entry.value?.(value);
        this.#send({ _tag: 'Ack', requestId: one.requestId });
      } else if (one._tag === 'Exit') {
        this.open.delete(one.requestId);
        if (one.exit?._tag === 'Success') entry.done(one.exit.value);
        else entry.fail(new T3Error(entry.tag, one.exit?.cause ?? one.exit));
      }
    }
  }

  /** One request and its answer. */
  call(tag, payload = {}, ms = 30_000) {
    const id = String(++this.next);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.open.delete(id);
        reject(new Error(`T3 did not answer ${tag} within ${ms / 1000} seconds.`));
      }, ms);
      const settle = (finish) => (value) => {
        clearTimeout(timer);
        finish(value);
      };
      this.open.set(id, { tag, done: settle(resolve), fail: settle(reject) });
      this.#send({ _tag: 'Request', id, tag, payload, headers: [] });
    });
  }

  /** A stream. `value` gets each message; the answer stops it. */
  subscribe(tag, payload, value, failed = () => undefined) {
    const id = String(++this.next);
    this.open.set(id, { tag, value, done: () => undefined, fail: failed });
    this.#send({ _tag: 'Request', id, tag, payload, headers: [] });
    return () => {
      this.open.delete(id);
      if (this.socket.readyState === WebSocket.OPEN) this.#send({ _tag: 'Interrupt', requestId: id, interruptors: [] });
    };
  }

  /** One of T3's commands, such as `thread.create`. */
  command(command) {
    return this.call('orchestration.dispatchCommand', { commandId: randomUUID(), ...command });
  }

  /** T3's own list, with the archived threads T3 keeps apart from it. */
  async threads() {
    const [list, archived] = await Promise.all([this.list(), this.call('orchestration.getArchivedShellSnapshot', {}, 60_000)]);
    return { ...list, archivedThreads: archived.threads };
  }

  /** The first full list T3 sends to a page that opens. */
  list(options = {}) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('T3 sent no thread list.')), 60_000);
      const stop = this.subscribe('orchestration.subscribeShell', options, (item) => {
        if (item.kind !== 'snapshot' || item.resolvedRepositoryIdentityRoots) return;
        clearTimeout(timer);
        stop();
        resolve(item.snapshot);
      }, (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  thread(threadId) {
    return this.call('orchestration.getThreadProjection', {
      threadId, fields: ['messages', 'runtimeRequests', 'runs'], acceptPrunedOffWindowMessages: true, omitCheckpointFiles: true,
    });
  }

  close() {
    this.socket?.close();
  }
}
