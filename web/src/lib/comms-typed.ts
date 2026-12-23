import { clearScopedDraft, readScopedDraft, scopedDraftKey, sha256Hex, typedSlotOf, writeScopedDraft } from './draft-store';
import type { CommsItem } from './types';

/**
 * What the operator typed and nobody has sent. It is kept in this browser until it is sent or
 * dropped, whoever is open.
 */

type Draft = Pick<CommsItem, 'id' | 'workspace' | 'threadId' | 'contact' | 'channel' | 'fullText'>;

const draftKey = (item: Pick<CommsItem, 'id' | 'workspace'>) => scopedDraftKey(item.workspace, 'comms-draft', item.id);
const noteKey = (item: Pick<CommsItem, 'id' | 'workspace'>) => scopedDraftKey(item.workspace, 'comms-revision', item.id);
export const replyKey = (item: Pick<CommsItem, 'id' | 'workspace'>) => scopedDraftKey(item.workspace, 'comms-reply', item.id);
const openedKey = (item: Pick<CommsItem, 'id' | 'workspace'>) => scopedDraftKey(item.workspace, 'comms-reply-opened', item.id);

export const draftTextKey = draftKey;
export const revisionNoteKey = noteKey;

const slotKey = (item: Draft) => scopedDraftKey(item.workspace, 'comms-typed', typedSlotOf(item));

export interface TypedForDraft {
  /** The draft it was typed for. */
  itemId: string;
  /** The changed text, when the draft itself was changed. */
  text: string | null;
  /** The note to the agent. */
  note: string | null;
}

interface Slot extends TypedForDraft {
  /** What was typed for the draft before this one, until it is taken over or dropped. */
  before: TypedForDraft | null;
}

function typedIn(saved: Partial<TypedForDraft> | null | undefined): TypedForDraft | null {
  if (typeof saved?.itemId !== 'string') return null;
  return {
    itemId: saved.itemId,
    text: typeof saved.text === 'string' ? saved.text : null,
    note: typeof saved.note === 'string' ? saved.note : null,
  };
}

function readSlot(item: Draft): Slot | null {
  const raw = readScopedDraft(slotKey(item), '')?.value;
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw) as Partial<Slot>;
    const typed = typedIn(saved);
    return typed && { ...typed, before: typedIn(saved.before) };
  } catch {
    return null;
  }
}

const isEmpty = ({ text, note }: TypedForDraft) => text === null && note === null;
/** What the slot holds for a draft other than this one. */
const olderIn = (slot: Slot | null, item: Pick<Draft, 'id'>): TypedForDraft | null => {
  if (!slot || slot.itemId === item.id) return slot?.before ?? null;
  return isEmpty(slot) ? slot.before : { itemId: slot.itemId, text: slot.text, note: slot.note };
};
const NONE: ReadonlySet<string> = new Set();

/** Remembers typed text beside the draft's own key, so a draft that replaces this one can offer it. */
export function rememberTyped(item: Draft, typed: { text?: string; note?: string }): void {
  const current = readSlot(item);
  const base = current?.itemId === item.id ? current : { itemId: item.id, text: null, note: null };
  const next: Slot = {
    itemId: item.id,
    text: typed.text === undefined ? base.text : typed.text === item.fullText ? null : typed.text,
    note: typed.note === undefined ? base.note : typed.note.trim() ? typed.note : null,
    before: olderIn(current, item),
  };
  if (isEmpty(next) && !next.before) clearScopedDraft(slotKey(item));
  else writeScopedDraft(slotKey(item), JSON.stringify(next), '');
}

/**
 * What was typed for the draft before this one, or null when nothing was. `waiting` are the drafts
 * that still wait to be checked: one of those was not replaced, and has its own text.
 */
export function typedForOlderDraft(item: Draft, waiting: ReadonlySet<string> = NONE): TypedForDraft | null {
  const older = olderIn(readSlot(item), item);
  if (!older || waiting.has(older.itemId)) return null;
  return older.text === item.fullText && older.note === null ? null : older;
}

/** Drops everything typed for this draft, and for the ones before it, but not for one that still waits. */
export function forgetTyped(item: Draft, waiting: ReadonlySet<string> = NONE): void {
  const slot = readSlot(item);
  for (const id of new Set([slot?.itemId, slot?.before?.itemId])) {
    if (id === undefined || id === item.id || waiting.has(id)) continue;
    clearScopedDraft(draftKey({ id, workspace: item.workspace }));
    clearScopedDraft(noteKey({ id, workspace: item.workspace }));
  }
  const other = olderIn(slot, item);
  if (other && waiting.has(other.itemId)) writeScopedDraft(slotKey(item), JSON.stringify(other), '');
  else clearScopedDraft(slotKey(item));
  clearScopedDraft(draftKey(item));
  clearScopedDraft(noteKey(item));
}

/** The text in a draft's field: the operator's, or the agent's. */
export function readDraftText(item: Draft): { text: string; sourceChanged: boolean } {
  const saved = readScopedDraft(draftKey(item), sha256Hex(item.fullText));
  return saved ? { text: saved.value, sourceChanged: saved.sourceChanged } : { text: item.fullText, sourceChanged: false };
}

export function writeDraftText(item: Draft, text: string): void {
  writeScopedDraft(draftKey(item), text, sha256Hex(item.fullText), item.fullText);
  rememberTyped(item, { text });
}

export function readReply(item: Pick<CommsItem, 'id' | 'workspace'>): string {
  return readScopedDraft(replyKey(item), '')?.value ?? '';
}

/** Other words are another reply, so it counts as not opened in WhatsApp yet. */
export function writeReply(item: Pick<CommsItem, 'id' | 'workspace'>, text: string): void {
  writeScopedDraft(replyKey(item), text, '');
  clearScopedDraft(openedKey(item));
}

/** The reply was opened in WhatsApp. `own` are the operator's messages that stood in the chat by then. */
export function markReplyOpened(item: Pick<CommsItem, 'id' | 'workspace'>, own: ReadonlySet<string>): void {
  writeScopedDraft(openedKey(item), JSON.stringify([...own]), '');
}

/** The operator's messages from before the reply was opened, or null when it was not opened. */
export function replyOpenedWith(item: Pick<CommsItem, 'id' | 'workspace'>): ReadonlySet<string> | null {
  const raw = readScopedDraft(openedKey(item), '')?.value;
  if (!raw) return null;
  try {
    const ids = JSON.parse(raw) as unknown;
    return Array.isArray(ids) ? new Set(ids.filter((id) => typeof id === 'string')) : null;
  } catch {
    return null;
  }
}
