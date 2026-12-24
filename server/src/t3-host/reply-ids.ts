import { createHash } from 'node:crypto';

/** What one reply is called in T3: the command, which T3 takes once, and the message it writes. */
export interface ReplyIds {
  commandId: string;
  messageId: string;
}

/** What one start of a thread is called in T3: with the thread it makes. */
export interface StartIds extends ReplyIds {
  threadId: string;
}

function uuid(kind: string, parts: readonly string[]): string {
  const hex = createHash('sha256').update(JSON.stringify([kind, ...parts])).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * The same parts give the same IDs, also after a restart, so every try of a reply is the same one to
 * T3. The parts are the card, the ID the browser gave the reply when the person pressed Send, and the
 * words, because T3 answers a known command as done whatever it says now.
 */
export function replyIds(...parts: string[]): ReplyIds {
  return { commandId: uuid('command', parts), messageId: uuid('message', parts) };
}

/** The same for one press of "Start thread". Its parts are the press, the machine, the project and the words. */
export function startIds(...press: string[]): StartIds {
  const parts = ['start', ...press];
  return { ...replyIds(...parts), threadId: uuid('thread', parts) };
}
