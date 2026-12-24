import { BRAND } from '@dusk/shared/brand';
import { REPLY_UNDO_MS } from '@dusk/shared/comms-people';
import type { Store } from '../db.js';
import type { OutgoingReply, ReplyFate } from '../types.js';
import { unknown, type Answerable, type createReplyDelivery, type Refusal, type ReplyRequest } from './reply.js';

/**
 * Replies that go out with one press. The press is the confirmation, so there is a moment to take it back, and it is
 * kept here rather than in the page: a page can close, and a phone stops it when it goes dark. Each reply goes out
 * once at most, and what became of it stands on its conversation.
 */

/** A reply that is later than this does not go out by itself any more: nobody expects it then. */
const LATE_MS = 30_000;
/** So many replies that were taken back before they came are known at a time. */
const KEPT = 200;

const TAKEN_BACK: Refusal = { status: 409, error: 'You took this reply back. Nothing went out.' };
const WAS_LATE = `${BRAND.name} was off, or its computer asleep, when it was due.`;

export interface OutgoingRepliesDeps {
  store: Store;
  delivery: Pick<ReturnType<typeof createReplyDelivery>, 'accept' | 'hand'>;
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
  /** Taken back before they came. A page that gives up on a reply can be faster than the reply. */
  const refused = new Set<string>();

  const replyIn = (commsId: string) => store.getCommsById(commsId)?.linkedReply?.outgoing;
  let isStopped = false;
  const tell = () => {
    if (!isStopped) changed();
  };

  const send = async (item: Answerable, reply: OutgoingReply, isLate: boolean): Promise<void> => {
    // What waits then stays for the next start
    if (isStopped) return;
    const stored = replyIn(item.id);
    if (stored?.id !== reply.id || stored.state !== 'waiting') return;
    const becomes = (state: OutgoingReply['state'], why?: string) => {
      // Put away while the reply was on its way: it is open again, or nobody finds the words
      if (state !== 'going' && store.getCommsById(item.id)?.state === 'archived') store.updateCommsState(item.id, 'needs_reply');
      store.setOutgoingReply(item.id, { ...reply, state, ...(why && { why }) });
      tell();
    };
    if (isLate) return becomes('back', WAS_LATE);
    // Stored before it leaves: after a stop in the middle nobody knows whether it arrived.
    becomes('going');
    const refusal = await delivery.hand(item, reply.text, () => {
      store.markReplySent(item.id, reply.text);
      store.setOutgoingReply(item.id, { ...reply, text: '', state: 'sent' });
    });
    if (!refusal) tell();
    else if (refusal === unknown) becomes('unsure');
    else becomes('back', refusal.error);
  };

  const wait = (item: Answerable, reply: OutgoingReply) => {
    if (isStopped) return;
    const [due, talk] = [Date.parse(reply.goesAt), item.conversationKey];
    // Never longer than that, also when the clock was set back since
    const left = Math.min(undoMs, Math.max(0, due - now()));
    timers.set(item.id, setTimeout(() => {
      timers.delete(item.id);
      const isLate = now() > due + LATE_MS;
      const sending = (underWay.get(talk) ?? Promise.resolve())
        .then(() => send(item, reply, isLate))
        .catch((err) => console.warn('[comms] What became of a reply could not be stored:', err))
        .finally(() => {
          if (underWay.get(talk) === sending) underWay.delete(talk);
        });
      underWay.set(talk, sending);
    }, left));
  };

  return {
    /** Takes a confirmed reply, which goes out in a moment. */
    take(request: ReplyRequest & { replyId: string; byAgent?: boolean }): Refusal | { taken: true } {
      if (refused.delete(request.replyId)) return TAKEN_BACK;
      const item = delivery.accept(request);
      if ('error' in item) return item;
      const at = now();
      const reply: OutgoingReply = {
        id: request.replyId, text: request.body, at: new Date(at).toISOString(),
        goesAt: new Date(at + undoMs).toISOString(), state: 'waiting', ...(request.byAgent && { byAgent: true }),
      };
      store.setOutgoingReply(item.id, reply);
      wait(item, reply);
      tell();
      return { taken: true };
    },

    /**
     * Takes a reply back, or says that it is too late. After `undone` it does not go out, also when it has not come yet.
     * `didNotArrive`: the person looked, and the service does not have it.
     */
    undo({ commsId, replyId, didNotArrive = false }: { commsId: string; replyId: string; didNotArrive?: boolean }): ReplyFate {
      const reply = replyIn(commsId);
      if (reply?.id !== replyId) {
        refused.add(replyId);
        if (refused.size > KEPT) refused.delete(refused.values().next().value!);
        return 'undone';
      }
      if (reply.state === 'going' || reply.state === 'sent' || (reply.state === 'unsure' && !didNotArrive)) return reply.state;
      clearTimeout(timers.get(commsId));
      timers.delete(commsId);
      store.setOutgoingReply(commsId, null);
      tell();
      return 'undone';
    },

    /** Goes on with what waited when the server stopped. */
    resume(): void {
      for (const item of store.commsOnTheirWay() as Answerable[]) {
        const reply = item.linkedReply.outgoing!;
        if (reply.state === 'going') store.setOutgoingReply(item.id, { ...reply, state: 'unsure' });
        else wait(item, reply);
      }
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
