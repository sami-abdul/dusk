import { plainWords } from '@dusk/shared/markdown';
import { readAnswered, readRevisions } from '@/components/decision/logic';
import { toast } from '@/components/liquid-glass/glass-toast';
import { api, ApiError, type CardStateSnapshot, failureText } from './api';
import { cardToastRef, type ToastOffer } from './cardToast';
import { howClosed } from './closed-reason';
import { itemsSeen } from './items-seen';
import { capital, excerptOf, plannedWords } from './comms-words';
import { isGoingOut, nextOf } from './outgoing';
import { cameFrom, fromWhom, hideTarget, isOneOf, ruleThatHides, type HideTarget } from './rules';
import type { CardMoved, CardStatus, DashboardSnapshot, InboxCard, PreferenceRule, Priority } from './types';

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
  /** Is told which cards moved, also when that took a second try from the notice. */
  onMoved?: (ids: string[]) => void;
  /** What its notice says besides, when there is no trouble to speak of. */
  also?: string;
}

/** A move that can be taken back. */
interface Step {
  /** Its notice has the same ID, so what becomes of it is said in the same place. */
  id: string;
  /** When the person made it. */
  at: number;
  /** The card, when it was only one. Undo opens it. */
  card?: InboxCard;
  /** The cards that a person put away with it, and what tells that from another end of theirs. Tidying chooses by itself. */
  chosen?: { ids: string[]; to: CardStatus; note?: string };
  /** The restored card or embedded ask ID, resolved against the returned snapshot to find which card displays it. */
  openId?: string;
  shownId?: string;
  /** Where the cards came from. */
  from: CardStatus;
  /** How many stay because a reply is on its way to them. */
  staying: number;
  /** What still has to go back: every card as it was, and how the move left it. */
  left: CardStateSnapshot[];
  total: number;
  /** How many are back. The rest of those that went out had changed since. */
  back: number;
  /** The open questions on the row where Done was pressed. A new snapshot can arrive before the reply. */
  closing?: readonly number[];
  /** When only some questions of a card closed: how they open again, and the first of them. */
  part?: { question: number; reverse: () => Promise<DashboardSnapshot> };
  /** What a person asked a rule for, to hide later ones too, and the rule itself. */
  target?: HideTarget;
  ruleId?: string;
  /** The rules there were before it. The server turns one of these on again rather than make the same twice. */
  rulesBefore?: PreferenceRule[];
  show: Show;
  /** Settles once the move itself is through, or has failed, and the rule after it. */
  sent?: Promise<void>;
  /** Set while it is taken back. */
  going?: Promise<void>;
}

/** The server takes this many cards at once. */
const AT_ONCE = 200;
const KEPT = 20;
const STAYS_MS = 8_000;
const OURS = 'card-move-';

const MOVED: Record<CardStatus, string> = { open: 'reopened', snoozed: 'snoozed', done: 'closed', hidden: 'hidden' };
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
/** Whether the person put a card where it is, with a press in this window. */
export function isPutAway({ id, status, resolutionNote }: Pick<InboxCard, 'id' | 'status' | 'resolutionNote'>): boolean {
  const last = steps.findLast(({ chosen }) => chosen?.ids.includes(id))?.chosen;
  // One that came back since and was answered elsewhere has another note.
  return status !== 'open' && last?.to === status && (status !== 'done' || last.note === resolutionNote);
}
/** Whether Done in this window closed the row the person just left, while other rows of the card remain. */
export function closedRowHere(card: InboxCard, questions: readonly number[]): boolean {
  if (!questions.length || card.status !== 'open') return false;
  const step = steps.findLast((one) => one.card?.id === card.id && one.closing);
  if (!step?.closing || step.card?.askMessageId !== card.askMessageId || step.closing.length !== questions.length) return false;
  const answers = readAnswered(card);
  return questions.every((place) => step.closing!.includes(place) && answers[place]?.closed);
}

