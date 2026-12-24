import { toast } from '@/components/liquid-glass/glass-toast';
import { api, ApiError, type CardStateSnapshot, failureText } from './api';
import { cardToastRef } from './cardToast';
import { capital, plannedWords } from './comms-words';
import type { CardStatus, DashboardSnapshot, InboxCard, Priority } from './types';

/**
 * What a person does with cards apart from answering them: Done, Snooze, Hide, Reopen and Priority, for one
 * card or for many. Each says what happened and to which card. A card that moved can be taken back, from the
 * notice and with the key Z, for as long as the page stays open.
 */

type Show = (snapshot: DashboardSnapshot) => void;

export interface Move {
  /** Puts the server's answer on the page. */
  show: Show;
  snoozedUntil?: string;
  /** Why the card is hidden, in the person's own words. */
  note?: string;
  /** Hides others like it from now on. */
  rememberRule?: { matchField: 'keyword' | 'sender'; matchValue: string; reason: string; workspace: string };
  /** Is told which cards moved, also when that took a second try from the notice. */
  onMoved?: (ids: string[]) => void;
}

/** A move that can be taken back. */
interface Step {
  /** Its notice has the same ID, so what becomes of it is said in the same place. */
  id: string;
  /** The card, when it was only one. Undo opens it. */
  card?: InboxCard;
  /** Where the cards came from. */
  from: CardStatus;
  /** What still has to go back: every card as it was, and how the move left it. */
  left: CardStateSnapshot[];
  total: number;
  /** How many are back. The rest of those that went out had changed since. */
  back: number;
  ruleId?: string;
  show: Show;
  /** Settles once the move itself is through, or has failed. */
  sent?: Promise<void>;
  /** Set while it is taken back. */
  going?: Promise<void>;
}

/** The server takes this many cards at once. */
const AT_ONCE = 200;
const KEPT = 20;
const STAYS_MS = 8_000;
const OURS = 'card-move-';

const MOVED: Record<CardStatus, string> = { open: 'reopened', snoozed: 'snoozed', done: 'marked done', hidden: 'hidden' };
const PLACE: Record<CardStatus, string> = { open: 'Open', snoozed: 'Later', done: 'Closed', hidden: 'Closed' };
const NOTES: Partial<Record<CardStatus, string>> = { done: 'marked_done_in_inbox', hidden: 'hidden_by_operator' };

let count = 0;
const newId = () => `${OURS}${++count}`;
let steps: Step[] = [];
const forget = (step: Step) => {
  steps = steps.filter((one) => one !== step);
};
/** The step that Z takes back. */
const next = () => steps.findLast((step) => !step.going);
let earlier: Promise<void> = Promise.resolve();

let openCard: (id: string) => void = () => undefined;
/** The app says how a card opens. */
export function openCardsWith(open: (id: string) => void): void {
  openCard = open;
}

let room = 3;
/**
 * The app says how many notices have room. The oldest go once there is none for them. They would wait behind
 * the newer ones otherwise, and come back as if they were news. Z still takes their moves back.
 */
export function noticesWithRoom(count: number): void {
  room = count;
  for (const old of toast.toasts().slice(room)) if (old.id.startsWith(OURS)) toast.dismiss(old.id);
}

/** The state a person saw a card in. The server leaves a card alone that has changed since. */
export const buildCardStatusGuard = (card: Pick<InboxCard, 'status' | 'updatedAt' | 'askMessageId'>) => ({
  expectedStatus: card.status,
  expectedUpdatedAt: card.updatedAt,
  expectedAskMessageId: card.askMessageId ?? null,
});

const cardIn = (snapshot: DashboardSnapshot | null, id: string) => snapshot?.cards.find((card) => card.id === id);
const stands = (snapshot: DashboardSnapshot | null, id: string, status: CardStatus, snoozedUntil: string | null = null) => {
  const card = cardIn(snapshot, id);
  return card?.status === status && (card.snoozedUntil ?? null) === snoozedUntil;
};

/**
 * What puts a card back as it was, as long as it still stands as it does in `snapshot`. It names no ask: the
 * agent may ask again while the card is away, and the card then comes back with the ask that waits now.
 */
function wayBack(card: InboxCard, snapshot: DashboardSnapshot, to: CardStatus): CardStateSnapshot {
  const now = cardIn(snapshot, card.id);
  return {
    id: card.id,
    status: card.status,
    snoozedUntil: card.snoozedUntil ?? null,
    resolvedAt: card.resolvedAt ?? null,
    resolutionNote: card.resolutionNote ?? null,
    expectedStatus: now?.status ?? to,
    ...(now && { expectedSnoozedUntil: now.snoozedUntil ?? null, expectedResolutionNote: now.resolutionNote ?? null }),
  };
}

