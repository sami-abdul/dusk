import { useCallback, useEffect, useRef, useState } from 'react';
import { FILES_ONLY_MESSAGE } from '@/components/composer/reply-matching';
import { draftStorageKey, parseStoredDraft } from '@/components/decision/logic';
import { useInSight } from '@/hooks/useInSight';
import { cardsWithDrafts, getStagedCardAttachments, readCardDraft, setStagedCardAttachments, writeCardDraft } from '@/lib/draft-store';
import { FINISHED_CARDS, finishedCardId } from '@/lib/finished-card';
import { filesOf, isHeld, outgoing, take, useOutgoing, type Outgoing } from '@/lib/outgoing';
import type { FoundWorkstream } from '@/lib/types';

/** What the person wrote about something finished, when its box is gone. */
export interface LeftWords {
  /** The card that stood for what was finished. */
  cardId: string;
  /** Its workstream, and what it was, as long as this page has seen it. */
  of: string | null;
  what: string | null;
  text: string;
  /** The names of the files that go with it. Two of them can have the same one. */
  files: string[];
  /** Whether it was sent: not at all, without getting there, or maybe with. */
  sent: 'no' | 'refused' | 'maybe';
}

const messagesOf = (cardId: string) => outgoing().filter((message) => message.cardId === cardId);
const nameIn = (path: string) => path.split(/[\\/]/).at(-1) ?? path;

/** All that the person wrote and attached there, in its order: the messages that came back, and then what stands in the box. */
function leftIn(cardId: string, messages: readonly Outgoing[]): Pick<LeftWords, 'text' | 'files' | 'sent'> | null {
  const { note, askChanged } = parseStoredDraft(readCardDraft(draftStorageKey(cardId)), null);
  const box = getStagedCardAttachments(cardId);
  const written = messages.map(({ request }) => (request.to === 'finished' && request.message !== FILES_ONLY_MESSAGE ? request.message : ''));
  const text = [...written, note.trim()].filter(Boolean).join('\n\n');
  const files = [
    // After a reload the browser has no files, and only the message knows them
    ...messages.flatMap(({ id, request }) => {
      const own = filesOf(id).map(({ name }) => name);
      return own.length > 0 ? own : (request.options.attachments ?? []).map(({ path }) => nameIn(path));
    }),
    ...[...(box?.files ?? []), ...(box?.missing ?? [])].map(({ name }) => name),
  ];
  if (!text && files.length === 0) return null;
  // The box marks words that came back into it and may have arrived
  const maybe = askChanged === 'reply' || messages.some(({ mayHaveArrived }) => mayHaveArrived);
  return { text, files, sent: maybe ? 'maybe' : messages.length > 0 ? 'refused' : 'no' };
}

function dropAll(cardId: string): void {
  for (const { id } of messagesOf(cardId)) take(id);
  writeCardDraft(draftStorageKey(cardId), null);
  setStagedCardAttachments(cardId, null);
}

export interface WordsBackArgs {
  rows: readonly FoundWorkstream[];
  /** Counts the answers that `rows` came with. */
  round: number;
  /** Has the list read again. */
  again: () => void;
  /** The card of something that looked good, while that can be taken back. */
  spare?: string | null;
}

/**
 * The box about something finished goes away with it: the person wrote in that conversation, looked at it on another
 * device, or its agent went on. What still stood in the box, or did not go out, is handed back here, to be copied or
 * dropped. Nothing is sent, and nothing goes into another box, because it was written about something else.
 */
export function useWordsBack({ rows, round, again, spare = null }: WordsBackArgs): { left: readonly LeftWords[]; drop: (cardId: string) => void } {
  const messages = useOutgoing();
  const seen = useInSight();
  const [left, setLeft] = useState<readonly LeftWords[]>([]);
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
    const next: LeftWords[] = [];
    let isNew = false;
    for (const cardId of written) {
      if (boxes.has(cardId) || cardId === spare) continue;
      const since = missing.current.get(cardId);
      if (since === undefined) {
        missing.current.set(cardId, round);
        isNew = true;
      }
      const own = messagesOf(cardId);
      // What is on its way still arrives, or comes back
      if (since === undefined || round <= since || own.some((message) => !isHeld(message, own))) continue;
      const words = leftIn(cardId, own);
      if (words) next.push({ cardId, of: null, what: null, ...known.current.get(cardId), ...words });
      // Only a lane was picked there, and that is for no other message
      else dropAll(cardId);
    }
    if (isNew) read.current();
    setLeft((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
  }, [rows, round, spare]);

  useEffect(() => {
    if (seen) look();
  }, [seen, look, messages]);

  const drop = useCallback((cardId: string) => {
    dropAll(cardId);
    look();
  }, [look]);
  return { left, drop };
}
