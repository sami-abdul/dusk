import { api, ApiError, replyFailure, type CardDecideResult, type CardReplyResult } from './api';
import { sayMoved } from './card-moves';
import { askedOn } from './card-request';
import { cardToast } from './cardToast';
import { offersCopy } from './earlier-words';
import type { Source } from './environments-api';
import { isFinishedCard, quoted } from './finished-card';
import { replyToFinished } from './found-workstreams-api';
import { takeOverOldOutbox } from './old-outbox';
import { change, LIMIT_MS, nextOf, NO_ASK, noteArrival, outgoing, subscribeOutgoing, TURN_MS, underWay, unheard, type Outgoing } from './outgoing';
import { canReach, subscribeReach } from './reach';
import type { CardMoved, DashboardSnapshot, InboxCard } from './types';
import { getRemainingDecisionItems } from './urgency';
import { TOOL_NAMES } from './workstreams-words';

/**
 * Brings the messages of `outgoing.ts` to the server, one card at a time and in their order, until T3 has them.
 * A try without an answer is made again under the same ID, so nobody has to find out what became of it.
 */

/** The time between two tries. The last one counts for all that follow. */
const WAITS_MS = [2_000, 5_000, 10_000, 20_000, 30_000];
/** The time until the next try, when `misses` tries before the last one got no answer either. */
export const waitAfter = (misses: number): number => WAITS_MS[Math.min(misses, WAITS_MS.length - 1)];

/** Shows the state that an answer brings, before it returns. Null while nobody is let in, and then nothing goes out. */
let onSnapshot: ((snapshot: DashboardSnapshot) => void) | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
/** The cards that this window is at, or waits in line for. */
const busy = new Set<string>();

/** What an agent finished has no card to open, so its name stands in the words. */
const about = ({ cardId, title }: Outgoing, words?: string) => (isFinishedCard(cardId)
  ? { cardId: '', description: [quoted(title), words].filter(Boolean).join(': ') }
  : { cardId, cardTitle: title, description: words });

/** What stays to do on a card after an answer. Without anything it closes, and the next one opens. */
function leftOn(card: InboxCard | undefined): string | undefined {
  if (card?.status !== 'open') return undefined;
  const asked = askedOn(card);
  // While the plan reads the answer nobody knows how many it leaves.
  if (asked.reading) return undefined;
  const left = getRemainingDecisionItems(asked).length;
  if (left > 0) return `${left} ${left === 1 ? 'question is' : 'questions are'} still open on this card.`;
  // With an agent on it, a card stays until its tasks are done, and shows how that one stands.
  return card.request ? undefined : 'This card stays open.';
}

function cardStillMoved(card: InboxCard, { back }: CardMoved): boolean {
  return Boolean(back) && card.status === (back!.expectedStatus ?? card.status) &&
    (back!.expectedSnoozedUntil === undefined || (card.snoozedUntil ?? null) === (back!.expectedSnoozedUntil ?? null));
}

/** What became of the words besides what the app did with the card itself. */
function besides({ messageId, moved, snapshot }: CardReplyResult, card: InboxCard): string | undefined {
  if (messageId) return card.request ? `An agent works on the rest, on ${card.request.machine} in ${card.request.project}.` : 'An agent works on the rest.';
  if (!moved || (!cardStillMoved(card, moved) && !moved.priority)) return undefined;
  const ids = card.kind === 'tracker_triage' ? card.metadata.trackerItemIds : null;
  const tools = Array.isArray(ids) ? new Set(snapshot.trackers.filter(({ id }) => ids.includes(id)).map(({ source }) => TOOL_NAMES[source])) : [];
  const names = [...tools].join(' and ');
  return names && `The tasks stay as they are in ${names}.`;
}