/** "Marked done", "2 cards marked done", "200 of 300 cards marked done". */
const said = (words: string, total: number, some = total) =>
  total === 1 ? capital(words) : `${some === total ? '' : `${some} of `}${total} cards ${words}`;

interface Notice {
  card?: InboxCard;
  line?: string;
  type?: 'error' | 'warning' | 'loading';
  action?: { label: string; onAction: () => Promise<void> };
}

function say(id: string, title: string, { card, line, type, action }: Notice = {}): void {
  toast(title, {
    id,
    type: type ?? 'default',
    duration: type === 'loading' ? Infinity : STAYS_MS,
    description: line,
    // The button waits for the answer, which then stands in the same notice.
    action: action && { ...action, dismiss: false },
    data: card && cardToastRef(card),
  });
  noticesWithRoom(room);
}

/** Somebody, or an agent, changed a card before the press reached the server. */
const isConflict = (err: unknown) => err instanceof ApiError && err.status === 409;
/** The server said no, so trying again changes nothing. */
const isRefused = (err: unknown) => err instanceof ApiError && err.status < 500;

/** After a conflict the page shows how things stand now. */
async function lookAgain(err: unknown, show: Show): Promise<DashboardSnapshot | null> {
  if (!isConflict(err)) return null;
  const snapshot = await api.getSnapshot().catch(() => null);
  if (snapshot) show(snapshot);
  return snapshot;
}

/** Nothing moved. Without a card it is about several. */
function sayFailed(id: string, title: string, err: unknown, again: () => Promise<void>, card?: InboxCard): void {
  if (isConflict(err)) {
    say(id, card ? 'This card has just changed' : 'Some of these cards have just changed', {
      card,
      type: 'warning',
      line: `You see ${card ? 'it as it is' : 'them as they are'} now.`,
    });
    return;
  }
  say(id, title, { card, type: 'error', line: failureText(err), action: isRefused(err) ? undefined : { label: 'Try again', onAction: again } });
}

const noteFor = (cards: InboxCard[], to: CardStatus, note?: string) =>
  cards.length === 1 ? (note ?? NOTES[to]) : `batch_${to}_in_inbox`;

async function send(cards: InboxCard[], to: CardStatus, { snoozedUntil, note, rememberRule }: Move) {
  if (cards.length === 1) {
    const [card] = cards;
    const { snapshot, createdRuleId } = await api.setCardStatus(card.id, to, {
      snoozedUntil,
      note: noteFor(cards, to, note),
      rememberRule,
      ...buildCardStatusGuard(card),
    });
    return { snapshot, left: [wayBack(card, snapshot, to)], ruleId: createdRuleId };
  }
  const { snapshot, previousStates } = await api.batchSetCardStatus(cards.map(({ id }) => id), to, {
    snoozedUntil,
    note: noteFor(cards, to),
    expectedCardStates: Object.fromEntries(
      cards.map(({ id, status, updatedAt, askMessageId }) => [id, { status, updatedAt, askMessageId: askMessageId ?? null }])
    ),
  });
  return { snapshot, left: previousStates, ruleId: undefined };
}

/** Moves cards to Closed, to Later or back to Open, and says how it went. */
export function moveCards(cards: InboxCard[], to: CardStatus, move: Move, id = newId()): Promise<void> {
  if (cards.length === 0) return Promise.resolve();
  const step: Step = {
    id, card: cards.length === 1 ? cards[0] : undefined, from: cards[0].status, left: [], total: 0, back: 0, show: move.show,
  };
  // It counts from now on: Z right after Done means this one, also while the answer is still on its way.
  steps = [...steps, step].slice(-KEPT);
  step.sent = carryOut(step, cards, to, move);
  return step.sent;
}

