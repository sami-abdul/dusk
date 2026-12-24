import { useCallback, useEffect, useRef, useState } from 'react';
import { FILES_ONLY_MESSAGE } from '@/components/composer/reply-matching';
import { MAX_UPLOAD_FILES } from '@/components/composer/useCardReply';
import { draftStorageKey, parseStoredDraft } from '@/components/decision/logic';
import { wordsAsked } from '@/components/decision/useDecisionDraft';
import { asksInT3 } from '@/components/inbox/T3Question';
import { useInSight } from '@/hooks/useInSight';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import {
  appendVoiceTranscriptToStoredCardDraft, cardsWithDrafts, fileKey, getStagedCardAttachments, readCardDraft, setStagedCardAttachments, writeCardDraft, type UploadState,
} from '@/lib/draft-store';
import { FINISHED_CARDS, finishedCardId, threadOfFinished } from '@/lib/finished-card';
import { filesOf, outgoing, take, useOutgoing, type Outgoing } from '@/lib/outgoing';
import type { FoundWorkstream, InboxCard } from '@/lib/types';

/** What the person wrote about something finished, when its box is gone and nothing else takes it. */
export interface LeftWords {
  /** The card that stood for what was finished. */
  cardId: string;
  /** Its workstream, and what it was, as long as this page has seen it. */
  of: string | null;
  what: string | null;
  text: string;
  /** Whether it was sent: not at all, without getting there, or maybe with. */
  sent: 'no' | 'refused' | 'maybe';
}

interface Unsent {
  messages: readonly Outgoing[];
  words: string;
  files: File[];
  uploads: Record<string, UploadState>;
  lane: 'min' | 'max' | null;
  /** Files that the browser no longer has. */
  lost: string[];
}

const messagesOf = (cardId: string) => outgoing().filter((message) => message.cardId === cardId);
const typedFor = (cardId: string) => parseStoredDraft(readCardDraft(draftStorageKey(cardId)), null).note.trim();

/** All that the person wrote and attached there, in its order: the messages that came back, and then what stood in the box. */
function unsentOf(cardId: string, messages: readonly Outgoing[]): Unsent {
  const staged = getStagedCardAttachments(cardId);
  const words = messages.map(({ request }) => (request.to === 'finished' && request.message !== FILES_ONLY_MESSAGE ? request.message : ''));
  const uploads: Unsent['uploads'] = {};
  const files: File[] = [];
  const lost = (staged?.missing ?? []).map(({ name }) => name);
  for (const { id, request } of messages) {
    const [own, sent] = [filesOf(id), request.options.attachments ?? []];
    own.forEach((file, at) => {
      files.push(file);
      uploads[fileKey(file)] = sent[at] ? { status: 'ready', path: sent[at].path } : { status: 'error', message: 'Attach it again.' };
    });
    if (own.length === 0) lost.push(...sent.map(({ path }) => path.split(/[\\/]/).at(-1) ?? path));
  }
  for (const file of staged?.files ?? []) {
    files.push(file);
    const upload = staged?.uploads[fileKey(file)];
    // One that was still on its way tells only the box that is gone
    uploads[fileKey(file)] = upload?.status === 'ready' ? upload : { status: 'error', message: 'Attach it again.' };
  }
  return {
    messages, files, uploads, lost, words: [...words, typedFor(cardId)].filter(Boolean).join('\n\n'),
    lane: staged?.lane ?? messages.findLast(({ request }) => request.options.lane)?.request.options.lane ?? null,
  };
}

/** Takes all of it away from where it was written. Null while a part of it is on its way. */
function takeUnsent(cardId: string): Unsent | null {
  const there = messagesOf(cardId);
  const taken = there.flatMap(({ id }) => take(id));
  if (taken.length < there.length) return null;
  const all = unsentOf(cardId, taken);
  writeCardDraft(draftStorageKey(cardId), null);
  setStagedCardAttachments(cardId, null);
  return all;
}

