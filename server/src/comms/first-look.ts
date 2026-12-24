import type { CommsMessage } from '../types.js';

/** Matches URLs so query-string "?" characters inside links are not treated as questions. */
const URL_RE = /\b(?:https?:\/\/|www\.)\S*[^\s?？؟!.,;:)\]]/gi;

/** Whether a message carries an own standing reaction from the operator on somebody else's message. */
export function hasOwnReaction(message: Pick<CommsMessage, 'isOperator' | 'reactions'>): boolean {
  return !message.isOperator && Boolean(message.reactions?.some((reaction) => reaction.by === 'you'));
}

/** Whether a message contains a question mark outside links. Code uses no word list here. */
export function hasQuestionMark(text: string): boolean {
  const withoutLinks = text.replace(URL_RE, '');
  return /[?？؟]/.test(withoutLinks);
}

/** Index of the last message of somebody else that carries an own reaction, or -1 when none. */
export function lastOwnReactionIndex(messages: readonly CommsMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (hasOwnReaction(messages[i])) return i;
  }
  return -1;
}

/**
 * Messages still open after applying the operator's own reactions:
 * an own emoji answers its own message and earlier open inbound messages that ask nothing
 * (no question mark), while any earlier open inbound message since the last operator reply
 * that contains a question mark (without its own reaction) stays open, along with everything
 * written after the last own reaction.
 */
export function unsettledByOwnReaction(messages: readonly CommsMessage[]): CommsMessage[] {
  const lastReacted = lastOwnReactionIndex(messages);
  if (lastReacted < 0) return [...messages];
  let lastOpBefore = -1;
  for (let i = lastReacted - 1; i >= 0; i -= 1) {
    if (messages[i].isOperator) {
      lastOpBefore = i;
      break;
    }
  }
  return messages.filter((message, index) => {
    if (index > lastReacted) return true;
    if (index <= lastOpBefore) return false;
    if (hasOwnReaction(message)) return false;
    return hasQuestionMark(message.text);
  });
}

/**
 * The index of the last message the operator dealt with by an own reaction when no earlier open
 * inbound message since the last operator reply still holds an unanswered question mark; else -1.
 */
export function dealtWithUpTo(messages: readonly CommsMessage[]): number {
  const lastReacted = lastOwnReactionIndex(messages);
  if (lastReacted < 0) return -1;
  for (let i = lastReacted - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.isOperator) break;
    if (!hasOwnReaction(message) && hasQuestionMark(message.text)) return -1;
  }
  return lastReacted;
}