async function carryOut(step: Step, cards: InboxCard[], to: CardStatus, move: Move): Promise<void> {
  const { id, card, show } = step;
  const { snoozedUntil, onMoved } = move;
  let failed: unknown;
  for (let at = 0; at < cards.length && !failed; at += AT_ONCE) {
    const some = cards.slice(at, at + AT_ONCE);
    try {
      const { snapshot, left, ruleId } = await send(some, to, move);
      show(snapshot);
      step.left.push(...left);
      step.ruleId = ruleId;
    } catch (err) {
      const snapshot = await lookAgain(err, show);
      // A first try can have gone through although its answer never came. A card that was answered meanwhile
      // is closed as well, but not by this.
      const wentThrough = snapshot && some.every((one) => stands(snapshot, one.id, to, snoozedUntil) &&
        (to !== 'done' || cardIn(snapshot, one.id)?.resolutionNote === noteFor(some, to)));
      if (wentThrough) step.left.push(...some.map((one) => wayBack(one, snapshot, to)));
      else failed = err;
    }
  }

  step.total = step.left.length;
  if (step.total === 0) {
    forget(step);
    sayFailed(id, said(`not ${MOVED[to]}`, cards.length), failed, () => moveCards(cards, to, move, id), card);
    return;
  }
  const until = snoozedUntil ? ` until ${plannedWords(snoozedUntil, Date.now()).replace('today at ', '')}` : '';
  say(id, said(MOVED[to] + until, cards.length, step.total), {
    card,
    type: failed ? 'warning' : undefined,
    line: isConflict(failed) ? 'Some of the others have just changed. You see them as they are now.'
      : failed ? failureText(failed) : step.ruleId && 'Others like it will be hidden too.',
    action: { label: 'Undo', onAction: () => takeBack(step) },
  });
  onMoved?.(step.left.map((state) => state.id));
}

export async function prioritizeCard(card: InboxCard, priority: Priority, show: Show, id = newId()): Promise<void> {
  try {
    show((await api.setCardPriority(card.id, priority, true, buildCardStatusGuard(card))).snapshot);
  } catch (err) {
    const snapshot = await lookAgain(err, show);
    if (cardIn(snapshot, card.id)?.priority !== priority) {
      sayFailed(id, 'Priority not changed', err, () => prioritizeCard(card, priority, show, id), card);
      return;
    }
  }
  const whose = card.threadId ? 'thread' : card.sender ? 'sender' : null;
  say(id, `Priority is now ${priority}`, { card, line: whose ? `Remembered for this ${whose}.` : undefined });
}

/** Steps go back one after the other, so two quick presses never cross on the way to the server. */
function takeBack(step: Step): Promise<void> {
  step.going ??= earlier = Promise.allSettled([earlier, step.sent]).then(() => restore(step)).finally(() => {
    step.going = undefined;
  });
  return step.going;
}

async function restore(step: Step): Promise<void> {
  const { id, card, total, show } = step;
  // The move itself had failed.
  if (total === 0) return;
  const soFar = () => (step.back > 0 ? said(`back in ${PLACE[step.from]}`, total, step.back) : said('not taken back', total));
  const slow = setTimeout(() => say(id, 'Taking it back…', { card, type: 'loading' }), 500);
  try {
    while (step.left.length > 0) {
      const some = step.left.slice(0, AT_ONCE);
      const { snapshot } = await api.batchRestoreCardStates(some);
      step.left = step.left.slice(AT_ONCE);
      // A card that came back by itself, with a newer ask for example, is back as well.
      step.back += some.filter((state) => stands(snapshot, state.id, state.status, state.snoozedUntil)).length;
      show(snapshot);
    }
    if (step.ruleId) {
      // The cards first: without its rule the server would put a hidden one in Open, wherever it was before.
      show((await api.deleteRule(step.ruleId)).snapshot);
      step.ruleId = undefined;
    }
  } catch (err) {
    // What the server refuses must not stand in the way of the steps before it.
    if (isRefused(err)) forget(step);
    say(id, step.left.length > 0 ? soFar() : 'The rule is still there', {
      card,
      type: 'error',
      line: failureText(err),
      action: isRefused(err) ? undefined : { label: 'Try again', onAction: () => takeBack(step) },
    });
    return;
  } finally {
    clearTimeout(slow);
  }
  forget(step);
  if (step.back === total) say(id, soFar(), { card });
  else if (card) say(id, soFar(), { card, type: 'warning', line: 'This card has changed since, so it stays as it is.' });
  else say(id, soFar(), { type: 'warning', line: `${step.back > 0 ? 'The others' : 'They'} have changed since, so they stay as they are.` });
  if (card && step.back > 0) openCard(card.id);
}

/** Whether Z takes back what this notice is about. */
export const takesBackNext = (noticeId: string): boolean => next()?.id === noticeId;

/** Takes back the last move that still can be. Away from the Inbox only while its notice shows. */
export function takeBackLast(inInbox: boolean): boolean {
  const step = next();
  if (!inInbox && !toast.toasts().some((shown) => shown.id === step?.id)) return false;
  if (step) void takeBack(step);
  else if (steps.length === 0) say(`${OURS}none`, 'Nothing to undo');
  return true;
}