/** Puts it into the reply box of a question of the same agent. The box says that it was written for something else. */
function moveInto(card: InboxCard, { messages, words, files, uploads, lane, lost }: Unsent): void {
  appendVoiceTranscriptToStoredCardDraft(card.id, card.askMessageId ?? null, words, wordsAsked(card), messages.some(({ mayHaveArrived }) => mayHaveArrived) ? 'reply' : 'text');
  const box = getStagedCardAttachments(card.id);
  const all = [...(box?.files ?? []), ...files];
  if (files.length > 0 || lane) {
    setStagedCardAttachments(card.id, {
      ...box, ask: files.length > 0 ? '' : box?.ask ?? null, files: all.slice(0, MAX_UPLOAD_FILES), uploads: { ...uploads, ...box?.uploads }, lane: box?.lane ?? lane,
    });
  }
  const out = [...lost, ...all.slice(MAX_UPLOAD_FILES).map(({ name }) => name)];
  if (out.length > 0) cardToast.warning('Attach your files again', { ...cardToastRef(card), description: out.join(', ') });
}

/** Whether the reply box of a card can take words. What T3 itself waits for has none. */
const takesWords = (card: InboxCard) => card.status === 'open' && !asksInT3(card);

export interface WordsBackArgs {
  rows: readonly FoundWorkstream[];
  cards: readonly InboxCard[] | undefined;
  /** Counts the answers that `rows` came with. */
  round: number;
  /** Has the list read again. */
  again: () => void;
  /** The card of something that looked good, while that can be taken back. */
  spare?: string | null;
}

/**
 * The box about something finished goes away with it: the person wrote in that conversation, or its agent asks something
 * by now. What still stood in it, or did not go out, goes into the reply box of that question. Without one it is handed
 * back here, to be copied or dropped. Nothing is sent.
 */
export function useWordsBack({ rows, cards, round, again, spare = null }: WordsBackArgs): { left: LeftWords | null; drop: () => void } {
  const messages = useOutgoing();
  const seen = useInSight();
  const [left, setLeft] = useState<LeftWords | null>(null);
  const known = useRef(new Map<string, Pick<LeftWords, 'of' | 'what'>>());
  /** The answer in which a box was missing first. The list may be older than the words, so the next one decides. */
  const missing = useRef(new Map<string, number>());
  const read = useRef(again);
  read.current = again;

  const look = useCallback(() => {
    const boxes = new Set(rows.flatMap(({ id, finished }) => finished.map((piece) => {
      const cardId = finishedCardId(piece);
      known.current.set(cardId, { of: id, what: piece.what });
      return cardId;
    })));
    const written = new Set([...outgoing().filter(({ request }) => request.to === 'finished').map(({ cardId }) => cardId), ...cardsWithDrafts(FINISHED_CARDS)]);
    for (const cardId of missing.current.keys()) if (boxes.has(cardId) || !written.has(cardId)) missing.current.delete(cardId);
    let next: LeftWords | null = null;
    let isNew = false;
    for (const cardId of written) {
      if (boxes.has(cardId) || cardId === spare) continue;
      const since = missing.current.get(cardId);
      if (since === undefined) {
        missing.current.set(cardId, round);
        isNew = true;
      }
      // What is on its way still arrives, or comes back
      if (since === undefined || round <= since || messagesOf(cardId).some(({ stopped }) => !stopped)) continue;
      const card = cards?.find((one) => one.threadId === threadOfFinished(cardId) && takesWords(one));
      const taken = card && takeUnsent(cardId);
      if (card && taken) moveInto(card, taken);
      else if (!card && !next) {
        const own = messagesOf(cardId);
        const { words, files, lost } = unsentOf(cardId, own);
        const text = words || [...files.map(({ name }) => name), ...lost].join(', ');
        const sent = own.some(({ mayHaveArrived }) => mayHaveArrived) ? 'maybe' : own.length > 0 ? 'refused' : 'no';
        if (text) next = { cardId, of: null, what: null, ...known.current.get(cardId), text, sent };
      }
    }
    if (isNew) read.current();
    setLeft((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
  }, [rows, cards, round, spare]);

  useEffect(() => {
    if (seen) look();
  }, [seen, look, messages]);

  const drop = useCallback(() => {
    if (left) takeUnsent(left.cardId);
    setLeft(null);
  }, [left]);
  return { left, drop };
}
