import { useMemo } from 'react';
import { askTextHash, offeredWords } from '@dusk/shared';
import { groupOf } from '@dusk/shared/groups';
import {
  holdsWork,
  numbersOf,
  parseStoredDraft,
  readAnswered,
  readRevisions,
  reconcileDecisionDraftAfterConflict,
  storedDraft,
  withNote,
  type DecisionDraft,
  type StoredAnswer,
} from '@/components/decision/logic';
import type { DecisionDraftState } from '@/components/decision/useDecisionDraft';
import type { AgentStart, DecisionSelection, ReplyAttachment } from '@/lib/api';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import { fileKey } from '@/lib/draft-store';
import { aboutNow, notIn, offersCopy, typedIn } from '@/lib/earlier-words';
import type { Source } from '@/lib/environments-api';
import { isFinishedCard } from '@/lib/finished-card';
import { itemsSeen } from '@/lib/items-seen';
import { askOf, filesOf, isHeld, putBack, send as keepMessage, take, useOutgoing, type Outgoing } from '@/lib/outgoing';
import { useCanReach } from '@/lib/reach';
import type { InboxCard } from '@/lib/types';
import type { CardRow } from '@/lib/urgency';
import { FILES_ONLY_MESSAGE } from './reply-matching';
import { MAX_UPLOAD_FILES, type CardReplyState } from './useCardReply';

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

/** What else a message from a card takes along, when the card itself went to an agent or can go to one. */
export interface OnCard {
  /** The card on the page. What its agent asks stands in it. */
  card: InboxCard;
  /** Where words on it start an agent, and the name of that machine, unless it is this computer. */
  start?: AgentStart;
  machine?: string | null;
  /** The tasks that it shows, for an agent. */
  tasks?: string[];
}

/** What the list says of the messages of a card. */
export interface CardOutboxBadge {
  /** `unconfirmed`: one of them stopped, and may have arrived. */
  status: 'sending' | 'queued' | 'failed' | 'unconfirmed';
  count: number;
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

/**
 * Whether a message is for what the card asks now. A closed card has its text cut short, and a message of an earlier
 * version names no words, so there the ID alone says it.
 */
const isForThisAsk = ({ ask, request }: Outgoing, card: InboxCard): boolean =>
  request.options.expectedAskMessageId === (card.askMessageId ?? null) &&
  (card.status !== 'open' || ask.endsWith('/') || ask === askOf(card));

/** The reply box with a message back in it, next to what stands there now. */
export function withMessage(current: DecisionDraft, message: Outgoing, card: InboxCard): DecisionDraft {
  const { draft, request, mayHaveArrived } = message;
  const { expectedAskMessageId } = request.options;
  const sameAsk = isForThisAsk(message, card);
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
    submittedNumbers: numbersOf(JSON.parse(draft)),
    refreshedCard: withReopened(card, changing),
  });
  const next = { ...fitting, reopened: changing.filter((index) => fitting.rows[index]) };
  // The line of one that was brought back before stays, also when that holds only a choice.
  if (!mayHaveArrived) return current.askChanged === 'again' ? { ...next, askChanged: 'again' } : next;
  return sameAsk ? { ...next, askChanged: 'again' } : withNote(next, next.note, 'reply');
}

/** A message without its answers to questions that the box answers by now, and what the person had typed for those. */
function besideBox(message: Outgoing, { rows, note }: DecisionDraft, card: InboxCard): { message: Outgoing; older?: string } {
  const { request, draft } = message;
  if (request.to !== 'decide') return { message };
  const inBox = ({ index }: DecisionSelection) => holdsWork(rows[index]);
  const { decisions } = request.options;
  const isDouble = (one: DecisionSelection) => aboutNow(one, card.items).some((index) => inBox({ ...one, index }));
  const doubled = decisions.filter(isDouble);
  if (doubled.length === 0) return { message };
  const stored = JSON.parse(draft) as { rows?: DecisionDraft['rows'] };
  const left = Object.entries(stored.rows ?? {}).filter(([index]) => !doubled.some((one) => String(one.index) === index));
  return {
    message: {
      ...message, draft: JSON.stringify({ ...stored, rows: Object.fromEntries(left) }),
      request: { ...request, options: { ...request.options, decisions: decisions.filter((one) => !isDouble(one)) } },
    },
    older: notIn([note, ...Object.values(rows).map(({ text }) => text)], typedIn(doubled, card.items)),
  };
}

