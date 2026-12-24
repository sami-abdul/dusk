import { computeNativeQuestionsHash } from '@dusk/shared';
import type { CardQuestion } from '@dusk/shared/t3-asks';
import { groupByNow, readGroups, resolveFilter } from './groups';
import { holdsUnstored } from './outgoing';
import type { CommsItem, DashboardSnapshot, InboxCard } from './types';

// The hashes have to equal the server's, so both sides use the shared ones.
export { computeNativeQuestionsHash, sha256Hex, simpleTextHash } from '@dusk/shared';

/**
 * Scoped client-side draft & staged-attachment persistence.
 *
 * Keeps unsent edits (outbound drafts, Comms revision requests, staged files, staged lanes)
 * alive across card, tab, view, filter, and workspace switches, keyed by workspace, record ID,
 * and source content version so stale upstream updates are surfaced safely rather than silently
 * overwriting the operator's edits.
 */

export interface StoredDraftRecord {
  value: string;
  sourceHash: string;
  updatedAt: number;
}

export interface LoadedDraftResult {
  value: string;
  sourceChanged: boolean;
}

const DRAFT_PREFIX = 'ci.edit.';
const memoryDrafts = new Map<string, StoredDraftRecord>();

/**
 * Extracts or computes the canonical `questionsHash` for a native T3 `user_input_request` card,
 * or returns `null` for non-native / non-user-input cards.
 */
export function getNativeUserInputQuestionsHash(
  card: { metadata?: Record<string, unknown> | null } | null | undefined
): string | null {
  const raw = card?.metadata?.t3RuntimeRequest;
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawKind = (
    typeof obj.kind === 'string'
      ? obj.kind
      : typeof obj.type === 'string'
        ? obj.type
        : ''
  )
    .trim()
    .toLowerCase();
  if (rawKind !== 'user_input_request' && rawKind !== 'user_input') return null;
  if (typeof obj.questionsHash === 'string' && obj.questionsHash.trim()) {
    return obj.questionsHash.trim();
  }
  if (obj.questions !== undefined) {
    return computeNativeQuestionsHash(obj.questions);
  }
  if (typeof obj.question === 'string' || typeof obj.prompt === 'string') {
    return computeNativeQuestionsHash([obj]);
  }
  return null;
}

export function scopedDraftKey(workspace: string, kind: string, recordId: string): string {
  return `${DRAFT_PREFIX}${workspace}::${kind}::${recordId}`;
}

function readDraftRecord(key: string): StoredDraftRecord | null {
  let rec = memoryDrafts.get(key) ?? null;
  if (!rec) {
    try {
      const raw = window.sessionStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw) as StoredDraftRecord;
        if (parsed && typeof parsed.value === 'string' && typeof parsed.sourceHash === 'string') {
          rec = parsed;
          memoryDrafts.set(key, rec);
        }
      }
    } catch {
      // ignore storage errors
    }
  }
  return rec;
}

export function readScopedDraft(key: string, currentSourceHash: string): LoadedDraftResult | null {
  const rec = readDraftRecord(key);
  if (!rec) return null;
  return {
    value: rec.value,
    sourceChanged: rec.sourceHash !== currentSourceHash,
  };
}

export function writeScopedDraft(
  key: string,
  value: string,
  sourceHash: string,
  defaultValue = ''
): void {
  if (value === defaultValue) {
    clearScopedDraft(key);
    return;
  }
  const rec: StoredDraftRecord = {
    value,
    sourceHash,
    updatedAt: Date.now(),
  };
  memoryDrafts.set(key, rec);
  try {
    window.sessionStorage.setItem(key, JSON.stringify(rec));
  } catch {
    // ignore storage quota errors
  }
}

export function clearScopedDraft(key: string): void {
  memoryDrafts.delete(key);
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

const draftMigrationListeners = new Set<(destinationKey: string, sourceKey: string) => void>();

export function subscribeDraftMigrations(
  listener: (destinationKey: string, sourceKey: string) => void
): () => void {
  draftMigrationListeners.add(listener);
  return () => {
    draftMigrationListeners.delete(listener);
  };
}

function moveScopedDraft(from: string, to: string): boolean {
  if (from === to) return false;
  const draft = readDraftRecord(from);
  if (!draft || readDraftRecord(to)) return false;
  memoryDrafts.set(to, draft);
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(to, JSON.stringify(draft));
    }
    clearScopedDraft(from);
  } catch {
    // Keep the original if persistent storage is unavailable.
  }
  for (const listener of draftMigrationListeners) {
    try {
      listener(to, from);
    } catch {
      // ignore listener errors
    }
  }
  return true;
}

