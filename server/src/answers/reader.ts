import { sha1Hex, type ClosedByWords, type MovedDecision, type StoredAnsweredDecisionsState } from '@dusk/shared/decisions';
import { lineThatMovesIt, movesAway, movingWords, namesDay } from '@dusk/shared/moves';
import { allItems, laidOn, type LaidReading } from '../asks/laid.js';
import type { Store } from '../db.js';
import { keeping } from '../long-texts.js';
import { extractDecisionProgress, placesBefore } from '../services/decisions.js';
import { closedByThread } from '../t3-host/linked-source.js';
import { askOfReply } from '../t3-host/reply-ids.js';
import type { InboxCard } from '../types.js';
import { draftWentOut, isDraftNote, numberedAnswers, onlyAnswer } from './numbered.js';
import { answerQuestion, beginning, checked, hasItems, itemsOf, momentOn, ownWords, safeWords, type AnswerQuestion, type AnswerReading, type AskItem } from './question.js';
import { AnswerReadings, isPutOffBy, OLDEST_MS, type Reading, type Verdict } from './readings.js';

/** What a person wrote to the agent, as T3 holds it. `text` as T3 shows it, with the line above it that is none of theirs. */
export interface PersonsWords {
  messageId: string;
  text: string;
  at: string;
  /** The time that T3 has for them, when that is another one. Its reader closes a card with that. */
  t3At?: string;
  /** What the agent had asked last by then, when it has asked again since. The numbers in these words are the ones of that ask. */
  to?: OpenAsk;
  /** What the agent had asked last by then, when that is a later ask than the one at hand. The numbers are the ones of that. */
  after?: OpenAsk;
  /** What the agent had stopped for, when it asked the one at hand in passing beside that. Words that fit both are for this. */
  stoppedFor?: OpenAsk;
  /** They are for another ask, for `to` when it is known. They answer the one at hand only where that repeats what was answered here. */
  isElsewhere?: true;
  /** They say that they are for the ask at hand, or went out from its card. What the agent asked since does not matter then. */
  isForIt?: true;
  /**
   * They went out from the card of another ask before the agent had written the one at hand to its end. So they are for `to`, when
   * that is known, and here they answer only what this one repeats of it.
   */
  isForAnother?: true;
  /** They count for another ask, or for none, and can be meant for the ask at hand all the same. So that one stays when they move something. */
  isMaybe?: true;
}

/** The ask as `closingCard` files it, in both readers of T3. */
export type OpenAsk = Pick<InboxCard, 'threadId' | 'askMessageId' | 'askCreatedAt' | 'kind' | 'items' | 'summary' | 'body' | 'recommendedDefault' | 'workspace'> & {
  /** When the agent had written it to its end, as far as T3 says so. */
  finishedAt?: string | null;
  /**
   * The message whose words closed its card, while the agent has said nothing since it had them. What the person writes next can
   * open the card again. Once the agent has gone on, they talk about something else.
   */
  said?: string;
  /** Holds what a plan read of it, as its card has that. */
  metadata?: InboxCard['metadata'];
};

export interface WordsRead {
  /**
   * By the ID of the message. `read`: a plan read it, so the word rules pass over it. `wait`: a plan reads it now, ten
   * seconds at most, so they pass over it too, and the ask stays open. `rules`: no plan can, or it takes too long, and the
   * word rules decide.
   */
  words: Map<string, 'read' | 'wait' | 'rules'>;
  /** What is settled so far or moved to another day, for `metadata.answeredDecisions` of this ask, or null. */
  answered: (StoredAnsweredDecisionsState & { revisions: Record<string, string> }) | null;
  /** What a plan had read of the ask, for `metadata.askReading` beside that: the items that only a plan found are answered too. */
  askReading?: LaidReading;
  /** Nothing of the ask is open any more. For `metadata.closedByWords`. */
  closed: ClosedByWords | null;
  /** The person moved an item of it to another day, so it stays open until then, whatever the word rules or a DONE of the agent say. */
  keepsOpen: boolean;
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
  /** Whether the word rules take these words for a question back. */
  asksBack: (card: InboxCard, words: string) => boolean;
  /** How long the word rules wait for a plan. Tests make it short. */
  waitMs?: number;
}

/** What the person pressed in the same message as their words. It counts, whatever the words say. */
export interface Beside {
  /** The items that the buttons leave open, so the words are read for them. */
  toRead: readonly number[];
  /** By the index of each item that a button is for, what it answers, or null where it leaves the item open. */
  pressed: Readonly<Record<number, string | null>>;
  /** The words may move an item although it has an answer. So the card waits for them, and they are read for each item. */
  mayMove: boolean;
  /** No button went out with the words. They were typed on one row of a card, and `pressed` only names the items of its other rows. */
  wordsAlone?: boolean;
  /** The questions of the row that the message went out from. Numbers in it count for these alone, as that row shows them. */
  row?: readonly number[];
  /** The person typed a move on one of the items itself. Its day can stand in the line below, and behind the number of the item nothing else tells that. */
  movesOne?: boolean;
}

/** Words that Dusk sends for a card. */
export interface WordsOnTheirWay {
  /**
   * A plan reads them, and several items are open or they name a day. So the card stays open until it has said which of them they
   * settle or move. It also stays for words that move something to another day while no plan can read them.
   */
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
/** What a message says of an item that it does not settle. */
const NOTHING: Verdict = { settled: 'no', words: '' };
/** What a line with a number says of the other items. */
const UNSAID: Verdict = { settled: 'unsure', words: '' };
/** What Hold says of an item. */
const HELD: Verdict = { settled: 'again', words: '', keeps: true };
/** The words that move something, as the card says them when it stays open for them. */
const whyKept = (text: string) => safeWords(beginning(movingWords(ownWords(text)), 300));
/** Whether a message may move something. Below the lines of the buttons that went out with them, the words do not begin the message any more. */
const mayMoveSome = (text: string, beside: Pick<Beside, 'mayMove' | 'movesOne'> | null | undefined) =>
  beside?.mayMove === true || beside?.movesOne === true || movesAway(ownWords(text));
/** What a message says of an item when it moves something of the ask and nobody can tell what. */
const asKept = (text: string, verdict = UNSAID): Verdict => ({ ...verdict, words: verdict.words || whyKept(text), keeps: true });
/** Whether words put an item off. A line that holds it is none of these, since it leaves the item as it stands. */
const putsOff = (verdict: Verdict) => isPutOffBy(verdict) && verdict.words !== '';
/** Whether a card stays for words that move something or put it off, without a row that says to which day. */
const isKeptBy = (card: Pick<InboxCard, 'askMessageId' | 'items' | 'metadata'>, verdict: Verdict) => putsOff(verdict) && !(verdict.day && hasItems(card));

/** An item as it is put to the plan. `settledBy`: earlier words of the person had settled it, or a button. Only a move takes back what a button answered. */
type AskedItem = AskItem & { settledBy: string | null; isPressed?: true };

/** What the lines of a message with the numbers of the items say by themselves. `isWhole`: there is nothing else in it for a plan. */
interface Numbered {
  items: Reading['items'];
  isWhole: boolean;
}

/** With what a plan said of the same message: a line that settles its item stands, and so does an exact date that moves it. */
function withNumbered(said: Reading['items'], numbered: Numbered | null): Reading['items'] {
  const own = Object.entries(numbered?.items ?? {}).filter(([mark, { settled, day }]) => settled === 'yes' || settled === 'again' ||
    (settled === 'moved' && said[mark]?.settled !== 'yes' && (day !== undefined || said[mark]?.settled !== 'moved')));
  return { ...said, ...Object.fromEntries(own) };
}

/** A day that the person gave an item, as its card keeps it. One from the button "Not now" has no words of theirs. */
const movedBy = ({ words, day = '', time = null }: Verdict, messageId: string, itemHash: string, movedAt: string): MovedDecision =>
  ({ day, at: time && momentOn(day, time), is: 'from', quote: words, messageId: words ? messageId : null, saidBy: 'person', movedAt, itemHash });

/** One message that a plan reads now, or once the messages before it are read. */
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
  /** The ask it was written to, and all it is read for: that one, and a newer one that repeats its items. */
  ask: OpenAsk;
  /** The later ask that the person had in front of them then, and what the agent had stopped for beside this one. */
  after?: OpenAsk;
  stoppedFor?: OpenAsk;
  isForIt?: true;
  asks: Map<string, OpenAsk>;
  /** What the person pressed in the same message, by the marks of the items. */
  beside: { toRead: ReadonlySet<string>; pressed: ReadonlyMap<string, string | null> } & Pick<Beside, 'mayMove' | 'movesOne' | 'wordsAlone'> | null;
  row?: readonly number[];
  /** Once all of its card is answered, that is open for these words alone, and closes when they move nothing. */
  isWaitedFor: boolean;
  numbered: Numbered | null;
  /** No plan gets it: its lines say all there is to say, or none can read the rest. */
  isPlain: boolean;
  /** The plan has the question, after those about the messages before it. */
  isAsked: boolean;
  isLate: boolean;
  /** The person opened its card again. */
  isUndone: boolean;
  /**
   * What the word rules do with it, for words that Dusk sends. Null for words from T3: there the reader of T3 has its own.
   * `waits`: they were held back while several items were open.
   */
  byRule: WordRule & { done: boolean; waits: boolean } | null;
  stop: AbortController;
  timers: NodeJS.Timeout[];
  ended: Pick<Reading, 'items' | 'asksBack'> | 'none' | null;
}

/** What a card takes from a message that was read. */
type Said = Pick<Going, 'messageId' | 'text' | 'writtenAt' | 'sentAt'> & Partial<Pick<Going, 'beside' | 'isWaitedFor'>>;