/**
 * The card with the answers that are on their way to it, so nobody gives them a second time. One that waits for the
 * person is not. Words of the person's own leave its questions open, because only the server tells whether they answer
 * one or ask something back.
 */
export function withAnswersOnTheirWay(card: InboxCard, messages: readonly Outgoing[]): InboxCard {
  const mine = messages.filter(({ cardId }) => cardId === card.id);
  const going = mine.filter((message) => !isHeld(message, mine));
  if (going.length === 0) return card;
  const ask = askOf(card);
  const items: Record<number, StoredAnswer> = readAnswered(card);
  for (const { request } of going.filter((message) => message.ask === ask)) {
    if (request.to !== 'decide') continue;
    for (const one of request.options.decisions) {
      const read = one.reading === card.askReading?.id ? card.items[one.index] : undefined;
      const text = (read && offeredWords(read, one)) ?? one.overrideText ?? '';
      items[one.index] = { choice: one.choice, text, answeredAt: '', onItsWay: true };
    }
  }
  const askMessageId = card.askMessageId ?? null;
  return { ...card, metadata: { ...card.metadata, answeredDecisions: { askMessageId, items, revisions: readRevisions(card), held: readRevisions(card, 'held') } } };
}

export function useAnswersOnTheirWay(card: InboxCard): InboxCard {
  const messages = useOutgoing();
  return useMemo(() => withAnswersOnTheirWay(card, messages), [card, messages]);
}

function badgeOf(mine: readonly Outgoing[], online: boolean): CardOutboxBadge {
  const stopped = mine.filter((message) => message.stopped);
  const next = mine.find((message) => !message.stopped);
  const status = stopped.some(({ mayHaveArrived }) => mayHaveArrived) ? 'unconfirmed'
    : !next || stopped.length > 0 ? 'failed'
    : online && next.tries === 0 ? 'sending' : 'queued';
  return { status, count: mine.length - stopped.length };
}

/** What the list says of the messages that are on their way from each card. */
export const badgesOf = (messages: readonly Outgoing[], online: boolean): Map<string, CardOutboxBadge> =>
  new Map([...new Set(messages.map(({ cardId }) => cardId))].map((id) => [id, badgeOf(messages.filter(({ cardId }) => cardId === id), online)]));

export function useOutboxBadges(): Map<string, CardOutboxBadge> {
  const messages = useOutgoing();
  const online = useCanReach();
  return useMemo(() => badgesOf(messages, online), [messages, online]);
}

/** The messages of a card that were written on this row of it. One for questions of several rows stands on the first of them. */
export const messagesOfRow = (messages: readonly Outgoing[], { id, part }: CardRow, rows: readonly CardRow[]): Outgoing[] =>
  messages.filter(({ cardId, questions }) => cardId === id && (!part ||
    (rows.find((row) => row.id === id && questions?.some((place) => row.part?.shows.includes(place))) ??
      rows.find((row) => row.id === id))?.part?.first === part.first));

/** The same for each row of the list. */
export function useRowBadges(rows: readonly CardRow[]): (row: CardRow) => CardOutboxBadge | null {
  const messages = useOutgoing();
  const online = useCanReach();
  return useMemo(() => (row) => {
    const mine = messagesOfRow(messages, row, rows);
    return mine.length > 0 ? badgeOf(mine, online) : null;
  }, [messages, online, rows]);
}

/**
 * Lets the reply box of a card send through `outgoing.ts`, and brings a message back into it. It gets the card as
 * the server has it, and `decision` knows of the answers on their way. `on` is the card on the page, when `card` stands
 * for what the agent of that one asks.
 */
