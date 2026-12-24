import type { IncomingMessage, ServerResponse } from 'node:http';
import { stateName } from '@dusk/shared/state-changes';
import { KnownStates } from './known-states.js';
import type { DashboardSnapshot, MaintenanceEvent, PageAlert, TimelineUpdatedEvent, WorkstreamsFoundEvent, WorkstreamsUpdatedEvent } from './types.js';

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
  workstreams_found: WorkstreamsFoundEvent;
  maintenance: MaintenanceEvent;
  alert: PageAlert;
  catalog: unknown;
}

const asMessage = (event: string, payload: unknown) => Buffer.from(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);

/** Without thread IDs, `dbChanged` means any thread may have changed. */
const anyThread = (event: TimelineUpdatedEvent) => event.dbChanged && event.threadIds.length === 0;

/** Two events of one kind as the one that says both. Of the last four kinds, the newest says all that still counts. */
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
  workstreams_found: (_older, newer) => newer,
  maintenance: (_older, newer) => newer,
  alert: (_older, newer) => newer,
  catalog: (_older, newer) => newer,
};

/** What a page is sent so that it shows the state of this name. */
interface StateMessage {
  name: string | null;
  bytes: Buffer;
}

/** What a page says when it connects. One loaded before an update of the server says nothing. */
export interface PageKnows {
  /** It can apply changes to the state it has. */
  changes?: boolean;
  /** The name of the state it has. */
  since?: unknown;
  /** For how many milliseconds the person has had it open. It connects again and again meanwhile. */
  open?: unknown;
}

/**
 * One open page. A connection that is slow, or a phone that went to sleep, holds back at most the
 * message on its way: what comes after is joined into one event of each kind, and what changed in
 * the state is put together when the connection takes it.
 */
class Page {
  /** The connection still holds something, and when it last took a part of it. */
  private busy = false;
  private movedAt = 0;
  private stateDue = false;
  private waiting: { [K in keyof LiveEvents]?: LiveEvents[K] } = {};

  /** `has` names the state the page has. */
  constructor(
    private readonly raw: ServerResponse,
    private readonly takesChanges: boolean,
    private has: string | null,
    private readonly state: (has: string | null) => StateMessage | null,
    /** Whether whoever opened the page would still be let in. */
    readonly mayStay: () => boolean,
    readonly openedAt: number
  ) {}

  /** The state as it is now, or for a busy connection, as it is once it takes more. */
  sendState(): void {
    this.stateDue = true;
    if (!this.busy) this.next();
  }

  send<K extends keyof LiveEvents>(event: K, payload: LiveEvents[K]): void {
    if (!this.busy) {
      this.write(asMessage(event, payload));
      return;
    }
    const older = this.waiting[event];
    this.waiting[event] = older === undefined ? payload : JOIN[event](older, payload);
  }

  heartbeat(): void {
    if (!this.busy) this.write(asMessage('heartbeat', { ts: new Date().toISOString() }));
    else if (performance.now() - this.movedAt > STUCK_MS) this.raw.destroy();
  }

  /** Ends the stream with a last word. A connection that still holds something back is cut, so nobody waits for it. */
  end(last?: Buffer): void {
    if (this.busy) this.raw.destroy();
    else if (!this.raw.writableEnded && !this.raw.destroyed) this.raw.end(last);
  }

  /** Hands over a message part by part, each once the connection took the one before. */
  private write(message: Buffer, at = 0): void {
    if (this.raw.writableEnded || this.raw.destroyed) return;
    this.busy = true;
    this.movedAt = performance.now();
    const rest = at + PART_BYTES;
    this.raw.write(message.subarray(at, rest), (error) => {
      if (error) return;
      if (rest < message.length) {
        this.write(message, rest);
        return;
      }
      this.busy = false;
      this.next();
    });
  }

  /**
   * The connection took everything: all that came up meanwhile goes now, so on a slow connection the
   * next long state does not keep the short events back again and again.
   */
  private next(): void {
    const messages: Buffer[] = Object.entries(this.waiting).map(([event, payload]) => asMessage(event, payload));
    this.waiting = {};
    const next = this.stateDue ? this.state(this.has) : null;
    if (next) {
      this.stateDue = false;
      if (this.takesChanges) this.has = next.name;
      messages.push(next.bytes);
    }
    if (messages.length > 0) this.write(messages.length === 1 ? messages[0] : Buffer.concat(messages));
  }
}

