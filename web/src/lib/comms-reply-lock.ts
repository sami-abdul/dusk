import { clearScopedDraft, readScopedDraft, scopedDraftKey, writeScopedDraft } from './draft-store';

/**
 * A reply that this browser is not sure of: it is on its way, or nobody here knows whether it arrived. It cannot be
 * sent again from here until that is settled. The lock names the message it answers and nothing of the text, and every
 * tab of this browser sees it.
 */
export interface ReplyLock {
  /** The `CommsItem.id` the reply answers. */
  itemId: string;
  at: string;
  /** The server knows the reply by this and can say what became of it. Without it the person has to look themself. */
  replyId?: string;
  /** `taken`: the server has it, and the page does not show that yet. `back`: the person takes it back. */
  step?: 'taken' | 'back';
}

const PREFIX = 'ci.commsReplyLock.';
const memory = new Map<string, ReplyLock>();
/** What was read last, so the same lock stays the same object. */
const known = new Map<string, { raw: string; lock: ReplyLock }>();
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};

const UNDONE_KEY = 'ci.commsUndoneReplies';
/** Taken back. Shared across tabs so a second window never re-locks or restores words twice. */
const undone = new Set<string>();
function readUndone(): void {
  try {
    for (const id of JSON.parse(window.localStorage.getItem(UNDONE_KEY) ?? '[]') as string[]) undone.add(id);
  } catch {
    // This page still knows what it took back
  }
}
export function isTakenBack(replyId: string | undefined): boolean {
  if (replyId === undefined) return false;
  if (undone.has(replyId)) return true;
  readUndone();
  return undone.has(replyId);
}
export function markTakenBack(replyId: string): void {
  readUndone();
  if (undone.has(replyId)) return;
  undone.add(replyId);
  try {
    window.localStorage.setItem(UNDONE_KEY, JSON.stringify([...undone].slice(-50)));
  } catch {
    // Kept in memory for this page
  }
  changed();
}

export function readReplyLock(itemId: string): ReplyLock | null {
  try {
    const raw = window.localStorage.getItem(PREFIX + itemId);
    if (!raw) {
      known.delete(itemId);
      return memory.get(itemId) ?? null;
    }
    const before = known.get(itemId);
    if (before?.raw === raw) return before.lock;
    const { at, replyId, step } = JSON.parse(raw) as Partial<ReplyLock>;
    const lock: ReplyLock = {
      itemId,
      at: typeof at === 'string' ? at : new Date(0).toISOString(),
      ...(typeof replyId === 'string' && { replyId, ...((step === 'taken' || step === 'back') && { step }) }),
    };
    known.set(itemId, { raw, lock });
    return lock;
  } catch {
    // Storage is blocked or holds something else: the copy in memory still counts
  }
  return memory.get(itemId) ?? null;
}

export function lockReply(itemId: string, at = new Date().toISOString(), more?: Pick<ReplyLock, 'replyId' | 'step'>): ReplyLock {
  const lock = { itemId, at, ...more };
  try {
    window.localStorage.setItem(PREFIX + itemId, JSON.stringify({ at, ...more }));
    memory.delete(itemId);
  } catch {
    // Kept in memory for this page
    memory.set(itemId, lock);
  }
  changed();
  return lock;
}

export function unlockReply(itemId: string): void {
  memory.delete(itemId);
  known.delete(itemId);
  try {
    window.localStorage.removeItem(PREFIX + itemId);
  } catch {
    // Nothing stored
  }
  changed();
}

/**
 * A reply that this window sent, with its words, until the page shows what the server keeps of it. The other windows of
 * the browser see its lock, and nothing of the text.
 */
export interface SentWords {
  id: string;
  text: string;
  at: string;
  /** An agent wrote them. */
  byAgent?: boolean;
  /** The reply that came back and that this one takes the place of. */
  replaces?: string;
}

const wordsKey = (itemId: string) => scopedDraftKey('global', 'comms-reply-sent', itemId);

/** The same text as long as nothing changes. Empty when there are none. */
export const sentWordsMark = (itemId: string): string => readScopedDraft(wordsKey(itemId), '')?.value ?? '';

export function readSentWords(itemId: string): SentWords | null {
  try {
    return JSON.parse(sentWordsMark(itemId)) as SentWords;
  } catch {
    return null;
  }
}

export function keepSentWords(itemId: string, words: SentWords | null): void {
  if (words) writeScopedDraft(wordsKey(itemId), JSON.stringify(words), '');
  else clearScopedDraft(wordsKey(itemId));
  changed();
}

/** Calls back with every change of a lock in this browser, and of the words that this window sent. */
export function subscribeReplyLocks(listener: () => void): () => void {
  if (typeof window === 'undefined' || !window.addEventListener) return () => {};
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(PREFIX) || event.key === UNDONE_KEY) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** Locks of conversations that are answered or gone say nothing any more. */
export function pruneReplyLocks(stillWaiting: (itemId: string) => boolean): void {
  const stale = new Set<string>();
  for (const itemId of memory.keys()) {
    if (!stillWaiting(itemId)) stale.add(itemId);
  }
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key?.startsWith(PREFIX) && !stillWaiting(key.slice(PREFIX.length))) stale.add(key.slice(PREFIX.length));
    }
  } catch {
    // Nothing stored
  }
  stale.forEach(unlockReply);
}
