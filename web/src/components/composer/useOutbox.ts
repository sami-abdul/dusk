import { useMemo } from 'react';
import { askTextHash } from '@dusk/shared';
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
import type { DecisionSelection, ExpectedReplyItem, ReplyAttachment } from '@/lib/api';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import { getNativeUserInputQuestionsHash } from '@/lib/draft-store';
import type { Source } from '@/lib/environments-api';
import { askOf, outgoing, send as keepMessage, take, useOutgoing, type Outgoing } from '@/lib/outgoing';
import { useCanReach } from '@/lib/reach';
import type { InboxCard } from '@/lib/types';
import { FILES_ONLY_MESSAGE } from './reply-matching';
import type { CardReplyState } from './useCardReply';

/** What the person sends from the reply box of a card. */
export interface Composed {
  /** What they typed. */
  text: string;
  /** What the conversation shows of it all. */
  outgoingText: string;
  /** What they chose. Without a choice it is a plain reply. */
  decisions: DecisionSelection[];
  lane: 'min' | 'max' | null;
  attachments: ReplyAttachment[];
  files: File[];
}

/** What the list says of the messages of a card. */
export interface CardOutboxBadge {
  /** `unconfirmed`: one of them stopped, and may have arrived. */
  status: 'sending' | 'queued' | 'failed' | 'unconfirmed';
  count: number;
}

/** The files of messages on their way, for Edit. The browser keeps the messages, and its page keeps the files. */
const filesOf = new Map<string, File[]>();

/** The questions and defaults that a plain reply is for, so the server can tell whether they are still the same. */
export function buildExpectedReplyItems({ items }: Pick<InboxCard, 'items'>): ExpectedReplyItem[] | undefined {
  const expected = (items ?? [])
    .filter((item) => typeof item?.ask === 'string')
    .map(({ ask, context, defaultAction, deadlinePkt }) => ({
      ask, context: context ?? null, defaultAction: defaultAction ?? '', deadlinePkt: deadlinePkt ?? null,
    }));
  return expected.length > 0 ? expected : undefined;
}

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
  const changed = { ...fitting, reopened: changing.filter((index) => fitting.rows[index]) };
  // The person has the question of now before them, and the mark says when the message was for another one.
  const questionsHash = getNativeUserInputQuestionsHash(card);
  const next = questionsHash ? { ...changed, baseQuestionsHash: questionsHash } : changed;
  // The line of one that was brought back before stays, also when that holds only a choice.
  if (!mayHaveArrived) return current.askChanged === 'again' ? { ...next, askChanged: 'again' } : next;
  return sameAsk ? { ...next, askChanged: 'again' } : withNote(next, next.note, next.baseQuestionsHash, 'reply');
}

/** The card with the answers that are on their way to it, so nobody gives them a second time. */
export function withAnswersOnTheirWay(card: InboxCard, messages: readonly Outgoing[]): InboxCard {
  const going = messages.filter(({ cardId, stopped }) => cardId === card.id && !stopped);
  if (going.length === 0) return card;
  const ask = askOf(card);
  const items: Record<number, StoredAnswer> = readAnswered(card);
  for (const { request } of going.filter((message) => message.ask === ask)) {
    const answer = (choice: StoredAnswer['choice'], text = ''): StoredAnswer => ({ choice, text, answeredAt: '', onItsWay: true });
    if (request.to === 'decide') {
      for (const { index, choice, overrideText } of request.options.decisions) items[index] = answer(choice, overrideText);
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

  const send = ({ text, outgoingText, decisions, lane, attachments, files }: Composed) => {
    const about = { expectedAskMessageId: card.askMessageId ?? null, expectedTextHash: askTextHash(card), lane, attachments };
    const id = keepMessage({
      cardId: card.id,
      title: cardToastRef(card).cardTitle ?? '',
      machine: source?.environmentName ?? null,
      ask: askOf(card),
      text: outgoingText,
      draft: storedDraft(decision.draft, card.items),
      request: decisions.length > 0
        ? { to: 'decide', options: { ...about, decisions, note: text || undefined } }
        : {
            to: 'reply',
            message: text || FILES_ONLY_MESSAGE,
            options: {
              ...about,
              expectedQuestionsHash: getNativeUserInputQuestionsHash(card),
              expectedItems: buildExpectedReplyItems(card),
              // The server finds a question back by itself, and leaves the card open for it.
              markDone: card.kind !== 'outbound_draft' && decision.pending.length < 2,
            },
          },
    });
    const there = new Set(outgoing().map((message) => message.id));
    for (const old of filesOf.keys()) if (!there.has(old)) filesOf.delete(old);
    if (files.length > 0) filesOf.set(id, files);
  };

  /** Edit: a message goes back into the box, with what was written after it for the same ask. */
  const edit = (id: string, box: Pick<CardReplyState, 'addFiles' | 'lane' | 'setLane'>) => {
    const taken = take(id, true);
    if (taken.length === 0) {
      cardToast.info('It is on its way right now', { ...cardToastRef(card), description: 'You can change it if it does not get through.' });
      return;
    }
    // From the last one to the first, so that in the box they stand in their order.
    decision.replaceDraft(taken.reduceRight((draft, message) => withMessage(draft, message, card), decision.draft));
    box.addFiles(taken.flatMap((message) => filesOf.get(message.id) ?? []));
    const lane = taken.findLast(({ request }) => request.options.lane)?.request.options.lane;
    if (lane && !box.lane) box.setLane(lane);
    if (taken.some((message) => message.request.options.attachments?.length && !filesOf.has(message.id))) {
      cardToast.warning('Attach your files again', { ...cardToastRef(card), description: 'They did not outlast a reload of the page.' });
    }
  };

  return { send, edit };
}
