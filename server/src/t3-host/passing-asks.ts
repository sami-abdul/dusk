import { plainLines, readClosingAsk, type ClosingAsk } from '../collectors/closing-card.js';
import type { PlainAsk } from '../collectors/plain-ask.js';
import { asksAllOf, isAskedIn, type Turn } from '../collectors/reports.js';
import {
  answersAsk, asksAgent, asksForSomething, canBeFor, isForAsk, quotesAsk, supersedesOpenAskInThread, type ComparedAsk, type ParsedClosingBlock,
} from '../collectors/t3.js';
import { collected } from '../collectors/thread-drafts.js';
import { cutText, readableText } from '../long-texts.js';
import type { NeedsOperatorItem } from '../types.js';
import {
  isDoneWith, isUndone, ledTo, plainAsks, saysNothingNew, settles, time, withAsides, OVER, REPLACED,
  type Closable, type Closed, type MessageMark, type ThreadEvidence, type Weigh,
} from './asks.js';
import { askOfReply } from './reply-ids.js';

/**
 * What an agent asks without stopping for it, on a thread that the connection to T3 reads: a report asks while
 * the agent goes on, a wish once it is done. The newest of them waits, beside a draft and what a person opened
 * again, until the agent stops for something. One walk through the messages says which. Its rules are those of the
 * history reader in `evaluateT3ThreadAsks`.
 */

type ClosingMark = MessageMark & { closing: ParsedClosingBlock };

/** The questions of each message as a card shows them. A thread is read often, and its messages mostly stay as they are. */
const onCards = new WeakMap<ParsedClosingBlock, ClosingAsk>();
function askOf({ closing, text, drafts }: ClosingMark): ClosingAsk {
  const ask = onCards.get(closing) ?? readClosingAsk('', readableText(text ?? ''), closing, drafts);
  onCards.set(closing, ask);
  return ask;
}

/** A question in plain words as if closing lines had held it. */
const asLines = new WeakMap<PlainAsk, ParsedClosingBlock>();
function linesOf(plain: PlainAsk, finishedAt: string): ParsedClosingBlock {
  const lines = asLines.get(plain) ?? plainLines(plain, finishedAt);
  asLines.set(plain, lines);
  return lines;
}

/** A question that waits. The agent stopped for a `closing` one, also in plain words. */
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
/** No answer that somebody types is longer. */
const LONGEST_ANSWER = 4_000;

function waiting(mark: ClosingMark, kind: Waiting['kind']): Waiting {
  const { items, askText, kind: card, drafts } = askOf(mark);
  const asked = { dedupKey: mark.id, askText, bodyText: mark.text ?? '', drafts: mark.drafts, kind: card, isAuthAsk: card === 'auth_grant', block: mark.closing,
    createdAt: mark.writtenAt };
  return { id: mark.id, kind, items, asked, hasDraft: drafts.length > 0, ...isAsked };
}

/** A question that waits in the inbox, when T3 does not show its message. */
function fromInbox({ askId: id, askAt, content }: Pick<Closable, 'askId' | 'content'> & { askAt?: string }, kind: Waiting['kind']): Waiting {
  const closing: ParsedClosingBlock = { state: 'NEEDS YOU', items: content?.items ?? [], hadExplicitAskLine: true };
  return waiting({ id, closing, ...collected(content?.body ?? ''), writtenAt: content?.writtenAt ?? askAt ?? '' } as ClosingMark, kind);
}

/** Whether a message has the newest text of an older draft, whatever words ask for the yes to it. */
const bringsText = (newer: Waiting, older: Waiting) => newer.hasDraft && supersedesOpenAskInThread(older.asked, newer.asked);

/** Whether a message that the agent did not stop for has the newest text of a draft that it did stop for. */
export function bringsItsDraft(mark: MessageMark, ask: Pick<Closable, 'askId' | 'content'>, own: MessageMark | undefined): boolean {
  if (mark.passing !== 'wish' || (own && !own.closing)) return false;
  const newer = waiting(mark as ClosingMark, 'wish');
  const older = own ? waiting(own as ClosingMark, 'closing') : fromInbox(ask, 'closing');
  return newer.hasDraft && (bringsText(newer, older) || asksAllOf(newer.items, older.items));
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
  if (!closing || closing.leavesOpen) return null;
  if (closing.items.length) return closing.items;
  // "None" in the answer to a question back says nothing about what was open before it.
  return closing.hadExplicitAskLine && askedBefore(evidence, at) !== 'back' ? [] : null;
}