/** What the person wrote to an agent, or pressed on one of its cards. */
interface Remembered {
  id: string;
  text: string;
  /** When they did. T3 has a later time for what waited for a connection. */
  at: number;
  /** That one, once a reader of T3 has found it. */
  t3At?: number;
  /** They changed it while it waited in T3's queue, at that time. T3 has a time from before that for it, or one from later. */
  isEdited: boolean;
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

/** Words that name `to` as the ask that they are for, as that one takes them. */
const asItsOwn = ({ isElsewhere, ...words }: PersonsWords): PersonsWords => (isElsewhere ? { ...words, isForIt: true } : words);

/** Whether a message was only pressed: each item that it says something of has the choice of a button, or a day from "Not now", which has no words. */
const isPressOnly = (items: Reading['items']) => {
  const said = Object.values(items).filter(({ settled }) => settled !== 'no');
  return said.length > 0 && said.every(({ settled, words, choice }) => choice !== undefined || (settled === 'moved' && !words));
};
/** What was read of a message whose whole text is not at hand any more. */
const quotesOf = (items: Reading['items']) => [...new Set(Object.values(items).map((verdict) => verdict.words).filter(Boolean))].join(' ');

const marksOf = (ask: OpenAsk) => itemsOf(ask).map((item) => item.mark);
/** The marks of the questions that one row of a card has. */
const marksOnRow = (ask: OpenAsk, row: readonly number[]): string[] => itemsOf(ask).filter(({ index }) => row.includes(index)).map(({ mark }) => mark);
/** A reading that says nothing of some items any more, but that they were moved once. */
const without = (reading: Reading, isOver: ((mark: string) => boolean) | null): Reading => (isOver
  ? { ...reading, items: Object.fromEntries(Object.entries(reading.items).map(([mark, verdict]) =>
    [mark, !isOver(mark) ? verdict : isPutOffBy(verdict) ? { ...NOTHING, keeps: true as const } : NOTHING])) } : reading);

/** The answers of a card with no day for these items any more. */
function withoutDays<Progress extends Pick<StoredAnsweredDecisionsState, 'moved'>>({ moved, ...progress }: Progress, indices: readonly (number | string)[]) {
  const left = Object.entries(moved ?? {}).filter(([index]) => !indices.some((one) => String(one) === index));
  return { ...progress, ...(left.length ? { moved: Object.fromEntries(left) } : {}) };
}

/** The words that closed a card, while nothing else has moved it since. */
export const closedByWords = ({ metadata }: Pick<InboxCard, 'metadata'>) => metadata.closedByWords as ClosedByWords | undefined;
export const isClosedByWords = (card: Pick<InboxCard, 'status' | 'metadata'>) => card.status === 'done' && closedByWords(card) !== undefined;
/** When the person wrote the words that closed a card. What they do later is newer, also when these took a while to get to the agent. */
const closedAt = (card: Pick<InboxCard, 'metadata' | 'resolvedAt'>) => {
  const by = closedByWords(card);
  return Date.parse(by?.writtenAt ?? card.resolvedAt ?? by?.at ?? '');
};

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
    deps.store.whenReadAnew = (before, now) => this.carryOver(before, now);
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
   * Whether an answer to this ask can be read at all. A question of T3 itself has a form of its own, and a run that failed without
   * a word to the person asks nothing.
   */
  private isAnswerable(ask: OpenAsk): boolean {
    return Boolean(ask.threadId && ask.askMessageId) && !ask.metadata?.t3RuntimeRequest && (ask.kind !== 'failed_run' || ask.items.length > 0);
  }

  /**
   * Whether a plan may read an answer to this ask now. What a person writes to a draft of a message is about its text, and a button
   * says that it went out. So a plan reads that only when it `moves` the ask to another day, or when the ask has more than the draft.
   */
  isReadable(ask: OpenAsk, moves: boolean): boolean {
    if (!this.isAnswerable(ask) || (ask.kind === 'outbound_draft' && allItems(ask).length < 2 && !moves)) return false;
    // A reader of T3 asks for every open ask, one after the other.
    if (performance.now() >= this.asked.until) this.asked = { can: this.deps.canRead(), until: performance.now() + 500 };
    return this.asked.can;
  }

  /**
   * Since when a plan reads words for this card, or is about to, while the word rules wait for it. Words can have closed it, and
   * more that they wrote right after them can open it again.
   */
  readingOf(card: Pick<InboxCard, 'status' | 'threadId' | 'askMessageId' | 'metadata'>): { since: string } | undefined {
    const { threadId, askMessageId } = card;
    if (!(card.status === 'open' || isClosedByWords(card)) || !threadId || !askMessageId) return undefined;
    const since = [...this.going].filter((one) => !one.isLate && !one.isUndone && one.threadId === threadId && one.asks.has(askMessageId))
      .map((one) => one.since).sort()[0];
    if (since) return { since };
    const unfiled = this.unfiled.get(nameOf(threadId, askMessageId));
    return unfiled !== undefined && Date.now() - unfiled < this.waitMs ? { since: new Date(unfiled).toISOString() } : undefined;
  }

