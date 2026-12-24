import { plainLines, readClosingAsk, type ClosingAsk } from '../collectors/closing-card.js';
import type { PlainAsk } from '../collectors/plain-ask.js';
import { isAskedIn, takesOver, type Turn } from '../collectors/reports.js';
import {
  answersAsk, asksAgent, canBeFor, isForAsk, PER_THREAD_OPEN_ASK_CAP, quotesAsk, supersedesOpenAskInThread, type ComparedAsk, type ParsedClosingBlock,
} from '../collectors/t3.js';
import { readableText } from '../long-texts.js';
import type { NeedsOperatorItem } from '../types.js';
import {
  asksForSomething, isDoneWith, isUndone, ledTo, plainAsks, settles, time,
  type Closable, type Closed, type MessageMark, type ThreadEvidence,
} from './asks.js';

/**
 * What an agent asks without stopping for it, on a thread that the connection to T3 reads: a report asks while
 * the agent goes on, a wish once it is done. Several of them can wait at the same time, so one walk through the
 * messages says which still do. Its rules are those of the history reader in `evaluateT3ThreadAsks`.
 */

const REPLACED: Closed = { note: 'superseded_in_t3' };

type ClosingMark = MessageMark & { closing: ParsedClosingBlock };

/** The questions of each message as a card shows them. A thread is read often, and its messages mostly stay as they are. */
const onCards = new WeakMap<ParsedClosingBlock, ClosingAsk>();
function askOf({ closing, text }: ClosingMark): ClosingAsk {
  const ask = onCards.get(closing) ?? readClosingAsk('', '', readableText(text ?? ''), closing);
  onCards.set(closing, ask);
  return ask;
}

/** A question in plain words as if closing lines had held it. */
const asLines = new WeakMap<PlainAsk, ParsedClosingBlock>();
function linesOf(plain: PlainAsk): ParsedClosingBlock {
  const lines = asLines.get(plain) ?? plainLines(plain.ask);
  asLines.set(plain, lines);
  return lines;
}

/** A question that waits. The agent stopped for a `closing` one, also in plain words, and there is one of them at a time. */
interface Waiting {
  id: string;
  kind: 'report' | 'wish' | 'closing';
  items: readonly NeedsOperatorItem[];
  /** The question, as typed words and other questions are compared with it. */
  asked: ComparedAsk;
  /** Its message holds the text that the person is to approve. */
  hasDraft: boolean;
  /** What was said up to this time is no answer to it. */
  since: number;
  /** A person opened it again. */
  isReopened: boolean;
  /** The agent has not been done since it asked, nor stopped for something else. */
  isCurrent: boolean;
  /** A person wrote since the agent stopped for it, which closes its card whatever they said. */
  isHeard: boolean;
}

const isAsked = { since: -Infinity, isReopened: false, isCurrent: true, isHeard: false };

function waiting(mark: ClosingMark, kind: Waiting['kind']): Waiting {
  const { items, askText, kind: card, drafts } = askOf(mark);
  const asked = { dedupKey: mark.id, askText, bodyText: mark.text ?? '', kind: card, isAuthAsk: card === 'auth_grant', block: mark.closing, createdAt: mark.writtenAt };
  return { id: mark.id, kind, items, asked, hasDraft: drafts.length > 0, ...isAsked };
}

/** A question that waits in the inbox, when T3 does not show its message. */
function fromInbox({ askId: id, askAt, content }: Pick<Closable, 'askId' | 'content'> & { askAt?: string }, kind: Waiting['kind']): Waiting {
  const closing: ParsedClosingBlock = { state: 'NEEDS YOU', items: content?.items ?? [], hadExplicitAskLine: true };
  return waiting({ id, closing, text: content?.body ?? '', writtenAt: content?.writtenAt ?? askAt ?? '' } as ClosingMark, kind);
}

/**
 * Whether a message asks all of an older question again. A newer text of a draft takes the place of the older one,
 * whatever words ask for the yes to it. A wish that asks for that yes without the text leaves it to the one that has it.
 */
function asksAgain(newer: Waiting, older: Waiting): boolean {
  if (newer.hasDraft && supersedesOpenAskInThread(older.asked, newer.asked)) return true;
  return takesOver(newer.items, older.items, 'DONE') && !(newer.kind === 'wish' && older.hasDraft && !newer.hasDraft);
}

/** Whether a message that the agent did not stop for has the newest text of a draft that it did stop for. */
export function bringsItsDraft(mark: MessageMark, ask: Pick<Closable, 'askId' | 'content'>, own: MessageMark | undefined): boolean {
  if (mark.passing !== 'wish' || (own && !own.closing)) return false;
  const newer = waiting(mark as ClosingMark, 'wish');
  return newer.hasDraft && asksAgain(newer, own ? waiting(own as ClosingMark, 'closing') : fromInbox(ask, 'closing'));
}

