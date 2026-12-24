import { sha1Hex, type ClosedByWords, type StoredAnsweredDecisionsState } from '@dusk/shared/decisions';
import type { Store } from '../db.js';
import { keeping } from '../long-texts.js';
import { extractDecisionProgress } from '../services/decisions.js';
import { closedByThread, linkedSource } from '../t3-host/linked-source.js';
import type { InboxCard } from '../types.js';
import { answerQuestion, beginning, checked, itemsOf, ownWords, safeWords, type AnswerQuestion, type AnswerReading, type AskItem } from './question.js';
import { AnswerReadings, type Reading, type Verdict } from './readings.js';

/** What a person wrote to the agent, as T3 holds it. `text` as T3 shows it, with the line above it that is none of theirs. */
export interface PersonsWords {
  messageId: string;
  text: string;
  at: string;
}

/** The ask as `closingCard` files it, in both readers of T3. */
export type OpenAsk = Pick<InboxCard, 'threadId' | 'askMessageId' | 'kind' | 'items' | 'summary' | 'body' | 'recommendedDefault' | 'workspace'>;

export interface WordsRead {
  /**
   * By the ID of the message. `read`: a plan read it, so the word rules pass over it. `wait`: a plan reads it now, ten
   * seconds at most, so they pass over it too, and the ask stays open. `rules`: no plan can, or it takes too long, and the
   * word rules decide.
   */
  words: Map<string, 'read' | 'wait' | 'rules'>;
  /** What is settled so far, for `metadata.answeredDecisions` of this ask, or null. */
  answered: (StoredAnsweredDecisionsState & { revisions: Record<string, string> }) | null;
  /** Nothing of the ask is open any more. For `metadata.closedByWords`. */
  closed: ClosedByWords | null;
}

/** What says whose text goes out, and whether anybody still needs the answer. */
export interface AboutReading {
  key: string;
  workspace: string;
  groupId: string | null;
  stillWanted: () => boolean;
}

export interface AnswerReaderDeps {
  store: Store;
  /** Reads one message. Null when no plan can, or when its answer does not hold. */
  read: (question: AnswerQuestion, signal: AbortSignal, about: AboutReading) => Promise<AnswerReading | null>;
  /** Whether a plan may be asked at all. While none may, every answer is left to the word rules at once. */
  canRead: () => boolean;
  /** Something is new in a thread: the pages get it, and the reader of T3 it came from looks at the thread again. */
  changed: (threadId: string) => void;
  /** A card closed by the person's words, so its ask on a paired link closes too. */
  answered: (card: InboxCard) => void;
  /** Whether an answer to this card is on its way. What the person does there comes first. */
  isBusy: (cardId: string) => boolean;
  /** How long the word rules wait for a plan. Tests make it short. */
  waitMs?: number;
}

/** Words that Dusk sends for a card. */
export interface WordsOnTheirWay {
  /** A plan reads them and several items are open, so the card stays open until it has said which of them they settle. */
  keepsOpen: boolean;
  /** T3 has them, under this ID, and `at` is when they went out. */
  sent: (messageId: string, at: string) => void;
  /** The send is over. Words that nobody got settle nothing. */
  over: () => void;
}

/** What the word rules do with words that Dusk sends: whether they close the card, and how. */
export interface WordRule {
  closes: boolean;
  close: (messageId: string, at: string) => void;
}

/** After this the word rules decide, as they do without a plan. An answer that comes later still counts. */
const WAIT_MS = 10_000;
/** After this nobody waits for an answer any more. */
const GIVE_UP_MS = 45_000;
/** Older words are left to the rules: whoever wrote them has seen since what became of them. */
const OLDEST_MS = 12 * 3_600_000;
/** From when on messages are read. What was written before this version is left to the rules. */
const SINCE_KEY = 'answers_read_since';
/** How much of the person's words a card keeps. */
const KEPT_WORDS = 500;
/** How much of an earlier message is of use for a later one, and how many of a thread are kept. */
const REMEMBERED = { length: 2_000, messages: 8 };
/** How many messages to one agent are read in an hour. The others leave room for all other threads. */
const MOST_IN_HOUR = 30;
/** How soon a reading looks again whether the answer on its way has arrived. */
const BUSY_MS = 50;

/** One message that a plan reads now. */
interface Going {
  threadId: string;
  /** Null until T3 has it. */
  messageId: string | null;
  text: string;
  wordsHash: string;
  /** When the person wrote them, and when they went out, which is later for words that waited for a connection. */
  writtenAt: string;
  sentAt: string;
  since: string;
  /** The asks it is read for: the one that was put to the plan, and a newer one that repeats its items. */
  asks: Map<string, OpenAsk>;
  /** What is known without the plan: what the person pressed, and what other words had settled before. */
  known: Reading['items'];
  question: AnswerQuestion;
  items: readonly AskItem[];
  isLate: boolean;
  /** The person opened its card again. */
  isUndone: boolean;
  /** Written after other words had closed the card already. Only a question back opens it again. */
  isMore: boolean;
  /**
   * What the word rules do with it, for words that Dusk sends. Null for words from T3: there the reader of T3 has its own.
   * `waits`: they were held back while several items were open.
   */
  byRule: WordRule & { done: boolean; waits: boolean } | null;
  stop: AbortController;
  timers: NodeJS.Timeout[];
  ended: { items: Record<string, Verdict>; asksBack: boolean } | 'none' | null;
}

