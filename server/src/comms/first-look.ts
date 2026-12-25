import { hasQuestionMark } from '@dusk/shared/comms-people';
import type { CommsItem, CommsMessage, CommsWaitReason } from '../types.js';

/** A stored message shape used by first-look and turn-reading helpers. */
export type FirstLookMessage = CommsMessage;

export type FirstLookSettledBy = 'operator' | 'reaction' | 'team' | null;

export interface FirstLookResult {
  direction: CommsItem['direction'];
  state: CommsItem['state'];
  waitReason: CommsWaitReason | null;
  settledBy: FirstLookSettledBy;
  /** Messages that remain open in chronological order. */
  open: FirstLookMessage[];
}

const VOICE_NOTE_RE = /^\[(?:voice(?:\s+note)?|audio)(?:\s+omitted)?\](?:\s|$)/i;
const OWN_STICKER_RE = /^\[sticker(?:\s+omitted)?\]$/i;

/** Whether a message is an unreadable voice note or audio clip. */
export function isVoiceNoteText(text: string): boolean {
  return VOICE_NOTE_RE.test(text.trim());
}

/** Whether the operator put an emoji on this message of somebody else, and it still stands. */
export function hasOwnReaction(message: Pick<CommsMessage, 'isOperator' | 'reactions'>): boolean {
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

/**
 * Index of the last substantive own message (ignoring private internal notes in a shared inbox and
 * own sticker stubs) or settled own emoji reaction, or -1 if none. Used only as a helper by the
 * turn-reading guards (never replacing the collector's full first-look rules).
 */
export function dealtWithUpTo(messages: readonly FirstLookMessage[]): number {
  const hasExternal = messages.some((m) => m.external === true);
  let lastOp = -1;
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    if (!m.isOperator) continue;
    if (hasExternal && m.external === false) continue;
    if (OWN_STICKER_RE.test(m.text.trim())) continue;
    lastOp = i;
  }
  const lastReact = lastOwnReactionIndex(messages);
  if (lastReact > lastOp) {
    const earlierQuestion = messages
      .slice(lastOp + 1, lastReact)
      .some((m) => !m.isOperator && !hasOwnReaction(m) && hasQuestionMark(m.text));
    if (!earlierQuestion) return lastReact;
  }
  return lastOp;
}

/**
 * Whether an unreadable voice note from somebody else stands open (not followed by a substantive
 * operator reply and not carrying an own emoji reaction).
 */
export function hasUnreadVoiceNote(messages: readonly FirstLookMessage[]): boolean {
  const cut = dealtWithUpTo(messages);
  for (let i = cut + 1; i < messages.length; i += 1) {
    const m = messages[i];
    if (!m.isOperator && !hasOwnReaction(m) && isVoiceNoteText(m.text)) return true;
  }
  return false;
}