/**
 * The pages that are open. Nothing is built while none is. A page gets the state once and then what
 * changed since the one it has. A change reaches it within a moment, and changes that follow each
 * other closely reach it as one.
 */
export class LivePages {
  private readonly pages = new Set<Page>();
  private timer: NodeJS.Timeout | null = null;
  private sentAt = -Infinity;
  /** The state every page gets until something changes, and the bytes for each state that pages have. */
  private built: { state: DashboardSnapshot; bytes: Map<string | null, Buffer> } | null = null;
  private readonly states = new KnownStates();
  /** Called when a page opened or left. */
  onCount?: () => void;

  constructor(private readonly build: () => DashboardSnapshot) {}

  get size(): number {
    return this.pages.size;
  }

  /** Whether a page was open at this time that still is. */
  openSince(time: number): boolean {
    return [...this.pages].some((page) => page.openedAt <= time);
  }

  /** `mayStay` is the rule in front of the API, asked again about whoever opened the page. */
  open(
    req: IncomingMessage, raw: ServerResponse, { changes = false, since, open }: PageKnows = {}, mayStay: () => boolean = () => true
  ): void {
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    const openedAt = Date.now() - Math.max(0, Number(open) || 0);
    const page = new Page(raw, changes, changes && typeof since === 'string' ? since : null, this.state, mayStay, openedAt);
    const heartbeat = setInterval(() => (page.mayStay() ? page.heartbeat() : page.end()), HEARTBEAT_MS);
    const left = () => {
      clearInterval(heartbeat);
      if (!this.pages.delete(page)) return;
      this.states.touch();
      page.end();
      this.onCount?.();
    };
    this.pages.add(page);
    req.on('close', left);
    raw.on('close', left);
    raw.on('error', left);
    this.built = null;
    page.sendState();
    this.onCount?.();
  }

  /** What the pages show may have changed. */
  changed(): void {
    this.built = null;
    if (this.pages.size === 0) this.states.prune();
    if (this.pages.size === 0 || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.sentAt = performance.now();
      for (const page of this.pages) page.sendState();
    }, Math.max(JOIN_MS, this.sentAt + PACE_MS - performance.now()));
    this.timer.unref();
  }

  send<K extends keyof LiveEvents>(event: K, payload: LiveEvents[K]): void {
    for (const page of this.pages) page.send(event, payload);
  }

  /** An answer to a page that says which state it has: with only what changed in it since. */
  answer(payload: unknown, has: unknown): unknown {
    return this.states.answer(payload, has);
  }

  /** Ends the pages of everybody who would not be let in any more, such as a phone that was signed out. */
  letGo(): void {
    for (const page of this.pages) if (!page.mayStay()) page.end();
  }

  /** Ends every stream, as the server closes. `updating` says that another version starts in its place. */
  close({ updating = false } = {}): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.onCount = undefined;
    const open = [...this.pages];
    this.pages.clear();
    for (const page of open) page.end(updating ? asMessage('updating', {}) : undefined);
  }

  /** Nothing when it cannot be built: the pages stay, and get it with the next change or heartbeat. */
  private readonly state = (has: string | null): StateMessage | null => {
    try {
      // An answer brought a newer one since, and changes lead to the newest
      if (this.built?.state !== this.states.latest) this.built = null;
      this.built ??= { state: this.states.settle(this.build()), bytes: new Map() };
      const { state, bytes } = this.built;
      let message = bytes.get(has);
      if (!message) {
        const changes = this.states.since(has);
        message = changes ? asMessage('changes', changes) : bytes.get(null) ?? asMessage('snapshot', state);
        bytes.set(changes ? has : null, message);
      }
      return { name: stateName(state), bytes: message };
    } catch (err) {
      console.warn('[live] could not build the state for open pages:', err);
      return null;
    }
  };
}