/** What a card takes from a message that was read. */
type Said = Pick<Going, 'messageId' | 'text' | 'writtenAt' | 'sentAt' | 'byRule'>;

/** What the person wrote to an agent, or pressed on one of its cards. */
interface Remembered {
  id: string;
  text: string;
  /** When they did. T3 has a later time for what waited for a connection. */
  at: number;
  /** The asks it counts for, by their message. */
  asks: Set<string | null>;
  isPress: boolean;
}

const nameOf = (...ids: string[]) => ids.join('\n');
/** Stands for what a plan does not get to see, or for what a reader of T3 has hidden already. */
const HIDDEN = /\S*\[(?:masked:[\w-]+|link|redacted|code|left out)\]\S*/g;
/**
 * Tells an edited message from one that is only shown in another way. Each reader of T3 hides keys and codes by rules of its
 * own, and Dusk knows what it sent without any of them. So what a plan does not get to see makes no difference.
 */
const hashOf = keeping((text: string) => sha1Hex(safeWords(ownWords(text)).replace(HIDDEN, '…').replace(/\s+/g, ' ')).slice(0, 16));
/** The person's words as a card keeps them. */
const keptWords = (text: string) => safeWords(beginning(ownWords(text), REMEMBERED.length)).slice(0, KEPT_WORDS);

/** What was read of a message whose whole text is not at hand any more. */
const quotesOf = (items: Reading['items']) => [...new Set(Object.values(items).map((verdict) => verdict.words).filter(Boolean))].join(' ');

/** The words that closed a card, while nothing else has moved it since. */
export const closedByWords = ({ metadata }: Pick<InboxCard, 'metadata'>) => metadata.closedByWords as ClosedByWords | undefined;

/**
 * Reads what a person writes to an agent that waits for them, and folds in Dusk what their words settle. The picked plan
 * says which open items a message answers. Until it has, for ten seconds at most, and whenever none can, the word rules
 * decide as before. A reading presses nothing and sends nothing.
 */
export class AnswerReader {
  private readonly going = new Set<Going>();
  /** What no plan could read. It is not asked again, and the word rules decide. */
  private readonly leftToRules = new Set<string>();
  /** Asks that a reader of T3 found together with an answer, and since when they wait for their card. */
  private readonly unfiled = new Map<string, number>();
  /** When a plan was asked about each thread in the last hour. */
  private readonly askedAt = new Map<string, number[]>();
  /** Whether a plan could be asked when that was last looked up, and until when that holds. */
  private asked = { can: false, until: 0 };
  /** The last words to each agent since the start, oldest first: a second message often goes on from the first. */
  private readonly lastWords = new Map<string, Remembered[]>();
  /** Threads with something new, until `changed` has heard of them. */
  private readonly news = new Set<string>();
  private readonly readings: AnswerReadings;
  /** Since when messages are read, in milliseconds. One from before is as it was. */
  readonly from: number;
  private readonly waitMs: number;

  constructor(private readonly deps: AnswerReaderDeps) {
    this.readings = new AnswerReadings(deps.store.db);
    this.readings.prune();
    this.waitMs = deps.waitMs ?? WAIT_MS;
    const since = deps.store.getMeta(SINCE_KEY) ?? new Date().toISOString();
    deps.store.setMeta(SINCE_KEY, since);
    this.from = Date.parse(since);
  }

  close() {
    for (const one of this.going) this.end(one);
    this.news.clear();
  }

  /** Says that something is new in a thread, once what runs now is over: a reader of T3 may be in the middle of it. */
  private tell(threadId: string) {
    if (!this.news.size) {
      setImmediate(() => {
        const threads = [...this.news];
        this.news.clear();
        for (const one of threads) this.deps.changed(one);
      });
    }
    this.news.add(threadId);
  }

  /**
   * Whether an answer to this ask can be read at all. A question of T3 itself has a form of its own, a draft of a message to
   * somebody has the button that says it went out, and a run that failed without a word to the person asks nothing.
   */
  private isAnswerable(ask: OpenAsk & { metadata?: InboxCard['metadata'] }): boolean {
    return Boolean(ask.threadId && ask.askMessageId) && ask.kind !== 'outbound_draft' && !ask.metadata?.t3RuntimeRequest &&
      (ask.kind !== 'failed_run' || ask.items.length > 0);
  }

  /** Whether a plan may read an answer to this ask now. */
  isReadable(ask: OpenAsk & { metadata?: InboxCard['metadata'] }): boolean {
    if (!this.isAnswerable(ask)) return false;
    // A reader of T3 asks for every open ask, one after the other.
    if (performance.now() >= this.asked.until) this.asked = { can: this.deps.canRead(), until: performance.now() + 500 };
    return this.asked.can;
  }