export function collectScopedDraftKeys(prefix = DRAFT_PREFIX): string[] {
  const keys = new Set<string>();
  for (const key of memoryDrafts.keys()) {
    if (key.startsWith(prefix)) keys.add(key);
  }
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const storage = window.sessionStorage;
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key && key.startsWith(prefix)) keys.add(key);
      }
    }
  } catch {
    // ignore storage errors
  }
  return [...keys];
}

/** Where the page keeps what a person chose for a question of T3 and has not sent. */
export const answerDraftKey = ({ workspace, id }: Pick<InboxCard, 'workspace' | 'id'>, requestId: string): string =>
  scopedDraftKey(`${workspace}::${id}`, 't3-user-input', requestId);

/** Notes of a question of T3 that takes no answer any more. */
const QUESTION_OVER = /^(?:answered_in_(?:t3|dusk)|t3_request_(?:cancell?ed|interrupted|expired|failed))$/;

/**
 * Forgets what was chosen here for a question that was answered elsewhere or ended without an answer. Nobody sees its
 * form again, and what is left of one would keep the page from taking a new version.
 */
export function forgetEndedAnswers({ cards }: Pick<DashboardSnapshot, 'cards'>): void {
  const kept = new Set(collectScopedDraftKeys().filter((key) => key.includes('::t3-user-input::')));
  if (!kept.size) return;
  for (const card of cards) {
    const question = card.metadata.t3Question as CardQuestion | undefined;
    if (card.status !== 'done' || !question || !(question.told?.length || QUESTION_OVER.test(card.resolutionNote ?? ''))) continue;
    const key = answerDraftKey(card, question.requestId);
    if (kept.has(key)) clearScopedDraft(key);
  }
}

/** A changed draft gets a new ID. This one stays the same over all drafts for one person on one channel. */
export const typedSlotOf = (item: Pick<CommsItem, 'threadId' | 'contact' | 'channel'>): string =>
  [item.threadId ?? '', item.contact, item.channel].map((part) => part.trim().toLowerCase().replace(/\s+/g, ' ')).join('|');

/** Only follow a known record across a retired workspace boundary. Never merge live scopes. */
export function preserveRetiredWorkspaceDrafts(previous: DashboardSnapshot, next: DashboardSnapshot): void {
  const active = new Set(next.workspaces.map((ws) => ws.id));
  if (previous.workspaces.every((ws) => active.has(ws.id))) return;
  const cards = new Map(next.cards.map((card) => [card.id, card]));
  for (const old of previous.cards) {
    const card = cards.get(old.id);
    if (!card || active.has(old.workspace) || !active.has(card.workspace) || old.threadId !== card.threadId) continue;
    moveScopedDraft(
      scopedDraftKey(old.workspace, 'card-draft', old.id),
      scopedDraftKey(card.workspace, 'card-draft', card.id)
    );
    // Migrate ALL per-card scoped sub-drafts (`ci.edit.<oldWs>::<cardId>::<kind>::<id>`, including
    // `::t3-user-input::<requestId>` regardless of whether `requestId` differs from `turnItemId`).
    const oldCardSubPrefix = `${DRAFT_PREFIX}${old.workspace}::${old.id}::`;
    const newCardSubPrefix = `${DRAFT_PREFIX}${card.workspace}::${card.id}::`;
    for (const key of collectScopedDraftKeys(oldCardSubPrefix)) {
      const suffix = key.slice(oldCardSubPrefix.length);
      if (!suffix.includes('::')) continue;
      moveScopedDraft(key, `${newCardSubPrefix}${suffix}`);
    }
  }

  const comms = new Map(next.comms.map((item) => [item.id, item]));
  for (const old of previous.comms) {
    const item = comms.get(old.id);
    if (!item || active.has(old.workspace) || !active.has(item.workspace) || old.threadId !== item.threadId) continue;
    for (const kind of ['comms-draft', 'comms-revision']) {
      moveScopedDraft(scopedDraftKey(old.workspace, kind, old.id), scopedDraftKey(item.workspace, kind, item.id));
    }
    moveScopedDraft(
      scopedDraftKey(old.workspace, 'comms-typed', typedSlotOf(old)),
      scopedDraftKey(item.workspace, 'comms-typed', typedSlotOf(item))
    );
  }
}

const NEW_THREAD = ['new-workstream', 'modal'] as const;
/** The text of a new thread is kept for the filter it was typed under, a group or `all`. */
export const newThreadKey = (filter = 'all'): string => scopedDraftKey(filter === 'all' ? 'global' : filter, ...NEW_THREAD);
/** The start of a thread that T3 has not confirmed yet. */
export const PENDING_START_KEY = scopedDraftKey('global', 'new-workstream', 'pending-launch');