let earlier: Promise<void> = Promise.resolve();
/**
 * The cards whose priority is on its way, each with how it stands after that. What comes next for the card waits
 * for it. The server would take the new priority for somebody else's change otherwise, and leave the card alone.
 */
const ranked = new Map<string, Promise<InboxCard>>();

let openCard: (id: string, question?: number) => void = () => undefined;
/** The app says how a card opens, and the row of it that has a question. */
export function openCardsWith(open: (id: string, question?: number) => void): void {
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

/** What an agent asks may stand in the card that it works on. */
const hostOf = ({ cards }: DashboardSnapshot, id: string) =>
  cards.find((card) => card.id === id) ?? cards.find(({ request }) => request?.ask?.id === id);
const cardIn = (snapshot: DashboardSnapshot, id: string) => {
  const host = hostOf(snapshot, id);
  return host?.id === id ? host : host?.request?.ask;
};
const stands = (snapshot: DashboardSnapshot, id: string, status: CardStatus, snoozedUntil: string | null = null) => {
  const card = cardIn(snapshot, id);
  return card?.status === status && (card.snoozedUntil ?? null) === snoozedUntil;
};

type Standing = Pick<InboxCard, 'status' | 'snoozedUntil'> & Partial<Pick<InboxCard, 'resolutionNote'>>;

/**
 * What puts a card back as it was, as long as it stands as in `now`. In Open it has to have the same ask as
 * well, so a newer one stays there. For a card that went away it names no ask: the agent may ask again
 * meanwhile, and the card then comes back with the ask that waits now.
 */
const wayBack = (card: InboxCard, now: Standing): CardStateSnapshot => ({
  id: card.id,
  status: card.status,
  snoozedUntil: card.snoozedUntil ?? null,
  resolvedAt: card.resolvedAt ?? null,
  resolutionNote: card.resolutionNote ?? null,
  expectedStatus: now.status,
  expectedSnoozedUntil: now.snoozedUntil ?? null,
  expectedResolutionNote: now.resolutionNote,
  ...(now.status === 'open' && { expectedAskMessageId: card.askMessageId ?? null }),
});

/** "Marked done", "2 cards marked done", "200 of 300 cards marked done". */
const said = (words: string, total: number, some = total) =>
  total === 1 ? capital(words) : `${some === total ? '' : `${some} of `}${total} cards ${words}`;
const movedWords = (to: CardStatus, until?: string | null) =>
  MOVED[to] + (until ? ` until ${plannedWords(until, Date.now()).replace('today at ', '')}` : '');
const rankedWords = (priority: Priority) => `Priority is now ${priority}`;

interface Notice {
  card?: InboxCard;
  line?: string;
  type?: 'error' | 'warning' | 'loading';
  action?: { label: string; onAction: () => Promise<void> };
  /** A second button, for a way to somewhere else. */
  cancel?: { label: string; onCancel: () => void };
  /** What a person may want to do next. */
  offer?: ToastOffer;
}

function say(id: string, title: string, { card, line, type, action, cancel, offer }: Notice = {}): void {
  // A notice keeps its place when its words change. Where nobody sees that place, it comes to the front.
  if (toast.toasts().findIndex((shown) => shown.id === id) >= room) toast.dismiss(id);
  toast(title, {
    id,
    type: type ?? 'default',
    duration: type === 'loading' ? Infinity : STAYS_MS,
    description: line,
    // The button waits for the answer, which then stands in the same notice.
    action: action && { ...action, dismiss: false },
    cancel,
    data: card && { ...cardToastRef(card), offer },
  });
  noticesWithRoom(room);
}

/** Somebody, or an agent, changed a card before the press reached the server. */
const isConflict = (err: unknown) => err instanceof ApiError && err.status === 409;
/** The server itself said no, so trying again changes nothing. It may when a sign-in or some time was missing. */
export const isRefused = (err: unknown) =>
  err instanceof ApiError && err.isServerJsonError && err.status < 500 && ![401, 408, 429].includes(err.status);

/** After a conflict the page shows how things stand now. If it cannot find out, that is the trouble to speak of. */
async function lookAgain(err: unknown, show: Show): Promise<{ snapshot?: DashboardSnapshot; trouble: unknown }> {
  if (!isConflict(err)) return { trouble: err };
  try {
    const snapshot = await api.getSnapshot();
    show(snapshot);
    return { snapshot, trouble: err };
  } catch (noAnswer) {
    return { trouble: noAnswer };
  }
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

const noteFor = (cards: InboxCard[], to: CardStatus) => (cards.length === 1 ? NOTES[to] : `batch_${to}_in_inbox`);

/** How a card stands after a move. The page has only the newest closed cards, so it can be missing. */
const standing = (snapshot: DashboardSnapshot, id: string, to: CardStatus, note?: string): Standing =>
  cardIn(snapshot, id) ?? { status: to, snoozedUntil: null, resolutionNote: note };

/**
 * Whether these cards already stand where the move puts them: a first try can go through although its answer
 * never comes. A card that was answered meanwhile is closed as well, but not by this. The server moves all of
 * them or none, so the ones the page still has speak for the closed ones it no longer has.
 */
function wentThrough(snapshot: DashboardSnapshot, cards: InboxCard[], to: CardStatus, { snoozedUntil }: Move): boolean {
  const seen = cards.flatMap(({ id }) => cardIn(snapshot, id) ?? []);
  return seen.length > 0 && (seen.length === cards.length || to === 'done' || to === 'hidden') &&
    seen.every((card) => stands(snapshot, card.id, to, snoozedUntil) && (to !== 'done' || card.resolutionNote === noteFor(cards, to)));
}

async function send(cards: InboxCard[], to: CardStatus, { snoozedUntil }: Move) {
  const note = noteFor(cards, to);
  if (cards.length === 1) {
    const [card] = cards;
    const { snapshot } = await api.setCardStatus(card.id, to, { snoozedUntil, note, ...buildCardStatusGuard(card) });
    return { snapshot, left: [wayBack(card, standing(snapshot, card.id, to, note))] };
  }
  const { snapshot, previousStates } = await api.batchSetCardStatus(cards.map(({ id }) => id), to, {
    snoozedUntil,
    note,
    expectedCardStates: Object.fromEntries(
      cards.map(({ id, status, updatedAt, askMessageId }) => [id, { status, updatedAt, askMessageId: askMessageId ?? null }])
    ),
  });
  return { snapshot, left: previousStates };
}

/**
 * Moves cards to Closed, to Later or back to Open, and says how it went. Only an open card takes a reply, so one
 * that a reply is on its way to stays open until that is through.
 */
export function moveCards(chosen: InboxCard[], to: CardStatus, move: Move, id = newId()): Promise<void> {
  const cards = to === 'open' ? chosen : chosen.filter((card) => !nextOf(card.id));
  if (cards.length === 0) {
    if (chosen.length === 1) say(id, 'Your reply is still on its way', { card: chosen[0], line: 'This card stays open until it is through. Remove the reply to put the card away now.' });
    else if (chosen.length > 1) say(id, 'Your replies are still on their way', { line: 'These cards stay open until they are through.' });
    return Promise.resolve();
  }
  const step: Step = {
    id, at: Date.now(), card: cards.length === 1 ? cards[0] : undefined, chosen: { ids: cards.map((card) => card.id), to, note: noteFor(cards, to) },
    from: cards[0].status, staying: chosen.length - cards.length, left: [], total: 0, back: 0, show: move.show,
  };
  // It counts from now on: Z right after Done means this one, also while the answer is still on its way.
  steps = [...steps, step].slice(-KEPT);
  step.sent = carryOut(step, cards, to, move);
  return step.sent;
}

async function carryOut(step: Step, cards: InboxCard[], to: CardStatus, move: Move): Promise<void> {
  if (cards.some((one) => ranked.has(one.id))) cards = await Promise.all(cards.map((one) => ranked.get(one.id) ?? one));
  const { id, card, staying, show } = step;
  const { snoozedUntil, onMoved, also } = move;
  let failed: unknown;
  let now: DashboardSnapshot | undefined;
  for (let at = 0; at < cards.length && !failed; at += AT_ONCE) {
    const some = cards.slice(at, at + AT_ONCE);
    try {
      const { snapshot, left } = await send(some, to, move);
      show(snapshot);
      now = snapshot;
      step.left.push(...left);
    } catch (err) {
      const { snapshot, trouble } = await lookAgain(err, show);
      if (snapshot && wentThrough(snapshot, some, to, move)) {
        now = snapshot;
        step.left.push(...some.map((one) => wayBack(one, standing(snapshot, one.id, to, noteFor(some, to)))));
      } else failed = trouble;
    }
  }

  step.total = step.left.length;
  if (step.total === 0) {
    forget(step);
    sayFailed(id, said(`not ${MOVED[to]}`, cards.length), failed, () => moveCards(cards, to, move, id), card);
    return;
  }
  say(id, said(movedWords(to, snoozedUntil), cards.length + staying, step.total), {
    card,
    type: failed ? 'warning' : undefined,
    line: isConflict(failed) ? 'Some of the others have just changed. You see them as they are now.'
      : failed ? failureText(failed)
        : staying > 0 ? 'The rest stays open until your replies are through.' : also,
    action: undo(step),
    offer: card && now && to === 'hidden' && staying === 0 ? hideLater(step, card, now) : undefined,
  });
  onMoved?.(step.left.map((state) => state.id));
}

/**
 * Closes these questions of a card, and nothing else of it. The agent hears nothing of that, as when a card closes. `also` is what
 * the notice says besides.
 */
export function closeQuestions(card: InboxCard, questions: readonly number[], { show, also }: Pick<Move, 'show' | 'also'>, id = newId()): Promise<void> {
  if (isGoingOut(card.id, questions)) {
    say(id, 'Your reply is still on its way', { card, line: 'These questions stay open until it is through. Remove the reply to close them now.' });
    return Promise.resolve();
  }
  const step: Step = { id, at: Date.now(), card, closing: questions, from: 'open', staying: 0, left: [], total: 0, back: 0, show };
  steps = [...steps, step].slice(-KEPT);
  const what = questions.length === 1 ? 'question' : `${questions.length} questions`;
  const seen = (now: InboxCard) => {
    const revisions = readRevisions(now);
    return {
      questions: questions.map((index) => ({ index, revision: revisions[index] ?? null })),
      expectedAskMessageId: now.askMessageId ?? null, ...itemsSeen(now),
    };
  };
  const send = async (): Promise<void> => {
    let failed: unknown;
    let now: DashboardSnapshot | undefined;
    try {
      now = (await api.closeQuestions(card.id, seen(card))).snapshot;
      show(now);
    } catch (err) {
      const { snapshot, trouble } = await lookAgain(err, show);
      // A first try can have gone through although its answer never came.
      const answers = readAnswered(cardIn(snapshot ?? { cards: [] as InboxCard[] } as DashboardSnapshot, card.id) ?? { items: [], metadata: {} });
      if (snapshot && questions.every((index) => answers[index]?.closed)) now = snapshot;
      else failed = trouble;
    }
    const closed = now && cardIn(now, card.id);
    if (!now || !closed) {
      forget(step);
      sayFailed(id, `${capital(what)} not closed`, failed, () => closeQuestions(card, questions, { show, also }, id), card);
      return;
    }
    const back = seen(closed);
    step.total = 1;
    step.part = { question: questions[0], reverse: async () => (await api.closeQuestions(card.id, { ...back, undo: true })).snapshot };
    say(id, `${capital(what)} closed`, { card, line: also, action: undo(step) });
  };
  step.sent = send();
  return step.sent;
}

const undo = (step: Step) => ({ label: 'Undo', onAction: () => takeBack(step) });

/**
 * What the notice of a hidden card offers next: a rule that hides later ones as well. Nothing where a rule does
 * so already, or never would.
 */
function hideLater(step: Step, card: InboxCard, page: DashboardSnapshot): ToastOffer | undefined {
  const { cards, rules } = page;
  const target = hideTarget(card);
  if (!target || ruleThatHides(rules, target)) return undefined;
  const { id, show } = step;
  const [these, whose] = target.matchField === 'thread_id' ? ['this thread', 'of this thread']
    : [`cards ${fromWhom(target, page)}`, fromWhom(target, page)];

  const make = async () => {
    const slow = setTimeout(() => say(id, 'Saving the rule…', { card, type: 'loading' }), 500);
    try {
      const { rule, snapshot } = await api.addRule({ ruleType: 'suppress', ...target });
      step.ruleId = rule.id;
      show(snapshot);
      // Others may have been closed by hand since this card was. The page has only the newest closed ones, so
      // one that it no longer has went with the rule if it is one of these.
      const went = cards.filter((one) => {
        if (one.status !== 'open') return false;
        const after = cardIn(snapshot, one.id);
        return after ? after.resolutionNote === 'suppressed_by_rule' : isOneOf(one, target);
      }).length;
      const others = went === 1 ? 'Another card' : `${went} others`;
      say(id, 'Hidden from now on', {
        card,
        line: `${went > 0 ? `${others} ${whose} went to Closed. Later ones will too.` : `Later cards ${whose} go to Closed.`} The rule is in Settings.`,
        action: undo(step),
      });
    } catch (err) {
      say(id, 'The rule was not saved', {
        card, type: 'error', line: failureText(err), action: undo(step), offer: isRefused(err) ? undefined : offer,
      });
    } finally {
      clearTimeout(slow);
    }
  };
  const offer: ToastOffer = {
    label: `Always hide ${these}`,
    onPress: () => {
      // The card is on its way back, or is back already.
      if (step.going || !steps.includes(step)) return;
      step.target = target;
      step.rulesBefore = rules;
      return (step.sent = make());
    },
  };
  return offer;
}

type Told = Pick<Notice, 'card' | 'line' | 'type' | 'cancel'>;
/** Says which cards closed without a press here. They come back like those that a person closed. */
function sayClosed(title: string, left: CardStateSnapshot[], show: Show, { card, ...rest }: Told): void {
  const step: Step = { id: newId(), at: Date.now(), card, from: left[0].status, staying: 0, left, total: left.length, back: 0, show };
  steps = [...steps, step].slice(-KEPT);
  say(step.id, title, { ...rest, card, action: undo(step) });
}

/** Says which cards tidying closed. */
export const sayTidied = (left: CardStateSnapshot[], show: Show, told: Told): void =>
  sayClosed(`${left.length} card${left.length === 1 ? '' : 's'} closed`, left, show, told);

/** A card as the page showed it, as it is now under its own ID, and what the person wrote that closed it (null when closed by reading). */
export interface Answered {
  card: InboxCard;
  now: InboxCard;
  words: string | null;
}

const sentenceEnd = (text: string) => (/[.!?…][”"']?$/.test(text) ? text : `${text}.`);

/**
 * Says which cards closed because of what the person wrote to them, or because a reading saw nothing left waiting.
 * What an agent asked in the card that it works on closes by itself, and that card stays. `unsent`: they had begun to write more there.
 */
export function sayAnswered(closed: Answered[], show: Show, unsent = false): void {
  const [{ card, now, words }] = closed;
  const left = closed.map((one) => wayBack({ ...one.card, id: one.now.id }, one.now));
  const isQuestion = closed.some((one) => one.card.id !== one.now.id);
  const byWords = closed.every((one) => one.words !== null);
  const line = unsent ? 'What you had begun to write is still there.' : undefined;
  if (closed.length > 1) {
    const title = byWords
      ? (isQuestion ? `Your answers settled ${closed.length} questions` : `Your answers closed ${closed.length} cards`)
      : (isQuestion ? `${closed.length} questions closed` : `${closed.length} cards closed`);
    sayClosed(title, left, show, { line });
    return;
  }
  const said = words !== null ? excerptOf(plainWords(words), 140) : '';
  const reason = words === null ? excerptOf(howClosed(now) ?? 'Nothing on it waits for you any more', 140) : '';
  const title = words !== null
    ? (isQuestion ? 'Your answer settled this question' : 'Your answer closed this card')
    : (isQuestion ? 'This question closed' : 'This card closed');
  const detail = line ?? (words !== null ? (said && `You wrote “${said}”${/[.!?]$/.test(said) ? '' : '.'}`) : sentenceEnd(reason));
  sayClosed(title, left, show, { card, line: detail || undefined });
}

/**
 * Says what the app did with a card because the person's words on it asked for that. The card comes back like one that a
 * press moved. `line` says what became of the rest of the words.
 */
export function sayMoved(card: InboxCard, { back, priority }: CardMoved, page: DashboardSnapshot, show: Show, line?: string): void {
  const id = newId();
  if (!back) {
    say(id, priority ? rankedWords(priority) : 'This card stays here', {
      card,
      line: [priority ? undefined : 'It has changed since, or the time you named is over.', line].filter(Boolean).join(' ') || undefined,
    });
    return;
  }
  const to = back.expectedStatus ?? card.status;
  const stillThere = card.status === to &&
    (back.expectedSnoozedUntil === undefined || (card.snoozedUntil ?? null) === (back.expectedSnoozedUntil ?? null));
  if (!stillThere) {
    if (line) say(id, 'This card stays as you left it', { card, line });
    return;
  }
  const step: Step = { id, at: Date.now(), card, from: back.status, staying: 0, left: [back], total: 1, back: 0, show };
  steps = [...steps, step].slice(-KEPT);
  say(id, said(movedWords(to, back.expectedSnoozedUntil), 1), {
    card, action: undo(step), offer: to === 'hidden' ? hideLater(step, card, page) : undefined,
    line: [priority && `${rankedWords(priority)}.`, line].filter(Boolean).join(' ') || undefined,
  });
}

/** Opens again what closed by itself, and says so. `left` says how each card was and how it stands now, `cards` are those of the page. */
export function openAgain(left: CardStateSnapshot[], cards: readonly InboxCard[], show: Show): Promise<void> {
  const card = left.length === 1 ? cards.find(({ id }) => id === left[0].id) : undefined;
  return takeBack({ id: newId(), at: Date.now(), card, from: left[0].status, staying: 0, left: [...left], total: left.length, back: 0, show });
}

/** Gives a card another priority and says so. */
export async function prioritizeCard(card: InboxCard, priority: Priority, show: Show, id = newId()): Promise<void> {
  const before = ranked.get(card.id);
  const after = before ? before.then((now) => rank(now, priority, show, id)) : rank(card, priority, show, id);
  ranked.set(card.id, after);
  await after;
  if (ranked.get(card.id) === after) ranked.delete(card.id);
}

async function rank(card: InboxCard, priority: Priority, show: Show, id: string): Promise<InboxCard> {
  let whose = cameFrom(card) ? 'this thread' : card.sender ? 'this sender' : null;
  let now = card;
  try {
    const { snapshot } = await api.setCardPriority(card.id, priority, true, buildCardStatusGuard(card));
    show(snapshot);
    now = cardIn(snapshot, card.id) ?? card;
    const target = hideTarget(card);
    if (target?.matchField === 'due_tasks') whose = `cards ${fromWhom(target, snapshot)}`;
  } catch (err) {
    const { snapshot, trouble } = await lookAgain(err, show);
    if (!snapshot || cardIn(snapshot, card.id)?.priority !== priority) {
      sayFailed(id, 'Priority not changed', trouble, () => prioritizeCard(card, priority, show, id), card);
      return card;
    }
    // It may have got this priority in another way, and then nothing is remembered.
    whose = null;
  }
  say(id, rankedWords(priority), { card, line: whose ? `Remembered for ${whose}.` : undefined });
  return now;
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
  if (step.total === 0) return;
  if (step.part) return reopenQuestions(step, step.part);
  step.openId ??= step.left.length === 1 ? step.left[0].id : undefined;
  let alsoGone: string | undefined;
  const soFar = () => (step.back > 0 ? said(`back in ${PLACE[step.from]}`, total, step.back) : said('not taken back', total));
  const slow = setTimeout(() => say(id, 'Taking it back…', { card, type: 'loading' }), 500);
  try {
    while (step.left.length > 0) {
      const some = step.left.slice(0, AT_ONCE);
      const { snapshot } = await api.batchRestoreCardStates(some);
      step.left = step.left.slice(AT_ONCE);
      // A card that came back by itself, with a newer ask for example, is back as well.
      step.back += some.filter((state) => stands(snapshot, state.id, state.status, state.snoozedUntil)).length;
      if (step.openId) step.shownId = hostOf(snapshot, step.openId)?.id ?? step.shownId;
      // The rule can be there although the answer that said so got lost.
      step.ruleId ??= step.target && ruleThatHides(snapshot.rules, step.target)?.id;
      show(snapshot);
    }
    if (step.ruleId) {
      const { ruleId } = step;
      const before = step.rulesBefore?.find((rule) => rule.id === ruleId);
      // Another card of the thread was hidden for good as well, and its notice still says so.
      const shared = steps.some((one) => one !== step && one.ruleId === ruleId);
      // A rule that was there already is as it was, and only one that this step made goes.
      if (shared) {
        alsoGone = 'The rule stays, for another card that you hid with it.';
      } else if (!before) {
        show((await api.deleteRule(ruleId)).snapshot);
        alsoGone = 'The rule is gone.';
      } else if (!before.active) {
        show((await api.toggleRule(ruleId, false)).snapshot);
        alsoGone = 'The rule is off again.';
      }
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
  const shownId = step.shownId ?? card?.id;
  const shownCard = card && shownId && shownId !== card.id ? { ...card, id: shownId } : card;
  if (step.back === total) say(id, soFar(), { card: shownCard, line: alsoGone });
  else if (card) say(id, soFar(), { card, type: 'warning', line: ['This card has changed since, so it stays as it is.', alsoGone].filter(Boolean).join(' ') });
  else say(id, soFar(), { type: 'warning', line: `${step.back > 0 ? 'The others' : 'They'} have changed since, so they stay as they are.` });
  if (shownCard && step.back > 0) openCard(shownCard.id);
}

async function reopenQuestions(step: Step, { reverse, question }: NonNullable<Step['part']>): Promise<void> {
  const { id, card, show } = step;
  try {
    show(await reverse());
    forget(step);
    say(id, 'Open again', { card });
    if (card) openCard(card.id, question);
  } catch (err) {
    const { trouble } = await lookAgain(err, show);
    if (isRefused(trouble)) forget(step);
    const changed = isConflict(trouble);
    say(id, 'Not taken back', {
      card, type: changed ? 'warning' : 'error', line: changed ? 'This card has changed since, so it stays as it is.' : failureText(trouble),
      action: isRefused(trouble) ? undefined : { label: 'Try again', onAction: () => takeBack(step) },
    });
  }
}

/** Whether Z takes back what this notice is about. */
export const takesBackNext = (noticeId: string): boolean => next()?.id === noticeId;

/** When the move was made that Z takes back next, or 0. A page with changes of its own takes back whichever was last. */
export const lastMoveAt = (withCards = true): number => {
  const step = next();
  return step && (withCards || toast.toasts().some((shown) => shown.id === step.id)) ? step.at : 0;
};

/** Takes back the last move that still can be. Where no cards are answered, only while its notice shows. */
export function takeBackLast(withCards: boolean): boolean {
  const step = next();
  if (!withCards && !toast.toasts().some((shown) => shown.id === step?.id)) return false;
  if (step) void takeBack(step);
  else if (steps.length === 0) say(`${OURS}none`, 'Nothing to undo');
  return true;
}
