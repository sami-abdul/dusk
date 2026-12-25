import { useSyncExternalStore } from 'react';
import { askTextHash, type DraftLaterActivity } from '@dusk/shared';
import { newTryId } from './access-api';
import type { api } from './api';
import { asksNothing } from './card-request';
import type { InboxCard } from './types';

/**
 * The messages a person sent from the Inbox, or about something that an agent finished, that T3 is not known to have.
 *
 * Send writes a message here under an ID of its own, and `sending.ts` brings it to the server. It leaves the
 * browser when T3 has it, or when the person takes it back. Every window of the browser reads the same ones.
 */

/** What the server gets of a message, without what each try adds. */
type Fixed<Options> = Omit<Options, 'clientRequestId' | 'confirmNotDelivered' | 'sendAnyway' | 'waitedMs' | 'signal'>;
type ReplyOptions = Fixed<Parameters<typeof api.replyCard>[2]>;

export interface Outgoing {
  /** T3 takes each ID once, so a message can go out again until T3 has it. */
  id: string;
  cardId: string;
  /** The card of the ask it answers, when that ask stands in another card. The server knows the ask by this one. */
  askCardId?: string;
  /** What a notice calls the card, also while another one is open. */
  title: string;
  /** The name of the machine that has the thread, or null for this computer. */
  machine: string | null;
  /** The ask it answers, as `askOf` names it. Messages for one ask go out in their order. */
  ask: string;
  /** When it was sent, and its place among the others. No two have the same. */
  at: number;
  /** When the person pressed Send, if a clock that was set back shows less than `at`. */
  pressedAt?: number;
  /** What the conversation shows of it. */
  text: string;
  /** The reply box as it was, for Edit. */
  draft: string;
  request:
    | { to: 'reply'; message: string; options: ReplyOptions }
    | { to: 'decide'; options: Fixed<Parameters<typeof api.decideCard>[1]> }
    /** To the agent that finished `piece`. The card is the one that `finishedCard` makes of it. */
    | { to: 'finished'; piece: string; message: string; options: ReplyOptions };
  tries: number;
  /** When the next try is due. */
  nextAt: number;
  /** Since when a try is under way. */
  since?: number;
  /** It goes out again only when the person says so. */
  stopped?: boolean;
  /** One of its tries may have brought it to T3. */
  mayHaveArrived?: boolean;
  /** The person looked in T3 before the next try, and it was not there. That holds until a try may have brought it. */
  sentAnyway?: boolean;
  /** When the person sent it again. */
  againAt?: number;
  /** Why the last try did not bring it to T3. */
  reason?: string;
  /** The same words would be refused again. It goes out no more, and the person can take them back to change them. */
  needsEdit?: boolean;
  /** What came after the draft that it is about. It stopped, so the card can ask whether it still goes out. */
  later?: DraftLaterActivity;
  /** The newest one of these that the person knows of, as T3 names it. */
  knows?: string;
}

/** What words for an agent are for, when it asks nothing. They stay in one row, whatever becomes of the tasks on the card. */
export const NO_ASK = '/';

/** What an open card asks now. The words belong to it, because an agent can change them under one ID. */
export const askOf = (card: InboxCard): string =>
  asksNothing(card) ? NO_ASK : `${card.askMessageId ?? ''}/${askTextHash(card)}`;

const PREFIX = 'ci.message.';
/** What the browser had no room for. It lasts as long as the page. */
const unstored = new Map<string, string>();
/** The files of messages, for Edit. The browser keeps the messages, and its page keeps the files. */
const files = new Map<string, File[]>();
const readers = new Set<() => void>();
const tell = () => { for (const reader of [...readers]) reader(); };

const onStorage = ({ key }: StorageEvent) => { if (key === null || key.startsWith(PREFIX)) tell(); };
/** Closing the page would lose what is only in it, so the browser asks first. */
const onLeave = (event: BeforeUnloadEvent) => { if (holdsUnstored()) event.preventDefault(); };
/** A window that was put aside hears of nothing until it is back. */
const HEARS = ['pageshow', 'visibilitychange'] as const;