/** Whether people only asked something back before a message with closing lines, or how it all stands. */
function askedBefore({ marks, sent }: ThreadEvidence, at: number): 'all' | 'back' | null {
  const asked = ledTo(marks, at).map(({ id, words }) => (words === null ? null : asksAgent(words, Boolean(sent?.has(id)))));
  if (!asked.length || asked.includes(null)) return null;
  return asked.includes('back') ? 'back' : 'all';
}

/** What a message says is needed: nothing when it says so, null when it does not say. */
function neededIn(evidence: ThreadEvidence, at: number): readonly NeedsOperatorItem[] | null {
  const { closing } = evidence.marks[at];
  if (!closing || closing.items.length) return closing?.items ?? null;
  // "None" in the answer to a question back says nothing about what was open before it.
  return closing.hadExplicitAskLine && askedBefore(evidence, at) !== 'back' ? [] : null;
}

/** Follows the thread. `stored` is a question that waits in the inbox, also when its message is not among these. */
function follow(evidence: ThreadEvidence, stored?: Closable) {
  const { marks, sent, doneRuleFrom = Infinity } = evidence;
  const plain = plainAsks(evidence);
  const closed = new Map<string, Closed>();
  let open: Waiting[] = [];
  /** Wishes that other questions ask already, together. Those have the cards. Once they go unanswered, these wait by themselves. */
  let behind: Waiting[] = [];
  let stopped: Waiting | null = null;
  const close = (ask: Waiting, how: Closed) => {
    if (ask === stopped) stopped = null;
    else closed.set(ask.id, how);
    open = open.filter((one) => one !== ask);
    behind = behind.filter((one) => one !== ask);
    // Whoever answers a question answers all that ask the same.
    if (how.answered) for (const one of behind) if (one.items.every((item) => isAskedIn(item, ask.items))) close(one, how);
  };
  /** The questions on the list that ask all of a wish already, together, without `left`. */
  const askedBy = (wish: Waiting, left: readonly Waiting[] = []): Waiting[] => {
    const cards = [...open.filter((ask) => !left.includes(ask)), ...(stopped && !stopped.isHeard ? [stopped] : [])]
      .filter((ask) => wish.items.some((item) => isAskedIn(item, ask.items)));
    return wish.items.every((item) => cards.some((ask) => isAskedIn(item, ask.items))) ? cards : [];
  };
  const reopenedAt = stored?.reopenedAt ?? null;
  const held = (since: number, isCurrent: boolean): Waiting =>
    ({ ...fromInbox(stored!, stored!.kind === 'report' ? 'report' : 'wish'), since, isReopened: reopenedAt !== null, isCurrent });
  if (reopenedAt !== null) open.push(held(time(reopenedAt), true));
  else if (stored && !marks.some((m) => m.id === stored.askId)) open.push(held(time(stored.askAt), false));

  const stopsFor = (mark: ClosingMark) => {
    for (const ask of [...open, ...behind]) if (ask.kind === 'wish') ask.isCurrent = false;
    return waiting(mark, 'closing');
  };

  /** A person answered on a card, or typed something in T3. */
  const hear = (mark: MessageMark, words: string) => {
    const answer: Closed = { note: 'answered_in_t3', answered: true, by: mark.id };
    const all = stopped ? [...open, stopped] : open;
    if (sent?.has(mark.id)) {
      const its = [...all, ...behind].find(({ id }) => id === sent.get(mark.id));
      if (its) close(its, answer);
      return;
    }
    if (stopped) stopped.isHeard = true;
    const asked = all.filter((ask) => mark.at > ask.since);
    const named = asked.filter((ask) => isForAsk(ask.asked, words));
    // Words that name none are for what the agent asked last: what it stopped for, or else its report.
    const current = quotesAsk(words) ? [] : asked.filter(({ isCurrent }) => isCurrent);
    const last = current.find(({ kind }) => kind === 'closing') ?? current.findLast(({ kind }) => kind === 'report')
      ?? (current.length === 1 ? current[0] : undefined);
    const its = named.length === 1 ? named[0] : last && (last === stopped || canBeFor(last.asked, words)) ? last : undefined;
    if (its && answersAsk(its.asked, words)) close(its, answer);
  };

  /** What no other question on the list asks any more, though nobody answered it. */
  const comeUp = () => {
    for (const wish of behind.filter((ask) => !askedBy(ask).length)) {
      behind = behind.filter((ask) => ask !== wish);
      open.push(wish);
    }
  };

  for (const [at, mark] of marks.entries()) {
    const { closing } = mark;
    comeUp();
    if (!mark.agent) {
      if (mark.human && mark.words !== null) hear(mark, mark.words);
      continue;
    }
    const isStored = mark.id === stored?.askId;
    if (mark.streaming || !closing) {
      if (isStored && reopenedAt === null) open.push(held(-Infinity, true));
      if (plain.has(mark)) stopped = stopsFor({ ...mark, closing: linesOf(mark.plain!) });
      continue;
    }
    if (stopped && settles(evidence, { askId: stopped.id }, at)) stopped = null;
    const needed = neededIn(evidence, at);
    const earlier = [...open, ...behind].filter((ask) => mark.at > ask.since);
    if (closing.state === 'DONE') {
      const asked = askedBefore(evidence, at);
      const isOld = !(mark.at >= doneRuleFrom);
      for (const ask of earlier) {
        const isNamed = needed !== null && (ask.kind === 'report' || takesOver(needed, ask.items, 'DONE'));
        const isSettled = asked === 'all' || (!ask.isReopened && isDoneWith(marks, { askId: ask.id, content: { items: [...ask.items] } }, at));
        if (isOld || (!isNamed && isSettled)) close(ask, REPLACED);
        else if (asked !== 'back') ask.isCurrent = false;
      }
      if (stopped && asked === 'all') stopped = null;
      else if (stopped && asked !== 'back') stopped.isCurrent = false;
      if (isOld && !isStored) continue;
    }
    const left = earlier.filter((ask) => open.includes(ask) || behind.includes(ask));
    if (needed !== null || closing.state === 'NEEDS YOU') for (const ask of left) if (ask.kind === 'report') close(ask, REPLACED);
    const asked = closing.items.length ? waiting({ ...mark, closing }, mark.passing ?? 'closing') : null;
    /** Older wishes that this message asks again in full. */
    const again = asked && asked.kind !== 'report' ? left.filter((ask) => ask.kind === 'wish' && asksAgain(asked, ask)) : [];
    const its = mark.passing && !(isStored && reopenedAt !== null) ? asked : null;
    // What other cards ask already, together, gets none of its own, unless it brings a text to send. Those keep their
    // priority, and are what was asked last.
    const cards = its?.kind === 'wish' && !its.hasDraft ? askedBy(its, again) : [];
    if (its && cards.length) {
      for (const ask of cards) ask.isCurrent = true;
      for (const ask of again) if (behind.includes(ask)) close(ask, REPLACED);
      behind.push(its);
      continue;
    }
    for (const ask of again) close(ask, REPLACED);
    if (asksForSomething(closing)) stopped = stopsFor({ ...mark, closing });
    if (its) open.push(its);
    // An agent that is done every hour, each time with another wish, does not fill the inbox. The oldest gives way.
    const wishes = open.filter((ask) => ask.kind === 'wish' && !ask.isReopened);
    if (wishes.length > PER_THREAD_OPEN_ASK_CAP) close(wishes[0], REPLACED);
  }
  comeUp();
  return { open, behind, closed };
}