  /** Since when a plan reads words for this card, or is about to, while the word rules wait for it. */
  readingOf({ status, threadId, askMessageId }: Pick<InboxCard, 'status' | 'threadId' | 'askMessageId'>): { since: string } | undefined {
    if (status !== 'open' || !threadId || !askMessageId) return undefined;
    const since = [...this.going].filter((one) => !one.isLate && !one.isUndone && one.threadId === threadId && one.asks.has(askMessageId))
      .map((one) => one.since).sort()[0];
    if (since) return { since };
    const unfiled = this.unfiled.get(nameOf(threadId, askMessageId));
    return unfiled !== undefined && Date.now() - unfiled < this.waitMs ? { since: new Date(unfiled).toISOString() } : undefined;
  }

  // ---- Words that Dusk sends ----

  /** How many items of a card are open. A card with several never closes by the word rules while a plan can read. */
  openCount(card: InboxCard): number {
    const { items } = extractDecisionProgress(card);
    return itemsOf(card).filter((item) => !items[item.index]).length;
  }

  /**
   * Has a plan read words that go out for a card now, and that the person wrote at `writtenAt`. When none can, the word rules
   * decide at once. `rule` is what they say, and `close` closes the card their way. With at most one open item that has
   * happened by the time the plan answers.
   */
  begin(card: InboxCard, text: string, writtenAt: string, rule: WordRule): WordsOnTheirWay {
    const one = this.isReadable(card) ? this.start(card, { messageId: null, text, at: writtenAt }, rule) : null;
    const keepsOpen = one !== null && this.openCount(card) > 1;
    if (one) one.byRule!.waits = keepsOpen;
    return {
      keepsOpen,
      sent: (messageId, at) => {
        this.remember(card, { messageId, text, at: writtenAt });
        if (!one) return;
        one.messageId = messageId;
        one.sentAt = at;
        if (!keepsOpen) one.byRule!.done = rule.closes;
        if (one.isLate) this.useRule(one);
        this.settleIfRead(one);
      },
      over: () => {
        if (one?.messageId === null) this.end(one);
      },
    };
  }

  /** T3 has what the person pressed on a card at `at`, under this ID. */
  notePress(card: InboxCard, messageId: string, text: string, at: string): void {
    this.remember(card, { messageId, text, at }, true);
  }

  /**
   * The last thing the person wrote to the agent about the ask of this card after `at`, or null for nothing. It can be empty,
   * when only its time is known. An answer from before it that waited for a connection must not get to the agent last. A press
   * says which items it is for, so it counts `withPresses` alone.
   */
  writtenSince({ threadId, askMessageId = null, metadata, resolvedAt }: InboxCard, at: number, withPresses: boolean): string | null {
    const all = (this.lastWords.get(threadId ?? '') ?? []).filter((one) => one.asks.has(askMessageId) && (withPresses || !one.isPress))
      .map((one) => ({ id: one.id, at: one.at, text: one.text }));
    const isNew = (id: string | undefined) => all.every((one) => one.id !== id);
    // After a start of this server only what was read is still there, and what closed the card.
    for (const { messageId: id, writtenAt, items, state } of this.readings.ofAsk(threadId ?? '', askMessageId ?? '')) {
      if (state !== 'gone' && isNew(id)) all.push({ id, at: Date.parse(writtenAt), text: quotesOf(items) });
    }
    const by = closedByWords({ metadata });
    if (by && isNew(by.said)) all.push({ id: by.said ?? '', at: Date.parse(resolvedAt ?? by.at), text: by.words });
    const last = all.filter((one) => one.at > at).sort((a, b) => a.at - b.at).at(-1);
    return last ? keptWords(last.text) : null;
  }

  /** Whether a plan has read a message for this ask, or reads it now. */
  hasRead({ threadId, askMessageId }: InboxCard, messageId: string): boolean {
    if (!threadId || !askMessageId) return false;
    return this.readings.get(threadId, messageId, askMessageId) !== null ||
      [...this.going].some((one) => one.threadId === threadId && one.messageId === messageId && one.asks.has(askMessageId));
  }

  // ---- Words that a reader of T3 found ----

  /**
   * What the person's words settle in an ask, as far as it is known. `words` are the messages that count for it, oldest
   * first: each one after it, and each one before it that the agent had not read when it wrote the ask. Starts the reading
   * of a message that nobody has read.
   */
  look(ask: OpenAsk, words: readonly PersonsWords[]): WordsRead {
    const how: WordsRead['words'] = new Map();
    const read: Reading[] = [];
    const [only, ...others] = itemsOf(ask);
    for (const one of words) {
      this.remember(ask, one);
      // What was read counts, also while no plan can be asked, such as right after a start.
      const mayAsk = Date.parse(one.at) >= this.from && this.isReadable(ask);
      if (!this.isAnswerable(ask) || !(mayAsk || this.readings.has(ask.threadId!, one.messageId))) {
        how.set(one.messageId, 'rules');
        continue;
      }
      const known = this.known(ask, one);
      const reading = 'state' in known ? known : null;
      // With one item the word rules had their say already, and an unsure plan does not take it back.
      const isUnsure = !others.length && reading?.state === 'read' && reading.items[only.mark]?.settled === 'unsure';
      if (reading) read.push(reading);
      how.set(one.messageId, isUnsure ? 'rules' : 'state' in known ? 'read' : mayAsk ? this.follow(ask, one, known.said) : 'rules');
    }
    return { words: how, ...this.sum(ask, read) };
  }

