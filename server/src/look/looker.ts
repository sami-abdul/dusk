import type { Store } from '../db.js';
import type { AtOnceAnswer } from '../services/ask-at-once.js';
import type { InboxCard } from '../types.js';
import { Look, LookWaits, type LookEnd } from './look.js';
import { NoLongerAgreed, type LookPlace } from './places.js';
import type { Need, StepAnswer } from './question.js';
import type { LookResults } from './results.js';
import { holdsWord, searchWords } from './words.js';

export type LookCard = InboxCard & { threadId: string; askMessageId: string };
export interface AboutLook { key: string; workspace: string; groupId: string | null; signal: AbortSignal; stillWanted: () => boolean }

/** What a card waits for, and whether it still does: nobody answered the item, the card is open and a plan may read it. */
export interface Wanted { card: LookCard; need: Need; stillWanted: () => boolean }

export interface LookDeps {
  /** The conversation of a card, and the connected tools that may be searched for it. */
  thread: (card: LookCard) => LookPlace;
  connected: (card: InboxCard) => LookPlace[];
  /** Whether the person still lets the connected tools be searched. */
  isAgreed: () => boolean;
  ask: (prompt: string, about: AboutLook) => Promise<AtOnceAnswer<StepAnswer>>;
  /** Tests make these short. */
  now?: () => number;
  againMs?: readonly number[];
  mostInHour?: number;
}

const AT_A_TIME = 2;
/** So many looks begin in an hour and in a day, whatever each of them asks. What has no room waits for the next hour. */
const MOST = { hour: 60, day: 400 };
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
/** How long a look waits that cannot go on: after the first time, the second one, and so on. */
const AGAIN_MS = [2, 10, 30].map((minutes) => minutes * MINUTE_MS);
const COUNT_KEY = 'plan_looks_begun';

interface Entry {
  wanted: Wanted; stop: AbortController;
  /** Set once it has begun. It goes on from where it stood. */
  look?: Look; at?: string; places?: LookPlace[];
  isGoing: boolean; notBefore: number; failures: number;
  /** The messages that came since it began and can hold what it looks for. */
  news?: string[];
}

const nameOf = ({ card: { threadId, askMessageId }, need: { what, to, quote } }: Wanted) => JSON.stringify([threadId, askMessageId, what, to, quote]);

const isSameGroup = (a: LookCard, b: LookCard) => a.workspace === b.workspace && (a.groupId ?? null) === (b.groupId ?? null);

/** The line in which looks wait, two at a time. It has a stop of its own, apart from the readings of the cards. */
export class Looker {
  private readonly entries = new Map<string, Entry>();
  private timer: NodeJS.Timeout | undefined;
  private isClosed = false;

  constructor(private readonly store: Pick<Store, 'getMeta' | 'setMeta'>, private readonly results: LookResults, private readonly deps: LookDeps,
    /** A look has ended, and its result is kept. */
    private readonly ended: (card: LookCard) => void) {}

  /** Whether a result has to be looked for again: something came since that can hold it, or a tool was connected. */
  isOld(card: LookCard, need: Need): boolean {
    const known = this.results.of(card.threadId, card.askMessageId, need);
    if (!known || known.isOld) return true;
    const isWhole = known.end.is === 'found' && known.end.finished;
    return !isWhole && this.deps.connected(card).some(({ id }) => !known.places.includes(id));
  }

  /** Everything that is wanted now, the most urgent first. What is not among it any more ends. */
  want(all: readonly Wanted[]): void {
    if (this.isClosed) return;
    const names = new Map(all.map((one) => [nameOf(one), one]));
    for (const [name, entry] of this.entries) if (!names.has(name)) this.drop(name, entry);
    const before = new Map(this.entries);
    this.entries.clear();
    for (const [name, wanted] of names) {
      let known = before.get(name);
      // A look goes to the plan and the tools of the group that its card was in, so a card that moved gets a new one.
      if (known && !isSameGroup(known.wanted.card, wanted.card)) {
        known.stop.abort();
        known = undefined;
      }
      const entry = known ?? { wanted, stop: new AbortController(), isGoing: false, notBefore: 0, failures: 0 };
      this.entries.set(name, Object.assign(entry, { wanted }));
    }
    this.next();
  }

  /** A plan has just got these messages. One written since a look began, with a name of its item in it, makes another look worth it. */
  heard(card: LookCard, messages: readonly { id: string; text: string; at: string | null }[]): void {
    const newsOf = (need: Pick<Need, 'to' | 'quote'>, since: string, known: readonly string[] = []) => messages.filter(({ id, text, at }) =>
      id !== card.askMessageId && at !== null && Date.parse(at) > Date.parse(since) && !known.includes(id) && holdsName(text, need)).map(({ id }) => id);
    for (const one of this.results.all(card.threadId, card.askMessageId)) {
      const news = newsOf(one.need, one.at, one.news);
      if (news.length) this.results.outdate(one, news);
    }
    for (const entry of this.entries.values()) {
      const { wanted: { card: { threadId, askMessageId }, need }, at } = entry;
      if (at && threadId === card.threadId && askMessageId === card.askMessageId) entry.news = [...entry.news ?? [], ...newsOf(need, at, entry.news)];
    }
  }

  close(): void {
    this.isClosed = true;
    clearTimeout(this.timer);
    for (const [name, entry] of this.entries) this.drop(name, entry);
  }

  private drop(name: string, entry: Entry): void {
    entry.stop.abort();
    this.entries.delete(name);
  }

