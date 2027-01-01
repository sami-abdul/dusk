import { isShown } from '../shown-text.js';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ASK_READ_WAIT_MS, type AskRead, type InboxCard, type NeedsOperatorItem } from '@dusk/shared/types';
import { hashDecisionItem } from '@dusk/shared/decisions';
import { draftIdsOf } from '@dusk/shared/drafts';
import { itemsOf } from '../answers/question.js';
import type { AnswerReader } from '../answers/reader.js';
import { BACK_AT, type Store } from '../db.js';
import { withoutLinksAndKeys } from '../services/automation-llm.js';
import type { AtOnceAnswer } from '../services/ask-at-once.js';
import { extractDecisionProgress } from '../services/decisions.js';
import { Endings, type EndingDeps } from './endings.js';
import { allItems, asksOf } from './laid.js';
import { lay } from './on-card.js';
import { outcomeOf, type CardOutcome } from './outcome.js';
import { askQuestion, givesAccess, MOST, QUESTION_VERSION, type AskQuestion, type PlanAnswer, type ThreadMessage } from './question.js';
import { asksForAccess, checkAgentLine, needsOf, readAnswer, readParts, withLooked, type ReadAsk } from './reading.js';
import { decisions, settlementQuestion } from './settlement.js';
import { endingHash, type AskReadings, type ReadingNote } from './readings.js';
import { loose, short } from './words.js';
import { Looker, type LookDeps, type Wanted } from '../look/looker.js';
import type { Need } from '../look/question.js';

/** What says whose text goes out, and whether anybody still needs the answer. */
export interface AboutAsk {
  key: string;
  workspace: string;
  groupId: string | null;
  signal: AbortSignal;
  stillWanted: () => boolean;
}

export type ReadAskWithPlan = (question: AskQuestion, about: AboutAsk) => Promise<AtOnceAnswer<PlanAnswer>>;

/** When something happened last in a thread, as its T3 says it, and whether its agent works now. */
export interface ThreadActivity { at: string; isRunning: boolean }

export interface AskReaderDeps {
  endings?: EndingDeps;
  store: Store;
  /** Whether a plan may be asked at all. While none may, the cards stay as the rules made them. */
  canRead: () => boolean;
  /** Which cards a plan may read about now. None of a group that the person hid. */
  mayRead: () => (card: InboxCard) => boolean;
  read: ReadAskWithPlan;
  verify?: (prompt: string, about: AboutAsk) => Promise<AtOnceAnswer<unknown>>;
  /** The newest messages of a thread, together with the one that asks, the oldest first. `isCut`: without the one that the agent writes now. */
  conversation: (threadId: string, askMessageId: string) => Promise<{ messages: ThreadMessage[]; isRunning: boolean; isCut?: boolean }>;
  /** By the thread as a card names it, as far as anybody knows it. */
  activity: (threadIds: ReadonlySet<string>) => ReadonlyMap<string, ThreadActivity>;
  /** Whether the person acts on a card now, or a plan reads what they wrote to it. That comes first. */
  isBusy: (card: InboxCard) => boolean;
  /** Whether this message of the person is the answer to another ask. It settles nothing of this card, and gives it no day. */
  isForOther: (card: InboxCard, messageId: string) => boolean;
  /** What the reader of the person's answers knows. A message that it has read for a card did all it does there. */
  answers: Pick<AnswerReader, 'hasRead' | 'isPutOff' | 'keptBy' | 'readFor' | 'tookBack'>;
  /** The first reading of a card is over, or the card has changed. `closed`: it is done. */
  changed: (card: InboxCard, closed: boolean) => void;
  /** Where and with whom to look for what an item points at and the reading did not find. Without it nothing is looked for. */
  looks?: LookDeps;
  /** Tests make these short. */
  lookMs?: number;
  waitMs?: number;
}

/** Several changes in a row make one look. */
const LOOK_MS = 400;
/** How long an alert waits for the first reading of its card. */
const WAIT_MS = 20_000;
const AT_A_TIME = 2;
/** How often the asks of one thread are read in an hour. An agent that writes all day leaves room for the others. */
const MOST_IN_HOUR = 6;
const MINUTE_MS = 60_000;
/** After how many minutes an ask that could not be read is tried again: after the first time, the second one, and so on. */
const AGAIN_AFTER = [2, 10, 30, 60];