  /** Whether anything that the person wrote in this thread was read, or is kept as gone. */
  knows(threadId: string): boolean {
    return this.readings.hasAny(threadId);
  }

  /** The messages that were read for an ask, or are kept as gone, with when the person wrote each. */
  readFor(threadId: string, askMessageId: string): Pick<Reading, 'messageId' | 'writtenAt'>[] {
    return this.readings.hasAny(threadId) ? this.readings.ofAsk(threadId, askMessageId) : [];
  }

  /** Whether the agent never got this message, as a reader of T3 said last. */
  isGone(threadId: string, messageId: string): boolean {
    return this.readings.hasAny(threadId) && this.readings.ofMessage(threadId, messageId).some(({ state }) => state === 'gone');
  }

  /**
   * The message was taken out of T3's queue, or its run ended before the agent had it. What it settled is open again.
   * `closed` is an ask that it had closed without a plan. That is kept too, for when T3 does not list its run any more.
   */
  gone(threadId: string, messageId: string, closed?: Pick<Reading, 'askMessageId' | 'writtenAt'>): void {
    for (const one of this.going) if (one.threadId === threadId && one.messageId === messageId) this.end(one);
    const known = this.readings.has(threadId, messageId) ? this.readings.ofMessage(threadId, messageId) : [];
    if (closed && !known.some((reading) => reading.askMessageId === closed.askMessageId)) {
      this.readings.put({ ...closed, threadId, messageId, wordsHash: '', items: {}, state: 'gone' });
    }
    const read = known.filter((reading) => reading.state === 'read');
    if (!read.length) return;
    this.readings.mark(threadId, messageId, 'gone');
    let changed = false;
    for (const { askMessageId } of read) {
      const card = this.cardOf(threadId, askMessageId);
      if (card) changed = this.withdraw(card, messageId, true) || changed;
    }
    if (changed) this.tell(threadId);
  }

  /** The agent has these messages. What one settled that was gone counts again: it went from the queue into the run under way. */
  reached(threadId: string, messageIds: readonly string[]): void {
    for (const messageId of this.readings.hasAny(threadId) ? messageIds : []) {
      if (!this.isGone(threadId, messageId)) continue;
      this.readings.mark(threadId, messageId, 'read');
      for (const reading of this.readings.ofMessage(threadId, messageId)) this.settleAgain(reading);
      this.tell(threadId);
    }
  }

  /**
   * The person opened a card again, and `before` is how it was closed. What their last words settled is open too, and
   * those words do not settle it once more.
   */
  takenBack({ id, threadId, askMessageId, metadata }: InboxCard): void {
    if (!threadId || !askMessageId) return;
    for (const one of this.going) if (one.threadId === threadId && one.asks.has(askMessageId)) one.isUndone = true;
    const said = closedByWords({ metadata })?.said;
    if (!said) return;
    this.readings.mark(threadId, said, 'undone');
    const card = this.deps.store.getCardById(id);
    if (card?.askMessageId === askMessageId) this.withdraw(card, said, false);
  }

  // ---- What is known ----

  /**
   * What a message says of this ask, if it was read for it, or for other asks with the same items. Otherwise `said` is what
   * is known of some of them.
   */
  private known(ask: OpenAsk, { messageId, text, at }: PersonsWords): Reading | { said: Reading['items'] } {
    const [threadId, askMessageId] = [ask.threadId!, ask.askMessageId!];
    const wordsHash = hashOf(text);
    let before = this.readings.ofMessage(threadId, messageId);
    if (before.some((reading) => reading.wordsHash !== wordsHash)) {
      // The person edited it while it waited in the queue, so it is another message.
      this.gone(threadId, messageId);
      this.readings.forget(threadId, messageId);
      this.lastWords.set(threadId, this.lastWords.get(threadId)?.filter(({ id }) => id !== messageId) ?? []);
      this.remember(ask, { messageId, text, at });
      before = [];
    } else if (before.some((reading) => reading.state === 'gone')) {
      this.reached(threadId, [messageId]);
      before = this.readings.ofMessage(threadId, messageId);
    }
    const same = before.find((reading) => reading.askMessageId === askMessageId);
    if (same) return same;
    // Words that the person took back settle nothing in an ask that repeats those items either.
    const said = Object.assign({}, this.pressed(threadId, messageId), ...before.map(({ state, items }) => (state === 'read' ? items
      : Object.fromEntries(Object.keys(items).map((mark) => [mark, { settled: 'no', words: '' }]))))) as Reading['items'];
    const marks = itemsOf(ask).map((item) => item.mark);
    if (!marks.every((mark) => said[mark])) return { said };
    const items = Object.fromEntries(marks.map((mark) => [mark, said[mark]]));
    const reading: Reading = { threadId, messageId, askMessageId, wordsHash, items, writtenAt: at, state: 'read' };
    this.readings.put(reading);
    return reading;
  }