  private get now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private next(): void {
    clearTimeout(this.timer);
    if (this.isClosed) return;
    let going = [...this.entries.values()].filter(({ isGoing }) => isGoing).length;
    let wake = Infinity;
    for (const [name, entry] of this.entries) {
      if (entry.isGoing) continue;
      if (entry.notBefore > this.now) {
        wake = Math.min(wake, entry.notBefore);
        continue;
      }
      if (going >= AT_A_TIME) break;
      if (!entry.look && !this.takeTurn()) {
        wake = Math.min(wake, (Math.floor(this.now / HOUR_MS) + 1) * HOUR_MS);
        continue;
      }
      going += 1;
      entry.isGoing = true;
      void this.run(name, entry).finally(() => {
        entry.isGoing = false;
        this.next();
      });
    }
    if (wake < Infinity) this.timer = setTimeout(() => this.next(), Math.max(wake - this.now, 0) + 1).unref();
  }

  private async run(name: string, entry: Entry): Promise<void> {
    const { wanted: { card, need }, stop } = entry;
    const progress = entry.look?.progress ?? 0;
    let end: LookEnd;
    try {
      entry.look ??= this.begin(name, entry);
      end = await entry.look.run(stop.signal);
    } catch (error) {
      if (stop.signal.aborted) return;
      if (error instanceof NoLongerAgreed) {
        // It begins once more, with the conversation alone.
        entry.look = undefined;
        return;
      }
      if (!(error instanceof LookWaits)) console.warn('[look] A look could not go on:', error instanceof Error ? error.message : error);
      if ((entry.look?.progress ?? 0) > progress) entry.failures = 0;
      if (error instanceof LookWaits && !error.failed) {
        entry.notBefore = this.now + error.againMs!;
        return;
      }
      if (++entry.failures < 4) {
        const again = this.deps.againMs ?? AGAIN_MS;
        entry.notBefore = this.now + ((error instanceof LookWaits ? error.againMs : null) ?? again[Math.min(entry.failures - 1, again.length - 1)]);
        return;
      }
      const unread = error instanceof LookWaits ? error.failed! : 'This conversation';
      end = { is: 'not there', unread: [unread], searched: [], incomplete: [] };
    }
    if (stop.signal.aborted || !entry.wanted.stillWanted()) return;
    this.results.put({ threadId: card.threadId, askMessageId: card.askMessageId, need: { what: need.what, to: need.to, quote: need.quote },
      places: entry.places?.map(({ id }) => id) ?? [], at: entry.at ?? new Date(this.now).toISOString(), isOld: Boolean(entry.news?.length),
      ...(entry.failures >= 4 && { failed: true }), ...(entry.news?.length && { news: entry.news }), end }, need.besides);
    this.entries.delete(name);
    this.ended(card);
  }

  private begin(name: string, entry: Entry): Look {
    const { wanted: { card, need, stillWanted }, stop: { signal } } = entry;
    const connected = this.deps.connected(card);
    entry.places = [this.deps.thread(card), ...connected];
    entry.at = new Date(this.now).toISOString();
    entry.news = undefined;
    const before = this.results.of(card.threadId, card.askMessageId, need);
    const found = before?.end.is === 'found' ? before.end.pieces.flatMap(({ from, messageId }) => (from ? [] : [messageId])) : [];
    // Of many the newest.
    const first = [...new Set([...found, ...(before?.news ?? []).slice(-6)])];
    // What came from a connected tool goes out only as long as the person lets it.
    const isAgreed = () => !connected.length || this.deps.isAgreed();
    return new Look(need, { id: card.askMessageId, text: card.body, at: card.askCreatedAt }, entry.places, async (prompt) => {
      if (!isAgreed()) throw new NoLongerAgreed();
      const { workspace, groupId = null } = card;
      const answer = await this.deps.ask(prompt, { key: `look\n${name}\n${workspace}\n${groupId ?? ''}`, workspace, groupId, signal, stillWanted: () => stillWanted() && isAgreed() });
      if ('none' in answer && !isAgreed()) throw new NoLongerAgreed();
      return answer;
    }, undefined, first);
  }

  private takeTurn(): boolean {
    const hour = Math.floor(this.now / HOUR_MS);
    let counts: Record<string, number> = {};
    try {
      counts = Object.fromEntries(Object.entries(JSON.parse(this.store.getMeta(COUNT_KEY) ?? '{}') as Record<string, number>).filter(([one]) => Number(one) > hour - 24));
    } catch {
      // A record that nobody can read counts nothing.
    }
    if ((counts[hour] ?? 0) >= (this.deps.mostInHour ?? MOST.hour) || Object.values(counts).reduce((sum, one) => sum + one, 0) >= MOST.day) return false;
    this.store.setMeta(COUNT_KEY, JSON.stringify({ ...counts, [hour]: (counts[hour] ?? 0) + 1 }));
    return true;
  }
}

/** The names in an item: who gets it, its tickets, and each name in its words. A newer message with one of them can hold what was not there. */
export function namesIn({ to, quote }: Pick<Need, 'to' | 'quote'>): string[] {
  const inWords = [...quote.matchAll(/(?<=[\p{L}\p{N},] )\p{Lu}[\p{L}\p{M}'-]+(?![\p{L}\p{N}'-])/gu)].map(([word]) => word);
  return [...new Set([...(to ? searchWords(to) : []), ...searchWords(quote).filter((word) => /\d/.test(word) && /\p{L}|#/u.test(word)), ...inWords.flatMap(searchWords)])];
}

export const holdsName = (text: string, need: Pick<Need, 'to' | 'quote'>): boolean => namesIn(need).some((name) => holdsWord(text, name));
