import { useMemo } from 'react';
import { askTextHash, offeredWords } from '@dusk/shared';
import {
  parseStoredDraft,
  questionsOf,
  readAnswered,
  readRevisions,
  reconcileDecisionDraftAfterConflict,
  storedDraft,
  withNote,
  type DecisionDraft,
  type StoredAnswer,
} from '@/components/decision/logic';
import type { DecisionDraftState } from '@/components/decision/useDecisionDraft';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import type { Source } from '@/lib/environments-api';
import { askOf, isHeld, outgoing, send, take, useOutgoing, type Outgoing } from '@/lib/outgoing';
import { useCanReach } from '@/lib/reach';
import type { InboxCard } from '@/lib/types';
import { FILES_ONLY_MESSAGE } from './reply-matching';
import type { ReplyQueue } from './useCardReply';
import type { CardOutboxBadge, QueueDispatchPayload } from './useMessageQueue';

/** The files of messages on their way, for Edit. The browser keeps the messages, and its page keeps the files. */
const filesOf = new Map<string, File[]>();

/** The card with some of its answered questions open again, as they stand in the box while the person changes them. */
function withReopened(card: InboxCard, indices: readonly number[]): InboxCard {
  if (indices.length === 0) return card;
  const items = readAnswered(card);
  const revisions = readRevisions(card);
  for (const index of indices) {
    revisions[index] ??= items[index].answeredAt;
    delete items[index];
  }
  return { ...card, metadata: { ...card.metadata, answeredDecisions: { askMessageId: card.askMessageId ?? null, items, revisions } } };
}

/** The reply box with a message back in it, next to what stands there now. */
export function withMessage(current: DecisionDraft, { ask, draft, request, mayHaveArrived }: Outgoing, card: InboxCard): DecisionDraft {
  const { expectedAskMessageId } = request.options;
  // A closed card has its text cut short, so there the ID alone says it.
  const sameAsk = expectedAskMessageId === (card.askMessageId ?? null) && (card.status !== 'open' || ask === askOf(card));
  const decisions = request.to === 'decide' ? request.options.decisions : [];
  const answered = readAnswered(card);
  const revisions = readRevisions(card);
  // An answer that the person changes stays open, as long as the one they saw is still the one that counts.
  const changing = Object.keys(answered).map(Number).filter((index) => {
    const now = revisions[index] ?? answered[index].answeredAt;
    return (current.reopened.includes(index) && current.rows[index]?.baseAnsweredAt === now) ||
      (sameAsk && decisions.some((one) => one.index === index && one.expectedPriorAnsweredAt === now));
  });
  const fitting = reconcileDecisionDraftAfterConflict({
    currentDraft: current,
    // Choices stay only for the ask they were made for, in its own words.
    previousDraft: { ...parseStoredDraft(draft, expectedAskMessageId), askMessageId: sameAsk ? expectedAskMessageId : '' },
    submittedDecisions: decisions,
    submittedItems: questionsOf(JSON.parse(draft)),
    refreshedCard: withReopened(card, changing),
  });
  const next = { ...fitting, reopened: changing.filter((index) => fitting.rows[index]) };
  // The line of one that was brought back before stays, also when that holds only a choice.
  if (!mayHaveArrived) return current.askChanged === 'again' ? { ...next, askChanged: 'again' } : next;
  return sameAsk ? { ...next, askChanged: 'again' } : withNote(next, next.note, next.baseQuestionsHash, 'reply');
}

/** The card with the answers that are on their way to it, so nobody gives them a second time. */
export function withAnswersOnTheirWay(card: InboxCard, messages: readonly Outgoing[]): InboxCard {
  const mine = messages.filter(({ cardId }) => cardId === card.id);
  const going = mine.filter(({ stopped }) => !stopped);
  if (going.length === 0) return card;
  const ask = askOf(card);
  const items: Record<number, StoredAnswer> = readAnswered(card);
  for (const message of going.filter((one) => one.ask === ask)) {
    const { request } = message;
    const onItsWay = isHeld(message, mine) ? 'held' : true;
    const answer = (choice: StoredAnswer['choice'], text = ''): StoredAnswer => ({ choice, text, answeredAt: '', onItsWay });
    if (request.to === 'decide') {
      for (const one of request.options.decisions) {
        const read = one.reading === card.askReading?.id ? card.items[one.index] : undefined;
        items[one.index] = answer(one.choice, (read && offeredWords(read, one)) ?? one.overrideText);
      }
    } else if (request.options.markDone) {
      // A message that closes its card answers what is still open on it.
      card.items.forEach((_, index) => { items[index] ??= answer('override', request.message); });
    }
  }
  const askMessageId = card.askMessageId ?? null;
  return { ...card, metadata: { ...card.metadata, answeredDecisions: { askMessageId, items, revisions: readRevisions(card) } } };
}

