import type { CommsMessage } from '../types.js';

/**
 * The index of the last message the operator dealt with by an own reaction, or -1 when none.
 * An own reaction on somebody else's message settles everything up to and including that message;
 * only what came after it can still wait on the operator.
 */
export function dealtWithUpTo(messages: readonly CommsMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (!messages[i].isOperator && messages[i].reactions?.some((reaction) => reaction.by === 'you')) {
      return i;
    }
  }
  return -1;
}