  /**
   * What the person pressed, or wrote before a plan could read it, when they answered a card of an earlier ask with this
   * message. The agent may ask it once more before it gets that far.
   */
  private pressed(threadId: string, messageId: string): Reading['items'] {
    const reply = this.deps.store.replyByMessage(threadId, messageId);
    const card = reply?.cardId ? this.deps.store.getCardById(reply.cardId) : null;
    if (!reply || !card || (card.askMessageId ?? null) !== reply.askMessageId) return {};
    const { items } = extractDecisionProgress(card);
    const closedIt = card.status === 'done' && card.resolvedAt === reply.sentAt;
    const all = itemsOf(card);
    const said: Reading['items'] = {};
    for (const { index, mark } of all) {
      const entry = items[index];
      if (entry?.by === 'words') continue;
      // The choices of a press are written down right before it goes out.
      const early = entry ? Date.parse(reply.sentAt) - Date.parse(entry.answeredAt) : NaN;
      if (entry && early > -1_000 && early < 120_000) said[mark] = { settled: 'yes', words: entry.text, choice: entry.choice };
      else if (!entry && closedIt) said[mark] = { settled: 'yes', words: card.resolutionNote ?? '', choice: 'override' };
    }
    // A press says nothing of the other items on its card.
    if (Object.keys(said).length) for (const { mark } of all) said[mark] ??= { settled: 'no', words: '' };
    return said;
  }

  /** Adds up what the messages settle. The first one that settles an item counts. */
  private sum(ask: OpenAsk, read: readonly Reading[]): Pick<WordsRead, 'answered' | 'closed'> {
    const items: StoredAnsweredDecisionsState['items'] = {};
    const revisions: Record<string, string> = {};
    let last: Reading | null = null;
    const all = itemsOf(ask);
    const settled = new Set<number>();
    for (const reading of read) {
      if (reading.state !== 'read') continue;
      for (const { index, number, mark } of all) {
        const verdict = reading.items[mark];
        if (verdict?.settled !== 'yes' || settled.has(index)) continue;
        settled.add(index);
        last = reading;
        if (!ask.items.length) continue;
        items[index] = { choice: verdict.choice ?? 'override', text: verdict.words, answeredAt: reading.writtenAt, itemHash: mark, itemNumber: number,
          ...(verdict.choice ? {} : { by: 'words' as const }), said: reading.messageId };
        revisions[index] = reading.writtenAt;
      }
    }
    if (!last) return { answered: null, closed: null };
    return {
      answered: ask.items.length ? { askMessageId: ask.askMessageId ?? null, items, revisions } : null,
      closed: settled.size === all.length ? { at: last.writtenAt, words: this.shown(last), said: last.messageId } : null,
    };
  }

  /** The words of a message as its card keeps them: all that was read of it, or what was pressed. */
  private shown({ threadId, messageId, items }: Reading): string {
    const whole = this.lastWords.get(threadId)?.find((one) => one.id === messageId)?.text;
    return whole ? keptWords(whole) : quotesOf(items).slice(0, KEPT_WORDS);
  }

  private remember({ threadId, askMessageId }: Pick<OpenAsk, 'threadId' | 'askMessageId'>, { messageId: id, text, at }: PersonsWords, isPress = false) {
    if (!threadId) return;
    const words = this.lastWords.get(threadId) ?? [];
    const time = Date.parse(at) || 0;
    const known = words.find((one) => one.id === id);
    if (known) {
      known.asks.add(askMessageId ?? null);
      // T3 can show what Dusk sent before it has told Dusk so, and dates it later than the person.
      known.at = Math.min(known.at, time);
      return;
    }
    // A reader of T3 comes with every old message again, on each pass.
    if (words.length === REMEMBERED.messages && time <= words[0].at) return;
    const one: Remembered = { id, text: beginning(ownWords(text), REMEMBERED.length), at: time, asks: new Set([askMessageId ?? null]), isPress };
    this.lastWords.delete(threadId);
    this.lastWords.set(threadId, [...words, one].sort((a, b) => a.at - b.at).slice(-REMEMBERED.messages));
    if (this.lastWords.size > 300) this.lastWords.delete(this.lastWords.keys().next().value!);
  }

  // ---- Asking a plan ----

  /** Joins a reading of this message that goes on, or starts one. */
  private follow(ask: OpenAsk, words: PersonsWords, known: Reading['items']): 'wait' | 'rules' {
    const [threadId, askMessageId] = [ask.threadId!, ask.askMessageId!];
    // With one item the word rules close at once, as without a plan. It opens again when the plan says that nothing is settled.
    const waiting = (one: Going) => (one.isLate || itemsOf(ask).length === 1 ? 'rules' : 'wait');
    const wordsHash = hashOf(words.text);
    for (const one of this.going) {
      // T3 can show what Dusk sent before it has told Dusk so.
      const isSame = one.messageId === null ? one.wordsHash === wordsHash : one.messageId === words.messageId;
      if (one.threadId !== threadId || !isSame) continue;
      if (one.asks.has(askMessageId)) return waiting(one);
      const marks = new Set([...one.asks.values()].flatMap((other) => itemsOf(other).map((item) => item.mark)));
      if (!itemsOf(ask).every((item) => marks.has(item.mark))) continue;
      one.asks.set(askMessageId, ask);
      return waiting(one);
    }
    const name = nameOf(threadId, words.messageId, askMessageId) + wordsHash;
    if (this.leftToRules.has(name)) return 'rules';
    if (Date.now() - Date.parse(words.at) > OLDEST_MS) return 'rules';
    const card = this.cardOf(threadId, askMessageId);
    if (!card) return itemsOf(ask).length > 1 && this.waitsForCard(threadId, askMessageId) ? 'wait' : 'rules';
    this.unfiled.delete(nameOf(threadId, askMessageId));
    // Nobody waits for it on a card that is off the list.
    if (card.status !== 'open' && card.status !== 'snoozed') return 'rules';
    const one = this.start(ask, words, null, known);
    if (!one) this.leaveToRules(name);
    return one ? waiting(one) : 'rules';
  }