export function useAnswersOnTheirWay(card: InboxCard): InboxCard {
  const messages = useOutgoing();
  return useMemo(() => withAnswersOnTheirWay(card, messages), [card, messages]);
}

/** What the list says of the messages that are on their way from each card. */
export function badgesOf(messages: readonly Outgoing[], online: boolean): Map<string, CardOutboxBadge> {
  return new Map([...new Set(messages.map(({ cardId }) => cardId))].map((id) => {
    const mine = messages.filter(({ cardId }) => cardId === id);
    const stopped = mine.filter((message) => message.stopped);
    const next = mine.find((message) => !message.stopped);
    const status = stopped.some(({ mayHaveArrived }) => mayHaveArrived) ? 'unconfirmed'
      : !next || stopped.length > 0 ? 'failed'
      : online && next.tries === 0 ? 'sending' : 'queued';
    return [id, { status, count: mine.length - stopped.length }];
  }));
}

export function useOutboxBadges(): Map<string, CardOutboxBadge> {
  const messages = useOutgoing();
  const online = useCanReach();
  return useMemo(() => badgesOf(messages, online), [messages, online]);
}

/**
 * Lets the reply box of a card send through `outgoing.ts`, and brings a message back into it. It gets the card as
 * the server has it, and `decision` knows of the answers on their way.
 */
export function useOutbox(card: InboxCard, decision: Pick<DecisionDraftState, 'draft' | 'pending' | 'replaceDraft'>) {
  const source = card.metadata?.environment as Source | undefined;

  const enqueue = ({ text, outgoingText, expectedAskMessageId, expectedItems, attachments, decisions, files }: QueueDispatchPayload) => {
    const about = { expectedAskMessageId, expectedTextHash: askTextHash(card), attachments };
    const id = send({
      cardId: card.id,
      title: cardToastRef(card).cardTitle ?? '',
      machine: source?.environmentName ?? null,
      ask: askOf(card),
      text: outgoingText,
      draft: storedDraft(decision.draft, card.items),
      request: decisions
        ? { to: 'decide', options: { ...about, decisions, note: text || undefined } }
        : {
            to: 'reply',
            message: text || FILES_ONLY_MESSAGE,
            // The server finds a question back by itself, and leaves the card open for it.
            options: { ...about, expectedItems, markDone: card.kind !== 'outbound_draft' && decision.pending.length < 2 },
          },
    });
    const there = new Set(outgoing().map((message) => message.id));
    for (const old of filesOf.keys()) if (!there.has(old)) filesOf.delete(old);
    if (files?.length) filesOf.set(id, files);
  };
  const queue: ReplyQueue = { enqueue, sending: false, waits: true };

  /** Edit: a message goes back into the box, with what was written after it for the same ask. */
  const edit = (id: string, attach: (files: File[]) => void) => {
    const taken = take(id, true);
    if (taken.length === 0) {
      cardToast.info('It is on its way right now', { ...cardToastRef(card), description: 'You can change it if it does not get through.' });
      return;
    }
    // From the last one to the first, so that in the box they stand in their order.
    decision.replaceDraft(taken.reduceRight((draft, message) => withMessage(draft, message, card), decision.draft));
    attach(taken.flatMap((message) => filesOf.get(message.id) ?? []));
    if (taken.some((message) => message.request.options.attachments?.length && !filesOf.has(message.id))) {
      cardToast.warning('Attach your files again', { ...cardToastRef(card), description: 'They did not outlast a reload of the page.' });
    }
  };

  return { queue, edit };
}
