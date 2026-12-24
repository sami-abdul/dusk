import { BRAND } from '@dusk/shared/brand';
import { REPLY_UNDO_MS } from '@dusk/shared/comms-people';
import { isOnItsWay } from '@dusk/shared/sorting';
import type { Store } from '../db.js';
import type { OutgoingReply, ReplyUndone } from '../types.js';
import { REQUEST_TIMEOUT_MS } from './feed.js';
import { changed as movedOn, unknown, type Answerable, type createReplyDelivery, type Refusal, type ReplyRequest } from './reply.js';

/**
 * Replies that go out with one press. The press is the confirmation, so there is a moment to take it back, and it is
 * kept here rather than in the page: a page can close, and a phone stops it when it goes dark. Each reply goes out
 * once at most, and what became of it stands on its conversation. Whoever changes that says what they read there, so
 * two servers that share a database never send the same reply, and an Undo at one holds at the other.
 */

/** A reply that is later than this does not go out by itself any more: nobody expects it then. */
const LATE_MS = 30_000;
/** A timer later than this means the computer slept or the server stalled, so the reply gets its five seconds again. */
const STALL_MS = 1_500;
/** A service that has not said by then whether it has a reply never does. */
const ANSWER_MS = REQUEST_TIMEOUT_MS + 5_000;
/** After this a reply is looked at again whose state could not be stored, as when the database is locked. */
const AGAIN_MS = 1_000;
/** So many replies that were taken back are known at a time. */
const KEPT = 50;

const TAKEN_BACK: Refusal = { status: 409, error: 'You took this reply back. Nothing went out.' };
const WAS_LATE = `${BRAND.name} was off, or its computer asleep, when it was due.`;
const TOOK_LONG = 'The reply before it took too long.';

export interface OutgoingRepliesDeps {
  store: Store;
  delivery: Pick<ReturnType<typeof createReplyDelivery>, 'accept' | 'heldBack' | 'hand'>;
  /** Called with every change, so the page can show it. */
  changed: () => void;
  now?: () => number;
  undoMs?: number;
}

