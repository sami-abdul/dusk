import { useEffect, useRef } from 'react';
import type { DecisionSelection } from '@/lib/api';
import type { InboxCard } from '@/lib/types';
import { getCardOutboxItems, isCardOutboxPaused, type MessageQueueState } from './useMessageQueue';

const NOT_SENT = 'Not sent';

/**
 * Sends answers at one press and ends once they are out, for a button that then says "Sent". `submit` alone ends as
 * soon as they stand in the queue, also when they never leave it. Another press after a failure sends the same message
 * again, so there is never a second one behind it.
 */
export function useSendAtOnce(
  { id: cardId, askMessageId }: Pick<InboxCard, 'id' | 'askMessageId'>,
  retry: MessageQueueState['retryItem'],
  submit: (selections: DecisionSelection[]) => Promise<boolean>
): (selections: DecisionSelection[]) => Promise<void> {
  const waits = useRef<{ id: string; out: () => void; failed: (reason: Error) => void } | null>(null);
  const look = () => {
    const { current } = waits;
    if (!current) return;
    const items = getCardOutboxItems(cardId);
    const mine = items.find(({ id }) => id === current.id);
    const held = isCardOutboxPaused(cardId) || items.some(({ delivery }) => delivery === 'failed');
    if (mine?.delivery === 'sending' || (mine?.delivery === 'queued' && !held)) return;
    waits.current = null;
    // One that T3 shows already has left the queue.
    if (!mine || mine.delivery === 'sent') current.out();
    else current.failed(new Error(NOT_SENT));
  };
  // The card is drawn again with every change of its queue.
  useEffect(look);

  return async (selections) => {
    const same = JSON.stringify(selections);
    const mine = () => getCardOutboxItems(cardId).findLast(({ delivery, payload }) =>
      delivery !== 'sent' && payload.expectedAskMessageId === (askMessageId ?? null) && JSON.stringify(payload.decisions) === same);
    const before = mine();
    if (!before) {
      if (!(await submit(selections))) throw new Error(NOT_SENT);
    } else if (before.delivery === 'failed' && !before.timedOut && !before.nonRetryable) {
      retry(before.id);
    }
    // Answers for another machine stand in no such queue. Their rows say themselves that they are on their way.
    const id = mine()?.id;
    if (!id) return;
    await new Promise<void>((out, failed) => {
      waits.current = { id, out, failed };
      look();
    });
  };
}