export function subscribeOutgoing(reader: () => void): () => void {
  if (readers.size === 0) {
    window.addEventListener('storage', onStorage);
    window.addEventListener('beforeunload', onLeave);
    for (const name of HEARS) window.addEventListener(name, tell);
  }
  readers.add(reader);
  return () => {
    readers.delete(reader);
    if (readers.size > 0) return;
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('beforeunload', onLeave);
    for (const name of HEARS) window.removeEventListener(name, tell);
  };
}

function stored(): string[] {
  const found = new Map<string, string>();
  try {
    const { localStorage } = window;
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      const text = key?.startsWith(PREFIX) ? localStorage.getItem(key) : null;
      if (text) found.set(key!.slice(PREFIX.length), text);
    }
  } catch {
    // A browser that blocks its storage keeps nothing in it.
  }
  for (const [id, text] of unstored) found.set(id, text);
  return [...found.values()].sort();
}

function parse(text: string): Outgoing[] {
  try {
    const message = JSON.parse(text) as Partial<Outgoing> | null;
    return message?.id && message.cardId && message.request ? [message as Outgoing] : [];
  } catch {
    return [];
  }
}

let seen = '';
let read: readonly Outgoing[] = [];
/** All of them, oldest first. The same list as long as nothing changed. */
export function outgoing(): readonly Outgoing[] {
  const now = stored();
  const all = now.join('\n');
  if (all !== seen) {
    seen = all;
    read = now.flatMap(parse).sort((a, b) => a.at - b.at);
  }
  return read;
}

export const useOutgoing = (): readonly Outgoing[] => useSyncExternalStore(subscribeOutgoing, outgoing, outgoing);

function keep(message: Outgoing): void {
  const text = JSON.stringify(message);
  try {
    window.localStorage.setItem(PREFIX + message.id, text);
    unstored.delete(message.id);
  } catch {
    unstored.set(message.id, text);
  }
  tell();
}

function drop(id: string): void {
  unstored.delete(id);
  try {
    window.localStorage.removeItem(PREFIX + id);
  } catch {
    // Nothing is stored.
  }
  tell();
}

/** Whether a reload of the page would lose a message. */
export const holdsUnstored = (): boolean => unstored.size > 0;
export const isUnstored = (id: string): boolean => unstored.has(id);

export const filesOf = (id: string): File[] => files.get(id) ?? [];
/** Whether Edit of a message brings its files back, which a reload of the page would lose. */
export const holdsFiles = (): boolean => outgoing().some(({ id }) => files.has(id));

const find = (id: string) => outgoing().find((message) => message.id === id) ?? null;

/** Changes a message that is still there, and returns it as it is then. */
export function change(id: string, to: (message: Outgoing) => Outgoing): Outgoing | null {
  const message = find(id);
  if (!message) return null;
  const next = to(message);
  if (next !== message) keep(next);
  return next;
}

/** What the person sends. From here on it goes out by itself. Returns its ID. */
export function send(message: Omit<Outgoing, 'id' | 'at' | 'tries' | 'nextAt'>, attached: File[] = []): string {
  const id = newTryId();
  for (const old of [...files.keys()]) if (!find(old)) files.delete(old);
  if (attached.length > 0) files.set(id, attached);
  // It stands below all of them, those that T3 has taken too, also when the clock was set back or shows the same moment.
  const now = Date.now();
  const at = Math.max(now, ...[...outgoing(), ...arrived()].map((earlier) => earlier.at + 1));
  keep({ ...message, id, at, ...(at > now && { pressedAt: now }), tries: 0, nextAt: 0 });
  return id;
}

/**
 * A stopped message goes out again, under the same ID. Whoever says so has looked whether T3 has it, and has seen
 * what came after the draft that it is about.
 */
export const sendAgain = (id: string) =>
  change(id, (message) => (message.stopped
    ? {
        ...message, stopped: false, reason: undefined, tries: 0, nextAt: 0, mayHaveArrived: false, sentAnyway: message.mayHaveArrived,
        againAt: Date.now(), later: undefined, knows: message.later?.messageId ?? message.knows,
      }
    : message));

