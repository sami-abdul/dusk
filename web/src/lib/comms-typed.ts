import {
  clearScopedDraft, collectScopedDraftKeys, readScopedDraft, scopedDraftKey, sha256Hex, typedSlotOf, writeScopedDraft,
} from './draft-store';
import type { CommsItem } from './types';

/**
 * What the operator typed and nobody has sent. It is kept in this browser until it is sent or
 * dropped, whoever is open.
 */

type Draft = Pick<CommsItem, 'id' | 'workspace' | 'threadId' | 'contact' | 'channel' | 'fullText'>;

const draftKey = (item: Pick<CommsItem, 'id' | 'workspace'>) => scopedDraftKey(item.workspace, 'comms-draft', item.id);
const noteKey = (item: Pick<CommsItem, 'id' | 'workspace'>) => scopedDraftKey(item.workspace, 'comms-revision', item.id);

// A message keeps its ID when its account goes to another workspace, so a reply to it is kept under the ID alone.
export const replyKey = ({ id }: Pick<CommsItem, 'id'>) => scopedDraftKey('global', 'comms-reply', id);
const openedKey = ({ id }: Pick<CommsItem, 'id'>) => scopedDraftKey('global', 'comms-reply-opened', id);
const byAgentKey = ({ id }: Pick<CommsItem, 'id'>) => scopedDraftKey('global', 'comms-reply-by-agent', id);

// An earlier version kept it under the workspace too, and the message may be in another one by now. So
// everything it left comes along once, when the page opens, and is never looked for there again.
for (const key of collectScopedDraftKeys()) {
  const [, kind, id] = /::(comms-reply(?:-opened)?)::(.+)$/s.exec(key) ?? [];
  const to = kind && scopedDraftKey('global', kind, id);
  if (!to || to === key) continue;
  const left = readScopedDraft(key, '');
  clearScopedDraft(key);
  if (left) writeScopedDraft(to, left.value, '');
}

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

function typedIn(saved: Partial<TypedForDraft> | null | undefined): TypedForDraft[] {
  if (typeof saved?.itemId !== 'string') return [];
  return [{
    itemId: saved.itemId,
    text: typeof saved.text === 'string' ? saved.text : null,
    note: typeof saved.note === 'string' ? saved.note : null,
  }];
}

/** What was typed for the drafts that share this one's thread, person and channel, newest first. */
function readSlot(item: Draft): TypedForDraft[] {
  const raw = readScopedDraft(slotKey(item), '')?.value;
  if (!raw) return [];
  try {
    const saved = JSON.parse(raw) as unknown;
    return Array.isArray(saved) ? saved.flatMap(typedIn) : [];
  } catch {
    return [];
  }
}

function writeSlot(item: Draft, typed: readonly TypedForDraft[]): void {
  if (typed.length === 0) clearScopedDraft(slotKey(item));
  else writeScopedDraft(slotKey(item), JSON.stringify(typed), '');
}

const NONE: ReadonlySet<string> = new Set();

/** Remembers typed text beside the draft's own key, so a draft that replaces this one can offer it. */
export function rememberTyped(item: Draft, typed: { text?: string; note?: string }): void {
  const slot = readSlot(item);
  const others = slot.filter(({ itemId }) => itemId !== item.id);
  const base = slot.find(({ itemId }) => itemId === item.id);
  const text = typed.text === undefined ? (base?.text ?? null) : typed.text === item.fullText ? null : typed.text;
  const note = typed.note === undefined ? (base?.note ?? null) : typed.note.trim() ? typed.note : null;
  writeSlot(item, text === null && note === null ? others : [{ itemId: item.id, text, note }, ...others]);
}

/** What was typed for this draft, or null when nothing was. */
export const typedForDraft = (item: Draft): TypedForDraft | null => readSlot(item).find(({ itemId }) => itemId === item.id) ?? null;

/**
 * The newest of what was typed for the drafts before this one, or null when nothing was. `waiting`
 * are the drafts that still wait to be checked: those were not replaced, and have their own text.
 */
export function typedForOlderDraft(item: Draft, waiting: ReadonlySet<string> = NONE): TypedForDraft | null {
  const older = readSlot(item).find(({ itemId }) => itemId !== item.id && !waiting.has(itemId));
  if (!older) return null;
  return older.text === item.fullText && older.note === null ? null : older;
}

/** Drops everything typed for this draft, and for the ones before it, but not for one that still waits. */
export function forgetTyped(item: Draft, waiting: ReadonlySet<string> = NONE): void {
  const slot = readSlot(item);
  const stays = ({ itemId }: TypedForDraft) => itemId !== item.id && waiting.has(itemId);
  for (const { itemId: id } of slot.filter((typed) => !stays(typed))) {
    clearScopedDraft(draftKey({ id, workspace: item.workspace }));
    clearScopedDraft(noteKey({ id, workspace: item.workspace }));
  }
  writeSlot(item, slot.filter(stays));
  clearScopedDraft(draftKey(item));
  clearScopedDraft(noteKey(item));
}

/** Drops the changed text of a draft or the note about it, and nothing else that was typed. */
export function forgetPart(item: Draft, part: 'text' | 'note'): void {
  clearScopedDraft(part === 'text' ? draftKey(item) : noteKey(item));
  rememberTyped(item, part === 'text' ? { text: item.fullText } : { note: '' });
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

/** Other words are another reply, so it counts as not opened in WhatsApp yet. An empty box is the person's own again. */
export function writeReply(item: Pick<CommsItem, 'id' | 'workspace'>, text: string): void {
  writeScopedDraft(replyKey(item), text, '');
  clearScopedDraft(openedKey(item));
  if (!text.trim()) clearScopedDraft(byAgentKey(item));
}

/** The reply was begun with an agent's words, so the person reads it over before it goes to somebody. */
export const markReplyByAgent = (item: Pick<CommsItem, 'id'>): void => writeScopedDraft(byAgentKey(item), '1', '');
export const isReplyByAgent = (item: Pick<CommsItem, 'id'>): boolean => readScopedDraft(byAgentKey(item), '') !== null;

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