/** Where the text of that start is kept. The start deletes it there once T3 has the thread. */
function startingTextKey(): string | null {
  try {
    const { scope, payload } = JSON.parse(readDraftRecord(PENDING_START_KEY)?.value ?? '');
    // The window before this one kept it in `payload`.
    return newThreadKey(scope ?? payload?.workspace);
  } catch {
    return null;
  }
}

/**
 * Takes the texts of new threads along when the filter they were typed under is another one by now. Where a text waits
 * already, the other stays put until that one is gone. So does one of a hidden group, which is there again with its group,
 * and one that is on its way to T3.
 */
export function followGroups(snapshot: DashboardSnapshot): void {
  const [start, end] = scopedDraftKey('|', ...NEW_THREAD).split('|') as [string, string];
  const starting = startingTextKey();
  for (const key of collectScopedDraftKeys(start)) {
    if (!key.endsWith(end) || key === starting) continue;
    const filter = key.slice(start.length, -end.length);
    if (!groupByNow(readGroups(snapshot), filter)?.hidden) moveScopedDraft(key, newThreadKey(resolveFilter(filter, snapshot)));
  }
}

export type UploadState =
  | { status: 'uploading' }
  | { status: 'ready'; path: string }
  | { status: 'error'; message: string };

export const fileKey = (file: File): string => `${file.name}-${file.size}-${file.lastModified}`;

export interface AttachmentReminder {
  name: string;
  status: UploadState['status'];
}

export interface StagedCardAttachments {
  askMessageId: string | null;
  files: File[];
  uploads: Record<string, UploadState>;
  lane: 'min' | 'max' | null;
  missing?: AttachmentReminder[];
}

const STAGED_PREFIX = 'ci.staged.';
const stagedAttachmentsByCard = new Map<string, StagedCardAttachments>();
const stagedListeners = new Set<() => void>();

export function subscribeStagedCards(listener: () => void): () => void {
  stagedListeners.add(listener);
  return () => stagedListeners.delete(listener);
}

/** After a reload a name is a reminder, never proof of a usable upload. */
export function getStagedCardAttachments(
  cardId: string,
  askMessageId: string | null
): StagedCardAttachments | null {
  let existing = stagedAttachmentsByCard.get(cardId);
  if (!existing) {
    try {
      const raw = window.sessionStorage.getItem(STAGED_PREFIX + cardId);
      if (!raw) return null;
      const saved = JSON.parse(raw);
      if (!Array.isArray(saved.attachments)) return null;
      existing = {
        askMessageId: saved.askMessageId ?? null,
        files: [],
        uploads: {},
        lane: saved.lane === 'min' || saved.lane === 'max' ? saved.lane : null,
        missing: saved.attachments.filter((item: AttachmentReminder) => typeof item?.name === 'string'),
      };
      stagedAttachmentsByCard.set(cardId, existing);
    } catch {
      return null;
    }
  }
  if (existing.askMessageId !== askMessageId) {
    stagedAttachmentsByCard.delete(cardId);
    try { window.sessionStorage.removeItem(STAGED_PREFIX + cardId); } catch { /* Storage blocked. */ }
    return null;
  }
  return existing;
}

export function setStagedCardAttachments(cardId: string, state: StagedCardAttachments | null): void {
  const key = STAGED_PREFIX + cardId;
  if (!state || (!state.files.length && !state.missing?.length && !state.lane)) {
    stagedAttachmentsByCard.delete(cardId);
    try { window.sessionStorage.removeItem(key); } catch { /* Storage blocked. */ }
  } else {
    stagedAttachmentsByCard.set(cardId, state);
    const attachments = [
      ...(state.missing ?? []),
      ...state.files.map((file) => ({
        name: file.name, status: state.uploads[fileKey(file)]?.status ?? 'uploading',
      })),
    ];
    try {
      // File contents, upload paths and error details stay in memory only.
      window.sessionStorage.setItem(key, JSON.stringify({
        askMessageId: state.askMessageId, lane: state.lane, attachments,
      }));
    } catch {
      // The in-memory record still prevents an automatic reload.
    }
  }
  for (const listener of stagedListeners) listener();
}

/** Ignore completions from a removed file or from an earlier ask on this card. */
export function updateStagedUpload(cardId: string, askMessageId: string | null, file: File, upload: UploadState) {
  const current = stagedAttachmentsByCard.get(cardId);
  if (!current || current.askMessageId !== askMessageId || !current.files.includes(file)) return;
  setStagedCardAttachments(cardId, { ...current, uploads: { ...current.uploads, [fileKey(file)]: upload } });
}

