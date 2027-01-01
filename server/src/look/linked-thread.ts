import { shownText } from '../shown-text.js';
import { asWholeText } from '@dusk/shared/long-text';
import { inOrder, partLines, type ThreadReader } from '../t3-host/conversation.js';
import { HostError, type ThreadPart } from '../t3-host/types.js';
import { withoutLongRuns } from '../long-texts.js';
import type { ThreadMessageItem } from '../types.js';
import { PlaceUnread, ThreadWaits } from './places.js';
import { readThread, type ThreadSource } from './thread.js';

export interface LinkedThread extends ThreadReader {
  /** One key per conversation, one pace for everything on the same link. */
  shared?: { cache: LinkedThreads; link: object; name: string };
  /** Fails when the thread is none for this inbox now. Without it the newest messages say so. */
  allowed?(): Promise<void | 'unlisted'>;
  newest(ms?: number): ReturnType<ThreadReader['newest']>;
  online?(): boolean;
  /** Whether the list changed during the first walk, even if the page cannot trust the stream. */
  counter?(): number | undefined;
  marked(lines: ThreadMessageItem[]): ThreadMessageItem[];
}

const LETTERS = 32_000_000;
const MESSAGES = 32_000;
const MINUTE = 60_000;

/** A slow request gets the full twenty seconds, then the same ninefold pause as a fast one. */
class Pace {
  private busy = false;
  private after = 0;

  async request<T>(read: (ms: number) => Promise<T>): Promise<T> {
    if (this.busy) throw new ThreadWaits(100);
    if (this.pause > 0) throw new ThreadWaits(this.pause);
    this.busy = true;
    const start = performance.now();
    try {
      return await read(20_000);
    } finally {
      this.busy = false;
      const end = performance.now();
      this.after = end + 9 * (end - start);
    }
  }

  get pause() { return this.after - performance.now(); }
}

/** Newest first. During a refresh, keep the old copy only until a part reaches it. */
class Back {
  readonly lines: ThreadMessageItem[] = [];
  readonly sizes = new Map<string, number>();
  readonly cursors = new Set<string>();
  letters = 0;
  cut = false;
  cursor?: string | null;
  expires = 0;
  activeUntil = 0;
  counter?: number;
  checkedUntil = 0;

  previous?: Pick<Back, 'lines' | 'sizes' | 'letters' | 'cut'>;
  constructor(readonly link: object, old?: Back) {
    if (old) this.previous = { lines: old.lines, sizes: old.sizes, letters: old.letters, cut: old.cut };
  }

  add(part: ThreadPart) {
    if (part.cursor !== null && this.cursors.has(part.cursor)) throw new PlaceUnread('T3 did not give the earlier messages.');
    const lines = [...partLines(part), ...part.entries.flatMap((entry) => shownText(entry) ?? [])].sort(inOrder).reverse();
    this.cursor = part.cursor;
    for (const line of lines) {
      if (!this.keep({ ...line, text: withoutLongRuns(asWholeText(line.text)) })) break;
    }
    // Replace the entire overlap, including any messages that disappeared or changed while the agent was writing.
    const old = this.previous;
    if (this.cursor !== null && old && lines.some(({ id }) => old.sizes.has(id))) {
      const oldest = lines.at(-1)!;
      for (const one of old.lines) if (inOrder(one, oldest) < 0 && !this.keep(one, old.sizes.get(one.id))) break;
      this.cut ||= old.cut;
      this.cursor = null;
    }
    if (this.cursor !== null) {
      this.cursors.add(this.cursor);
      this.letters += this.cursor.length;
      if (this.lines.length >= MESSAGES || this.letters >= LETTERS || this.cursors.size >= MESSAGES) this.stop();
    }
    // A full conversation still has room for new messages. Let go of the oldest as new parts arrive.
    if (this.cursor !== null && old) {
      while (old.lines.length && (this.letters + old.letters > LETTERS || this.lines.length + old.lines.length > MESSAGES)) {
        const last = old.lines.pop()!;
        old.letters -= old.sizes.get(last.id)!;
        old.sizes.delete(last.id);
        old.cut = true;
      }
    }
    if (this.cursor === null) {
      this.previous = undefined;
      this.cursors.clear();
    }
  }

  private keep(line: ThreadMessageItem, size = JSON.stringify(line).length) {
    if (this.sizes.has(line.id)) return true;
    if (this.letters + size > LETTERS || this.lines.length >= MESSAGES) return this.stop();
    this.letters += size;
    this.sizes.set(line.id, size);
    this.lines.push(line);
    return true;
  }

  private stop() {
    this.cut = true;
    this.cursor = null;
    return false;
  }
}

/** One per inbox. Count unfinished reads and the previous messages of a refresh too. */
export class LinkedThreads {
  private readonly byName = new Map<string, Back>();
  private readonly paces = new WeakMap<object, Pace>();
  private timer?: NodeJS.Timeout;

  close() {
    clearTimeout(this.timer);
    this.byName.clear();
  }

  async allowed(name: string, thread: LinkedThread) {
    try {
      return await thread.allowed?.();
    } catch (error) {
      this.byName.delete(name);
      throw error;
    }
  }

