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

export function readReplyLock(itemId: string): ReplyLock | null {
  try {
    const raw = window.localStorage.getItem(PREFIX + itemId);
    if (raw) {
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
    }
  } catch {
    // Storage is blocked or holds something else: the copy in memory still counts
  }
  return memory.get(itemId) ?? null;
}

export function lockReply(itemId: string, at = new Date().toISOString(), more?: Pick<ReplyLock, 'replyId' | 'step'>): ReplyLock {
  const lock = { itemId, at, ...more };
  memory.set(itemId, lock);
  try {
    window.localStorage.setItem(PREFIX + itemId, JSON.stringify({ at, ...more }));
  } catch {
    // Kept in memory for this page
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

export function subscribeReplyLocks(listener: () => void): () => void {
  if (typeof window === 'undefined' || !window.addEventListener) return () => {};
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(PREFIX)) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** Locks of conversations that are answered or gone say nothing any more. */
export function pruneReplyLocks(stillWaiting: (itemId: string) => boolean): void {
  try {
    const stale: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key?.startsWith(PREFIX) && !stillWaiting(key.slice(PREFIX.length))) stale.push(key.slice(PREFIX.length));
    }
    stale.forEach(unlockReply);
  } catch {
    // Nothing stored
  }
}
