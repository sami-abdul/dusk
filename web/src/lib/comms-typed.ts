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

function readSlot(item: Draft): TypedForDraft | null {
  const raw = readScopedDraft(slotKey(item), '')?.value;
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw) as Partial<TypedForDraft>;
    if (typeof saved.itemId !== 'string') return null;
    return {
      itemId: saved.itemId,
      text: typeof saved.text === 'string' ? saved.text : null,
      note: typeof saved.note === 'string' ? saved.note : null,
    };
  } catch {
    return null;
  }
}

/** Remembers typed text beside the draft's own key, so a draft that replaces this one can offer it. */
export function rememberTyped(item: Draft, typed: { text?: string; note?: string }): void {
  const current = readSlot(item);
  const base = current?.itemId === item.id ? current : { itemId: item.id, text: null, note: null };
  const next: TypedForDraft = {
    itemId: item.id,
    text: typed.text === undefined ? base.text : typed.text === item.fullText ? null : typed.text,
    note: typed.note === undefined ? base.note : typed.note.trim() ? typed.note : null,
  };
  if (next.text === null && next.note === null) clearScopedDraft(slotKey(item));
  else writeScopedDraft(slotKey(item), JSON.stringify(next), '');
}

/** What was typed for the draft before this one, or null when nothing was. */
export function typedForOlderDraft(item: Draft): TypedForDraft | null {
  const slot = readSlot(item);
  if (!slot || slot.itemId === item.id) return null;
  return slot.text === item.fullText && slot.note === null ? null : slot;
}

/** Drops everything typed for this draft, and for the one before it. */
export function forgetTyped(item: Draft): void {
  const slot = readSlot(item);
  if (slot && slot.itemId !== item.id) {
    clearScopedDraft(draftKey({ id: slot.itemId, workspace: item.workspace }));
    clearScopedDraft(noteKey({ id: slot.itemId, workspace: item.workspace }));
  }
  clearScopedDraft(slotKey(item));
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
