import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import type { ThreadMessageItem } from '@/lib/types';

const PAGE = 16;
/** Last page read per thread, so going back to a card paints its conversation at once. */
const cache = new Map<string, ThreadMessageItem[]>();

export type TimelineState = 'idle' | 'loading' | 'ready' | 'error';

function mergeOlder(older: ThreadMessageItem[], current: ThreadMessageItem[]): ThreadMessageItem[] {
  const have = new Set(current.map((m) => m.id));
  return [...older.filter((m) => !have.has(m.id)), ...current];
}

/**
 * The recent messages of a card's T3 thread, read through the server (T3 stays read-only).
 * `epoch` changes when the list is replaced or grows at the top, which is when the view has to
 * place the scroll itself. A refresh after a reply only appends, and leaves `epoch` alone.
 */
export function useThreadTimeline(threadId: string | null, askMessageId: string | null) {
  const [messages, setMessages] = useState<ThreadMessageItem[]>(() => (threadId ? (cache.get(threadId) ?? []) : []));
  const [state, setState] = useState<TimelineState>(() =>
    !threadId ? 'idle' : cache.has(threadId) ? 'ready' : 'loading'
  );
  const [earlier, setEarlier] = useState<'more' | 'loading' | 'none'>('more');
  const [epoch, setEpoch] = useState(0);
  const request = useRef(0);
  const loaded = useRef(threadId ? cache.has(threadId) : false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    if (!threadId) return;
    const id = ++request.current;
    try {
      const res = await api.getThreadMessages(threadId, PAGE);
      if (!alive.current || request.current !== id) return;
      cache.set(threadId, res.messages);
      setMessages((current) => {
        // Keep older pages the reader already pulled in.
        const oldest = res.messages[0]?.createdAt;
        const kept = oldest ? current.filter((m) => m.createdAt < oldest) : [];
        return mergeOlder(kept, res.messages);
      });
      if (res.messages.length < PAGE) setEarlier('none');
      setState('ready');
      if (!loaded.current) {
        loaded.current = true;
        setEpoch((n) => n + 1);
      }
    } catch {
      if (!alive.current || request.current !== id) return;
      setState((current) => (current === 'ready' ? 'ready' : 'error'));
    }
  }, [threadId]);

  // Read on open, and again when the agent asks anew on the same card.
  useEffect(() => {
    void load();
  }, [load, askMessageId]);

  const loadEarlier = useCallback(async () => {
    if (!threadId || earlier !== 'more' || messages.length === 0) return;
    setEarlier('loading');
    try {
      const res = await api.getThreadMessages(threadId, PAGE, messages[0].createdAt);
      if (!alive.current) return;
      if (res.messages.length === 0) {
        setEarlier('none');
        return;
      }
      setMessages((current) => mergeOlder(res.messages, current));
      setEarlier(res.messages.length < PAGE ? 'none' : 'more');
      setEpoch((n) => n + 1);
    } catch {
      if (alive.current) setEarlier('more');
    }
  }, [threadId, earlier, messages]);

  /** The whole text of a message the list returned cut short. */
  const loadFull = useCallback(
    async (messageId: string): Promise<string> => {
      if (!threadId) throw new Error('This card has no thread');
      const res = await api.getThreadMessage(threadId, messageId);
      return res.message.text;
    },
    [threadId]
  );

  return { messages, state, earlier, epoch, refresh: load, loadEarlier, loadFull };
}

export type ThreadTimeline = ReturnType<typeof useThreadTimeline>;