/** Follows the thread. `stored` is a question that waits in the inbox, also when its message is not among these. */
function follow(evidence: ThreadEvidence, stored?: Closable) {
  const { marks, sent, doneRuleFrom = Infinity } = evidence;
  const plain = plainAsks(evidence);
  const closed = new Map<string, Closed>();
  let open: Waiting[] = [];
  /** The newest question that the agent stopped for, and a report on a failure after it that asks for nothing. */
  let stopped: Waiting[] = [];
  const close = (ask: Waiting, how: Closed) => {
    if (open.includes(ask)) closed.set(ask.id, how);
    open = open.filter((one) => one !== ask);
    stopped = stopped.filter((one) => one !== ask);
  };
  const reopenedAt = stored?.reopenedAt ?? null;
  const held = (since: number, isCurrent: boolean): Waiting =>
    ({ ...fromInbox(stored!, stored!.kind === 'report' ? 'report' : 'wish'), since, isReopened: reopenedAt !== null, isCurrent });
  if (reopenedAt !== null) open.push(held(time(reopenedAt), true));
  else if (stored && !marks.some((m) => m.id === stored.askId)) open.push(held(time(stored.askAt), false));

  const stopsFor = (mark: ClosingMark) => {
    for (const ask of open) ask.isCurrent = false;
    stopped.push(waiting(mark, 'closing'));
  };

  /** A person answered on a card, or typed something in T3. */
  const hear = (mark: MessageMark, words: string) => {
    const answer: Closed = { note: 'answered_in_t3', answered: true, by: mark.id };
    const all = [...open, ...stopped];
    // An answer from a card is for its question. That of another inbox names it in its ID.
    const isOwn = sent?.has(mark.id) === true;
    const sentFor = isOwn ? sent!.get(mark.id) : askOfReply(mark.id, all.map(({ id }) => id));
    if (isOwn || sentFor !== undefined) {
      const its = all.find(({ id }) => id === sentFor);
      if (its && (isOwn || answersAsk(its.asked, words))) close(its, answer);
      return;
    }
    for (const ask of stopped) ask.isHeard = true;
    const asked = all.filter((ask) => mark.at > ask.since);
    const named = asked.filter((ask) => isForAsk(ask.asked, words));
    // Words that name none are for what the agent asked last: what it stopped for, or else what it asked in passing.
    const current = quotesAsk(words) ? [] : asked.filter(({ isCurrent }) => isCurrent);
    const last = current.findLast(({ kind }) => kind === 'closing') ?? current.findLast(({ hasDraft, isReopened }) => !hasDraft && !isReopened)
      ?? (current.length === 1 ? current[0] : undefined);
    const its = named.length === 1 ? named[0] : last && (stopped.includes(last) || canBeFor(last.asked, words)) ? last : undefined;
    if (its && answersAsk(its.asked, words)) close(its, answer);
  };

  for (const [at, mark] of marks.entries()) {
    const { closing } = mark;
    if (!mark.agent) {
      if (mark.human && mark.words !== null) hear(mark, cutText(mark.words, LONGEST_ANSWER));
      continue;
    }
    const isStored = mark.id === stored?.askId;
    if (mark.streaming || !closing) {
      if (isStored && reopenedAt === null) open.push(held(-Infinity, true));
      if (plain.has(mark)) {
        stopped = [];
        stopsFor({ ...mark, closing: linesOf(mark.plain!, mark.finishedAt) });
      }
      continue;
    }
    stopped = stopped.filter(({ id }) => !settles(evidence, { askId: id }, at));
    const needed = neededIn(evidence, at);
    const earlier = open.filter((ask) => mark.at > ask.since);
    if (closing.state === 'DONE') {
      const asked = askedBefore(evidence, at);
      const isOld = !(mark.at >= doneRuleFrom);
      for (const ask of earlier) {
        // Its lines say what is left of that: they ask for it, or for something else in its place, or for nothing.
        const isNamed = needed?.length ? asksAllOf(needed, ask.items) || (!ask.hasDraft && !ask.isReopened)
          : needed !== null && ask.kind === 'report';
        const isSettled = !closing.leavesOpen &&
          (asked === 'all' || (!ask.isReopened && isDoneWith(marks, { askId: ask.id, content: { items: [...ask.items] } }, at)));
        if (isOld || (!isNamed && isSettled)) close(ask, OVER);
        else if (asked !== 'back') ask.isCurrent = false;
      }
      if (asked === 'all' && !closing.leavesOpen) stopped = [];
      else if (asked !== 'back') for (const ask of stopped) ask.isCurrent = false;
      if (isOld && !isStored) continue;
    }
    const left = earlier.filter((ask) => open.includes(ask));
    if (saysNothingNew(closing) && (left.length || stopped.some(({ isHeard }) => !isHeard))) continue;
    // A run that failed and says that there is nothing new asks for nothing.
    const isQuestion = closing.state === 'NEEDS YOU' ? asksForSomething(closing) : closing.items.length > 0 && !closing.leavesOpen;
    const saysNone = needed?.length === 0 || (closing.state === 'NEEDS YOU' && !isQuestion && !closing.leavesOpen);
    if (saysNone) for (const ask of left) if (ask.kind === 'report') close(ask, OVER);
    const asked = isQuestion ? waiting({ ...mark, closing }, mark.passing ?? 'closing') : null;
    // The newest question takes the place of what was asked in passing. A draft waits for an answer of its own, and so
    // does what a person opened again.
    if (asked) for (const ask of left) if (bringsText(asked, ask) || (!ask.hasDraft && !ask.isReopened)) close(ask, REPLACED);
    if (asksForSomething(closing)) stopsFor({ ...mark, closing });
    if (!asked || !mark.passing || (isStored && reopenedAt !== null)) continue;
    // What stays open and asks all of it already leaves no question that would need a card of its own. A text to send does.
    const cards = asked.hasDraft ? [] : [...open, ...stopped.filter(({ isHeard }) => !isHeard)]
      .filter((ask) => asked.items.some((item) => isAskedIn(item, ask.items)));
    if (cards.length && asked.items.every((item) => cards.some((ask) => isAskedIn(item, ask.items)))) {
      for (const ask of cards) ask.isCurrent = true;
    } else open.push(asked);
  }
  return { open, closed };
}