/**
 * What the agent asked in passing that nobody answered, and no later message replaced or was done with. `behind` is
 * what other questions ask already, so it has no card while theirs are on the list.
 */
export function openInPassing(evidence: ThreadEvidence): Record<'open' | 'behind', MessageMark[]> {
  if (!evidence.marks.some((mark) => mark.passing)) return { open: [], behind: [] };
  const { open, behind } = follow(evidence);
  const those = (asks: readonly Waiting[]) => evidence.marks.filter((mark) => asks.some(({ id }) => id === mark.id));
  return { open: those(open), behind: those(behind) };
}

/** Why such a question that waits in the inbox is closed, and how, or null while nothing shows that it was dealt with. */
export function closureInPassing(ask: Closable, evidence: ThreadEvidence): Closed | null {
  const own = evidence.marks.find((mark) => mark.id === ask.askId);
  // The message itself says something else now. One that cannot be read does not show that.
  if (own && !own.streaming && !own.unread && !own.passing && !ask.reopenedAt) return REPLACED;
  const how = follow(evidence, ask).closed.get(ask.askId);
  if (how) return how;
  const wentBack = isUndone(evidence, ask.content?.writtenAt ?? ask.askAt) && !(evidence.undone.until <= time(ask.reopenedAt));
  return wentBack ? REPLACED : null;
}

/** The thread as the rules for reports read it. */
export function turnsOf(evidence: ThreadEvidence): Turn[] {
  return evidence.marks.map((mark, at) => ({
    id: mark.id, at: mark.writtenAt, runId: mark.runId, person: mark.words !== null,
    asks: mark.closing?.items.length ? askOf({ ...mark, closing: mark.closing }).items : neededIn(evidence, at),
  }));
}
