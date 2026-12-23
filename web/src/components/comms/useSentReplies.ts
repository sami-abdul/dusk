import { useCallback, useState } from 'react';
import type { KeptReply } from '@/lib/comms-people';

/** Kept for the page's life, so a reply is still in its conversation after another view was open. */
const sent = new Map<string, readonly KeptReply[]>();
const NONE: readonly KeptReply[] = [];

export function forgetSentRepliesForTest(): void {
  sent.clear();
}

/** Replies that went out from this page, by conversation. The history shows them until the account does. */
export function useSentReplies(): {
  repliesIn: (threadKey: string | null) => readonly KeptReply[];
  add: (threadKey: string, reply: KeptReply) => void;
} {
  const [, redraw] = useState(0);
  return {
    repliesIn: useCallback((threadKey) => (threadKey ? sent.get(threadKey) ?? NONE : NONE), []),
    add: useCallback((threadKey, reply) => {
      sent.set(threadKey, [...(sent.get(threadKey) ?? NONE), reply]);
      redraw((n) => n + 1);
    }, []),
  };
}
