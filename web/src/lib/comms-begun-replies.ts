import { isWaitingOnOperator } from './comms';
import { timeOf, type CommsThread, type ComposerChoice } from './comms-people';
import { pruneReplyLocks, readReplyLock, unlockReply } from './comms-reply-lock';
import { forgetPart, readReply, typedForDraft, writeReply } from './comms-typed';
import { typedSlotOf } from './draft-store';
import type { CommsItem } from './types';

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
 */
export function settleReplies(items: readonly CommsItem[]): void {
  const stays = new Map<string, boolean>();
  for (const item of items) {
    const text = readReply(item);
    const lock = text.trim() ? readReplyLock(item.id) : null;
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
}

/** The newest reply of a conversation that was begun and has no field any more. */
export function leftReply(thread: CommsThread, choices: readonly ComposerChoice[]): LeftText | null {
  const open = new Set(choices.flatMap(({ kind, item }) => (kind === 'draft' ? [] : [item.id])));
  for (const { item } of [...thread.entries].reverse()) {
    const text = item && !open.has(item.id) ? readReply(item) : '';
    if (item && text.trim()) return { kind: 'reply', item, text, lockedAt: readReplyLock(item.id)?.at ?? null };
  }
  return null;
}

/**
 * What was typed for the drafts that were open here and closed elsewhere, the first of `items` that has
 * something. A draft that still waits has its own field, also when it moved to another channel, and a
 * new one in the place of an old one offers its words itself. `shownId` is the draft whose text stands
 * below anyway.
 */
export function leftFromDrafts(
  items: readonly CommsItem[], choices: readonly ComposerChoice[], waiting: ReadonlySet<string>, shownId: string | null
): LeftText | null {
  const open = new Set(choices.flatMap(({ kind, item }) => (kind === 'draft' ? [typedSlotOf(item)] : [])));
  for (const item of items) {
    const typed = waiting.has(item.id) || open.has(typedSlotOf(item)) ? null : typedForDraft(item);
    if (typed?.text?.trim() && item.id !== shownId) return { kind: 'draft', item, text: typed.text, lockedAt: null };
    if (typed?.note?.trim()) return { kind: 'note', item, text: typed.note, lockedAt: null };
  }
  return null;
}

/** Lets go of them, and of nothing else that was typed. */
export function dropLeftText({ kind, item }: LeftText): void {
  if (kind !== 'reply') return forgetPart(item, kind === 'note' ? 'note' : 'text');
  writeReply(item, '');
  unlockReply(item.id);
}

/**
 * The drafts the operator is in the middle of: copied, slid or sent back, and nobody knows the end yet.
 * A sync can close such a draft at any moment, when its message may be with the person already. They are
 * remembered for as long as this page stays.
 */
const begunDrafts = new Set<string>();
export const beginDraft = (itemId: string): void => void begunDrafts.add(itemId);
export const endDraft = (itemId: string): void => void begunDrafts.delete(itemId);
export const isDraftBegun = (itemId: string): boolean => begunDrafts.has(itemId);
/** The drafts that keep what was typed for them when another one is done: those that wait, and those from above. */
export const keptDrafts = (waiting: ReadonlySet<string>): ReadonlySet<string> => new Set([...waiting, ...begunDrafts]);