/** `soon`: something came between. `later`: no plan could read it now. */
type Ended = 'done' | 'soon' | 'later';
type AskCard = InboxCard & { threadId: string; askMessageId: string };
interface Due { card: AskCard; activity: ThreadActivity | undefined; isFirst: boolean }

const nameOf = ({ threadId, askMessageId }: AskCard) => `${threadId}\n${askMessageId}`;

/**
 * Whether the message behind a card can be read. A question of T3 itself has a form of its own, a draft of a message to somebody
 * has the button that says it went out, and a run that failed without a word to the person asks nothing.
 */
const hasOwnDraft = (card: InboxCard): boolean =>
  card.kind === 'outbound_draft' &&
  (draftIdsOf(card.metadata).length > 0 || (typeof card.metadata.draftBody === 'string' && card.metadata.draftBody.trim().length > 0));

const isReadable = (card: InboxCard): card is AskCard => Boolean(card.threadId && card.askMessageId) && card.status === 'open' &&
  !hasOwnDraft(card) && !card.metadata.t3RuntimeRequest && (card.kind !== 'failed_run' || card.items.length > 0);

const known = new WeakMap<InboxCard, string>();
/** Names the asks that the rules found on a card, together with the words of the question. */
function asksIn(card: InboxCard): string {
  const name = known.get(card) ?? createHash('sha1').update([QUESTION_VERSION, ...marksOf(asksOf(card))].join('\n')).digest('hex').slice(0, 16);
  known.set(card, name);
  return name;
}

const marksOf = (asks: readonly NeedsOperatorItem[]) => asks.map((item) => hashDecisionItem(item));

/** What `metadata.askRead` holds of the ask that a card shows. */
const readOf = ({ metadata, askMessageId }: InboxCard): AskRead | undefined => {
  const read = metadata.askRead as AskRead | undefined;
  return read?.askMessageId === askMessageId ? read : undefined;
};

/**
 * Has the picked plan read the conversation behind each open card: right after the card was filed, and again whenever the
 * agent has stopped after something new was written. What was settled meanwhile is folded, a card on which nothing waits any
 * more closes, and each item gets the day on which the person is needed. A reading presses nothing and sends nothing.
 */
export class AskReader {
  private readonly readings: AskReadings;
  private readonly endings?: Endings;
  private readonly looker?: Looker;
  /** What the reading of each card did not find, by the time of that reading. */
  private readonly needs = new Map<string, { readAt: string; needs: Need[] }>();
  private readonly waiting = new Map<string, Due>();
  private readonly going = new Set<string>();
  /** When an ask that could not be read is tried again, and how often that was so. */
  private readonly again = new Map<string, { at: number; times: number }>();
  /** Since when an alert waits for the reading of its card, and what lets it go when that takes too long. */
  private readonly awaited = new Map<string, { since: number; timer: NodeJS.Timeout }>();
  /** Since when the buttons of a card wait for its first reading, or 0 for one whose buttons do not. */
  private readonly since = new Map<string, number>();
  /** With which cards of its thread the reading of a card was looked at last. A newer one can hold what this one still waits for. */
  private readonly beside = new Map<string, string>();
  /** When a plan was asked about each thread in the last hour. */
  private readonly askedAt: Map<string, number[]>;
  private readonly stop = new AbortController();
  private timer: NodeJS.Timeout | undefined;
  /** Whether a plan could be asked when that was last looked up, and until when that holds. */
  private asked = { can: false, until: 0 };

  constructor(private readonly deps: AskReaderDeps) {
    this.readings = deps.store.asksRead;
    this.askedAt = new Map(JSON.parse(deps.store.getMeta('plan_ask_turns') ?? '[]'));
    if (deps.endings) this.endings = new Endings(deps.store, deps.endings, (id) => this.takeTurn(id), this.stop.signal);
    if (deps.looks) this.looker = new Looker(deps.store, this.readings.looks, deps.looks, (card) => this.lookedFor(card));
    // The person can have looked at these before.
    for (const card of deps.store.listCards('open')) if (isReadable(card)) this.since.set(nameOf(card), 0);
  }