/**
 * What the agent asked in passing that nobody answered, and no later message replaced or was done with. Of the newest, `weigh`
 * says more. A draft is answered on its card.
 */
export function openInPassing(evidence: ThreadEvidence, weigh: Weigh = () => ({})): MessageMark[] {
  if (!evidence.marks.some((mark) => mark.passing)) return [];
  const { open, closed } = follow(evidence);
  const isOpen = (mark: MessageMark, asks: readonly Waiting[] = open) => asks.some(({ id }) => id === mark.id);
  const newest = evidence.marks.findLast((mark) => mark.passing && !askOf(mark as ClosingMark).drafts.length);
  const waits = () => {
    const { asides = [], stays = false } = weigh(newest!);
    return stays || Boolean(asides.length && closed.get(newest!.id)?.answered && isOpen(newest!, follow(withAsides(evidence, asides)).open));
  };
  const isLeftOpen = newest !== undefined && !isOpen(newest) && waits();
  return evidence.marks.filter((mark) => isOpen(mark) || (isLeftOpen && mark === newest));
}

/** Why such a question that waits in the inbox is closed, and how, or null while nothing shows that it was dealt with. */
export function closureInPassing(ask: Closable, evidence: ThreadEvidence): Closed | null {
  const own = evidence.marks.find((mark) => mark.id === ask.askId);
  // The message itself says something else now. One that cannot be read does not show that.
  if (own && !own.streaming && !own.unread && !own.passing && !ask.reopenedAt) return OVER;
  const how = follow(evidence, ask).closed.get(ask.askId);
  if (how) return how;
  const wentBack = isUndone(evidence, ask.content?.writtenAt ?? ask.askAt) && !(evidence.undone.until <= time(ask.reopenedAt));
  return wentBack ? OVER : null;
}

/** The thread as the rules for reports read it. */
export function turnsOf(evidence: ThreadEvidence): Turn[] {
  return evidence.marks.map((mark, at) => ({
    id: mark.id, at: mark.writtenAt, runId: mark.runId, person: mark.words !== null,
    asks: mark.closing?.items.length && !mark.closing.leavesOpen ? askOf({ ...mark, closing: mark.closing }).items : neededIn(evidence, at),
  }));
}