function sayArrived(message: Outgoing, result: CardReplyResult | CardDecideResult): void {
  const { cards } = result.snapshot;
  const card = cards.find(({ id }) => id === message.cardId);
  const earlier = message.replaced ? offersCopy(message.replaced, about(message)) : undefined;
  if (result.moved && card) {
    if (earlier) cardToast.info('Your newer words were sent', { ...about(message), ...earlier });
    sayMoved(card, result.moved, result.snapshot, (snapshot) => onSnapshot?.(snapshot), besides(result, card));
    return;
  }
  // After midnight the tasks and their agent are on the card of the next day too, and the one that has closed still names them.
  const its = cards.filter(({ request }) => request?.press === message.id);
  const started = its.find(({ status }) => status === 'open') ?? its[0];
  if (started) {
    const { machine, project } = started.request!;
    cardToast.success('An agent works on it', { ...about(message, `On ${machine}, in ${project}.`), cardId: started.id });
    return;
  }
  const answers = message.request.to === 'decide' ? message.request.options.decisions.length : 0;
  const what = answers === 0 ? 'Reply sent' : answers === 1 ? 'Answer sent' : `${answers} answers sent`;
  cardToast.success(message.machine ? `${what} to ${message.machine}` : what,
    { ...earlier, ...about(message, [leftOn(card), earlier?.description].filter(Boolean).join(' ') || undefined) });
  if (result.askSuperseded && message.request.to !== 'finished') {
    cardToast.warning('The agent asked again meanwhile', about(message, 'Your reply went through. The card stays open with the newer ask.'));
  }
}

function sayStopped(message: Outgoing, status: number): void {
  // On a card that asks nothing they reply to nobody.
  const what = message.ask === NO_ASK || (message.request.to === 'reply' && message.request.options.start) ? 'Your words' : 'Your reply';
  const became = message.mayHaveArrived ? 'may have arrived' : what === 'Your words' ? 'were not sent' : 'was not sent';
  cardToast.error(`${what} ${became}`, about(message, message.reason));
  // The card is no longer what the person answered, so the page shows what it says now.
  if (status === 409) void api.getSnapshot().then((snapshot) => onSnapshot?.(snapshot), () => undefined);
}

/** One try. The card closes with the last message that waits for its ask, because a closed card takes no more. */
async function bring(message: Outgoing): Promise<CardReplyResult | CardDecideResult> {
  const { id, cardId, askCardId = cardId, ask, at, pressedAt = at, againAt = pressedAt, request, sentAnyway, knows } = message;
  const any = { clientRequestId: id, signal: AbortSignal.timeout(LIMIT_MS), ...(sentAnyway && { confirmNotDelivered: true }) };
  if (request.to === 'finished') {
    const { lane, attachments } = request.options;
    return replyToFinished(request.piece, request.message, { ...any, lane, attachments });
  }
  const more = outgoing().some((other) => other.cardId === cardId && other.ask === ask && other.at > at);
  const each = { ...any, waitedMs: Math.max(0, Date.now() - againAt), markDone: request.options.markDone !== false && !more };
  return request.to === 'reply'
    ? api.replyCard(askCardId, request.message, { ...request.options, ...each, ...(knows && { sendAnyway: knows }) })
    : api.decideCard(askCardId, { ...request.options, ...each });
}

/** What another window wrote last can be here a moment after its lock. */
const WRITTEN_MS = 250;

async function tryNext(cardId: string, alone: boolean): Promise<void> {
  if (nextOf(cardId)?.since !== undefined) await new Promise((done) => setTimeout(done, WRITTEN_MS));
  let message = nextOf(cardId);
  if (message?.since !== undefined && (alone || !underWay(message))) {
    // The window that made this try went away before an answer came.
    message = change(message.id, unheard);
  }
  if (!message || message.since !== undefined || !onSnapshot || !canReach() || message.nextAt > Date.now()) return;
  const { id } = message;
  change(id, (one) => ({ ...one, since: Date.now() }));
  let result: CardReplyResult | CardDecideResult;
  try {
    result = await bring(message);
  } catch (err) {
    const status = err instanceof ApiError ? err.status : 0;
    const { error, repeat, mayHaveArrived, needsEdit } = replyFailure(err);
    const failed = change(id, (one) => ({
      ...one,
      since: undefined,
      tries: one.tries + 1,
      nextAt: Date.now() + waitAfter(one.tries),
      mayHaveArrived: mayHaveArrived ?? one.mayHaveArrived ?? false,
      sentAnyway: one.sentAnyway && !mayHaveArrived,
      // Whoever is not let in is asked to sign in, and that says nothing of the message.
      ...(status !== 401 && { reason: error, stopped: !repeat, needsEdit, later: err instanceof ApiError ? err.laterActivity : undefined }),
    }));
    if (failed?.stopped) sayStopped(failed, status);
    return;
  }
  try {
    // The card first, so what was answered does not stand open again until it comes.
    onSnapshot?.(result.snapshot);
  } finally {
    noteArrival(message, result.messageId);
  }
  sayArrived(message, result);
}

