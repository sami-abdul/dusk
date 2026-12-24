import { registerUnsentWorkGuard } from './chunk-recovery';
import type { CommsPerson, HeldDraft } from './comms-people';
import type { CommsItem } from './types';

/**
 * What this page remembers of the drafts that stood in the composer, for as long as it stays: how each
 * one last looked, and which ones the operator is in the middle of.
 */

interface Look {
  item: CommsItem;
  person: CommsPerson;
  /** The conversation it stood in. */
  place: string;
}

const looks = new Map<string, Look>();

export function rememberDraft(look: Look): void {
  looks.delete(look.item.id);
  looks.set(look.item.id, look);
}

/** The drafts that were last open in a conversation, the newest look first. */
export const openedAt = (place: string): CommsItem[] =>
  [...looks.values()].filter((look) => look.place === place).map(({ item }) => item).reverse();

/**
 * Copied, slid or sent back, and nobody knows the end yet. A sync can close such a draft at any moment,
 * when its message may be with the person already.
 */
interface Hold {
  /** Copied or slid. */
  mayBeOut: boolean;
  /** A slide has no answer yet that says how it ended. */
  unheard: boolean;
}

export type Holds = ReadonlyMap<string, Hold>;
let holds: Holds = new Map();
const listeners = new Set<() => void>();
const change = (next: Holds) => {
  holds = next;
  for (const listener of listeners) listener();
};

export function holdDraft(itemId: string, more: Partial<Hold> = {}): void {
  change(new Map(holds).set(itemId, { mayBeOut: false, unheard: false, ...holds.get(itemId), ...more }));
}

/** Its end is known. */
export function endDraft(itemId: string): void {
  if (!holds.has(itemId)) return;
  change(new Map([...holds].filter(([id]) => id !== itemId)));
}

/** What held it is over. One that may be out waits on until its end is known. */
export function releaseDraft(itemId: string): void {
  if (!holds.get(itemId)?.mayBeOut) endDraft(itemId);
}

/** A reload forgets them, so the page does not reload by itself meanwhile. */
registerUnsentWorkGuard(() => holds.size > 0);

export const isDraftHeld = (itemId: string): boolean => holds.has(itemId);
export const isSlideUnheard = (itemId: string): boolean => holds.get(itemId)?.unheard ?? false;

/** The drafts that keep what was typed for them when another one is done: those that wait, and those from above. */
export const keptDrafts = (waiting: ReadonlySet<string>): ReadonlySet<string> => new Set([...waiting, ...holds.keys()]);

/** The drafts from above as they last looked. */
export const heldDrafts = (now: Holds): HeldDraft[] =>
  [...now].flatMap(([itemId, { unheard }]) => {
    const look = looks.get(itemId);
    return look ? [{ item: look.item, person: look.person, unheard }] : [];
  });

export const readHolds = (): Holds => holds;
export function subscribeHolds(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