  /**
   * The last words of the person that keep this card open because they put something of it off, or move it while nobody could read
   * what, or to which day. An item with its new day says so itself. Nothing while a plan reads them, and nothing once the person took them back.
   */
  keptBy(card: Pick<InboxCard, 'status' | 'threadId' | 'askMessageId' | 'items' | 'metadata' | 'summary' | 'recommendedDefault'>): { messageId: string; quote: string } | undefined {
    const { threadId, askMessageId } = card;
    if (card.status !== 'open' || !threadId || !askMessageId || !this.readings.hasAny(threadId) || this.readingOf(card)) return undefined;
    const { items: answers, revisions, moved } = extractDecisionProgress(card);
    const isOpen = ({ index }: AskItem) => !answers[index];
    const all = itemsOf(card).sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)));
    const last = this.readings.ofAsk(threadId, askMessageId).filter(({ state }) => state === 'read' || state === 'going')
      .sort((a, b) => Date.parse(b.writtenAt) - Date.parse(a.writtenAt));
    for (const { messageId, items, writtenAt } of last) {
      const by = all.find(({ index, mark }) => items[mark] && isKeptBy(card, items[mark]) &&
        // It got its day from these words or from later ones, or the person answered it since.
        !(Date.parse(moved?.[index]?.movedAt ?? '') >= Date.parse(writtenAt)) &&
        (!answers[index] || Date.parse(revisions[index] ?? answers[index].answeredAt) <= this.wentAt(threadId, messageId, writtenAt)));
      if (by) return { messageId, quote: items[by.mark].words };
    }
    return undefined;
  }

  /** When words went out from a card, or were written elsewhere. What the person had pressed until then, they pressed before them or with them. */
  private wentAt(threadId: string, messageId: string | null, writtenAt: string): number {
    const sentAt = messageId ? this.deps.store.replyByMessage(threadId, messageId)?.sentAt : undefined;
    return Math.max(Date.parse(writtenAt), Date.parse(sentAt ?? '') || 0);
  }

  // ---- Words that Dusk sends ----

  /**
   * Whether a card waits for words that may move an item although the person has answered it. With several items it does, also when
   * nobody can read them. The only item of a card then has its answer.
   */
  waitsForMove(card: InboxCard): boolean {
    return this.isReadable(card, true) || (this.isAnswerable(card) && itemsOf(card).length > 1);
  }

  /** How many items of a card are open. A card with several never closes by the word rules while a plan can read. */
  openCount(card: InboxCard): number {
    const { items } = extractDecisionProgress(card);
    return itemsOf(card).filter((item) => !items[item.index]).length;
  }

  /**
   * Has a plan read words that go out for a card now, and that the person wrote at `writtenAt`. When none can, the word rules
   * decide at once. `rule` is what they say, and `close` closes the card their way. With at most one open item that has
   * happened by the time the plan answers. Lines with the numbers of the items need no plan. Words by themselves that move
   * something are no answer. `beside` is what the person pressed in the same message, and the rule is then for that.
   */
  begin(card: InboxCard, text: string, writtenAt: string, ruled: WordRule, beside: Beside | null = null): WordsOnTheirWay {
    const moves = mayMoveSome(text, beside);
    const rule = moves && (!beside || beside.wordsAlone) ? { ...ruled, closes: false } : ruled;
    const one = this.isAnswerable(card) ? this.start(card, { messageId: null, text, at: writtenAt }, rule, { beside }) : null;
    const keepsOpen = moves || (one !== null && (this.openCount(card) > 1 || namesDay(text)));
    if (one) one.byRule!.waits = keepsOpen;
    const onRow = beside?.row?.length ? marksOnRow(card, beside.row) : null;
    return {
      keepsOpen,
      sent: (messageId, at) => {
        const words = { messageId, text, at: writtenAt };
        this.remember(card, words);
        if (!one) {
          this.openByRule(card, words);
          if (beside?.mayMove && rule.closes) rule.close(messageId, at);
          else this.noteMove(card, words, onRow, 'read', moves);
          this.noteRow(card, words, beside?.row);
          return;
        }
        one.messageId = messageId;
        one.sentAt = at;
        // No reader of T3 reads what went out from a card. So a move is written down before the plan has read it, for when Dusk stops.
        if (moves) this.noteMove(card, words, onRow, 'going', moves);
        if (!keepsOpen) one.byRule!.done = rule.closes;
        if (one.isLate) this.useRule(one);
        this.settleIfRead(one);
      },
      over: () => {
        if (one?.messageId !== null) return;
        this.end(one);
        this.askNext(one.threadId);
      },
    };
  }

  /**
   * The thread does not say from which row a message came. Where its lines have numbers of questions on other rows, it is written
   * down that it says nothing of them, so nobody takes them for answers when the message is read there later.
   */
  noteRow(ask: OpenAsk, { messageId, text, at }: PersonsWords, row: readonly number[] | undefined): void {
    if (!row?.length || this.readings.get(ask.threadId!, messageId, ask.askMessageId!)) return;
    const said = numberedAnswers(ask, text, at);
    if (!said || ![...said.settled.keys(), ...said.moved.keys(), ...said.leftOpen].some((index) => !row.includes(index))) return;
    const pressed = this.pressed(ask.threadId!, messageId);
    this.readings.put({
      threadId: ask.threadId!, messageId, askMessageId: ask.askMessageId!, wordsHash: hashOf(text), writtenAt: at, state: 'read', asksBack: false,
      items: Object.fromEntries(itemsOf(ask).map(({ index, mark }) => [mark, (row.includes(index) && pressed[mark]) || NOTHING])),
    });
  }

  /**
   * T3 has what the person `pressed` on these items of a card at `at`. It counts more than words from before it, so these say
   * nothing of those items any more. An item that is open after the press, such as one on Hold, opens a card that words had
   * closed. `card` is as it was, and the store has the press. `days` are the items that they put off to a day, which counts like
   * words that move them: until then the ask stays, whatever the agent does.
   */
  notePress(card: InboxCard, messageId: string | null, text: string, at: string, pressed: readonly number[], days: ReadonlyMap<number, string> = new Map()): void {
    if (messageId) this.remember(card, { messageId, text, at }, { isPress: true });
    const now = this.cardOf(card);
    if (!now) return;
    const marks = new Set(itemsOf(card).filter(({ index }) => pressed.includes(index)).map(({ mark }) => mark));
    for (const reading of this.readings.ofAsk(now.threadId!, now.askMessageId!)) {
      if (Date.parse(reading.writtenAt) < Date.parse(at)) this.readings.put(without(reading, (mark) => marks.has(mark)));
    }
    if (messageId && days.size) {
      const said = this.pressed(now.threadId!, messageId);
      this.readings.put({
        threadId: now.threadId!, messageId, askMessageId: now.askMessageId!, wordsHash: hashOf(text), writtenAt: at, state: 'read', asksBack: false,
        items: Object.fromEntries(itemsOf(card).map(({ index, mark }) =>
          [mark, days.has(index) ? { settled: 'moved', words: '', day: days.get(index), time: null } : said[mark] ?? NOTHING])),
      });
    }
    const { items } = extractDecisionProgress(now);
    const again = itemsOf(now).filter(({ index, mark }) => marks.has(mark) && !items[index]);
    if (again.length && isClosedByWords(now) && closedAt(now) < Date.parse(at)) this.reopen(now, again, at);
  }

  /**
   * The last thing the person wrote to the agent about the ask of this card after `at`, or null for nothing. It can be empty,
   * when only its time is known. An answer from before it that waited for a connection must not get to the agent last. A press
   * says which items it is for, so it counts `withPresses` alone.
   */
  writtenSince({ threadId, askMessageId = null, metadata, resolvedAt }: InboxCard, at: number, withPresses: boolean): string | null {
    const known = (this.lastWords.get(threadId ?? '') ?? []).filter((one) => one.asks.has(askMessageId));
    const all = known.filter((one) => withPresses || !one.isPress).map((one) => ({ id: one.id, at: one.at, text: one.text }));
    const isNew = (id: string | undefined) => known.every((one) => one.id !== id);
    // After a start of this server only what was read is still there, and what closed the card.
    for (const { messageId: id, writtenAt, items, state } of this.readings.ofAsk(threadId ?? '', askMessageId ?? '')) {
      if (state !== 'gone' && isNew(id) && (withPresses || !isPressOnly(items))) all.push({ id, at: Date.parse(writtenAt), text: quotesOf(items) });
    }
    const by = closedByWords({ metadata });
    if (by && isNew(by.said)) all.push({ id: by.said ?? '', at: closedAt({ metadata, resolvedAt }), text: by.words });
    const last = all.filter((one) => one.at > at).sort((a, b) => a.at - b.at).at(-1);
    return last ? keptWords(last.text) : null;
  }

  /** Whether a plan has read a message for this ask, or reads it now. */
  hasRead({ threadId, askMessageId }: Pick<InboxCard, 'threadId' | 'askMessageId'>, messageId: string): boolean {
    if (!threadId || !askMessageId) return false;
    return this.finished(threadId, messageId, askMessageId) !== null ||
      [...this.going].some((one) => one.threadId === threadId && one.messageId === messageId && one.asks.has(askMessageId));
  }

  // ---- Words that a reader of T3 found ----

  /**
   * What the person's words settle in an ask, as far as it is known. `words` are the messages that count for it, oldest
   * first: each one after it, and each one before it that the agent had not read when it wrote the ask. Starts the reading
   * of a message that nobody has read.
   */
  look(asked: OpenAsk, words: readonly PersonsWords[]): WordsRead {
    const ask = this.asOnCard(asked);
    const how: WordsRead['words'] = new Map();
    const read: Reading[] = [];
    const [only, ...others] = itemsOf(ask);
    let repeated: ClosedByWords | null = null;
    let isMoving = false;
    for (const found of words) {
      const { messageId, isElsewhere = false, isForAnother = false } = found;
      // A note about a draft is for the ask that its ID names, and for no other one with the same rows.
      if (askOfReply(messageId, [ask.askMessageId]) === null && isDraftNote(found.text)) {
        how.set(messageId, Date.parse(found.at) >= this.from ? 'read' : 'rules');
        continue;
      }
      const isFor = isElsewhere ? found.to : ask;
      if (isFor) this.remember(isFor, found);
      if (found.isMaybe) this.noteMove(ask, { messageId, text: found.text, at: found.at, isMaybe: true });
      // The rules know nothing of days, and take a move to another one for an answer. Words for another ask are none here either. The rules
      // keep their say on those from before this version. When nobody knows that ask, or the words are from before the one at hand, they
      // also keep it on a failed run without a list, which any words end.
      const moves = movesAway(ownWords(found.text));
      const isNone = Date.parse(found.at) >= this.from && ((isElsewhere && found.to !== undefined) || ((isElsewhere || isForAnother) && this.isAnswerable(ask)));
      const byRules = moves || isNone ? 'read' : 'rules';
      if (this.isAside(ask, found)) {
        // A version before this one may have closed this ask with these words, and what they move may be meant for it.
        if (this.isAnswerable(ask)) {
          read.push(...this.readOf(ask, found).filter((reading) => reading.askMessageId === ask.askMessageId));
          repeated = this.closedBefore(ask, found, []) ?? repeated;
        }
        how.set(messageId, byRules);
        continue;
      }
      // Lines with the numbers of a later ask are the answer to that one.
      const isForAfter = found.after !== undefined && numberedAnswers(found.after, found.text, found.at) !== null;
      // What was read counts, also while no plan can be asked, such as right after a start.
      const mayAsk = this.isAnswerable(ask) && !isForAfter && ((Date.parse(found.at) >= this.from && this.isReadable(ask, moves)) || this.numberedOf(ask, found, null) !== null ||
        (found.to !== undefined && this.numberedOf(found.to, asItsOwn(found), null) !== null));
      if (!this.isAnswerable(ask) || !(mayAsk || this.readings.has(ask.threadId!, messageId))) {
        if (ask.said && !isElsewhere) this.openByRule(ask, found);
        if (this.isAnswerable(ask) && (isElsewhere || this.isFromBefore(ask, found.at))) repeated = this.closedBefore(ask, found, []) ?? repeated;
        read.push(...this.noteMove(ask, found));
        how.set(messageId, byRules);
        continue;
      }
      const before = this.readOf(ask, found);
      const one = { ...found, at: this.writtenAt(ask.threadId!, found, before) };
      const isFromBefore = isElsewhere || this.isFromBefore(ask, found.at, one.at);
      if (isFromBefore) repeated = this.closedBefore(ask, one, before) ?? repeated;
      const reading = this.known(ask, one, before, isFromBefore) ?? (isFromBefore ? this.carried(ask, one) : null);
      if (reading) {
        read.push(reading);
        // With one item the word rules had their say already, and an unsure plan does not take it back.
        const isUnsure = reading.state === 'read' && [only, ...others].every(({ mark }) => reading.items[mark]?.settled === 'unsure' && (!others.length || reading.items[mark].ofOne));
        how.set(messageId, isUnsure ? byRules : 'read');
        continue;
      }
      const way = isFromBefore ? this.join(ask, one) : mayAsk ? this.follow(ask, one) : 'rules';
      // Lines with the numbers of the items are read by now.
      const plain = way === 'wait' ? this.finished(ask.threadId!, messageId, ask.askMessageId!) : null;
      if (plain) read.push(plain);
      if (way === 'rules' && ask.said) this.openByRule(ask, one);
      if (way === 'rules') read.push(...this.noteMove(ask, one));
      isMoving ||= moves && way === 'wait' && !plain;
      how.set(messageId, plain ? 'read' : way === 'rules' ? byRules : way);
    }
    const sum = this.sum(ask, read);
    const keepsOpen = sum.keepsOpen || (isMoving && !sum.closed);
    return { words: how, ...sum, keepsOpen, closed: sum.closed ?? (keepsOpen ? null : repeated), askReading: laidOn(ask) };
  }

  /** Whether anything that the person wrote in this thread was read, or is kept as gone. */
  knows(threadId: string): boolean {
    return this.readings.hasAny(threadId);
  }

  /** The messages that were read for an ask, or are kept as gone, with when the person wrote each. */
  readFor(threadId: string, askMessageId: string): Pick<Reading, 'messageId' | 'writtenAt'>[] {
    return this.readings.hasAny(threadId) ? this.readings.ofAsk(threadId, askMessageId) : [];
  }

  /**
   * The message was taken out of T3's queue, or its run ended before the agent had it. What it settled is open again. Returns
   * the asks it is open in, for a reader of T3 that took them for closed a moment ago. `closed` is an ask that it had closed
   * without a plan. That is kept too, for when T3 does not list its run any more.
   */
  gone(threadId: string, messageId: string, closed?: Pick<Reading, 'askMessageId' | 'writtenAt'>): string[] {
    for (const one of this.going) if (one.threadId === threadId && one.messageId === messageId) this.end(one);
    const known = this.readings.has(threadId, messageId) ? this.readings.ofMessage(threadId, messageId) : [];
    if (closed && !known.some((reading) => reading.askMessageId === closed.askMessageId)) {
      this.readings.put({ ...closed, threadId, messageId, wordsHash: '', items: {}, asksBack: false, state: 'gone' });
    }
    const read = known.filter(({ state }) => state === 'read' || state === 'going');
    if (read.length) this.readings.mark(threadId, messageId, 'gone');
    // The word rules can have closed the card of the ask that it was sent for.
    const sentFor = this.deps.store.replyByMessage(threadId, messageId)?.askMessageId;
    const open = [...new Set([...read.map((reading) => reading.askMessageId), ...(sentFor ? [sentFor] : [])])].filter((askMessageId) => {
      const card = this.cardOf({ threadId, askMessageId });
      return card !== null && this.withdraw(card, messageId, true);
    });
    if (open.length) this.tell(threadId);
    this.askNext(threadId);
    return open;
  }

  /**
   * Whether an answer from a card says something of this ask that nobody has read: a version before this one sent it, and left
   * its lines with the numbers of the items to the agent.
   */
  isMissed(asked: OpenAsk, words: PersonsWords): boolean {
    const ask = this.asOnCard(asked);
    if (!this.isAnswerable(ask) || this.readings.has(ask.threadId!, words.messageId) || this.goingOf(ask.threadId!, words).length) return false;
    const said = this.numberedOf(ask, words, null);
    // Its card knows what was put on Hold there.
    return said !== null && !(said.isWhole && Object.values(said.items).every(({ settled }) => settled !== 'yes'));
  }

  /**
   * Whether the person has put something of this ask off to another day, also when nobody could read to which, and when they took
   * the day off again or answered that item. No DONE of the agent closes such an ask, and no other ask does. `mark`: that item alone.
   */
  isPutOff({ threadId, askMessageId }: Pick<OpenAsk, 'threadId' | 'askMessageId'>, mark?: string): boolean {
    if (!threadId || !askMessageId) return false;
    return [...this.going].some((one) => one.threadId === threadId && one.asks.has(askMessageId) && !one.isUndone && mayMoveSome(one.text, one.beside)) ||
      this.putOffs(threadId, askMessageId, mark).length > 0;
  }

  /** What is known of the words that put something of an ask off, or the item with this mark. */
  private putOffs(threadId: string, askMessageId: string, mark?: string): Reading[] {
    return !this.readings.hasAny(threadId) ? [] : this.readings.ofAsk(threadId, askMessageId).filter(({ state, items }) =>
      (state === 'read' || state === 'going') && Object.entries(items).some(([of, verdict]) => (mark === undefined || of === mark) && isPutOffBy(verdict)));
  }

  /** Whether the person took back the day that this message of theirs gave the item with this mark, or went on from it since. */
  tookBack({ threadId, askMessageId }: Pick<OpenAsk, 'threadId' | 'askMessageId'>, mark: string, messageId: string): boolean {
    return Boolean(threadId && askMessageId && this.readings.get(threadId, messageId, askMessageId)?.items[mark]?.keeps);
  }

  /** The person takes back the day that they gave an item. It stands where the agent had put it, and stays open. */
  undoMove(card: InboxCard, index: number): void {
    const progress = extractDecisionProgress(card);
    const mark = itemsOf(card)[index]?.mark;
    for (const reading of this.readings.ofAsk(card.threadId ?? '', card.askMessageId ?? '')) {
      if (mark && reading.items[mark]?.settled === 'moved') this.readings.put(without(reading, (one) => one === mark));
    }
    this.deps.store.updateCardMetadata(card.id, { ...card.metadata, answeredDecisions: withoutDays(progress, [index]) });
    if (card.threadId) this.tell(card.threadId);
  }

  /**
   * The person says that these words move nothing. What they left open stays open. A card on which nothing is open closes, and so does
   * one with a single open item when nobody could read the words, since they were the answer to it. Beside a button for another item,
   * or one that put this item off, they were none. That is false when the words do not keep the card open any more.
   */
  movedNothing(card: InboxCard, messageId: string): boolean {
    if (this.keptBy(card)?.messageId !== messageId) return false;
    const [threadId, askMessageId] = [card.threadId!, card.askMessageId!];
    for (const one of this.going) if (one.threadId === threadId && one.messageId === messageId) this.end(one);
    const reading = this.readings.get(threadId, messageId, askMessageId)!;
    const text = this.lastWords.get(threadId)?.find(({ id }) => id === messageId)?.text ?? quotesOf(reading.items);
    const { items, revisions, held } = extractDecisionProgress(card);
    const [only, ...others] = itemsOf(card).filter(({ index }) => !items[index]);
    // What was pressed in the same message has its time, or that of its arrival when nobody knew how old it was.
    const isWith = (at: string | undefined) => Date.parse(at ?? '') >= Date.parse(reading.writtenAt) && Date.parse(at!) <= this.wentAt(threadId, messageId, reading.writtenAt);
    const isBeside = Object.values(revisions).some(isWith);
    const isTypedOn = (index: number) => isWith(revisions[index]) && !held?.[index];
    const its = only && reading.items[only.mark];
    // A line with the number of the item is about that one, whatever was pressed beside it. Without a plan nobody has read it.
    const isItsLine = its?.settled === 'moved' && !its.day && !this.isReadable(card, true);
    const isAnswer = only !== undefined && !others.length && (isItsLine || (its?.settled === 'unsure' && (!isBeside || isTypedOn(only.index)))) &&
      card.kind !== 'auth_grant' && lineThatMovesIt(text) === null && !this.deps.asksBack(card, isItsLine ? its.words : text);
    const closes = !only || isAnswer;
    const words = isItsLine ? its.words : keptWords(text);
    // They hold the card no longer, so it goes the way it went before them. An item that they gave a day keeps that, with an Undo of its own.
    const said = Object.fromEntries(Object.entries(reading.items).map(([mark, verdict]) => [mark, isKeptBy(card, verdict) ? NOTHING : verdict]));
    this.readings.put({ ...reading, state: 'read', items: isAnswer ? { ...said, [only.mark]: { settled: 'yes', words } } : said });
    if (closes) {
      const sentAt = this.deps.store.replyByMessage(threadId, messageId)?.sentAt ?? reading.writtenAt;
      this.write(card, { messageId, text, writtenAt: reading.writtenAt, sentAt }, isAnswer ? [{ ...only, words }] : [], [], [], 'close');
    }
    this.tell(threadId);
    return true;
  }

  /** Whether the agent never got this message, as a reader of T3 said last. */
  isGone(threadId: string, messageId: string): boolean {
    return this.readings.has(threadId, messageId) && this.readings.ofMessage(threadId, messageId).some(({ state }) => state === 'gone');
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

  /** What was read of a message for an ask, or null while a plan still reads it and when Dusk stopped before it had. */
  private finished(threadId: string, messageId: string, askMessageId: string): Reading | null {
    const reading = this.readings.get(threadId, messageId, askMessageId);
    return reading?.state === 'going' ? null : reading;
  }

  /** What was read of a message for any ask, now that a reader of T3 has it with this text, and the agent gets it. */
  private readOf(ask: OpenAsk, { messageId, text, at }: PersonsWords): Reading[] {
    const threadId = ask.threadId!;
    const wordsHash = hashOf(text);
    const read = this.readings.ofMessage(threadId, messageId);
    if (read.some((reading) => reading.wordsHash !== wordsHash)) {
      // The person edited it while it waited in the queue, so it is another message. They wrote it when T3 says, or now.
      const editedAt = Date.parse(at) > Date.parse(read[0].writtenAt) ? at : new Date().toISOString();
      this.gone(threadId, messageId);
      this.readings.forget(threadId, messageId);
      this.lastWords.set(threadId, this.lastWords.get(threadId)?.filter(({ id }) => id !== messageId) ?? []);
      this.remember(ask, { messageId, text, at: editedAt }, { isEdited: true });
      return [];
    }
    if (!read.some((reading) => reading.state === 'gone')) return read;
    // It was taken out of the queue to go into the run that was under way.
    return read.map((reading) => this.settleAgain(reading));
  }

  /** When the person wrote a message. T3 can date one that waited in its queue by when its run began. */
  private writtenAt(threadId: string, { messageId, at }: PersonsWords, [read]: readonly Reading[]): string {
    if (read) return read.writtenAt;
    const known = this.lastWords.get(threadId)?.find(({ id }) => id === messageId);
    return known && (known.isEdited || known.at < Date.parse(at)) ? new Date(known.at).toISOString() : at;
  }

  /**
   * Whether these words are for another ask alone, whatever that has in common with this one. An answer from a card here comes this
   * far only when this ask had no card yet as it went out. So the person had answered what this one repeats.
   */
  private isAside({ threadId }: OpenAsk, { messageId, isElsewhere }: PersonsWords): boolean {
    return isElsewhere === true && !this.deps.store.replyByMessage(threadId ?? '', messageId);
  }

  /**
   * Whether the person wrote this without having seen the ask, so that it is about what the agent had asked by then. An agent
   * asks at the end of its message, so nobody has seen it before that is finished. T3 and this inbox can have two times for the
   * words, by the clocks of two computers, and the earlier one counts.
   */
  private isFromBefore({ askCreatedAt, finishedAt }: OpenAsk, ...times: string[]): boolean {
    return Math.min(...times.map((at) => Date.parse(at))) < Math.max(Date.parse(askCreatedAt), Date.parse(finishedAt ?? '') || 0);
  }

  /**
   * What a message says of this ask, if it was `read` for it, or for other asks with the same items. The person never saw what
   * the agent asks for the first time after they wrote it. So those items stay open, whatever the words are.
   */
  private known(ask: OpenAsk, words: PersonsWords, read: readonly Reading[], isFromBefore: boolean): Reading | null {
    const [threadId, askMessageId, { messageId }] = [ask.threadId!, ask.askMessageId!, words];
    const marks = marksOf(ask);
    const same = this.ofToday(ask, read.find((reading) => reading.askMessageId === askMessageId));
    if (same) return same.state === 'going' ? null : same;
    const said = this.saidOf(threadId, messageId, read);
    if (isFromBefore ? !Object.keys(said).length || this.goingOf(threadId, words).length : !marks.every((mark) => said[mark])) return null;
    const card = this.cardOf(ask);
    const reading = without({
      threadId, messageId, askMessageId, wordsHash: hashOf(words.text), writtenAt: words.at, state: 'read',
      items: Object.fromEntries(marks.map((mark) => [mark, said[mark] ?? NOTHING])), asksBack: !words.isElsewhere && read.some((one) => one.asksBack),
    }, card && this.overruled(card, words.at, messageId));
    this.readings.put(reading);
    return reading;
  }

  /**
   * What was read for this ask, while it says something of the items that it has now. A reading of others is none: the agent may have
   * changed its message since. When the person took the words back, that still counts.
   */
  private ofToday(ask: OpenAsk, reading: Reading | undefined): Reading | null {
    if (!reading || marksOf(ask).every((mark) => reading.items[mark])) return reading ?? null;
    const { threadId, messageId, askMessageId } = reading;
    const card = this.cardOf(ask);
    if (card?.body === ask.body) this.carryOver(card, ask);
    const now = this.readings.get(threadId, messageId, askMessageId)!;
    if (now.state !== 'read' || marksOf(ask).some((mark) => now.items[mark])) return now;
    this.readings.forget(threadId, messageId, askMessageId);
    return null;
  }

  /**
   * An older version may have read other questions in the same text of the agent. What the person said of the only one it had holds for
   * all that stood in it, and else for the one with the same words.
   */
  private carryOver(before: InboxCard, now: Pick<OpenAsk, 'askMessageId' | 'items' | 'summary' | 'recommendedDefault'>) {
    if (!before.threadId || !before.askMessageId || before.askMessageId !== now.askMessageId || !this.readings.hasAny(before.threadId)) return;
    const [was, is] = [itemsOf(before), itemsOf(now)];
    const places = placesBefore(was.map((item) => ({ ...item, defaultAction: item.default ?? undefined })), is);
    const ofOne = was.length === 1 && is.length > 1 ? { ofOne: true as const } : {};
    for (const reading of this.readings.ofAsk(before.threadId, before.askMessageId)) {
      const { items } = reading;
      if (is.every(({ mark }) => items[mark])) continue;
      const said = is.map(({ mark }, i) => items[mark] ?? (places[i] >= 0 && items[was[places[i]].mark] ? { ...items[was[places[i]].mark], ...ofOne } : null));
      if (said.some(Boolean)) this.readings.put({ ...reading, items: Object.fromEntries(is.map(({ mark }, i) => [mark, said[i] ?? NOTHING])) });
    }
  }

  /** What lines with the numbers of an earlier ask say of this one, where it repeats the items of that. */
  private carried(ask: OpenAsk, words: PersonsWords): Reading | null {
    const { to, messageId } = words;
    const threadId = ask.threadId!;
    if (!to || this.readings.has(threadId, messageId) || this.goingOf(threadId, words).length || !this.numberedOf(to, asItsOwn(words), null)) return null;
    this.start(to, asItsOwn(words), null, { also: ask });
    return this.known(ask, words, this.readings.ofMessage(threadId, messageId), true);
  }

  /** What a message says of the items of all asks it was read for, or was pressed on. */
  private saidOf(threadId: string, messageId: string, read: readonly Reading[]): Reading['items'] {
    const pressed = this.pressed(threadId, messageId);
    // Words that the person took back settle nothing in an ask that repeats those items either. A button beside them stands.
    return Object.assign({}, pressed, ...read.map(({ state, items }) => (state === 'read' || state === 'going' ? items
      : Object.fromEntries(Object.keys(items).map((mark) => [mark, NOTHING])))),
      Object.fromEntries(Object.entries(pressed).filter(([, { settled }]) => settled === 'yes'))) as Reading['items'];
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
      if (entry?.by === 'words' || entry?.closed) continue;
      // The choices of a press are written down right before it goes out.
      const early = entry ? Date.parse(reply.sentAt) - Date.parse(entry.answeredAt) : NaN;
      if (entry && early > -1_000 && early < 120_000) said[mark] = { settled: 'yes', words: entry.text, choice: entry.choice };
      else if (!entry && closedIt) said[mark] = { settled: 'yes', words: card.resolutionNote ?? '', choice: 'override' };
    }
    // A press says nothing of the other items on its card.
    if (Object.keys(said).length) for (const { mark } of all) said[mark] ??= NOTHING;
    return said;
  }

  /**
   * Adds up what the messages settle, in the order they were written. The first one that settles an item counts, until a later one
   * opens it again. Of several days for one item the last counts.
   */
  private sum(ask: OpenAsk, read: readonly Reading[]): Pick<WordsRead, 'answered' | 'closed' | 'keepsOpen'> {
    const items: StoredAnsweredDecisionsState['items'] = {};
    const moved: Record<string, MovedDecision> = {};
    const revisions: Record<string, string> = {};
    let last: Reading | null = null;
    let isPutOff = false;
    const all = itemsOf(ask);
    const settled = new Set<number>();
    for (const reading of [...read].sort((a, b) => Date.parse(a.writtenAt) - Date.parse(b.writtenAt))) {
      if (reading.state !== 'read') continue;
      for (const { index, number, mark } of all) {
        const verdict = reading.items[mark];
        if ((verdict?.settled === 'again' || verdict?.settled === 'moved') && settled.delete(index)) {
          delete items[index];
          revisions[index] = reading.writtenAt;
        }
        isPutOff ||= verdict !== undefined && isPutOffBy(verdict);
        if (verdict?.settled === 'moved' && verdict.day && hasItems(ask)) moved[index] = movedBy(verdict, reading.messageId, mark, reading.writtenAt);
        if (verdict?.settled !== 'yes' || settled.has(index)) continue;
        settled.add(index);
        delete moved[index];
        last = reading;
        if (!hasItems(ask)) continue;
        items[index] = { choice: verdict.choice ?? 'override', text: verdict.words, answeredAt: reading.writtenAt, itemHash: mark, itemNumber: number,
          ...(verdict.choice ? {} : { by: 'words' as const }), said: reading.messageId };
        revisions[index] = reading.writtenAt;
      }
    }
    const hasDays = Object.keys(moved).length > 0;
    return {
      answered: hasItems(ask) && (last || hasDays) ? { askMessageId: ask.askMessageId ?? null, items, revisions, ...(hasDays ? { moved } : {}) } : null,
      closed: last && settled.size === all.length ? { at: last.writtenAt, writtenAt: last.writtenAt, words: this.shown(last), said: last.messageId } : null,
      keepsOpen: isPutOff && settled.size < all.length,
    };
  }

  /** The words of a message as its card keeps them: all that was read of it, or what was pressed. */
  private shown({ threadId, messageId, items }: Reading): string {
    const whole = this.lastWords.get(threadId)?.find((one) => one.id === messageId)?.text;
    return whole ? keptWords(whole) : quotesOf(items).slice(0, KEPT_WORDS);
  }

  private remember({ threadId, askMessageId }: Pick<OpenAsk, 'threadId' | 'askMessageId'>, { messageId: id, text, at, t3At: found }: PersonsWords,
    { isPress = false, isEdited = false } = {}) {
    if (!threadId) return;
    const words = this.lastWords.get(threadId) ?? [];
    const time = Date.parse(at) || 0;
    const t3At = found === undefined ? undefined : Date.parse(found);
    const known = words.find((one) => one.id === id);
    if (known) {
      known.asks.add(askMessageId ?? null);
      known.t3At = t3At ?? known.t3At;
      // T3 can show what Dusk sent before it has told Dusk so, and dates it later than the person.
      if (!known.isEdited) known.at = Math.min(known.at, time);
      return;
    }
    // A reader of T3 comes with every old message again, on each pass.
    if (words.length === REMEMBERED.messages && time <= words[0].at) return;
    const one: Remembered = { id, text: beginning(ownWords(text), REMEMBERED.length), at: time, t3At, asks: new Set([askMessageId ?? null]), isPress, isEdited };
    this.lastWords.delete(threadId);
    this.lastWords.set(threadId, [...words, one].sort((a, b) => a.at - b.at).slice(-REMEMBERED.messages));
    if (this.lastWords.size > 300) this.lastWords.delete(this.lastWords.keys().next().value!);
  }

  // ---- Asking a plan ----

  /** The readings of this message that go on. T3 can show what Dusk sent before it has told Dusk so. */
  private goingOf(threadId: string, { messageId, text }: PersonsWords): Going[] {
    return [...this.going].filter((one) => one.threadId === threadId &&
      (one.messageId === null ? one.wordsHash === hashOf(text) : one.messageId === messageId));
  }

  /** Joins a reading of words from before this ask, where it repeats what they are read for. Nothing else in it is read from them. */
  private join(ask: OpenAsk, words: PersonsWords): 'wait' | 'read' {
    const joined = this.goingOf(ask.threadId!, words).filter((one) => marksOf(one.ask).some((mark) => marksOf(ask).includes(mark)));
    for (const one of joined) one.asks.set(ask.askMessageId!, ask);
    return joined.some((one) => !one.isLate) ? 'wait' : 'read';
  }

  /** Joins a reading of this message that goes on, or starts one. */
  private follow(ask: OpenAsk, words: PersonsWords): 'wait' | 'rules' {
    const [threadId, askMessageId] = [ask.threadId!, ask.askMessageId!];
    // With one item the word rules close at once, as without a plan. It opens again when the plan says that nothing is settled.
    // Words that name a day may only move it, and then it would be gone for a moment.
    const waiting = (one: Going) => (one.isLate || (itemsOf(ask).length === 1 && !namesDay(words.text)) ? 'rules' : 'wait');
    const going = this.goingOf(threadId, words);
    const same = going.find((one) => one.asks.has(askMessageId)) ??
      going.find((one) => marksOf(ask).every((mark) => marksOf(one.ask).includes(mark)));
    if (same) {
      same.asks.set(askMessageId, ask);
      return waiting(same);
    }
    const name = nameOf(threadId, words.messageId, askMessageId) + hashOf(words.text);
    if (this.leftToRules.has(name)) return 'rules';
    const card = this.cardOf(ask);
    // Lines with the numbers of the items say the same whenever they are read, and whoever reads them.
    const numbered = this.numberedOf(ask, words, null);
    if (!numbered && Date.now() - Date.parse(words.at) > OLDEST_MS) return 'rules';
    if (!card && numbered?.isWhole) return this.start(ask, words, null) ? 'wait' : 'rules';
    if (!card) return itemsOf(ask).length > 1 && this.waitsForCard(threadId, askMessageId) ? 'wait' : 'rules';
    this.unfiled.delete(nameOf(threadId, askMessageId));
    // Nobody waits for it on a card that is off the list, unless their words closed it a moment ago.
    if (card.status !== 'open' && card.status !== 'snoozed' && !(ask.said && isClosedByWords(card))) return 'rules';
    const one = this.start(ask, words, null);
    if (!one) this.leaveToRules(name);
    return one ? waiting(one) : 'rules';
  }

  /** An ask as a reader of T3 has it, with what a plan read of it. The card of the same words knows that. */
  private asOnCard(ask: OpenAsk): OpenAsk {
    if (!ask.threadId || !ask.askMessageId || !this.deps.store.asksRead.get(ask.threadId, ask.askMessageId)) return ask;
    const card = this.cardOf(ask);
    const askReading = card?.body === ask.body ? laidOn(card) : undefined;
    return askReading ? { ...ask, metadata: { ...ask.metadata, askReading } } : ask;
  }

  /** The card that shows an ask now. */
  private cardOf({ threadId, askMessageId }: Pick<OpenAsk, 'threadId' | 'askMessageId'>): InboxCard | null {
    const card = threadId && askMessageId ? this.deps.store.getCardByAsk(threadId, askMessageId) : null;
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

  /**
   * Has a plan read a message. Those to one ask are read one after the other: the later ones go on from what the earlier ones
   * settled, and the last word counts.
   */
  private start(ask: OpenAsk, { messageId, text, at, after, stoppedFor, isForIt }: Omit<PersonsWords, 'messageId'> & { messageId: string | null }, rule: WordRule | null,
    { beside = null, also }: { beside?: Beside | null; also?: OpenAsk } = {}): Going | null {
    const threadId = ask.threadId!;
    const numbered = this.numberedOf(ask, { messageId, text, at, after, isForIt }, rule, beside?.row);
    // Lines that go by the numbers of the items are read from any time, those that need a plan too.
    const mayAsk = !numbered?.isWhole && (rule !== null || numbered !== null || Date.parse(at) >= this.from) && this.isReadable(ask, mayMoveSome(text, beside));
    if (!numbered && !mayAsk) return null;
    const items = itemsOf(ask);
    const one: Going = {
      threadId, messageId, text, wordsHash: hashOf(text), writtenAt: at, sentAt: at, since: new Date().toISOString(), ask, after, stoppedFor, isForIt,
      asks: new Map([ask, ...(also ? [also] : [])].map((each) => [each.askMessageId!, each])),
      beside: beside && {
        mayMove: beside.mayMove, movesOne: beside.movesOne, wordsAlone: beside.wordsAlone, toRead: new Set(items.filter(({ index }) => beside.toRead.includes(index)).map(({ mark }) => mark)),
        pressed: new Map(items.filter(({ index }) => index in beside.pressed).map(({ index, mark }) => [mark, beside.pressed[index]])),
      },
      row: beside?.row,
      // Dusk can have stopped while a plan read them. What was pressed beside them is on the card then.
      isWaitedFor: beside ? beside.mayMove : messageId !== null && this.readings.get(threadId, messageId, ask.askMessageId!)?.state === 'going',
      numbered, isPlain: false, isAsked: false, isLate: false, isUndone: false, byRule: rule && { ...rule, done: false, waits: false }, stop: new AbortController(), timers: [], ended: null,
    };
    const asked = mayAsk ? this.questionOf(one) : null;
    one.isPlain = !asked || (asked !== 'nothing' && !this.hasRoom(threadId));
    if (one.isPlain && !numbered) return null;
    this.going.add(one);
    this.after(one, this.waitMs, () => this.late(one));
    this.askNext(threadId);
    return one;
  }

  private after(one: Going, ms: number, then: () => void) {
    const timer = setTimeout(then, ms);
    timer.unref();
    one.timers.push(timer);
  }

  /** Puts the messages of a thread to the plan, the oldest first, while it reads no other one to the same ask. */
  private askNext(threadId: string) {
    const all = [...this.going].filter((one) => one.threadId === threadId);
    const busy = new Set(all.filter((one) => one.isAsked).flatMap((one) => [...one.asks.keys()]));
    for (const one of all.sort((a, b) => Date.parse(a.writtenAt) - Date.parse(b.writtenAt))) {
      const asks = [...one.asks.keys()];
      if (!one.isAsked && !asks.some((id) => busy.has(id))) this.ask(one);
      for (const id of asks) busy.add(id);
    }
  }

  /**
   * What the plan is asked about a message: the items of the ask it was written to, as they stood then. What earlier words of the
   * person had settled goes along, since later ones can open it again. What a button answered goes along only where the words may
   * move it, which words by themselves can do too. `nothing`: the person has gone on from all of it since. Null when it cannot be put
   * to a plan.
   */
  private questionOf(one: Going): { question: AnswerQuestion; items: AskedItem[]; card: InboxCard } | 'nothing' | null {
    const { threadId, messageId, text, writtenAt, ask, after, stoppedFor, isForIt, byRule, beside } = one;
    const card = this.cardsOf(one).at(-1);
    if (!card) return null;
    const written = Date.parse(writtenAt);
    const isBefore = (at: string) => Date.parse(at) <= written;
    const closedWith = isClosedByWords(card) && closedAt(card) <= written ? closedByWords(card)!.words : null;
    const { items: answers, revisions } = extractDecisionProgress(card);
    const settled = new Map(itemsOf(card).map(({ index, mark }) => [mark, answers[index] && { ...answers[index], answeredAt: revisions[index] ?? answers[index].answeredAt }]));
    const mayMove = one.isWaitedFor || ((!beside || beside.wordsAlone) && movesAway(ownWords(text)));
    const items = itemsOf(ask).flatMap((item): AskedItem[] => {
      const button = beside?.pressed.get(item.mark);
      if (button === null) return beside!.toRead.has(item.mark) ? [{ ...item, settledBy: null }] : [];
      if (button !== undefined) return mayMove ? [{ ...item, settledBy: button, isPressed: true }] : [];
      const by = settled.get(item.mark);
      // The person closed it without an answer, so there is nothing that they said.
      if (by?.closed) return [];
      // What the agent wrote is no answer of the person, who may say another one now.
      if (!by || by.whose === 'agent' || !isBefore(by.answeredAt)) return [{ ...item, settledBy: closedWith }];
      if (by.by === 'words') return [{ ...item, settledBy: by.text }];
      return mayMove || one.numbered?.items[item.mark]?.settled === 'moved' ? [{ ...item, settledBy: by.text, isPressed: true }] : [];
    });
    const isOver = this.overruled(card, writtenAt, messageId);
    if (items.every(({ mark }) => isOver(mark))) return 'nothing';
    // What they wrote about something else that this agent had asked says nothing here.
    const before = (this.lastWords.get(threadId) ?? []).filter(({ id, isPress, at, asks }) => id !== messageId && !isPress && at <= written && asks.has(ask.askMessageId!))
      .map((one) => one.text);
    // Words that Dusk sends were written on this very card. In T3 they can be for what the agent asked last, which may have no card.
    const others = [after, stoppedFor].flatMap((other) => (other ? [itemsOf(other).map((item) => item.ask).join(' / ')] : []));
    const later = byRule || isForIt ? [] : [...others, ...this.deps.store.asksAfter(card, writtenAt)];
    const question = answerQuestion(items, ask.body, before, ownWords(text), [...new Set(later)], writtenAt);
    return question && { question, items, card };
  }

  private ask(one: Going) {
    const asked = one.isUndone ? 'nothing' : one.isPlain ? null : this.questionOf(one);
    const over = (ended: Exclude<Going['ended'], null>) => {
      if (!this.going.has(one) || one.ended !== null) return;
      // What stands in lines with the numbers of the items counts also when no plan could read the rest.
      one.ended = ended === 'none' && one.numbered ? { items: one.numbered.items, asksBack: false } : ended;
      this.settleIfRead(one);
    };
    one.isAsked = true;
    if (!asked || asked === 'nothing') {
      over(asked ? { items: {}, asksBack: false } : 'none');
      return;
    }
    const { question, items, card: { workspace, groupId = null } } = asked;
    const about: AboutReading = {
      key: `answer:${nameOf(one.threadId, one.messageId ?? one.since + one.text, one.ask.askMessageId!)}`,
      workspace, groupId,
      stillWanted: () => {
        const cards = this.cardsOf(one);
        // A plan may read it where it was, and nobody knows that yet of where it is now.
        return this.going.has(one) && !one.isUndone && cards.every((card) => (card.groupId ?? null) === groupId && card.workspace === workspace) &&
          // The person may have closed the card meanwhile, or pressed the last button on it.
          cards.some((card) => card.status === 'open' || card.status === 'snoozed' || isClosedByWords(card) || (one.messageId !== null && this.isClosedBy(one.messageId, card)));
      },
    };
    this.after(one, GIVE_UP_MS, () => {
      one.stop.abort();
      over('none');
    });
    void this.deps.read(question, one.stop.signal, about).catch(() => null).then((reading) => {
      const said = reading && checked(question, reading);
      const verdict = ({ number, isPressed }: AskedItem) => {
        const its = said!.get(number)!;
        if (!isPutOffBy(its)) return isPressed ? UNSAID : its;
        // Without a day the answer of a button stands, and the card says which words keep it open.
        return its.day ? its : asKept(one.text, isPressed ? { ...UNSAID, words: its.words } : its);
      };
      over(said ? { items: withNumbered(Object.fromEntries(items.map((item) => [item.mark, verdict(item)])), one.numbered), asksBack: reading.asksBack } : 'none');
    });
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
    if (messageId === null || one.isUndone) return;
    for (const ask of one.asks.values()) this.openByRule(ask, { messageId, text: one.text, at: one.writtenAt });
    if (!byRule || byRule.done || !byRule.closes) return;
    // What they wrote after it leaves the card open, by the same rules.
    const all = [...this.going];
    if (all.slice(all.indexOf(one) + 1).some((later) => later.byRule?.closes === false && [...later.asks.keys()].some((id) => one.asks.has(id)))) return;
    byRule.done = true;
    byRule.close(messageId, one.sentAt);
    // The button beside them has answered the only item, and nobody could say that they move it.
    if (one.beside?.mayMove) this.readings.forget(one.threadId, messageId);
    // The person pressed send a while ago, so the card says which words close it now, and the page offers Undo.
    for (const card of byRule.waits ? this.cardsOf(one) : []) {
      if (card.status !== 'done' || card.resolvedAt !== one.sentAt) continue;
      const by: ClosedByWords = { at: new Date().toISOString(), writtenAt: one.writtenAt, words: keptWords(one.text), said: messageId };
      this.deps.store.updateCardMetadata(card.id, { ...card.metadata, closedByWords: by });
    }
  }

  /**
   * No plan can tell what a message moves to another day, or to which. So the ask stays until the person says more, or the agent
   * asks for the same anew. Returns that as the reading of the message. `marks` are the items that it was read for, in an ask from
   * after it that repeats some of them. Of the words from before this version only those from another inbox count, since nothing else
   * here says that something was moved.
   */
  private noteMove(ask: OpenAsk, { messageId, text, at, after, stoppedFor, isElsewhere, isMaybe }: PersonsWords, marks: readonly string[] | null = null, state: 'read' | 'going' = 'read',
    moves = movesAway(ownWords(text))): Reading[] {
    const status = this.cardOf(ask)?.status;
    // Without a list a failed run asks for nothing that could go to another day.
    const isForOther = stoppedFor !== undefined || (after !== undefined && !(after.kind === 'failed_run' && !after.items.length));
    if (isForOther || isElsewhere || !this.isAnswerable(ask) || !(status === 'open' || status === 'snoozed') || (!isMaybe && Date.parse(at) < this.from) || (!marks && this.isFromBefore(ask, at)) ||
      !moves || this.finished(ask.threadId!, messageId, ask.askMessageId!)) return [];
    const reading: Reading = {
      threadId: ask.threadId!, messageId, askMessageId: ask.askMessageId!, wordsHash: hashOf(text), writtenAt: at, state, asksBack: false,
      items: Object.fromEntries(marksOf(ask).map((mark) => [mark, !marks || marks.includes(mark) ? asKept(text) : NOTHING])),
    };
    this.readings.put(reading);
    return [reading];
  }

  /**
   * No plan can tell what a message is about that came after the words that closed a card. When the word rules take it for a
   * question back, all that words had settled there is open again.
   */
  private openByRule(ask: Pick<OpenAsk, 'threadId' | 'askMessageId'>, { messageId, text, at }: PersonsWords) {
    const card = this.cardOf(ask);
    if (!card || !isClosedByWords(card) || closedByWords(card)!.said === messageId) return;
    if (!(Date.parse(at) > closedAt(card)) || !this.deps.asksBack(card, ownWords(text))) return;
    const { items } = extractDecisionProgress(card);
    this.reopen(card, itemsOf(card).filter(({ index }) => !items[index] || items[index].by === 'words'), at);
  }

  /**
   * What a message says in lines with the numbers of the items. In T3 the person can have meant what the agent asked last, so
   * there it counts for nothing older. The rules on words never close an ask that was moved to another day. So an answer without a
   * number counts here too when it went out from the card of one with a single item after all such moves. So does the note that a
   * draft went out, when its ID names this ask.
   */
  private numberedOf(ask: OpenAsk, { messageId, text, at, after, isElsewhere, isForIt }: Omit<PersonsWords, 'messageId'> & { messageId: string | null }, rule: WordRule | null,
    row?: readonly number[]): Numbered | null {
    let said = after || isElsewhere ? null : numberedAnswers(ask, text, at, row);
    if (!said && isForIt && messageId && askOfReply(messageId, [ask.askMessageId])) said = draftWentOut(ask, text);
    if (!said && isForIt) {
      const moves = this.putOffs(ask.threadId!, ask.askMessageId!);
      if (moves.length && moves.every(({ writtenAt }) => Date.parse(writtenAt) < Date.parse(at))) said = onlyAnswer(ask, text, this.isReadable(ask, false));
    }
    if (!said || !(said.settled.size || said.moved.size || said.held.length)) return null;
    const card = rule || isForIt ? null : this.cardOf(ask);
    if (card && this.deps.store.asksAfter(card, at).length) return null;
    const verdict = (index: number): Verdict => {
      const words = said.settled.get(index);
      const moved = said.moved.get(index);
      return words !== undefined ? { settled: 'yes', words } : moved ? { settled: 'moved', ...moved } : said.held.includes(index) ? HELD : UNSAID;
    };
    return { isWhole: said.isWhole, items: Object.fromEntries(itemsOf(ask).map(({ index, mark }) => [mark, verdict(index)])) };
  }

  /** The cards that show an ask of this message now. */
  private cardsOf(one: Going): InboxCard[] {
    return [...one.asks.values()].map((ask) => this.cardOf(ask)).filter((card) => card !== null);
  }

  /** Writes down what a reading said, once T3 has the words too, and nothing else is on its way for the card. */
  private settleIfRead(one: Going) {
    if (one.ended === null || one.messageId === null || !this.going.has(one)) return;
    const { threadId, messageId, ended, writtenAt } = one;
    if (this.cardsOf(one).some((card) => this.deps.isBusy(card.id))) {
      this.after(one, BUSY_MS, () => this.settleIfRead(one));
      return;
    }
    this.end(one);
    if (ended === 'none') {
      one.isLate = true;
      this.useRule(one);
      for (const [askMessageId, ask] of one.asks) {
        this.leaveToRules(nameOf(threadId, messageId, askMessageId) + one.wordsHash);
        // Their button had closed the card, and the person opened it again. So they hold nothing there any more.
        if (one.isUndone && one.byRule?.done) continue;
        this.noteMove(ask, { messageId, text: one.text, at: writtenAt, after: one.after, stoppedFor: one.stoppedFor },
          one.row?.length ? marksOnRow(one.ask, one.row) : marksOf(one.ask), 'read', mayMoveSome(one.text, one.beside));
        this.noteRow(ask, { messageId, text: one.text, at: writtenAt }, one.row);
      }
    } else {
      // A plan can miss what the words move, and then the ask stays, as it does without a plan. Where a button has answered each item, it goes by the button.
      const isAnswered = one.isWaitedFor && this.cardsOf(one).every((card) => this.openCount(card) === 0);
      const isMissed = mayMoveSome(one.text, one.beside) && !one.after && !one.stoppedFor && !isAnswered && Object.values(ended.items).every((verdict) => verdict.settled !== 'yes' && !putsOff(verdict));
      if (isMissed) ended.items = Object.fromEntries(Object.entries(ended.items).map(([mark, verdict]) => [mark, isPutOffBy(verdict) ? verdict : asKept(one.text, verdict)]));
      // The same words can have been read for another ask that has these items.
      const said: Reading['items'] = Object.assign({}, ...this.readings.ofMessage(threadId, messageId).map((reading) => (reading.state === 'read' ? reading.items : {})), ended.items);
      const state = one.isUndone ? 'undone' : 'read';
      for (const [askMessageId, ask] of one.asks) {
        const card = this.cardOf(ask);
        const reading = without({
          threadId, messageId, askMessageId, wordsHash: one.wordsHash, writtenAt, state, asksBack: ended.asksBack,
          items: Object.fromEntries(marksOf(ask).map((mark) => [mark, said[mark] ?? NOTHING])),
        }, card && this.overruled(card, writtenAt, messageId));
        this.readings.put(reading);
        if (card && state === 'read') this.settle(card, one, reading.items);
      }
    }
    this.tell(threadId);
    this.askNext(threadId);
  }

  /**
   * Which items of a card, by their mark, words from `writtenAt` say nothing of any more: what the person pressed on since, also
   * to put it on Hold, and what a later message opened again, moved or left open with a question back. One that only does not
   * speak of an item takes nothing back. What they pressed together with these words, in one message, is no later than they are.
   */
  private overruled(card: InboxCard, writtenAt: string, messageId: string | null): (mark: string) => boolean {
    const isLater = (at: string | undefined, than = Date.parse(writtenAt)) => Date.parse(at ?? '') > than;
    const { items, revisions } = extractDecisionProgress(card);
    const pressedBy = this.wentAt(card.threadId!, messageId, writtenAt);
    const moved = new Set(itemsOf(card).filter(({ index }) => items[index]?.by !== 'words' && isLater(revisions[index], pressedBy)).map(({ mark }) => mark));
    const later = this.readings.ofAsk(card.threadId!, card.askMessageId!).filter((one) => one.state === 'read' && isLater(one.writtenAt));
    return (mark) => moved.has(mark) || later.some(({ items: { [mark]: verdict }, asksBack }) =>
      verdict?.settled === 'again' || verdict?.settled === 'moved' || (asksBack && (verdict?.settled === 'no' || verdict?.settled === 'unsure')));
  }

  // ---- What it does to the card ----

  /**
   * Whether this very message closed this card, by the word rules here or in a reader of T3. An answer from after it, a DONE of
   * the agent and the person's own hand have another time, and on a link another message.
   */
  private isClosedBy(messageId: string, card: InboxCard): boolean {
    if (card.status !== 'done' || !card.threadId || !card.resolvedAt) return false;
    const [by, link] = [closedByWords(card), closedByThread(card)];
    if (by) return by.said === messageId;
    if (link) return link.note === 'answered_in_t3' && link.by === messageId;
    if (this.deps.store.replyByMessage(card.threadId, messageId)?.sentAt === card.resolvedAt) return true;
    return card.resolutionNote === 'answered_in_t3' &&
      this.lastWords.get(card.threadId)?.find(({ id }) => id === messageId)?.t3At === Date.parse(card.resolvedAt);
  }

  /**
   * What closed the card of an ask that this one only repeats, when that were words that the agent had not read as it wrote this
   * one. The person has answered then, also while a plan still reads the words, so nobody is asked again. A plan that finds no
   * answer in them opens the card.
   */
  private closedBefore(ask: OpenAsk, words: PersonsWords, read: readonly Reading[]): ClosedByWords | null {
    const { messageId, text, at } = words;
    const threadId = ask.threadId!;
    const asks = this.isAside(ask, words) ? [ask.askMessageId!]
      : [ask.askMessageId!, ...read.map((one) => one.askMessageId), ...this.goingOf(threadId, words).flatMap((one) => [...one.asks.keys()]),
        this.deps.store.replyByMessage(threadId, messageId)?.askMessageId];
    for (const askMessageId of new Set(asks)) {
      const card = askMessageId ? this.cardOf({ threadId, askMessageId }) : null;
      const isSame = card?.askMessageId === ask.askMessageId && card?.body === ask.body;
      if (!card || !this.isClosedBy(messageId, card) || !(isSame || marksOf(ask).every((mark) => marksOf(card).includes(mark)))) continue;
      return closedByWords(card) ?? { at: card.resolvedAt!, writtenAt: at, words: keptWords(text), said: messageId };
    }
    return null;
  }

  /** Counts a reading once more, as far as the person has not gone on from it since. */
  private settleAgain(before: Reading): Reading {
    const card = this.cardOf(before);
    const reading = without({ ...before, state: 'read' }, card && this.overruled(card, before.writtenAt, before.messageId));
    this.readings.put(reading);
    const { threadId, messageId, items, writtenAt } = reading;
    const text = this.lastWords.get(threadId)?.find((one) => one.id === messageId)?.text ?? quotesOf(items);
    if (card) this.settle(card, { messageId, text, writtenAt, sentAt: writtenAt }, items);
    return reading;
  }

  /** Does on a card what a message says: folds what it settles, opens what it opens again, and closes the card with the last item. */
  private settle(card: InboxCard, one: Said, said: Reading['items']) {
    if (card.metadata.t3RuntimeRequest) return;
    const isByRule = this.isClosedBy(one.messageId!, card);
    const { items, revisions } = extractDecisionProgress(card);
    const all = itemsOf(card);
    // Who gives an item that they had settled another day, takes the answer back, also one that they pressed in the same message.
    const isNewer = ({ index, mark }: AskItem) => !items[index] || one.beside?.pressed.has(mark) ||
      // A press that was there before the words went out is older than they are, also when both waited for a connection.
      Date.parse(revisions[index] ?? items[index].answeredAt) <= this.wentAt(card.threadId!, one.messageId, one.writtenAt);
    const again = all.filter((item) => said[item.mark]?.settled === 'again' || (said[item.mark]?.settled === 'moved' && isNewer(item)));
    if (!isByRule && card.status !== 'open' && card.status !== 'snoozed') {
      if (!again.length || !isClosedByWords(card)) return;
      this.reopen(card, again, one.writtenAt);
      const now = this.deps.store.getCardById(card.id);
      // It is open now, so what the words move can get its day.
      if (now?.status === 'open') this.settle(now, one, said);
      return;
    }
    const open = all.filter((item) => !items[item.index]);
    const settled = open.filter((item) => said[item.mark]?.settled === 'yes');
    const back = again.filter((item) => items[item.index]);
    const moved = hasItems(card) ? all.filter((item) => said[item.mark]?.settled === 'moved' && said[item.mark].day && (!items[item.index] || back.includes(item))) : [];
    // They move something that a button had answered, and nobody could read to which day.
    const isKept = all.some((item) => items[item.index] && said[item.mark]?.settled === 'unsure' && said[item.mark].keeps && isNewer(item));
    const isAll = settled.length === open.length && !back.length && !isKept;
    // The rules closed its only item. The plan has to be sure that nothing was settled to open it again.
    const stands = isByRule && open.length === 1 && !['no', 'again', 'moved'].includes(said[open[0].mark]?.settled);
    if (!isAll && stands) return;
    // Buttons answered all of it, and the card was open only until somebody had read whether the words beside them move something.
    const isAnswered = isAll && !open.length;
    if (!settled.length && !back.length && !moved.length && (isAnswered ? isByRule || !one.isWaitedFor : !isByRule)) return;
    this.write(card, one, settled.map((item) => ({ ...item, words: said[item.mark].words })), back, moved.map((item) => ({ ...item, verdict: said[item.mark] })),
      isAll ? 'close' : isByRule ? 'open' : null);
  }

  /**
   * Opens a card that words had closed, with these items: the person asked something about them, took them back or put them on
   * Hold. All else that the words had settled stays folded.
   */
  private reopen(card: InboxCard, again: readonly AskItem[], at: string) {
    const { store } = this.deps;
    const by = closedByWords(card)!;
    const progress = extractDecisionProgress(card);
    for (const { index, number, mark } of hasItems(card) ? itemsOf(card) : []) {
      if (!again.some((item) => item.index === index)) {
        const answeredAt = progress.revisions[index] ?? new Date(closedAt(card)).toISOString();
        progress.items[index] ??= { choice: 'override', text: by.words, answeredAt, itemHash: mark, itemNumber: number, by: 'words', said: by.said };
        progress.revisions[index] ??= answeredAt;
      } else if (progress.items[index]) {
        delete progress.items[index];
        progress.revisions[index] = at;
      }
    }
    const { closedByWords: _, ...metadata } = card.metadata;
    store.transaction(() => {
      // What had settled them before counts no more, also when the word rules had closed the card with it.
      for (const id of new Set([by.said, ...this.readings.ofAsk(card.threadId!, card.askMessageId!).map(({ messageId }) => messageId)])) {
        if (id) store.replyLeavesOpen(card.threadId!, id, card.askMessageId!);
      }
      this.openAgain(card, at);
      store.updateCardMetadata(card.id, { ...metadata, ...(hasItems(card) ? { answeredDecisions: progress } : {}) });
      store.reconcileWorkstreamsFromOpenCards();
      store.recordAudit({
        action: 'answer_read', targetType: 'card', targetId: card.id, summary: `Open again after what you wrote or pressed: ${store.getCardById(card.id)?.title ?? card.title}`,
        detail: null,
      });
    });
    this.tell(card.threadId!);
  }

  /** Folds, opens and moves items of a card that is open or was closed by the rules, and closes it with the last of them. */
  private write(card: InboxCard, one: Said, settled: (AskItem & { words: string })[], back: readonly AskItem[], moved: (AskItem & { verdict: Verdict })[],
    then: 'close' | 'open' | null) {
    const { store } = this.deps;
    const messageId = one.messageId!;
    const progress = withoutDays(extractDecisionProgress(card), settled.map(({ index }) => index)) as ReturnType<typeof extractDecisionProgress>;
    // When they answered is when they wrote it, and what a press is held against. An item never goes back to an earlier answer.
    const newest = Math.max(0, ...[...settled, ...back].map((item) => Date.parse(progress.revisions[item.index] ?? '') || 0));
    const at = new Date(Math.max(Date.parse(one.writtenAt), newest + 1)).toISOString();
    for (const { index, number, mark, words } of hasItems(card) ? settled : []) {
      progress.items[index] = { choice: 'override', text: words, answeredAt: at, itemHash: mark, itemNumber: number, by: 'words', said: messageId };
      progress.revisions[index] = at;
      if (progress.legacyPending) progress.legacyPending = progress.legacyPending.filter((pending) => pending !== index);
    }
    for (const { index } of back) {
      delete progress.items[index];
      progress.revisions[index] = at;
    }
    for (const { index, mark, verdict } of moved) {
      // Of two days the one that they wrote last counts, whichever was read first.
      if (!(Date.parse(progress.moved?.[index]?.movedAt ?? '') > Date.parse(one.writtenAt))) (progress.moved ??= {})[index] = movedBy(verdict, messageId, mark, one.writtenAt);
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
      if (then === 'open') this.openAgain(card, one.sentAt);
      store.updateCardMetadata(card.id, {
        ...metadata, ...(hasItems(card) && settled.length + back.length + moved.length ? { answeredDecisions: progress } : {}),
        ...(then === 'close' ? { closedByWords: { at: new Date().toISOString(), writtenAt: one.writtenAt, words, said: messageId } satisfies ClosedByWords } : {}),
      });
      store.reconcileWorkstreamsFromOpenCards();
      const title = store.getCardById(card.id)?.title ?? card.title;
      store.recordAudit({
        action: 'answer_read', targetType: 'card', targetId: card.id,
        summary: then === 'close' ? `Closed by what you wrote: ${card.title}` : settled.length ? `Your words settled ${settled.length} of ${this.openCount(card)}: ${card.title}`
          : moved.length ? `Moved to another day by what you wrote: ${title}` : back.length ? `Open again after what you wrote or pressed: ${title}` : `Open again, your words left it open: ${title}`,
        detail: card.kind === 'auth_grant' ? null : words.slice(0, 240),
      });
    });
    if (then === 'close') this.deps.answered(card);
  }

  /**
   * `after` is when the words went out that left the card open: what is newer can close it, and nothing else. It is null for
   * words that did not get to the agent, since T3 may bring them after all. A paired link opens the ask with its card.
   */
  private openAgain(card: InboxCard, after: string | null) {
    this.deps.store.updateCardStatus(card.id, 'open', { resolutionNote: null });
    if (after) this.deps.store.movedByHand([card.id], after);
  }

  /**
   * Whether an item has its day from this message. A day from the button "Not now" does not name its message, and what was read of that one
   * does. Another message that the agent has can have given it the same day.
   */
  private isDayOf(messageId: string, card: InboxCard, index: number, { messageId: from, day }: MovedDecision): boolean {
    if (from !== null) return from === messageId;
    const mark = itemsOf(card)[index]?.mark ?? '';
    const gave = this.readings.ofAsk(card.threadId!, card.askMessageId ?? '').filter(({ items }) => items[mark]?.settled === 'moved' && items[mark].day === day);
    return gave.some((one) => one.messageId === messageId) && !gave.some((one) => one.messageId !== messageId && one.state === 'read');
  }

  /** Takes what one message settled off a card. Returns whether it had settled something there. */
  private withdraw(card: InboxCard, messageId: string, opens: boolean): boolean {
    const { store } = this.deps;
    const before = extractDecisionProgress(card);
    const days = Object.keys(before.moved ?? {}).filter((index) => this.isDayOf(messageId, card, Number(index), before.moved![index]));
    const progress = withoutDays(before, days) as typeof before;
    // The agent heard no "Not now" either
    for (const index of days) if (before.moved![index].messageId === null) delete progress.held?.[index];
    const mine = Object.keys(progress.items).filter((index) => progress.items[index].by === 'words' && progress.items[index].said === messageId);
    const { closedByWords: by, ...metadata } = card.metadata;
    const last = closedByWords(card)?.said;
    // Another message or a press may have closed it with the last item, and this one is open again too.
    const closed = card.status === 'done' && (last === messageId || (mine.length > 0 && itemsOf(card).every(({ index }) => progress.items[index])) ||
      // The word rules did, which settle no item by itself. What the person pressed is no matter of their words.
      (last === undefined && !Object.keys(progress.items).length && this.isClosedBy(messageId, card)));
    for (const index of mine) {
      delete progress.items[index];
      delete progress.revisions[index];
    }
    store.transaction(() => {
      for (const id of new Set([messageId, closed && last ? last : messageId])) store.replyLeavesOpen(card.threadId!, id, card.askMessageId ?? null);
      if (opens && closed) this.openAgain(card, null);
      if (mine.length || days.length || closed) {
        store.updateCardMetadata(card.id, {
          ...metadata, ...(closed || !by ? {} : { closedByWords: by }), ...(mine.length || days.length ? { answeredDecisions: progress } : {}),
        });
      }
      store.reconcileWorkstreamsFromOpenCards();
    });
    return mine.length > 0 || days.length > 0 || closed;
  }
}