  close(): void {
    this.stop.abort();
    this.looker?.close();
    clearTimeout(this.timer);
    for (const { timer } of this.awaited.values()) clearTimeout(timer);
    this.waiting.clear();
  }

  /** What the app shows may have changed. */
  noticed(): void {
    if (this.timer || this.stop.signal.aborted) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.look();
      this.endings?.look();
    }, this.deps.lookMs ?? LOOK_MS);
    this.timer.unref();
  }

  /** The person takes back that a plan reads for them. What was read goes, from the cards too. What it closed or folded stays. */
  forget(): void {
    this.looker?.want([]);
    this.needs.clear();
    this.waiting.clear();
    this.again.clear();
    const { store } = this.deps;
    store.transaction(() => {
      this.readings.clear();
      for (const { id, metadata: { askRead, askReading, ...metadata } } of [...store.listCards('open'), ...store.listCards('snoozed')]) {
        if (askRead || askReading) store.updateCardMetadata(id, metadata);
      }
    });
  }

  /** The person takes back the day that they gave an item. The agent can have repeated it since, and then that one goes too. */
  takeDayOff(cardId: string, index: number, day: string): void {
    const { store } = this.deps;
    const card = store.getCardById(cardId);
    const read = card && readOf(card);
    const given = read?.needed[index];
    if (!given || (given.saidBy !== 'person' && given.day !== day)) return;
    store.updateCardMetadata(cardId, { ...card!.metadata, askRead: { ...read, needed: { ...read!.needed, [index]: { ...given, takenBack: true } } } });
  }

  private get canRead(): boolean {
    if (performance.now() >= this.asked.until) this.asked = { can: this.deps.canRead(), until: performance.now() + 500 };
    return this.asked.can;
  }

  /**
   * Whether an alert for this card waits: nobody has read yet whether it needs anything from the person. It waits for one
   * reading, and no longer than `WAIT_MS`. A sign-in runs out while it waits, so its alert goes at once.
   */
  isAwaited(card: InboxCard): boolean {
    if (this.stop.signal.aborted || !isReadable(card) || card.kind === 'auth_grant' || !this.canRead || this.again.has(nameOf(card)) ||
      this.readings.get(card.threadId, card.askMessageId)?.asks === asksIn(card) || !this.deps.mayRead()(card)) return false;
    const wait = this.deps.waitMs ?? WAIT_MS;
    const name = nameOf(card);
    const known = this.awaited.get(name);
    if (known) return Date.now() - known.since < wait;
    this.awaited.set(name, { since: Date.now(), timer: setTimeout(() => this.deps.changed(this.deps.store.getCardById(card.id) ?? card, false), wait + 1).unref() });
    this.noticed();
    return wait > 0;
  }

  /**
   * Since when the buttons of a card wait for its first reading, if they do. That is at most `ASK_READ_WAIT_MS` after the card
   * came, and never for one that lay there when the server started, or that is back from later.
   */
  waitsSince(card: InboxCard): string | undefined {
    if (!isReadable(card) || card.kind === 'auth_grant' || readOf(card) || card.metadata[BACK_AT]) return undefined;
    const name = nameOf(card);
    const since = this.since.get(name) ?? Date.now();
    this.since.set(name, since);
    const isOver = Date.now() - since >= ASK_READ_WAIT_MS || !this.canRead || this.again.has(name) ||
      this.readings.get(card.threadId, card.askMessageId)?.asks === asksIn(card) || !this.deps.mayRead()(card);
    return isOver ? undefined : new Date(since).toISOString();
  }

  /** Returns whether an alert waited, or a page. */
  private letGo(name: string): boolean {
    clearTimeout(this.awaited.get(name)?.timer);
    const isPageWaiting = Date.now() - (this.since.get(name) ?? 0) < ASK_READ_WAIT_MS;
    this.since.set(name, 0);
    return this.awaited.delete(name) || isPageWaiting;
  }

  private look(): void {
    if (this.stop.signal.aborted) return;
    if (!this.canRead) {
      this.looker?.want([]);
      return;
    }
    const open = this.deps.store.listCards('open').filter(isReadable);
    const cards = open.filter(this.deps.mayRead());
    const activity = this.deps.activity(new Set(cards.map(({ threadId }) => threadId)));
    const names = new Set(cards.map(nameOf));
    for (const name of this.awaited.keys()) if (!names.has(name)) this.letGo(name);
    for (const map of [this.again, this.beside, this.needs]) for (const name of map.keys()) if (!names.has(name)) map.delete(name);
    // Those that no plan may read stay in it, since they lie there already when one may.
    const shown = new Set(open.map(nameOf));
    for (const name of this.since.keys()) if (!shown.has(name)) this.since.delete(name);
    const byThread = new Map<string, string>();
    for (const { id, threadId } of cards) byThread.set(threadId, `${byThread.get(threadId) ?? ''}${id}\n`);
    for (const [threadId, times] of this.askedAt) if (Date.now() - times.at(-1)! > 60 * MINUTE_MS) this.askedAt.delete(threadId);
    const due = cards.flatMap((card) => this.dueOf(card, activity.get(card.threadId), byThread.get(card.threadId)!) ?? []);
    due.sort((a, b) => Number(b.isFirst) - Number(a.isFirst) || Date.parse(b.card.askCreatedAt) - Date.parse(a.card.askCreatedAt));
    // In this order from now on, so that a new card does not wait for all that lay there before.
    this.waiting.clear();
    for (const one of due) this.waiting.set(nameOf(one.card), one);
    this.next();
    this.lookFor(cards);
  }

  // ---- What a reading did not find ----

  /** What the items of a card still wait for, that no reading of it found. */
  private needsOf(card: AskCard): Need[] {
    const name = nameOf(card);
    const readAt = this.readings.get(card.threadId, card.askMessageId)?.readAt;
    if (!readAt || card.kind === 'auth_grant') return [];
    let known = this.needs.get(name);
    if (known?.readAt !== readAt) {
      known = { readAt, needs: needsOf(this.readings.reading(card.threadId, card.askMessageId)?.items ?? []).flatMap((need) => need ?? []) };
      this.needs.set(name, known);
    }
    if (!known.needs.length) return [];
    const { items: answered } = extractDecisionProgress(card);
    const waiting = allItems(card).flatMap(({ reading }, index) => (reading && !answered[index] ? [loose(reading.quote).text] : []));
    return known.needs.filter(({ quote, ask }) => waiting.includes(loose(quote).text) && !asksForAccess(quote) && !asksForAccess(ask));
  }

  private lookFor(cards: readonly AskCard[]): void {
    const { looker, deps: { store, mayRead } } = this;
    if (!looker) return;
    const wanted = cards.flatMap((card) => this.needsOf(card).filter((need) => looker.isOld(card, need)).map((need): Wanted & { isNew: boolean } => ({
      card, need, isNew: !this.readings.looks.of(card.threadId, card.askMessageId, need),
      stillWanted: () => {
        const now = store.getCardById(card.id);
        return this.canRead && now !== null && isReadable(now) && nameOf(now) === nameOf(card) && now.workspace === card.workspace && (now.groupId ?? null) === (card.groupId ?? null) &&
          mayRead()(now) && this.needsOf(now).some(({ quote, what }) => quote === need.quote && what === need.what);
      },
    })));
    // First what a card shows as missing, and of these the newest, since that is the one that the person has just got.
    wanted.sort((a, b) => Number(b.isNew) - Number(a.isNew) || Date.parse(b.card.askCreatedAt) - Date.parse(a.card.askCreatedAt));
    looker.want(wanted);
  }

  /** A look has ended, and the card gets what it brought. */
  private lookedFor({ id }: AskCard): void {
    const card = this.deps.store.getCardById(id);
    if (this.stop.signal.aborted || !card || !isReadable(card)) return;
    const last = this.readings.get(card.threadId, card.askMessageId);
    const reading = last && this.readings.reading(card.threadId, card.askMessageId);
    // While the person acts on the card, the next look at the inbox writes it.
    if (this.deps.isBusy(card)) this.beside.delete(nameOf(card));
    else if (last && reading) this.write(card, reading, last, last.activity !== null);
    this.noticed();
  }

  /** Whether what an item lacks is looked for now, or soon. */
  isLookedFor(card: InboxCard, quote: string): boolean {
    if (!this.looker || !this.canRead || !isReadable(card)) return false;
    const need = this.needsOf(card).find((one) => loose(one.quote).text === loose(quote).text);
    return need !== undefined && this.looker.isOld(card, need) && this.deps.mayRead()(card);
  }

  /** A reading with what the looks after it brought. */
  private withLooks({ threadId, askMessageId }: AskCard, reading: ReadAsk): ReadAsk {
    const { looks } = this.readings;
    if (!looks.all(threadId, askMessageId).length) return reading;
    const needs = needsOf(reading.items);
    return { ...reading, items: reading.items.map((item, index) => {
      const need = needs[index];
      const result = need && looks.of(threadId, askMessageId, need);
      return result ? withLooked(item, result.end) : item;
    }) };
  }

  private dueOf(card: AskCard, activity: ThreadActivity | undefined, beside: string): Due | null {
    const name = nameOf(card);
    if (this.going.has(name) || Date.now() < (this.again.get(name)?.at ?? 0)) return null;
    const last = this.readings.get(card.threadId, card.askMessageId);
    if (last?.asks !== asksIn(card)) return { card, activity, isFirst: true };
    if (this.beside.get(name) !== beside && !this.deps.isBusy(card)) {
      this.beside.set(name, beside);
      const reading = this.readings.reading(card.threadId, card.askMessageId);
      if (reading && this.write(card, reading, last, last.activity !== null)) return null;
    }
    // The two readers of T3 do not name the same time, and while one of them is away the other can say an earlier one.
    const isNews = activity && !activity.isRunning && activity.at !== last.activity && !(Date.parse(activity.at) < Date.parse(last.activity ?? ''));
    return isNews ? { card, activity, isFirst: false } : null;
  }

  private next(): void {
    for (const [name, due] of this.waiting) {
      if (this.going.size >= AT_A_TIME) return;
      this.waiting.delete(name);
      this.going.add(name);
      void this.read(due).catch((err): Ended => {
        console.warn('[asks] An ask could not be read:', err);
        return 'later';
      }).then((ended) => {
        this.going.delete(name);
        this.over(name, due, ended);
        this.next();
      });
    }
  }

  private over(name: string, { card, isFirst }: Due, ended: Ended): void {
    if (this.stop.signal.aborted) return;
    const times = this.again.get(name)?.times ?? 0;
    if (ended === 'done') this.again.delete(name);
    else this.again.set(name, { at: Date.now() + MINUTE_MS * (ended === 'soon' ? 1 : AGAIN_AFTER[Math.min(times, AGAIN_AFTER.length - 1)]), times: ended === 'soon' ? times : times + 1 });
    // What this reading did not find is looked for now, also when the card shows nothing new.
    if (ended === 'done' && this.looker) this.noticed();
    // The alert that waited goes out now, whether anybody could read the card or not, and the buttons show.
    if (this.letGo(name) && isFirst) this.deps.changed(card, false);
  }

  /** Whether the card still shows the asks that were read, and nobody acts on it. */
  private isWanted(card: AskCard): boolean {
    const now = this.deps.store.getCardById(card.id);
    return now !== null && isReadable(now) && nameOf(now) === nameOf(card) && asksIn(now) === asksIn(card) && now.workspace === card.workspace &&
      (now.groupId ?? null) === (card.groupId ?? null) && !this.deps.isBusy(now) && this.deps.mayRead()(now);
  }

  private takeTurn(threadId: string, checkOnly = false): boolean {
    const key = createHash('sha256').update(threadId).digest('hex');
    const lately = (this.askedAt.get(key) ?? []).filter((at) => Date.now() - at < 60 * MINUTE_MS);
    if (lately.length >= MOST_IN_HOUR) return false;
    if (checkOnly) return true;
    this.askedAt.set(key, [...lately, Date.now()]);
    this.deps.store.setMeta('plan_ask_turns', JSON.stringify([...this.askedAt]));
    return true;
  }

  private async read({ card: { id }, activity }: Due): Promise<Ended> {
    const card = this.deps.store.getCardById(id);
    if (!card || !isReadable(card)) return 'done';
    if (!this.isWanted(card)) return 'soon';
    const { threadId, askMessageId } = card;
    if (!this.takeTurn(threadId, true)) return 'later';
    // What the agent asks from now on is news, also when it uses the same words.
    const readAt = new Date().toISOString();
    // A machine can be away, and T3 busy.
    const thread = await this.deps.conversation(threadId, askMessageId).catch(() => null);
    // Showing another draft alone cannot reopen a look or move the last message this card was read through.
    const spoken = thread?.messages.filter(({ id }) => !isShown(id));
    const upTo = spoken?.at(-1)?.id;
    if (!thread || !spoken || !upTo) return 'later';
    this.looker?.heard(card, spoken);
    const asks = asksIn(card);
    const last = this.readings.get(threadId, askMessageId);
    if (last?.asks === asks) {
      // T3 can hold on to a run that is long over, so the next look is not in a minute each time.
      if (thread.isRunning) return 'later';
      if (last.upTo === upTo) {
        if (activity) this.readings.noteActivity(last, activity.at);
        // It can have been read while the agent wrote on, and closed nothing then.
        const read = this.readings.reading(threadId, askMessageId);
        if (!this.isWanted(card)) return 'soon';
        if (read) this.write(card, read, last);
        return 'done';
      }
    }
    // The days that a plan read before are none that the rules know. What only a plan found goes along by its words, since the next reading
    // may say it is none. On a card without a list it is that card's own ask, or parts of it, and these keep what the rules know of that.
    const filed = asksOf({ ...card, ...this.deps.store.asFiled(id) });
    const [own] = card.items.length ? [] : filed;
    const more = allItems(card).slice(card.items.length).map(({ ask, mark, defaultAction, hasDefault, reversible, deadlinePkt, deadlineAt }): NeedsOperatorItem => (
      own && mark === hashDecisionItem(own) ? { ...own, deadlinePkt, deadlineAt }
        : { ask, mark, deadlinePkt, deadlineAt, ...(own?.hasDefault && hasDefault ? { defaultAction, hasDefault, reversible } : { defaultAction: '', reversible: false }) }));
    const all = own && more.length ? more : [...filed, ...more];
    const found = all.length > MOST.guesses ? filed : all;
    // While the person did nothing with any of them.
    const isInParts = own && found === more && more.every(({ mark }) => mark) && !Object.keys(extractDecisionProgress(card).revisions).length;
    // Keep the filed words for matching. Only a real split gives the plan a narrower question.
    const rows = allItems(card);
    const guesses = found.map((rule, i) => {
      const reading = rows[i]?.reading;
      return reading ? { ...rule, reading } : rule;
    });
    const isAccess = givesAccess(card);
    const parts = guesses.map((rule, i) => {
      const quote = rule.reading?.quote;
      if (!quote || quote.endsWith('...') || !rows.some((row) => row.after === i)) return rule;
      return loose(rule.ask).text.includes(loose(quote).text) ? { ask: quote } : rule;
    });
    const question = askQuestion(thread.messages, askMessageId, parts, { isAccess, answers: extractDecisionProgress(card).items });
    if (!question) return 'later';
    if (!this.takeTurn(threadId)) return 'later';
    const { workspace, groupId = null } = card;
    const about = { key: `ask\n${nameOf(card)}`, workspace, groupId, signal: this.stop.signal, stillWanted: () => this.isWanted(card) };
    const answer = await this.deps.read(question, about);
    if (this.stop.signal.aborted || ('none' in answer && answer.none === 'stopped')) return 'soon';
    if ('none' in answer && answer.none !== 'unusable') return 'later';
    if (!this.isWanted(card)) return 'soon';
    const later = thread.messages.slice(thread.messages.findIndex((m) => m.id === askMessageId) + 1);
    const lastReply = later.findLastIndex((m) => m.by === 'person');
    question.past = ({ id, text }) => {
      if (later.findIndex((m) => m.id === id) < lastReply) return true;
      const check = this.readings.discovery(threadId, id, endingHash(text));
      return check?.quote === '' && !check.unusable;
    };
    const refused = this.readings.refused(threadId, askMessageId);
    if ('data' in answer && this.deps.verify) {
      const pairs = guesses.flatMap((rule, index) => {
        const said = answer.data.guesses.find(({ guess }) => guess === index + 1);
        if (said?.is !== 'settled' || question.answered.has(index)) return [];
        const evidence = checkAgentLine(question, rule, said.line);
        if (!evidence) return [];
        const request = short(withoutLinksAndKeys(parts[index].ask), MOST.guess);
        const key = endingHash(JSON.stringify([hashDecisionItem(rule), request, evidence.line, evidence.around]));
        return refused.has(key) ? [] : [{ index, key, request, ...evidence, number: said.line }];
      });
      if (pairs.length) {
        const prompt = settlementQuestion(question.messages[question.asked].sent.text, pairs);
        const result = await this.deps.verify(prompt, { ...about, key: 'settle\n' + nameOf(card) }).catch(() => null);
        if (this.stop.signal.aborted || !this.isWanted(card)) return 'soon';
        const verdicts = decisions(result && 'data' in result ? result.data : null, pairs.length);
        const verified = new Map<number, number>();
        pairs.forEach(({ index, number, key }, i) => {
          if (verdicts[i] === 'over') verified.set(index, number);
          if (verdicts[i] === 'open') refused.add(key);
        });
        question.verified = verified;
      }
    }
    const interpret = () => {
      const reading = !('data' in answer) ? null : isInParts ? readParts(answer.data, question, guesses, own) : readAnswer(answer.data, question, guesses);
      return reading && 'items' in reading ? { marks: marksOf(found), ...(isAccess ? withoutPersonsWords(reading, question) : reading) } : null;
    };
    let read = interpret();
    let retry = false;
    if (read && this.endings && this.deps.endings?.canRead()) {
      const { askedIn, ofRules } = read;
      const ids = new Set(askedIn.filter((_, i) => !ofRules.some((places) => places.includes(i))));
      let checks = 0;
      for (const message of later.toReversed()) {
        const { id, text } = message;
        if (message.by !== 'agent' || !ids.has(id) || this.deps.store.getCardByAsk(threadId, id)) continue;
        const digest = endingHash(text);
        if (!this.readings.discovery(threadId, id, digest) && checks++ < 2) {
          await this.endings.check({ threadId, id, digest, workspace, groupId, at: Date.parse(message.at ?? ''),
            current: about.stillWanted, contains: (quote) => text.includes(quote), found: () => {},
            conversation: async () => thread.messages.slice(0, thread.messages.indexOf(message) + 1) }, true);
          if (this.stop.signal.aborted || !this.isWanted(card)) return 'soon';
          if (this.deps.store.getCardByAsk(threadId, id)) continue;
        }
        const known = this.readings.discovery(threadId, id, digest);
        if (!known) retry = this.deps.endings.canRead();
        else if (known.quote && !known.handed && this.deps.endings.canRead()) {
          this.readings.remember(threadId, id, digest, known.quote, true);
          this.deps.endings.found?.(threadId, id, text);
        }
      }
      // An empty quote now excludes the point through question.past.
      if (checks) read = interpret();
    }
    const by = 'data' in answer ? answer.by : '';
    // Keep the buttons even when a check failed. An empty cursor lets the same conversation be read after the pause.
    this.readings.put({ threadId, askMessageId, asks, upTo: retry ? '' : upTo, activity: thread.isCut || retry ? null : activity?.at ?? '', readAt, by }, read, refused);
    // What the agent writes just now can ask the same once more, or take back what it wrote before.
    if (read) this.write(card, read, { by, readAt }, !thread.isCut);
    return retry ? 'later' : 'done';
  }

  // ---- What it does to the card ----

  /** Returns whether it closed the card. `settles`: whether what is settled closes it or folds an item, and not only the days change. */
  private write({ id }: AskCard, whole: ReadAsk, { by, readAt }: Pick<ReadingNote, 'by' | 'readAt'>, settles = true): boolean {
    const { store } = this.deps;
    const filed = store.getCardById(id);
    if (!filed || !isReadable(filed)) return false;
    const { answers, isForOther } = this.deps;
    // With the times that the rules found, and not the days that were read since.
    const asFiled = { ...filed, ...store.asFiled(id) };
    const { askReading, reading } = lay(asFiled, this.withLooks(filed, whole), { by, at: readAt, isTouched: answers.readFor(filed.threadId, filed.askMessageId).length > 0 });
    const { askReading: had, ...facts } = filed.metadata;
    const card = { ...asFiled, metadata: { ...facts, ...(askReading && { askReading }) } };
    const outcome = outcomeOf(card, reading, {
      counts: ({ messageId }) => !isForOther(card, messageId) && !answers.hasRead(card, messageId),
      isPutOff: (mark) => answers.isPutOff(card, mark),
      isKept: answers.keptBy(card) !== undefined,
      givesDay: (mark, messageId) => !isForOther(card, messageId) && !answers.tookBack(card, mark, messageId),
      cardOf: (messageId) => store.getCardByAsk(card.threadId, messageId),
    });
    const { closes, folds, needsYou } = settles ? outcome : { closes: null, folds: [], needsYou: true };
    const before = readOf(card);
    const needed = { ...outcome.needed };
    for (const [index, day] of Object.entries(before?.needed ?? {})) {
      const next = needed[index];
      // An agent that says the day once more does not bring it back. The person does.
      if (day.takenBack && (!next || next.messageId === day.messageId || (next.saidBy === 'agent' && next.day === day.day))) needed[index] = day;
    }
    const all = itemsOf(card);
    const progress = extractDecisionProgress(card, allItems(filed));
    for (const { index, by: words } of folds) {
      const { number, mark } = all[index];
      const at = words.at ?? readAt;
      progress.items[index] = {
        choice: 'override', text: words.quote, answeredAt: at, itemHash: mark, itemNumber: number, by: 'words',
        ...(words.by === 'agent' && { whose: 'agent' as const }), said: words.messageId,
      };
      progress.revisions[index] = at;
    }
    const { undated } = outcome;
    const isSame = !closes && !folds.length && had === askReading &&
      isDeepStrictEqual([before?.needed ?? {}, before?.undated ?? {}, before?.needsYou ?? true], [needed, undated, needsYou]);
    // Each change of a card makes an answer that is on its way look at it again.
    if (isSame) return false;
    const askRead: AskRead = { askMessageId: card.askMessageId, at: readAt, by, needsYou, needed, ...(Object.keys(undated).length > 0 && { undated }) };
    store.transaction(() => {
      if (closes) store.updateCardStatus(id, 'done', { resolutionNote: noteOf(closes), resolvedAt: readAt });
      // One that closes stays as the person saw it last.
      store.updateCardMetadata(id, closes ? { ...filed.metadata, askRead, closedByReading: { at: new Date().toISOString() } }
        : { ...card.metadata, askRead, ...(filed.metadata.answeredDecisions || folds.length ? { answeredDecisions: progress } : {}) });
      if (!closes && !folds.length) return;
      store.reconcileWorkstreamsFromOpenCards();
      const words = closes ? closes.by : folds.at(-1)!.by;
      store.recordAudit({
        action: 'ask_read', targetType: 'card', targetId: id,
        summary: closes ? `Closed, nothing on it waits for you any more: ${card.title}` : `Settled meanwhile, ${folds.length} of ${all.length}: ${card.title}`,
        detail: words?.quote || null,
      });
    });
    this.deps.changed(store.getCardById(id) ?? card, closes !== null);
    return closes !== null;
  }
}

