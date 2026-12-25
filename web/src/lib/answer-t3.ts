import { ApiError, api, replyFailure } from '@/lib/api';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import type { DashboardSnapshot, InboxCard, ReplyFailure } from '@/lib/types';

/** Sends an answer to what T3 asks on a card. It fails with what the server says of it, or with nothing when none came. */
export async function answerT3(
  card: InboxCard, call: Promise<{ snapshot: DashboardSnapshot }>, done: string, onSnapshot: (snapshot: DashboardSnapshot) => void
): Promise<void> {
  try {
    const { snapshot } = await call;
    // The answered card closes and the next one opens, so the page says it where it stays.
    cardToast.success(done, cardToastRef(card));
    onSnapshot(snapshot);
  } catch (error) {
    // The card is no longer what the person answered, or it says on every page that an answer may have arrived.
    if ((error instanceof ApiError && error.status === 409) || replyFailure(error).mayHaveArrived) void api.getSnapshot().then(onSnapshot, () => undefined);
    throw error;
  }
}

/** Says that an answer did not go through, for a person who has left its card by now. */
export function sayMissed(card: InboxCard, { error, mayHaveArrived }: ReplyFailure): void {
  cardToast.error(mayHaveArrived ? 'Not known yet whether your answer arrived' : 'Not sent', { ...cardToastRef(card), description: error });
}