/** Each newly attached file replaces at most one reminder, even for duplicate names. */
export function remainingReminders(missing: AttachmentReminder[], added: File[]): AttachmentReminder[] {
  const remaining = missing.slice();
  for (const file of added) {
    const index = remaining.findIndex((item) => item.name === file.name);
    if (index !== -1) remaining.splice(index, 1);
  }
  return remaining;
}

const unsavedDrafts = new Map<string, string>();

export function readCardDraft(key: string): string | null {
  return unsavedDrafts.get(key) ?? window.sessionStorage.getItem(key);
}

export function writeCardDraft(key: string, value: string | null): void {
  if (value === null) unsavedDrafts.delete(key);
  else unsavedDrafts.set(key, value);
  try {
    if (value === null) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, value);
    unsavedDrafts.delete(key);
  } catch {
    // Retain unsaved edits even when session storage is full.
  }
}

function isDraftKey(key: string): boolean {
  return key.startsWith(DRAFT_PREFIX) || key.startsWith('ci.draft.') || key.startsWith(STAGED_PREFIX);
}

/** Include cards that are no longer mounted, even after an explicit page reload. */
export function hasUnsentComposerInput(): boolean {
  if (memoryDrafts.size || stagedAttachmentsByCard.size || unsavedDrafts.size || holdsUnstored()) return true;
  if (typeof window === 'undefined') return false;
  try {
    const storage = window.sessionStorage;
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key && (isDraftKey(key) || key.startsWith('ci.unconfirmed.') || key === 'command-inbox:outbox:v1')) {
        return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

const dictatedListeners = new Set<(cardId: string) => void>();

/** Calls `listener` when dictated words joined the stored draft of a card, which may be open again by then. */
export function subscribeDictatedDrafts(listener: (cardId: string) => void): () => void {
  dictatedListeners.add(listener);
  return () => {
    dictatedListeners.delete(listener);
  };
}

/**
 * Appends dictated words to the stored draft of a card, for a composer that is closed or has moved on.
 * Words spoken to an ask that a newer one replaced join the text for the newer one, marked as text
 * typed for the older one is. Its choices stay.
 */
export function appendVoiceTranscriptToStoredCardDraft(
  cardId: string,
  askMessageId: string | null,
  transcript: string,
  questionsHash?: string | null,
  /** On a paired machine's card, the hash of the words it showed when they were spoken. */
  question?: string | null
): void {
  const key = `ci.draft.${cardId}`;
  const clean = transcript.trim();
  if (!clean) return;
  try {
    const raw = readCardDraft(key);
    let parsed: {
      askMessageId?: string | null;
      rows?: Record<string, unknown>;
      note?: string;
      reopened?: number[];
      baseQuestionsHash?: string | null;
      question?: string;
      askChanged?: string;
    } = {
      askMessageId: askMessageId ?? null,
      rows: {},
      note: '',
      reopened: [],
      ...(question ? { question } : {}),
    };
    if (raw) {
      const existing = JSON.parse(raw) as typeof parsed;
      if (existing && typeof existing === 'object') parsed = existing;
    }
    const otherAsk = (parsed.askMessageId ?? null) !== (askMessageId ?? null) || Boolean(question && parsed.question && parsed.question !== question);
    const currentNote = typeof parsed.note === 'string' ? parsed.note : '';
    const nextNote = currentNote
      ? `${currentNote}${/\s$/.test(currentNote) ? '' : ' '}${clean}`
      : clean;
    const preservedHash =
      parsed.baseQuestionsHash !== undefined
        ? parsed.baseQuestionsHash
        : questionsHash !== undefined && questionsHash !== null
          ? questionsHash
          : undefined;
    writeCardDraft(
      key,
      JSON.stringify({
        ...parsed,
        askMessageId: parsed.askMessageId ?? null,
        rows: parsed.rows ?? {},
        note: nextNote,
        reopened: Array.isArray(parsed.reopened) ? parsed.reopened : [],
        ...(preservedHash !== undefined ? { baseQuestionsHash: preservedHash } : {}),
        ...(otherAsk ? { askChanged: parsed.askChanged ?? 'text' } : {}),
      })
    );
    for (const listener of dictatedListeners) listener(cardId);
  } catch {
    // ignore storage errors
  }
}

export function clearAllScopedDrafts(): void {
  memoryDrafts.clear();
  stagedAttachmentsByCard.clear();
  unsavedDrafts.clear();
  try {
    for (let i = window.sessionStorage.length - 1; i >= 0; i -= 1) {
      const k = window.sessionStorage.key(i);
      if (k && isDraftKey(k)) {
        window.sessionStorage.removeItem(k);
      }
    }
  } catch {
    // ignore storage restrictions
  }
}