  private cardOf(threadId: string, askMessageId: string): InboxCard | null {
    const card = this.deps.store.getCardByAsk(threadId, askMessageId);
    return card?.askMessageId === askMessageId ? card : null;
  }

  /**
   * The group of a card says whether a plan may read it. So an ask that was answered before it had one stays open until the
   * next look at the thread, and until then nobody is told of it. An ask that gets no card is left to the rules.
   */
  private waitsForCard(threadId: string, askMessageId: string): boolean {
    const name = nameOf(threadId, askMessageId);
    const since = this.unfiled.get(name);
    if (since !== undefined) return Date.now() - since < this.waitMs;
    if (this.unfiled.size > 300) this.unfiled.delete(this.unfiled.keys().next().value!);
    this.unfiled.set(name, Date.now());
    this.tell(threadId);
    return true;
  }

  private leaveToRules(name: string) {
    if (this.leftToRules.size > 2_000) this.leftToRules.clear();
    this.leftToRules.add(name);
  }

  private hasRoom(threadId: string): boolean {
    const times = (this.askedAt.get(threadId) ?? []).filter((at) => Date.now() - at < 3_600_000);
    if (times.length >= MOST_IN_HOUR) return false;
    this.askedAt.delete(threadId);
    this.askedAt.set(threadId, [...times, Date.now()]);
    if (this.askedAt.size > 300) this.askedAt.delete(this.askedAt.keys().next().value!);
    return true;
  }

  private start(ask: OpenAsk, { messageId, text, at }: { messageId: string | null; text: string; at: string },
    rule: WordRule | null, known: Reading['items'] = {}): Going | null {
    const threadId = ask.threadId!;
    const askMessageId = ask.askMessageId!;
    const card = this.cardOf(threadId, askMessageId);
    if (!card) return null;
    const { workspace, groupId = null } = card;
    const progress = extractDecisionProgress(card).items;
    // A second message to a card that words had closed is about what they settled, and never about what was pressed.
    const isMore = rule !== null && card.status === 'done';
    const items = itemsOf(ask).filter(({ index, mark }) => !known[mark] && (!progress[index] || (isMore && progress[index].by === 'words')));
    const written = Date.parse(at);
    const before = (this.lastWords.get(threadId) ?? []).filter((one) => one.id !== messageId && !one.isPress && one.at <= written).map((one) => one.text);
    // Words that Dusk sends were written on this very card. In T3 they can be for what the agent asked last.
    const later = rule ? [] : this.deps.store.asksAfter(card, at);
    const question = answerQuestion(items, ask.body, before, ownWords(text), later);
    if (!question || !this.hasRoom(threadId)) return null;
    const one: Going = {
      threadId, messageId, text, wordsHash: hashOf(text), writtenAt: at, sentAt: at, since: new Date().toISOString(), asks: new Map([[askMessageId, ask]]),
      known, question, items, isLate: false, isUndone: false, isMore,
      byRule: rule && { ...rule, done: false, waits: false }, stop: new AbortController(), timers: [], ended: null,
    };
    this.going.add(one);
    const about: AboutReading = {
      key: `answer:${nameOf(threadId, messageId ?? one.since + text, askMessageId)}`,
      workspace, groupId,
      stillWanted: () => {
        const now = this.cardOf(threadId, askMessageId);
        // A plan may read it where it was, and nobody knows that yet of where it is now.
        if (!now || (now.groupId ?? null) !== groupId || now.workspace !== workspace || !this.going.has(one) || one.isUndone) return false;
        if (now.status === 'open' || now.status === 'snoozed') return true;
        // The person closed the card meanwhile, or pressed the last button on it.
        return one.isMore ? closedByWords(now) !== undefined : this.isClosedByRule(one, now);
      },
    };
    const after = (ms: number, then: () => void) => {
      const timer = setTimeout(then, ms);
      timer.unref();
      one.timers.push(timer);
    };
    after(this.waitMs, () => this.late(one));
    after(GIVE_UP_MS, () => one.stop.abort());
    void this.deps.read(question, one.stop.signal, about).catch(() => null).then((reading) => {
      if (!this.going.has(one)) return;
      const said = reading && checked(question, reading);
      one.ended = said ? {
        items: { ...known, ...Object.fromEntries(items.map((item) => [item.mark, said.get(item.number)!])) }, asksBack: reading.asksBack,
      } : 'none';
      this.settleIfRead(one);
    });
    return one;
  }

