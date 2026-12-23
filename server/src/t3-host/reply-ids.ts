import { createHash } from 'node:crypto';

/** What one reply is called in T3: the command, which T3 takes once, and the message it writes. */
export interface ReplyIds {
  commandId: string;
  messageId: string;
}

/**
 * The same parts give the same IDs, also after a restart, so every try of a reply is the same one to
 * T3. The parts are the card, the ID the browser gave the reply when the person pressed Send, and the
 * words, because T3 answers a known command as done whatever it says now.
 */
export function replyIds(...parts: string[]): ReplyIds {
  const uuid = (kind: string) => {
    const hex = createHash('sha256').update(JSON.stringify([kind, ...parts])).digest('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  };
  return { commandId: uuid('command'), messageId: uuid('message') };
}

/** Whether `replyIds` made this ID. The `t3` command's messages have IDs that T3 made. */
export const isReplyId = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
