import { useCallback, useLayoutEffect, useMemo, useReducer, useSyncExternalStore } from 'react';
import { titleIn, typedIn, withNote } from '@/components/decision/logic';
import { changeDraft } from '@/components/decision/useDecisionDraft';
import { isPutAway } from '@/lib/card-moves';
import { cardSource } from '@/lib/card-kinds';
import { cardToastRef } from '@/lib/cardToast';
import { awaitsWords, subscribeDictation } from '@/lib/dictation';
import {
  cardsWithInput,
  draftStorageKey,
  fileKey,
  getStagedCardAttachments,
  readCardDraft,
  setStagedCardAttachments,
  subscribeCardDrafts,
  subscribeStagedCards,
  writeCardDraft,
  type UploadState,
} from '@/lib/draft-store';
import { asOne, share } from '@/lib/every-window';
import { change, filesOf, isHeld, outgoing, putBack, subscribeOutgoing, take, type Outgoing } from '@/lib/outgoing';
import type { InboxCard } from '@/lib/types';
import { nextAskOf } from './card-actions';

/**
 * What a person wrote for a card that closed before it was sent. When the agent asked something newer it goes along to
 * that card, and otherwise the Inbox lists it under "Not sent".
 */
export interface Unsent {
  text: string;
  /** The names of files. */
  files: string[];
  /** Some of it may have reached the agent. */
  mayHaveArrived: boolean;
}

const draftOf = (cardId: string) => readCardDraft(draftStorageKey(cardId));
/** The cards, open or not, that somebody wrote or attached something for. */
const holding = () => new Set([...cardsWithInput(), ...outgoing().map(({ cardId }) => cardId)]);

/** The messages of a card that wait for the person. All others go out by themselves. */
function waitingOn(cardId: string): Outgoing[] {
  const mine = outgoing().filter((one) => one.cardId === cardId);
  return mine.filter((one) => isHeld(one, mine));
}

/** What a person wrote or attached for a card, open or not, that nobody has got. */
export function unsentOn(cardId: string): Unsent | null {
  const { note, askChanged } = typedIn(draftOf(cardId));
  const messages = waitingOn(cardId);
  const texts = [note, ...messages.map((one) => typedIn(one.draft).note || one.text)].filter((text) => text.trim());
  const files = [...(getStagedCardAttachments(cardId)?.files ?? []), ...messages.flatMap(({ id }) => filesOf(id))];
  if (texts.length === 0 && files.length === 0) return null;
  return {
    text: texts.join('\n\n'),
    files: files.map(({ name }) => name),
    mayHaveArrived: askChanged === 'reply' || messages.some((one) => one.mayHaveArrived),
  };
}

/** What the notice says when a person puts these cards away and something waits on them. */
export function leftBehind(cards: readonly InboxCard[]): string | undefined {
  const left = cards.flatMap(({ id }) => unsentOn(id) ?? []);
  if (left.length === 0) return undefined;
  return `What you ${left.some(({ text }) => text) ? 'wrote' : 'attached'} is kept under “Not sent”.`;
}

/** Throws that away. The function it returns brings it back. */
export function deleteUnsent(cardId: string): () => void {
  const key = draftStorageKey(cardId);
  const draft = draftOf(cardId);
  const staged = getStagedCardAttachments(cardId);
  // As one, or a message would go out as soon as the one that holds it back is gone.
  const messages = asOne(() => {
    writeCardDraft(key, null);
    setStagedCardAttachments(cardId, null);
    return waitingOn(cardId).flatMap(({ id }) => take(id));
  });
  // Text that an earlier version kept shows again once nothing covers it.
  const left = draftOf(cardId);
  return () => asOne(() => {
    if (draft !== null && draftOf(cardId) === left) share(key, draft);
    if (staged && !getStagedCardAttachments(cardId)) setStagedCardAttachments(cardId, { ...staged, uploads: heardOf(staged.uploads) });
    for (const message of messages) putBack(message);
  });
}

/** Nobody heard how an upload went on whose file was attached nowhere, so it can be tried again. */
const heardOf = (uploads: Record<string, UploadState>): Record<string, UploadState> =>
  Object.fromEntries(Object.entries(uploads).map(([key, upload]) =>
    [key, upload.status === 'uploading' ? { status: 'error', message: 'The upload was stopped' } : upload]));

function takeText(from: string, next: InboxCard): boolean {
  const { note, askChanged } = typedIn(draftOf(from));
  if (note.trim()) {
    changeDraft(next, (current) => {
      // Another window can have been quicker.
      if (current.note === note || current.note.endsWith(`\n\n${note}`)) return current;
      const mark = [askChanged, current.askChanged].some((one) => one === 'reply' || one === 'again') ? 'reply' : 'text';
      return withNote(current, current.note.trim() ? `${current.note}\n\n${note}` : note, mark);
    });
  }
  if (draftOf(from) === null) return false;
  writeCardDraft(draftStorageKey(from), null);
  return true;
}