/** Missing on a page without https. Two windows then send the same message, which T3 takes once. */
const locks = () => (typeof navigator === 'undefined' ? undefined : navigator.locks);

/** Runs `work` while no other window is at this card, and says whether that is sure. */
async function inTurn(cardId: string, work: (alone: boolean) => Promise<void>): Promise<void> {
  let begun = false;
  const begin = (alone: boolean) => {
    begun = true;
    return work(alone);
  };
  try {
    // A window that the device put to sleep can hold its lock for good.
    const signal = AbortSignal.timeout(TURN_MS);
    await (locks()?.request(`ci.sending.${cardId}`, { signal }, () => begin(true)) ?? begin(false));
  } catch (err) {
    if (begun) throw err;
    await begin(false);
  }
}

/** How long until the next message of a card has something to do. */
function waitOf(message: Outgoing): number {
  // Another window is at it. With a lock this one stands in line, and otherwise it lets that try run out.
  if (message.since !== undefined) return locks() ? 0 : message.since + TURN_MS - Date.now();
  return canReach() ? message.nextAt - Date.now() : Infinity;
}

function look(): void {
  clearTimeout(timer);
  if (!onSnapshot) return;
  let soonest = Infinity;
  for (const cardId of new Set(outgoing().map((message) => message.cardId))) {
    const message = busy.has(cardId) ? null : nextOf(cardId);
    if (!message) continue;
    const wait = waitOf(message);
    if (wait > 0) {
      soonest = Math.min(soonest, wait);
      continue;
    }
    busy.add(cardId);
    void inTurn(cardId, (alone) => tryNext(cardId, alone)).catch((err) => console.warn('[sending]', err)).finally(() => {
      busy.delete(cardId);
      look();
    });
  }
  if (soonest < Infinity) timer = setTimeout(look, soonest);
}

/** Nothing has to wait longer for what stood in its way until now. */
function hurry(): void {
  for (const { id } of outgoing()) {
    change(id, (one) => (one.stopped || one.since !== undefined || one.nextAt === 0 ? one : { ...one, tries: 0, nextAt: 0 }));
  }
}

/** The machines that could not be reached last time. */
let machinesAway = '';
/** Looks which machines the cards call away. One that is back gets at once what waits for it. */
export function noteMachines(cards: readonly InboxCard[]): void {
  const away = new Set(cards.map((card) => card as Partial<Source>).flatMap(({ stale, environmentId }) => (stale ? [environmentId] : [])));
  const now = [...away].sort().join();
  if (now === machinesAway) return;
  machinesAway = now;
  hurry();
}

/** The words that started an agent are there once the server says how that one stands, also when the answer to them got lost. */
export function noteStarted(cards: readonly InboxCard[]): void {
  for (const { request } of cards) {
    if (!request || request.state === 'starting' || request.state === 'away') continue;
    const message = outgoing().find(({ id }) => id === request.press);
    if (message && !underWay(message)) noteArrival(message, request.messageId);
  }
}

/** Sends as long as the page is let in, whichever of its views is open. Returns how to stop. */
export function startSending(take: (snapshot: DashboardSnapshot) => void): () => void {
  takeOverOldOutbox();
  onSnapshot = take;
  let could = canReach();
  const leave = [
    subscribeOutgoing(look),
    subscribeReach(() => {
      const can = canReach();
      if (can && !could) hurry();
      could = can;
      look();
    }),
  ];
  hurry();
  look();
  return () => {
    for (const end of leave) end();
    if (onSnapshot !== take) return;
    onSnapshot = null;
    clearTimeout(timer);
  };
}