/**
 * A reading with nothing of what the person wrote, for a card whose answer can be an access: nobody keeps that. A sentence of the
 * plan can say it again, so what the agent wrote takes its place.
 */
function withoutPersonsWords(reading: ReadAsk, { messages }: AskQuestion): ReadAsk {
  const isAgents = (messageId: string | null) => messageId === null || messages.some(({ id, by }) => id === messageId && by === 'agent');
  return {
    ...reading, title: '', finished: null, next: null,
    gone: reading.gone.map((one) => (one.settledBy?.by === 'person' ? { ...one, settledBy: { ...one.settledBy, quote: '' } } : one)),
    items: reading.items.map(({ context: _context, reading: read, ...item }) => ({
      ...item, ask: read!.quote, ...(item.needed?.saidBy === 'person' && { needed: { ...item.needed, quote: '' } }),
      reading: { ...read!, about: '', missing: null, brings: read!.brings.filter(({ messageId }) => isAgents(messageId)) },
    })),
  };
}

/** Why it closed, for the list of what is closed. */
function noteOf({ by, isAskedAgain, isAnswered }: NonNullable<CardOutcome['closes']>): string {
  if (!by) return isAnswered ? 'all_decisions_answered' : isAskedAgain ? 'asked_again_later' : 'no_operator_action_needed';
  return by.quote ? `${by.by === 'agent' ? 'agent_wrote: ' : ''}${by.quote}` : 'operator_confirmed';
}
