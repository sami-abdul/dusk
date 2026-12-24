import { useEffect } from 'react';
import { wordsAsked } from '@/components/decision/useDecisionDraft';
import { appendVoiceTranscriptToStoredCardDraft } from '@/lib/draft-store';
import { finishedCardId, threadOfFinished } from '@/lib/finished-card';
import { take, useOutgoing } from '@/lib/outgoing';
import type { FoundWorkstream, InboxCard } from '@/lib/types';

/**
 * What the person wrote about something finished did not go out, because the agent asks them something by now. The box
 * that they wrote it in is gone with the piece, so their words go into the reply box of that question.
 */
export function useWordsBack(rows: readonly FoundWorkstream[], cards: readonly InboxCard[] | undefined): void {
  const messages = useOutgoing();
  useEffect(() => {
    for (const { id, cardId, stopped, request } of messages) {
      if (!stopped || request.to !== 'finished' || rows.some(({ finished }) => finished.some((piece) => finishedCardId(piece) === cardId))) continue;
      const card = cards?.find(({ status, threadId }) => status === 'open' && threadId === threadOfFinished(cardId));
      if (!card) continue;
      const words = take(id, true).flatMap((message) => (message.request.to === 'finished' ? message.request.message : []));
      appendVoiceTranscriptToStoredCardDraft(card.id, card.askMessageId ?? null, words.join('\n\n'), wordsAsked(card));
    }
  }, [messages, rows, cards]);
}
