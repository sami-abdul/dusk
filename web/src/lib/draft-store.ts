import type { DashboardSnapshot } from './types';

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

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Synchronous FIPS 180-4 SHA-256 hex digest over UTF-8 bytes (matches Node crypto.createHash('sha256')). */
export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3);
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

/** Deterministic FNV-1a 32-bit hex hash of a text value (safe in non-secure contexts). */
export function simpleTextHash(input: string): string {
  const normalized = input.replace(/\r\n/g, '\n');
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function clipRuntimeText(value: unknown, limit = 4000): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

/**
 * Computes the deterministic SHA-256 hash of normalized pending T3 user-input questions,
 * matching `server/src/collectors/t3-runtime-requests.ts#computeQuestionsHash` byte-for-byte
 * (including option labels and descriptions).
 */
export function computeNativeQuestionsHash(rawQuestions: unknown): string | null {
  let value: unknown = rawQuestions;
  if (typeof rawQuestions === 'string') {
    try {
      value = JSON.parse(rawQuestions);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(value)) return null;
  const canonical = value.flatMap((entry, index) => {
    const item = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
    const question = clipRuntimeText(item.question ?? item.prompt ?? item.title ?? entry, 4000);
    if (!question) return [];
    const options = (Array.isArray(item.options) ? item.options : []).flatMap((rawOpt) => {
      const opt = rawOpt && typeof rawOpt === 'object' ? (rawOpt as Record<string, unknown>) : {};
      const label = clipRuntimeText(opt.label ?? opt.value ?? rawOpt, 500);
      return label ? [{ label, description: clipRuntimeText(opt.description, 1000) }] : [];
    });
    return [
      {
        id: clipRuntimeText(item.id, 500) || String(index + 1),
        header: clipRuntimeText(item.header, 200),
        question,
        multiSelect: item.multiSelect === true || item.is_multi_select === true,
        options,
      },
    ];
  });
  if (canonical.length === 0) return null;
  return sha256Hex(JSON.stringify(canonical));
}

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

function collectScopedDraftKeys(prefix: string): string[] {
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
  if (memoryDrafts.size || stagedAttachmentsByCard.size || unsavedDrafts.size) return true;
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

/** Appends a voice transcript to a card's persisted decision/reply draft if the operator already switched away. */
export function appendVoiceTranscriptToStoredCardDraft(
  cardId: string,
  askMessageId: string | null,
  transcript: string,
  questionsHash?: string | null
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
    } = {
      askMessageId: askMessageId ?? null,
      rows: {},
      note: '',
      reopened: [],
    };
    if (raw) {
      const existing = JSON.parse(raw) as typeof parsed;
      if (existing && typeof existing === 'object') {
        // Never let a late voice transcript from an older ask overwrite a newer ask's draft/choices.
        if ((existing.askMessageId ?? null) !== (askMessageId ?? null)) return;
        parsed = existing;
      }
    }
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
        askMessageId: askMessageId ?? null,
        rows: parsed.rows ?? {},
        note: nextNote,
        reopened: Array.isArray(parsed.reopened) ? parsed.reopened : [],
        ...(preservedHash !== undefined ? { baseQuestionsHash: preservedHash } : {}),
      })
    );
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