  /** Ends a reading, whatever became of it. */
  private end(one: Going) {
    one.timers.forEach(clearTimeout);
    this.going.delete(one);
    one.stop.abort();
  }

  /** The plan takes too long, or cannot: the word rules decide now, as they do without one. */
  private late(one: Going) {
    if (one.isLate) return;
    one.isLate = true;
    this.useRule(one);
    this.tell(one.threadId);
  }

  private useRule(one: Going) {
    const { byRule, messageId } = one;
    if (!byRule || byRule.done || !byRule.closes || messageId === null || one.isUndone) return;
    byRule.done = true;
    byRule.close(messageId, one.sentAt);
    // The person pressed send a while ago, so the card says which words close it now, and the page offers Undo.
    for (const card of byRule.waits ? this.cardsOf(one) : []) {
      if (card.status !== 'done' || card.resolvedAt !== one.sentAt) continue;
      const by: ClosedByWords = { at: new Date().toISOString(), words: keptWords(one.text), said: messageId };
      this.deps.store.updateCardMetadata(card.id, { ...card.metadata, closedByWords: by });
    }
  }

  /** The cards that show an ask of this message now. */
  private cardsOf(one: Going): InboxCard[] {
    return [...one.asks.keys()].map((askMessageId) => this.cardOf(one.threadId, askMessageId)).filter((card) => card !== null);
  }

  /** Writes down what a reading said, once T3 has the words too, and nothing else is on its way for the card. */
  private settleIfRead(one: Going) {
    if (one.ended === null || one.messageId === null || !this.going.has(one)) return;
    const { threadId, messageId, ended } = one;
    const cards = this.cardsOf(one);
    if (cards.some((card) => this.deps.isBusy(card.id))) {
      one.timers.push(setTimeout(() => this.settleIfRead(one), BUSY_MS).unref());
      return;
    }
    this.end(one);
    if (ended === 'none') {
      for (const askMessageId of one.asks.keys()) this.leaveToRules(nameOf(threadId, messageId, askMessageId) + one.wordsHash);
      one.isLate = true;
      this.useRule(one);
    } else {
      const state = one.isUndone ? 'undone' : 'read';
      for (const [askMessageId, ask] of one.asks) {
        // What was settled before this message is no part of it.
        const items = Object.fromEntries(itemsOf(ask).map(({ mark }) => [mark, ended.items[mark] ?? { settled: 'no' as const, words: '' }]));
        this.readings.put({ threadId, messageId, askMessageId, wordsHash: one.wordsHash, items, writtenAt: one.writtenAt, state });
      }
      if (state === 'read') for (const card of cards) (one.isMore ? this.reconsider(card, one, ended) : this.settle(card, one, ended.items));
    }
    this.tell(threadId);
  }

  // ---- What it does to the card ----

  /** Whether the word rules, here or in a reader of T3, closed this card by the very words that are read. */
  private isClosedByRule(one: Said, card: InboxCard): boolean {
    if (card.status !== 'done') return false;
    if (one.byRule?.done) return true;
    return card.resolutionNote === 'answered_in_t3' || closedByThread(card)?.note === 'answered_in_t3';
  }

  /** The same for a message whose reading counts once more. */
  private settleAgain({ threadId, messageId, askMessageId, items, writtenAt }: Reading) {
    const card = this.cardOf(threadId, askMessageId);
    const text = this.lastWords.get(threadId)?.find((one) => one.id === messageId)?.text ?? quotesOf(items);
    if (card) this.settle(card, { messageId, text, writtenAt, sentAt: writtenAt, byRule: null }, items);
  }

  private settle(card: InboxCard, one: Said, said: Record<string, Verdict>) {
    if (card.metadata.t3RuntimeRequest) return;
    const wasClosed = this.isClosedByRule(one, card);
    if (!wasClosed && card.status !== 'open' && card.status !== 'snoozed') return;
    const { items } = extractDecisionProgress(card);
    const open = itemsOf(card).filter((item) => !items[item.index]);
    const settled = open.filter((item) => said[item.mark]?.settled === 'yes');
    const isAll = settled.length === open.length;
    // The rules closed its only item. The plan has to be sure that nothing was settled to open it again.
    const stands = wasClosed && open.length === 1 && said[open[0].mark]?.settled !== 'no';
    if (!isAll && stands) return;
    if (!settled.length && !wasClosed) return;
    this.write(card, one, settled.map((item) => ({ ...item, words: said[item.mark].words })), isAll ? 'close' : wasClosed ? 'open' : null);
  }

