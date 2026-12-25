import { hasQuestionMark } from '@dusk/shared/comms-people';
import type { CommsMessage } from '../types.js';

/** Whether the operator put an emoji on this message of somebody else, and it still stands. */
function hasOwnReaction(message: Pick<CommsMessage, 'isOperator' | 'reactions'>): boolean {
  return !message.isOperator && Boolean(message.reactions?.some((reaction) => reaction.by === 'you'));
}

/** The index of the last message of somebody else with an own emoji, or -1. */
export function lastOwnReactionIndex(messages: readonly CommsMessage[]): number {
  return messages.findLastIndex(hasOwnReaction);
}

/**
 * Whether an own emoji answers the message at an index: the one it stands on, and an earlier one without
 * a question mark. Ask it only about messages that the other rules call open, so that an emoji can
 * close what is open and never opens anything again.
 */
export function answeredByOwnReaction(messages: readonly CommsMessage[]): (index: number) => boolean {
  const last = lastOwnReactionIndex(messages);
  return (index) => index <= last && (hasOwnReaction(messages[index]) || !hasQuestionMark(messages[index].text));
}
