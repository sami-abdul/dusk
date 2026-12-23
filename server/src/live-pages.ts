import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DashboardSnapshot, TimelineUpdatedEvent, WorkstreamsUpdatedEvent } from './types.js';

/** A change waits this long for others to join it. */
const JOIN_MS = 80;
/** While things keep changing, a page gets a new state at most this often. */
const PACE_MS = 1_000;
const HEARTBEAT_MS = 15_000;
/** A page whose connection took nothing for this long is let go. It connects again when it is back. */
const STUCK_MS = 60_000;
/** Long messages go out in parts of this many bytes, so a slow connection still shows that it moves. */
const PART_BYTES = 64 * 1024;

/** What a page can hear besides the state. */
interface LiveEvents {
  timeline_updated: TimelineUpdatedEvent;
  workstreams_updated: WorkstreamsUpdatedEvent;
  catalog: unknown;
}

const asMessage = (event: string, payload: unknown) => Buffer.from(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);

/** Without thread IDs, `dbChanged` means any thread may have changed. */
const anyThread = (event: TimelineUpdatedEvent) => event.dbChanged && event.threadIds.length === 0;

/** Two events of one kind as the one that says both. The newest catalog says everything the older one did. */
const JOIN: { [K in keyof LiveEvents]: (older: LiveEvents[K], newer: LiveEvents[K]) => LiveEvents[K] } = {
  timeline_updated: (older, newer) => ({
    threadIds: anyThread(older) || anyThread(newer) ? [] : [...new Set([...older.threadIds, ...newer.threadIds])],
    dbChanged: older.dbChanged || newer.dbChanged,
    updatedAt: newer.updatedAt,
  }),
  workstreams_updated: (older, newer) => ({
    changed: [...new Map([...older.changed, ...newer.changed].map((row) => [row.id, row])).values()],
    syncedAt: newer.syncedAt,
    ...(older.reload || newer.reload ? { reload: true } : {}),
    ...(older.disconnected || newer.disconnected
      ? { disconnected: [...new Set([...older.disconnected ?? [], ...newer.disconnected ?? []])] } : {}),
  }),
  catalog: (_older, newer) => newer,
};

/**
 * One open page. A connection that is slow, or a phone that went to sleep, holds back at most the
 * message on its way: what comes after is joined into one event of each kind, and the state is built
 * when the connection takes it.
 */
class Page {
  /** Parts handed to the connection that it has not taken yet, and when it last took one. */
  private pending = 0;
  private movedAt = 0;
  private stateDue = false;
  private readonly waiting: { [K in keyof LiveEvents]?: LiveEvents[K] } = {};

  constructor(private readonly raw: ServerResponse, private readonly state: () => Buffer) {}

  /** The state for everyone, or for a busy connection, the state as it is once it takes more. */
  sendState(message?: Buffer): void {
    if (this.pending > 0) this.stateDue = true;
    else this.write(message ?? this.state());
  }

  send<K extends keyof LiveEvents>(event: K, payload: LiveEvents[K]): void {
    if (this.pending === 0) {
      this.write(asMessage(event, payload));
      return;
    }
    const older = this.waiting[event];
    this.waiting[event] = older === undefined ? payload : JOIN[event](older, payload);
  }

  heartbeat(): void {
    if (this.pending === 0) this.write(asMessage('heartbeat', { ts: new Date().toISOString() }));
    else if (performance.now() - this.movedAt > STUCK_MS) this.raw.destroy();
  }

  /** Ends the stream. A connection that still holds something back is cut, so nobody waits for it. */
  end(): void {
    if (this.pending > 0) this.raw.destroy();
    else if (!this.raw.writableEnded && !this.raw.destroyed) this.raw.end();
  }

  private write(message: Buffer): void {
    if (this.raw.writableEnded || this.raw.destroyed) return;
    this.movedAt = performance.now();
    for (let at = 0; at < message.length; at += PART_BYTES) {
      this.pending += 1;
      this.raw.write(message.subarray(at, at + PART_BYTES), (error) => {
        this.pending -= 1;
        this.movedAt = performance.now();
        if (!error && this.pending === 0) this.next();
      });
    }
  }

  /** The connection took everything: what came up meanwhile goes now. */
  private next(): void {
    if (this.stateDue) {
      this.stateDue = false;
      this.write(this.state());
      return;
    }
    for (const event of Object.keys(this.waiting) as (keyof LiveEvents)[]) {
      const payload = this.waiting[event];
      delete this.waiting[event];
      this.write(asMessage(event, payload));
      return;
    }
  }
}

/**
 * The pages that are open. Nothing is built while none is. A change reaches them within a moment,
 * changes that follow each other closely reach them as one, and every page gets the same bytes.
 */
export class LivePages {
  private readonly pages = new Set<Page>();
  private timer: NodeJS.Timeout | null = null;
  private sentAt = -Infinity;
  /** Called when a page opened or left. */
  onCount?: () => void;

  constructor(private readonly build: () => DashboardSnapshot) {}

  get size(): number {
    return this.pages.size;
  }

  open(req: IncomingMessage, raw: ServerResponse): void {
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    const page = new Page(raw, this.state);
    const heartbeat = setInterval(() => page.heartbeat(), HEARTBEAT_MS);
    const left = () => {
      clearInterval(heartbeat);
      if (!this.pages.delete(page)) return;
      page.end();
      this.onCount?.();
    };
    this.pages.add(page);
    req.on('close', left);
    raw.on('close', left);
    raw.on('error', left);
    page.sendState();
    this.onCount?.();
  }

  /** What the pages show may have changed. */
  changed(): void {
    if (this.pages.size === 0 || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.pages.size === 0) return;
      this.sentAt = performance.now();
      try {
        const message = this.state();
        for (const page of this.pages) page.sendState(message);
      } catch (err) {
        console.warn('[live] could not build the state for open pages:', err);
      }
    }, Math.max(JOIN_MS, this.sentAt + PACE_MS - performance.now()));
    this.timer.unref();
  }

  send<K extends keyof LiveEvents>(event: K, payload: LiveEvents[K]): void {
    for (const page of this.pages) page.send(event, payload);
  }

  /** Ends every stream, as the server closes. */
  close(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const page of [...this.pages]) page.end();
  }

  private readonly state = (): Buffer => asMessage('snapshot', this.build());
}
