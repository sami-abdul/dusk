/**
 * A reply whose delivery is not known: it may have arrived. It cannot be sent again from here until
 * the operator looked in the conversation and says that it did not. The lock names the message it
 * answers and nothing of the text, and every tab of this browser sees it.
 */
export interface ReplyLock {
  /** The `CommsItem.id` the reply answers. */
  itemId: string;
  at: string;
}

const PREFIX = 'ci.commsReplyLock.';
const memory = new Map<string, ReplyLock>();
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};

export function readReplyLock(itemId: string): ReplyLock | null {
  try {
    const raw = window.localStorage.getItem(PREFIX + itemId);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<ReplyLock>;
      return { itemId, at: typeof saved.at === 'string' ? saved.at : new Date(0).toISOString() };
    }
  } catch {
    // Storage is blocked or holds something else: the copy in memory still counts
  }
  return memory.get(itemId) ?? null;
}

export function lockReply(itemId: string, at = new Date().toISOString()): ReplyLock {
  const lock = { itemId, at };
  memory.set(itemId, lock);
  try {
    window.localStorage.setItem(PREFIX + itemId, JSON.stringify({ at }));
  } catch {
    // Kept in memory for this page
  }
  changed();
  return lock;
}

export function unlockReply(itemId: string): void {
  memory.delete(itemId);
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