export function useOutbox(card: InboxCard, decision: Pick<DecisionDraftState, 'draft' | 'replaceDraft'> & Partial<Pick<DecisionDraftState, 'rows' | 'all'>>, on: OnCard = { card }) {
  const source = card.metadata?.environment as Source | undefined;

  const send = ({ text, outgoingText, decisions, lane, attachments, files }: Composed) => {
    const { rows = [], all = rows } = decision;
    /** Those of the open row, when the card has more. */
    const questions = rows.length < all.length ? rows.map(({ index }) => index) : undefined;
    const about = {
      expectedAskMessageId: card.askMessageId ?? null, expectedTextHash: askTextHash(card), lane, attachments,
      ...(questions && { questions, questionsQuoted: questions.map((index) => (card.items[index]?.reading?.quote ?? card.items[index]?.ask ?? '').slice(0, 4000)) }),
    };
    const { start, tasks } = on;
    const askCardId = on.card.request?.ask?.id;
    const group = groupOf(on.card);
    keepMessage({
      cardId: card.id,
      ...(askCardId && { askCardId }),
      title: cardToastRef(on.card).cardTitle ?? '',
      ...(group && { group }),
      ...(questions && { questions }),
      machine: start ? on.machine ?? null : source?.environmentName ?? null,
      ask: askOf(card),
      text: outgoingText,
      draft: storedDraft(decision.draft, card.items, undefined, undefined, group),
      request: isFinishedCard(card.id) && card.askMessageId
        ? { to: 'finished', piece: card.askMessageId, message: text || FILES_ONLY_MESSAGE, options: about }
        : decisions.length > 0 ? { to: 'decide', options: { ...about, decisions, note: text || undefined } }
        : {
            to: 'reply',
            message: text || FILES_ONLY_MESSAGE,
            options: {
              ...about,
              ...itemsSeen(card),
              // The server leaves the card open for a question back, and while several questions wait.
              markDone: card.kind !== 'outbound_draft',
              ...(start && { start }),
              ...(tasks && { tasks }),
            },
          },
    }, files);
  };

  /**
   * Edit: a message goes back into the box, with what was written after it for the same ask. With `boxCounts`, what stands in
   * the box is the answer where both have one.
   */
  const edit = (id: string, box: Pick<CardReplyState, 'addFiles' | 'files' | 'lane' | 'setLane'>, boxCounts = false) => {
    const taken = take(id, true);
    if (taken.length === 0) {
      cardToast.info('It is on its way right now', { ...cardToastRef(card), description: 'You can change it if it does not get through.' });
      return;
    }
    const files = taken.flatMap(({ id }) => filesOf(id));
    if (new Set([...box.files, ...files].map(fileKey)).size > MAX_UPLOAD_FILES) {
      for (const message of taken) putBack(message);
      cardToast.info('Too many files for one reply', {
        ...cardToastRef(card),
        description: `Up to ${MAX_UPLOAD_FILES} files go out at once. Take some out of the box, or edit the later messages first.`,
      });
      return;
    }
    // From the last one to the first, so that in the box they stand in their order.
    let older: string | undefined;
    // A notice can bring one back after the card was closed and opened again, so what counts is what stands in the box now.
    decision.replaceDraft((now) => {
      const back = taken.map((message) => (boxCounts ? besideBox(message, now, card) : { message, older: undefined }));
      older = notIn([now.note], back.flatMap((one) => [one.message.replaced, one.older]));
      return back.reduceRight((draft, { message }) => withMessage(draft, message, card), now);
    });
    if (older) cardToast.info('Your newer answer stays in the box', { ...cardToastRef(card), ...offersCopy(older, cardToastRef(card)) });
    // Files for another ask come back with the line that says to look at them.
    box.addFiles(files, taken.every((message) => isForThisAsk(message, card)) ? undefined : '');
    const lane = taken.findLast(({ request }) => request.options.lane)?.request.options.lane;
    if (lane && !box.lane) box.setLane(lane);
    if (taken.some((message) => message.request.options.attachments?.length && filesOf(message.id).length === 0)) {
      cardToast.warning('Attach your files again', { ...cardToastRef(card), description: 'They did not outlast a reload of the page.' });
    }
  };

  return { send, edit };
}