  /** The person wrote on after their words had closed the card. An item they ask something back about is open again. */
  private reconsider(card: InboxCard, one: Going, { items, asksBack }: { items: Record<string, Verdict>; asksBack: boolean }) {
    const open = asksBack ? one.items.filter((item) => items[item.mark]?.settled === 'no') : [];
    if (!open.length || card.status !== 'done') return;
    const { store } = this.deps;
    const progress = extractDecisionProgress(card);
    for (const { index } of open) {
      delete progress.items[index];
      delete progress.revisions[index];
    }
    const marks = new Set(open.map((item) => item.mark));
    const said = closedByWords(card)?.said;
    const { closedByWords: _, ...metadata } = card.metadata;
    store.transaction(() => {
      // What had settled them before counts no more, also when the word rules had closed the card with it.
      if (said) store.replyLeavesOpen(card.threadId!, said, card.askMessageId!);
      for (const reading of this.readings.ofAsk(card.threadId!, card.askMessageId!)) {
        const items = Object.entries(reading.items).map(([mark, verdict]) => [mark, marks.has(mark) ? { settled: 'no' as const, words: '' } : verdict]);
        this.readings.put({ ...reading, items: Object.fromEntries(items) });
        store.replyLeavesOpen(reading.threadId, reading.messageId, card.askMessageId!);
      }
      this.openAgain(card);
      store.updateCardMetadata(card.id, { ...metadata, ...(card.items.length ? { answeredDecisions: progress } : {}) });
      store.reconcileWorkstreamsFromOpenCards();
    });
  }

  /** Folds the items that are settled, and closes the card with the last of them, or opens one that the rules had closed. */
  private write(card: InboxCard, one: Said, settled: (AskItem & { words: string })[], then: 'close' | 'open' | null) {
    const { store } = this.deps;
    const messageId = one.messageId!;
    const progress = extractDecisionProgress(card);
    // When they answered is when they wrote it, and what a press is held against. An item never goes back to an earlier answer.
    const newest = Math.max(0, ...settled.map((item) => Date.parse(progress.revisions[item.index] ?? '') || 0));
    const at = new Date(Math.max(Date.parse(one.writtenAt), newest + 1)).toISOString();
    for (const { index, number, mark, words } of card.items.length ? settled : []) {
      progress.items[index] = { choice: 'override', text: words, answeredAt: at, itemHash: mark, itemNumber: number, by: 'words', said: messageId };
      progress.revisions[index] = at;
      if (progress.legacyPending) progress.legacyPending = progress.legacyPending.filter((pending) => pending !== index);
    }
    const words = keptWords(one.text);
    const { closedByWords: _, ...metadata } = card.metadata;
    store.transaction(() => {
      // While something is open, T3's own list must not take this message for the whole answer.
      store.replyLeavesOpen(card.threadId!, messageId, then === 'close' ? null : card.askMessageId ?? null);
      if (then === 'close' && card.status !== 'done') {
        store.updateCardStatus(card.id, 'done', {
          resolutionNote: card.kind === 'auth_grant' ? 'operator_confirmed' : words.slice(0, 140), resolvedAt: one.sentAt,
        });
      }
      if (then === 'open') this.openAgain(card);
      store.updateCardMetadata(card.id, {
        ...metadata, ...(card.items.length && settled.length ? { answeredDecisions: progress } : {}),
        ...(then === 'close' ? { closedByWords: { at: new Date().toISOString(), words, said: messageId } satisfies ClosedByWords } : {}),
      });
      store.reconcileWorkstreamsFromOpenCards();
      if (then || settled.length) {
        const title = store.getCardById(card.id)?.title ?? card.title;
        store.recordAudit({
          action: 'answer_read', targetType: 'card', targetId: card.id,
          summary: then === 'close' ? `Closed by what you wrote: ${card.title}` : settled.length ? `Your words settled ${settled.length} of ${this.openCount(card)}: ${card.title}`
            : `Open again, your words left it open: ${title}`,
          detail: card.kind === 'auth_grant' ? null : words.slice(0, 240),
        });
      }
    });
    if (then === 'close') this.deps.answered(card);
  }

  /** The card of a paired link comes back with its ask, once the link has weighed the thread anew. */
  private openAgain(card: InboxCard) {
    if (linkedSource(card)) return;
    this.deps.store.updateCardStatus(card.id, 'open', { resolutionNote: null });
    this.deps.store.movedByHand([card.id]);
  }

  /** Takes what one message settled off a card. Returns whether it had settled something there. */
  private withdraw(card: InboxCard, messageId: string, opens: boolean): boolean {
    const { store } = this.deps;
    const progress = extractDecisionProgress(card);
    const mine = Object.keys(progress.items).filter((index) => progress.items[index].by === 'words' && progress.items[index].said === messageId);
    const closed = card.status === 'done' && closedByWords(card)?.said === messageId;
    for (const index of mine) {
      delete progress.items[index];
      delete progress.revisions[index];
    }
    const { closedByWords: by, ...metadata } = card.metadata;
    store.transaction(() => {
      store.replyLeavesOpen(card.threadId!, messageId, card.askMessageId ?? null);
      if (opens && closed) this.openAgain(card);
      if (mine.length || closed) {
        store.updateCardMetadata(card.id, {
          ...metadata, ...(closed || !by ? {} : { closedByWords: by }), ...(mine.length ? { answeredDecisions: progress } : {}),
        });
      }
      store.reconcileWorkstreamsFromOpenCards();
    });
    return mine.length > 0 || closed;
  }
}