  async read(name: string, link: object, thread: LinkedThread, signal: AbortSignal, look: { begun: boolean }) {
    const listed = await this.allowed(name, thread);
    if (thread.online?.() === false) throw new ThreadWaits(30_000);
    signal.throwIfAborted();
    let back = this.byName.get(name);
    if (back?.link !== link || back.expires <= Date.now()) back = undefined;
    const pace = this.paces.get(link) ?? new Pace();
    this.paces.set(link, pace);
    if (!back || (!look.begun && back.cursor === null)) back = new Back(link, back);

    // Reserve room for two growing conversations per link. Starting more could evict the first parts before anyone finishes.
    if (back.cursor !== null && back.activeUntil <= Date.now()) {
      const active = [...this.byName.values()].filter((one) => one.link === link && one.activeUntil > Date.now());
      if (active.length >= 2) throw new ThreadWaits(1_000);
    }
    look.begun = true;
    this.keep(name, back);
    if (back.cursor !== null) back.activeUntil = Date.now() + 65_000;
    try {
      // Keep the permission for at least the pause itself. A refusal in the list always wins.
      if ((!thread.allowed || listed === 'unlisted') && back.checkedUntil <= Date.now()) {
        await pace.request((ms) => thread.newest(ms));
        back.checkedUntil = Date.now() + Math.max(65_000, pace.pause + 5_000);
        await this.allowed(name, thread);
        signal.throwIfAborted();
      }
      if (back.cursor !== null) {
        if (back.cursor === undefined && !back.previous) back.counter = thread.counter?.();
        const cursor = back.cursor ?? null;
        // Every deferred part also carries commands. After four, ask for messages alone.
        const withShown = back.cursors.size < 4;
        const part = await pace.request((ms) => thread.part(cursor, ms, withShown));
        signal.throwIfAborted();
        back.add(part);
        // An agent can write while a long conversation is on the way. Refresh once, even if it keeps writing.
        if (back.cursor === null && back.counter !== undefined && back.counter !== thread.counter?.() && !back.previous) {
          back = new Back(link, back);
          back.activeUntil = Date.now() + 65_000;
        }
        this.keep(name, back);
        // Other threads waiting for this same pause get the first chance at the next part.
        if (back.cursor !== null) throw new ThreadWaits(pace.pause + 10, true);
        back.activeUntil = 0;
        if (await this.allowed(name, thread) === 'unlisted' && back.checkedUntil <= Date.now()) throw new ThreadWaits(pace.pause);
        if (thread.online?.() === false) throw new ThreadWaits(30_000);
      }
      return back;
    } catch (error) {
      if (error instanceof HostError && error.status === 403) this.byName.delete(name);
      back.activeUntil = error instanceof ThreadWaits && back.cursor !== null ? Date.now() + Math.max(65_000, pace.pause + 5_000) : 0;
      if (thread.online?.() === false) throw new ThreadWaits(30_000);
      throw error;
    }
  }

  private keep(name: string, back: Back) {
    back.expires = Date.now() + (back.cursor === null ? 60 : 75) * MINUTE;
    this.byName.delete(name);
    this.byName.set(name, back);
    this.trim();
  }

  private trim() {
    clearTimeout(this.timer);
    let next = Infinity, letters = 0, messages = 0, count = 0;
    for (const [name, back] of [...this.byName].reverse()) {
      letters += back.letters + (back.previous?.letters ?? 0);
      messages += back.lines.length + (back.previous?.lines.length ?? 0);
      if (back.expires <= Date.now() || ++count > 64 || letters > 2 * LETTERS || messages > 2 * MESSAGES) this.byName.delete(name);
      else next = Math.min(next, back.expires);
    }
    if (next < Infinity) this.timer = setTimeout(() => this.trim(), Math.max(1, next - Date.now())).unref();
  }
}

/** A plan never sees a partial read. Yield between parts so that unrelated looks can use either slot. */
export function linkedThread(thread: LinkedThread): ThreadSource {
  const { cache, name, link } = thread.shared ?? { cache: new LinkedThreads(), name: '', link: thread };
  const views = new WeakMap<Back, ThreadSource>();
  const look = { begun: false };
  let active: Back | undefined;
  const view = (back: Back) => {
    let source = views.get(back);
    if (!source) {
      source = readThread(thread.marked([...back.lines].sort(inOrder)), back.cut);
      views.set(back, source);
    }
    return source;
  };
  const from = async <T>(signal: AbortSignal, read: (one: ThreadSource) => Promise<T>): Promise<T> => {
    signal.throwIfAborted();
    if (active) {
      const listed = await cache.allowed(name, thread);
      if (listed === 'unlisted' && !active.checkedUntil) throw new ThreadWaits(1);
    }
    const back = active ?? await cache.read(name, link, thread, signal, look);
    signal.throwIfAborted();
    return read(view(back));
  };
  return {
    async prepare(signal) {
      const back = await cache.read(name, link, thread, signal, look);
      signal.throwIfAborted();
      // Take the copy before a concurrent refresh can replace the old messages.
      view(back);
      active = back;
      return (finished) => {
        if (!finished) {
          // The next run may come hours later. Read back from the newest part to this copy before using it.
          look.begun = false;
          back.expires = Date.now() + 75 * MINUTE;
        }
        active = undefined;
      };
    },
    find: (words, signal) => from(signal, (one) => one.find(words, signal)),
    read: (ids, signal) => from(signal, (one) => one.read(ids, signal)),
    before: (ids, signal) => from(signal, (one) => one.before(ids, signal)),
  };
}
