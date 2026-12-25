import { createHash } from 'node:crypto';
import { keeping } from '../long-texts.js';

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

/** How an ID of ours begins. What an answer says of its ask stands after that. */
const OWN = 19;
/** The ID of an answer that names its ask has a `b` where all others of ours have an `a`, and the ask at its end. T3 makes none like it. */
const NAMING = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-b[0-9a-f]{3}-([0-9a-f]{12})$/;
const markOf = keeping((askId) => createHash('sha256').update(askId).digest('hex').slice(0, 12));

/**
 * The same reply with the ask that it answers in the ID of its message. The inbox on another computer reads the same thread and
 * knows by it which ask was answered. `askId` is what T3 calls the message that asks, so it is the same on every computer.
 */
export const forAsk = (ids: ReplyIds, askId: string): ReplyIds =>
  ({ ...ids, messageId: `${ids.messageId.slice(0, OWN)}b${ids.messageId.slice(OWN + 1, -12)}${markOf(askId)}` });

/** Whether two IDs are of the same reply, whatever they say of its ask. */
export const isSameReply = (one: string, other: string): boolean => one.slice(0, OWN) === other.slice(0, OWN);

/**
 * Which of these asks an answer is for, as its ID says. Null: another one, which is none of these. Undefined: the ID says nothing of
 * it, as with all that a person types in T3, and with what the `t3` command or an inbox from before this version sends.
 */
export function askOfReply(messageId: string, askIds: Iterable<string | null | undefined>): string | null | undefined {
  const mark = NAMING.exec(messageId)?.[1];
  if (!mark) return undefined;
  for (const askId of askIds) if (askId && markOf(askId) === mark) return askId;
  return null;
}