/** One try takes no longer than this. The server gives up on T3 long before. */
export const LIMIT_MS = 60_000;
/** After this long, the window that made a try is gone, or asleep. */
export const TURN_MS = LIMIT_MS + 5_000;

/** Whether a try is under way, in whichever window. */
export const underWay = ({ since }: Pick<Outgoing, 'since'>, now = Date.now()): boolean =>
  since !== undefined && now - since < TURN_MS;

/** A message whose try ended while nobody heard what became of it, so nobody has looked since. */
export const unheard = (message: Outgoing): Outgoing => ({ ...message, since: undefined, mayHaveArrived: true, sentAnyway: false });

/**
 * Removes a message, unless a try is under way, because that may bring it to T3. `withLater` takes along what was
 * written after it for the same ask, which would go out before it otherwise, so none of those may be under way either.
 * Returns what it took, oldest first.
 */
export function take(id: string, withLater = false): Outgoing[] {
  const message = find(id);
  if (!message) return [];
  const { cardId, ask, at } = message;
  const taken = withLater ? outgoing().filter((one) => one.cardId === cardId && one.ask === ask && one.at >= at) : [message];
  if (taken.some((one) => underWay(one))) return [];
  for (const one of taken) drop(one.id);
  // The window that made a try can be gone, and then nobody heard what became of it.
  return taken.map((one) => (one.since === undefined ? one : unheard(one)));
}

/** Undo of a removal. It goes on where it was, or right below the one that took its place meanwhile. */
export function putBack(message: Outgoing): void {
  let { at } = message;
  const others = [...outgoing(), ...arrived()].filter(({ id }) => id !== message.id);
  while (others.some((other) => other.at === at)) at += 1;
  keep({ ...message, at });
}

/** What T3 has, until the conversation shows it. */
export interface Arrived extends Pick<Outgoing, 'id' | 'cardId' | 'at' | 'pressedAt' | 'text'> {
  messageId: string;
  arrivedAt: number;
  /** What an agent finished, where the message was about that. */
  piece?: string;
}
/** When it arrived longer ago than this, the conversation no longer waits for it. */
const SHOWN_MS = 10 * 60_000;
let arrivals: readonly Arrived[] = [];
/** The same list as long as nothing changed. */
export function arrived(): readonly Arrived[] {
  const left = arrivals.filter(({ arrivedAt }) => Date.now() - arrivedAt < SHOWN_MS);
  if (left.length < arrivals.length) arrivals = left;
  return arrivals;
}
export const useArrived = (): readonly Arrived[] => useSyncExternalStore(subscribeOutgoing, arrived, arrived);

/** T3 has it, so it leaves the browser. Without its ID there, nobody could tell when the conversation shows it. */
export function noteArrival({ id, cardId, at, pressedAt, text, request }: Outgoing, messageId: string | null | undefined): void {
  const piece = request.to === 'finished' ? request.piece : undefined;
  if (messageId || piece) arrivals = [...arrived(), { id, cardId, at, pressedAt, text, messageId: messageId ?? id, arrivedAt: Date.now(), piece }];
  drop(id);
}

/**
 * The conversation shows these messages now, by the ID of either side, so nothing has to stand in for them. One that
 * stopped is through as well: no try of its own would find that out, and it would hold back those after it for good.
 */
export function noteShown(ids: ReadonlySet<string>): void {
  for (const { id, stopped } of outgoing()) if (stopped && ids.has(id)) drop(id);
  const left = arrivals.filter(({ id, messageId }) => !ids.has(id) && !ids.has(messageId));
  if (left.length === arrivals.length) return;
  arrivals = left;
  tell();
}

/**
 * Whether a message of a card waits for the person: it stopped, or one before it for the same ask did. That one holds
 * it back, because it was written in the belief that the other is through.
 */
export const isHeld = ({ ask, at }: Outgoing, mine: readonly Outgoing[]): boolean =>
  mine.some((one) => one.stopped && one.ask === ask && one.at <= at);

/** The message of a card that goes out next. */
export function nextOf(cardId: string): Outgoing | null {
  const mine = outgoing().filter((one) => one.cardId === cardId);
  return mine.find((one) => !isHeld(one, mine)) ?? null;
}
