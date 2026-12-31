import { asWholeText } from '@dusk/shared/long-text';
import { inOrder, partLines, type ThreadReader } from '../t3-host/conversation.js';
import type { ThreadPart } from '../t3-host/types.js';
import { withoutLongRuns } from '../long-texts.js';
import type { ThreadMessageItem } from '../types.js';
import { PlaceUnread } from './places.js';
import { readThread, type ThreadSource } from './thread.js';

export interface LinkedThread extends ThreadReader {
  /** One key per conversation, one pace for everything on the same link. */
  shared?: { cache: LinkedThreads; link: object; name: string };
  /** Fails when the thread is none for this inbox now. Without it the newest messages say so. */
  allowed?(): Promise<unknown>;
  marked(lines: ThreadMessageItem[]): ThreadMessageItem[];
}

const LETTERS = 32_000_000;
const MESSAGES = 32_000;
const MINUTE = 60_000;
const waiting = (ms: number) => new PlaceUnread('The conversation is still being read.', Math.max(1, Math.ceil(ms)));

/** Even when the trip itself takes most of the time, count it all. The rolling minute also covers slow reads whose pause was capped. */
class Pace {
  private busy = false;
  private after = 0;
  private recent: { end: number; ms: number }[] = [];

  async part(thread: LinkedThread, cursor: string | null): Promise<ThreadPart> {
    if (this.busy) throw waiting(100);
    const start = performance.now();
    if (start < this.after) throw waiting(this.after - start);
    this.recent = this.recent.filter(({ end }) => end > start - MINUTE);
    const left = Math.floor(6_000 - this.recent.reduce((sum, { ms }) => sum + ms, 0));
    // Leave enough room for a part like the last one, even when the pause had to stop at five seconds.
    if (left < Math.max(100, this.recent.at(-1)?.ms ?? 0)) throw waiting(this.recent[0].end + MINUTE - start);
    this.busy = true;
    try {
      return await thread.part(cursor, Math.min(left, 5_000));
    } finally {
      this.busy = false;
      const end = performance.now();
      const ms = Math.max(1, end - start);
      this.recent.push({ end, ms });
      this.after = end + Math.min(5_000, 9 * ms);
    }
  }

  get pause() { return this.after - performance.now(); }
}

/** Newest first. During a refresh, keep the old copy only until a part reaches it. */
class Back {
  readonly lines: ThreadMessageItem[] = [];
  readonly ids = new Set<string>();
  readonly cursors = new Set<string>();
  letters = 0;
  cut = false;
  cursor?: string | null;
  expires = 0;

  constructor(readonly link: object, public previous?: Back) {}

  add(part: ThreadPart) {
    if (part.cursor !== null && this.cursors.has(part.cursor)) throw new PlaceUnread('T3 did not give the earlier messages.');
    const lines = partLines(part).sort(inOrder).reverse();
    this.cursor = part.cursor;
    for (const line of lines) {
      if (!this.keep({ ...line, text: withoutLongRuns(asWholeText(line.text)) })) break;
    }
    // Replace the entire overlap, including any messages that disappeared or changed while the agent was writing.
    const old = this.previous;
    if (this.cursor !== null && old && lines.some(({ id }) => old.ids.has(id))) {
      const oldest = lines.at(-1)!;
      for (const one of old.lines) if (inOrder(one, oldest) < 0 && !this.keep(one)) break;
      this.cut ||= old.cut;
      this.cursor = null;
    }
    if (this.cursor !== null) {
      this.cursors.add(this.cursor);
      this.letters += this.cursor.length;
      if (this.letters > LETTERS || this.cursors.size >= MESSAGES) this.stop();
    }
    if (this.cursor === null) {
      this.previous = undefined;
      this.cursors.clear();
    }
  }

  private keep(line: ThreadMessageItem) {
    if (this.ids.has(line.id)) return true;
    const size = JSON.stringify(line).length;
    if (this.letters + size > LETTERS || this.lines.length >= MESSAGES) return this.stop();
    this.letters += size;
    this.ids.add(line.id);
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

  async read(name: string, link: object, thread: LinkedThread, signal: AbortSignal, again: boolean) {
    let back = this.byName.get(name);
    if (back?.link !== link || back.expires <= Date.now()) back = undefined;
    if (!back || (!again && back.cursor === null)) back = new Back(link, back);
    const pace = this.paces.get(link) ?? new Pace();
    this.paces.set(link, pace);
    this.keep(name, back);
    if (back.cursor !== null) {
      const part = await pace.part(thread, back.cursor ?? null);
      signal.throwIfAborted();
      back.add(part);
      this.keep(name, back);
      // Other threads waiting for this same pause get the first chance at the next part.
      if (back.cursor !== null) throw waiting(pace.pause + 10);
      await (thread.allowed ?? thread.newest)();
    }
    return back;
  }

  private keep(name: string, back: Back) {
    // A retry after a failure can be thirty minutes away.
    back.expires = Date.now() + (back.cursor === null ? 10 : 35) * MINUTE;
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
      if (back.expires <= Date.now() || ++count > 64 || letters > 4 * LETTERS || messages > 4 * MESSAGES) this.byName.delete(name);
      else next = Math.min(next, back.expires);
    }
    if (next < Infinity) this.timer = setTimeout(() => this.trim(), Math.max(1, next - Date.now())).unref();
  }
}

/** A plan never sees a partial read. Yield between parts so that unrelated looks can use either slot. */
export function linkedThread(thread: LinkedThread): ThreadSource {
  const { cache, name, link } = thread.shared ?? { cache: new LinkedThreads(), name: '', link: thread };
  const views = new WeakMap<Back, ThreadSource>();
  let begun = false;
  const from = async <T>(signal: AbortSignal, read: (one: ThreadSource) => Promise<T>): Promise<T> => {
    signal.throwIfAborted();
    await (thread.allowed ?? thread.newest)();
    signal.throwIfAborted();
    const again = begun;
    begun = true;
    const back = await cache.read(name, link, thread, signal, again);
    signal.throwIfAborted();
    let source = views.get(back);
    if (!source) {
      source = readThread(thread.marked([...back.lines].sort(inOrder)), back.cut);
      views.set(back, source);
    }
    return read(source);
  };
  return {
    find: (words, signal) => from(signal, (one) => one.find(words, signal)),
    read: (ids, signal) => from(signal, (one) => one.read(ids, signal)),
    before: (ids, signal) => from(signal, (one) => one.before(ids, signal)),
  };
}