export function createOutgoingReplies({ store, delivery, changed, now = Date.now, undoMs = REPLY_UNDO_MS }: OutgoingRepliesDeps) {
  /** By the ID of the message they answer. */
  const timers = new Map<string, NodeJS.Timeout>();
  /** The last reply that goes out in each conversation. The next one there waits for it, so they arrive in order. */
  const underWay = new Map<string, Promise<void>>();
  /** Taken back, with their words when they had come by then. A page that gives up on a reply can be faster than the reply. */
  const undone = new Map<string, Omit<ReplyUndone, 'fate'>>();

  const iso = (ms: number) => new Date(ms).toISOString();
  const replyIn = (commsId: string) => store.getCommsById(commsId)?.linkedReply?.outgoing;
  const isLate = ({ goesAt }: OutgoingReply) => now() > Date.parse(goesAt) + LATE_MS;
  let isStopped = false;
  const tell = () => {
    if (!isStopped) changed();
  };

  const lookAgain = (commsId: string, err: unknown): void => {
    console.warn('[comms] What became of a reply could not be stored:', err);
    inAMoment(commsId, AGAIN_MS, () => goOn(commsId));
  };
  /** What waits when the server stops stays for the next start. */
  const inAMoment = (commsId: string, ms: number, then: () => void): void => {
    clearTimeout(timers.get(commsId));
    if (isStopped) return;
    timers.set(commsId, setTimeout(() => {
      timers.delete(commsId);
      try {
        then();
      } catch (err) {
        lookAgain(commsId, err);
      }
    }, ms));
  };

  /** Stores what became of a reply. What the service says of one counts also when nobody was sure of it by then. */
  const settle = (item: Answerable, reply: OutgoingReply, state: 'sent' | 'unsure' | 'back', why?: string): void =>
    store.transaction(() => {
      const next = { ...reply, state, ...(why && { why }), ...(state === 'sent' && { text: '' }) };
      const from = state === 'unsure' ? [reply.state] : [reply.state, 'unsure' as const];
      if (!from.some((before) => store.replaceOutgoingReply(item.id, { id: reply.id, state: before }, next))) return;
      if (state === 'sent') store.markReplySent(item.id, reply.text);
      // It was put away: it is open again, or nobody finds the words
      else if (store.getCommsById(item.id)?.state === 'archived') store.updateCommsState(item.id, 'needs_reply');
    });

  const send = async (item: Answerable, reply: OutgoingReply, wasLate: boolean): Promise<void> => {
    if (isStopped) return;
    const stored = replyIn(item.id);
    if (stored?.id !== reply.id || stored.state !== 'waiting') return;
    // A server that started meanwhile gave it more time
    if (stored.goesAt !== reply.goesAt) return wait(item, stored);
    const why = wasLate ? WAS_LATE : isLate(reply) ? TOOK_LONG : delivery.heldBack(item)?.error;
    if (why) settle(item, reply, 'back', why);
    else {
      // Stored before it leaves: after a stop in the middle nobody knows whether it arrived.
      const going: OutgoingReply = { ...reply, state: 'going', goesAt: iso(now()) };
      if (!store.replaceOutgoingReply(item.id, reply, going)) return;
      tell();
      const refusal = await delivery.hand(item, reply.text, () => settle(item, going, 'sent'));
      if (refusal === unknown) settle(item, going, 'unsure');
      else if (refusal) settle(item, going, 'back', refusal.error);
    }
    tell();
  };

  const wait = (item: Answerable, reply: OutgoingReply): void => {
    const talk = item.conversationKey;
    // Never longer than that, also when the clock was set back since
    inAMoment(item.id, Math.min(undoMs, Math.max(0, Date.parse(reply.goesAt) - now())), () => {
      const wasLate = isLate(reply);
      // After a short sleep or a stall nobody could press Undo in time, so give it five seconds again.
      if (!wasLate && now() - Date.parse(reply.goesAt) > STALL_MS) return goOn(item.id);
      const sending = (underWay.get(talk) ?? Promise.resolve())
        .then(() => send(item, reply, wasLate))
        .catch((err) => lookAgain(item.id, err))
        .finally(() => {
          if (underWay.get(talk) === sending) underWay.delete(talk);
        });
      underWay.set(talk, sending);
    });
  };

  /** Goes on with a reply from what is stored of it. */
  const goOn = (commsId: string): void => {
    const item = store.getCommsById(commsId) as Answerable | null;
    const reply = item?.linkedReply?.outgoing;
    if (!item || !isOnItsWay(reply)) return;
    if (reply.state === 'going') {
      // Another server can still hear from the service
      const left = Math.min(ANSWER_MS, Math.max(0, Date.parse(reply.goesAt) + ANSWER_MS - now()));
      return inAMoment(commsId, left, () => {
        settle(item, reply, 'unsure');
        tell();
      });
    }
    // Nobody could take it back while the server was off, so there is a moment for that again. However often the
    // server starts, a reply goes out soon after its press or not at all.
    if (now() > Date.parse(reply.at) + undoMs + LATE_MS) {
      settle(item, reply, 'back', WAS_LATE);
      return tell();
    }
    const next = { ...reply, goesAt: iso(now() + undoMs) };
    if (!store.replaceOutgoingReply(commsId, reply, next)) return goOn(commsId);
    wait(item, next);
    tell();
  };

  /**
   * Takes a reply back, or says that it is too late. After `undone` it does not go out, also when it has not come yet,
   * and whoever asks again hears the same. `didNotArrive`: the person looked, and the service does not have it.
   */
  const undo = (request: { commsId: string; replyId: string; didNotArrive?: boolean }): ReplyUndone => {
    const { commsId, replyId, didNotArrive = false } = request;
    const reply = replyIn(commsId);
    let words = undone.get(replyId) ?? {};
    if (reply?.id === replyId) {
      if (reply.state === 'going' || reply.state === 'sent' || (reply.state === 'unsure' && !didNotArrive)) return { fate: reply.state };
      // Another server was faster in this very moment
      if (!store.replaceOutgoingReply(commsId, reply, null)) return undo(request);
      clearTimeout(timers.get(commsId));
      timers.delete(commsId);
      words = { text: reply.text, ...(reply.byAgent && { byAgent: true }) };
      tell();
    }
    undone.set(replyId, words);
    if (undone.size > KEPT) undone.delete(undone.keys().next().value!);
    return { fate: 'undone', ...words };
  };

  return {
    undo,

    /** Takes a confirmed reply, which goes out in a moment. */
    take(request: ReplyRequest & { replyId: string; byAgent?: boolean }): Refusal | { taken: true } {
      if (undone.has(request.replyId)) return TAKEN_BACK;
      const item = delivery.accept(request);
      if ('error' in item) return item;
      const reply: OutgoingReply = {
        id: request.replyId, text: request.body, at: iso(now()), goesAt: iso(now() + undoMs), state: 'waiting',
        ...(request.byAgent && { byAgent: true }),
      };
      if (!store.replaceOutgoingReply(item.id, item.linkedReply.outgoing ?? null, reply)) return movedOn;
      wait(item, reply);
      tell();
      return { taken: true };
    },

    /** Goes on with what was on its way when the server stopped. That is for a server that people can reach by now. */
    resume(): void {
      for (const { id } of store.commsOnTheirWay()) inAMoment(id, 0, () => goOn(id));
    },

    /** Nothing goes out after this. */
    stop(): void {
      isStopped = true;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },

    /** Resolves once nothing goes out any more. */
    async settled(): Promise<void> {
      await Promise.all(underWay.values());
    },
  };
}
