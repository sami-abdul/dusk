import { isWaitingOnOperator } from './comms';
import { timeOf, type CommsThread, type ComposerChoice } from './comms-people';
import { isTakenBack, pruneReplyLocks, readReplyLock, unlockReply } from './comms-reply-lock';
import { forgetPart, readReply, typedForDraft, writeReply } from './comms-typed';
import { typedSlotOf } from './draft-store';
import type { CommsItem, OutgoingReply } from './types';

/**
 * What was typed here while the conversation went on elsewhere. Nothing that was typed goes away
 * unseen, and nothing that may have gone out can go out again without a question.
 */

/** How far the account's clock and this one may differ. */
const CLOCK_SLACK_MS = 2 * 60_000;

const flat = (text: string) => text.trim().replace(/\s+/g, ' ');

/** Whether the operator has written these words in the conversation since `at`. */
const wasSaid = (item: Pick<CommsItem, 'messages'>, text: string, at: string) =>
  (item.messages ?? []).some(
    (message) => message.isOperator && timeOf(message.sentAt) >= timeOf(at) - CLOCK_SLACK_MS && flat(message.text) === flat(text)
  );

/**
 * Goes through the replies whose delivery is not known, with new data. A reply that stands in its
 * conversation by now did go out: its text and its lock go. A lock whose text still exists stays,
 * also when the conversation was answered: it can wait again, and the text would be ready to send.
 * A lock with a `replyId` is left to `followReplies`, because the server says what became of that reply.
 */
export function settleReplies(items: readonly CommsItem[]): void {
  const stays = new Map<string, boolean>();
  for (const item of items) {
    const found = readReplyLock(item.id);
    if (found?.replyId) continue;
    const text = readReply(item);
    const lock = text.trim() ? found : null;
    const settled = lock !== null && wasSaid(item, text, lock.at);
    if (settled) {
      writeReply(item, '');
      unlockReply(item.id);
    }
    stays.set(item.id, isWaitingOnOperator(item) || (text.trim() !== '' && !settled));
  }
  pruneReplyLocks((itemId) => stays.get(itemId) ?? true);
}

/** Words that have no field any more. */
export interface LeftText {
  /** What they were typed as: an answer, a change to an agent's draft, or a note to that agent. */
  kind: 'reply' | 'draft' | 'note';
  /** What they were typed for. */
  item: CommsItem;
  text: string;
  /** For a reply: when it went out without an answer about its delivery. */
  lockedAt: string | null;
  /** A reply that the server kept and did not send, or nobody is sure of, on a message that has no field any more. */
  back?: OutgoingReply;
}

/** The newest reply of a conversation that was begun and has no field any more. */
export function leftReply(thread: CommsThread, choices: readonly ComposerChoice[]): LeftText | null {
  const open = new Set(choices.flatMap(({ kind, item }) => (kind === 'draft' ? [] : [item.id])));
  for (const { item } of [...thread.entries].reverse()) {
    if (!item || open.has(item.id)) continue;
    const back = item.linkedReply?.outgoing;
    if ((back?.state === 'back' || (back?.state === 'unsure' && !wasSaid(item, back.text, back.at))) && !isTakenBack(back.id) && back.text.trim()) {
      return { kind: 'reply', item, text: back.text, lockedAt: back.state === 'unsure' ? back.at : null, back };
    }
    const text = readReply(item);
    const lock = readReplyLock(item.id);
    if (text.trim()) return { kind: 'reply', item, text, lockedAt: lock && !lock.replyId ? lock.at : null };
  }
  return null;
}

/**
 * What was typed for the drafts that were open here and closed elsewhere, the first of `items` that has
 * something. A draft that is still `standing` has its own field, also when it moved to another channel,
 * and a new one in the place of an old one offers its words itself. `shownId` is the draft whose text
 * stands below anyway.
 */
export function leftFromDrafts(
  items: readonly CommsItem[], choices: readonly ComposerChoice[], standing: ReadonlySet<string>, shownId: string | null
): LeftText | null {
  const open = new Set(choices.flatMap(({ kind, item }) => (kind === 'draft' ? [typedSlotOf(item)] : [])));
  for (const item of items) {
    const typed = standing.has(item.id) || open.has(typedSlotOf(item)) ? null : typedForDraft(item);
    if (typed?.text?.trim() && item.id !== shownId) return { kind: 'draft', item, text: typed.text, lockedAt: null };
    if (typed?.note?.trim()) return { kind: 'note', item, text: typed.note, lockedAt: null };
  }
  return null;
}

/** Lets go of them, and of nothing else that was typed. */
export function dropLeftText({ kind, item, back }: LeftText): void {
  if (back) return;
  if (kind !== 'reply') return forgetPart(item, kind === 'note' ? 'note' : 'text');
  writeReply(item, '');
  if (!readReplyLock(item.id)?.replyId) unlockReply(item.id);
}