function takeFiles(from: string, next: InboxCard): boolean {
  const staged = getStagedCardAttachments(from);
  if (!staged) return false;
  const there = getStagedCardAttachments(next.id);
  setStagedCardAttachments(next.id, {
    // The box says that they were attached for an earlier ask.
    ask: staged.files.length ? staged.ask : (there?.ask ?? staged.ask),
    files: [...new Map([...staged.files, ...(there?.files ?? [])].map((file) => [fileKey(file), file])).values()],
    uploads: { ...staged.uploads, ...there?.uploads },
    lane: there?.lane ?? staged.lane,
    missing: [...(there?.missing ?? []), ...(staged.missing ?? [])],
  });
  setStagedCardAttachments(from, null);
  return true;
}

function takeMessages(from: string, next: InboxCard): boolean {
  const messages = waitingOn(from);
  for (const { id } of messages) change(id, (one) => ({ ...one, cardId: next.id, title: cardToastRef(next).cardTitle ?? '' }));
  return messages.length > 0;
}

let following = false;
/**
 * Takes what waits on each card along to the one that took its place. Whether something went.
 *
 * It looks at how the cards stand and not at what changed, so it does not matter which window sees it first, or when.
 */
function follow(gaveWay: readonly { from: string; next: InboxCard }[]): boolean {
  // Each change it makes calls it again.
  if (following) return false;
  following = true;
  try {
    // As one, or a message would go out before the one that holds it back has come along.
    return asOne(() => {
      const holds = holding();
      let went = false;
      for (const { from, next } of gaveWay) {
        // While somebody speaks there, all of it waits for the words and then goes together.
        if (!holds.has(from) || awaitsWords(from)) continue;
        for (const take of [takeText, takeFiles, takeMessages]) went = take(from, next) || went;
      }
      return went;
    });
  } finally {
    following = false;
  }
}

const subscribeUnsent = (reader: () => void): (() => void) => {
  const ends = [subscribeCardDrafts, subscribeStagedCards, subscribeOutgoing, subscribeDictation].map((subscribe) => subscribe(reader));
  return () => { for (const end of ends) end(); };
};

/** Lets what the person wrote follow the agent's asks while the Inbox is open. How often it went, for whoever draws it. */
export function useFollowAsks(cards: readonly InboxCard[]): number {
  const [times, drawAgain] = useReducer((count: number) => count + 1, 0);
  useLayoutEffect(() => {
    const gaveWay = cards.flatMap((card) => {
      const next = nextAskOf(card, cards);
      return next ? [{ from: card.id, next }] : [];
    });
    // The page shows the new card with the text in it at once, and never with an empty box before that.
    const look = () => { if (follow(gaveWay)) drawAgain(); };
    look();
    return subscribeUnsent(look);
  }, [cards]);
  useLayoutEffect(() => {
    // What nobody wrote or attached has no use on a closed card. A lane and the names of lost files would hold back a
    // new version of the page, and the browser would keep a choice for good.
    for (const card of cards) {
      if ((card.status !== 'done' && card.status !== 'hidden') || isPutAway(card) || awaitsWords(card.id)) continue;
      if (getStagedCardAttachments(card.id)?.files.length === 0) setStagedCardAttachments(card.id, null);
      const draft = draftOf(card.id);
      if (draft !== null && !typedIn(draft).note.trim()) writeCardDraft(draftStorageKey(card.id), null);
    }
  }, [cards]);
  return times;
}

export interface NotSentCard extends Unsent {
  id: string;
  title: string;
}

/** What waits on cards that are closed, or that Dusk no longer has. The card that closed last comes first. */
export function notSentOn(cards: readonly InboxCard[]): NotSentCard[] {
  const known = new Map(cards.map((card) => [card.id, card]));
  const closedAt = ({ id }: NotSentCard) => known.get(id)?.resolvedAt ?? '';
  return [...holding()].flatMap((id) => {
    const card = known.get(id);
    // An open card shows it in its box, and a snoozed one will. What has a newer ask goes there right now.
    if (card && (card.status === 'open' || card.status === 'snoozed' || nextAskOf(card, cards))) return [];
    const unsent = unsentOn(id);
    const title = card ? cardSource(card) : titleIn(draftOf(id)) || waitingOn(id)[0]?.title;
    return unsent ? [{ ...unsent, id, title: title || 'A card that is no longer here' }] : [];
  }).sort((a, b) => closedAt(b).localeCompare(closedAt(a)));
}

/** The same, as long as none of it changes. What is typed on an open card draws nothing anew. */
export function useNotSent(cards: readonly InboxCard[]): NotSentCard[] {
  const read = useCallback(() => JSON.stringify(notSentOn(cards)), [cards]);
  const found = useSyncExternalStore(subscribeUnsent, read, read);
  return useMemo(() => JSON.parse(found) as NotSentCard[], [found]);
}
