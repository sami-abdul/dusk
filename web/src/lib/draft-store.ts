import { approvalOf } from '@dusk/shared/t3-approvals';
import type { CardQuestion } from '@dusk/shared/t3-asks';
import { endsTyped, standsHere } from './closed-cards';
import { holdsUnstored, readShared, share, sharedUnder, subscribeShared } from './every-window';
import { groupByNow, readGroups, resolveFilter } from './groups';
import { holdsFiles } from './outgoing';
import type { CommsItem, DashboardSnapshot, InboxCard } from './types';
import { lacksSome, placeKey, type CardPart } from './urgency';

// The hashes have to equal the server's, so both sides use the shared ones.
export { sha256Hex, simpleTextHash } from '@dusk/shared';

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

/** Where the page keeps what a person chose for a question of T3, or why they say no to an approval, and has not sent. */
export const answerDraftKey = ({ workspace, id }: Pick<InboxCard, 'workspace' | 'id'>, requestId: string): string =>
  scopedDraftKey(`${workspace}::${id}`, 't3-user-input', requestId);

/** Notes of a question or an approval of T3 that takes no answer any more. */
const TAKES_NO_ANSWER = /^(?:(?:answered|allowed|allowed_for_session|declined|cancelled)_in_(?:t3|dusk)|t3_request_(?:cancell?ed|interrupted|expired|failed))$/;

/**
 * Forgets what was chosen here for a question or an approval that was answered elsewhere or ended without an answer. Nobody
 * sees its form again, and what is left of one would keep the page from taking a new version.
 */
export function forgetEndedAnswers({ cards }: Pick<DashboardSnapshot, 'cards'>): void {
  const kept = new Set(collectScopedDraftKeys().filter((key) => key.includes('::t3-user-input::')));
  if (!kept.size) return;
  for (const card of cards) {
    const question = card.metadata.t3Question as CardQuestion | undefined;
    const asked = question ?? approvalOf(card);
    if (card.status !== 'done' || !asked || !(question?.told?.length || TAKES_NO_ANSWER.test(card.resolutionNote ?? ''))) continue;
    const key = answerDraftKey(card, asked.requestId);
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
  /** The ask they were chosen for, as `askOf` names it. They stay when the agent asks again, and the box says so. */
  ask: string | null;
  /** The questions of the row that they were chosen on, once that has lost one of them. The box says so until it has them all again. */
  chosenFor?: number[];
  files: File[];
  uploads: Record<string, UploadState>;
  lane: 'min' | 'max' | null;
  missing?: AttachmentReminder[];
  /** The group the card stood in when these were staged. */
  group?: string | null;
}

const STAGED_PREFIX = 'ci.staged.';
/** By the ID of the card, and on a card with a row for each of several days by a question of the row, as `placeKey` names it. */
const stagedAttachmentsByCard = new Map<string, StagedCardAttachments>();
/** The card that such a name is for. */
const cardOfPlace = (key: string): string => key.replace(/~\d+$/, '');
const stagedListeners = new Set<() => void>();

export function subscribeStagedCards(listener: () => void): () => void {
  stagedListeners.add(listener);
  return () => stagedListeners.delete(listener);
}

/** The names of what is staged for a card, or for one row of it. */
function stagedPlaces(cardId: string, part?: CardPart): string[] {
  if (part) return part.shows.map((question) => placeKey(cardId, question));
  const others = [...stagedAttachmentsByCard.keys(), ...collectScopedDraftKeys(`${STAGED_PREFIX}${cardId}~`).map((key) => key.slice(STAGED_PREFIX.length))];
  return [...new Set([cardId, ...others.filter((key) => key !== cardId && cardOfPlace(key) === cardId)])];
}

const withPlaces = (places: readonly number[]) => (places.length > 0 ? { chosenFor: [...new Set(places)] } : {});

/** The last answer for each box that holds what was staged for several rows, so that it is the same one while nothing changed. */
const joined = new Map<string, { of: StagedCardAttachments[]; all: StagedCardAttachments }>();

const asOne = (of: readonly StagedCardAttachments[]): StagedCardAttachments => ({
  // Files from another row are to be looked at before they go out here.
  ask: null,
  ...withPlaces(of.flatMap(({ chosenFor }) => chosenFor ?? [])),
  files: [...new Map(of.flatMap(({ files }) => files).map((file) => [fileKey(file), file])).values()],
  uploads: Object.assign({}, ...of.map(({ uploads }) => uploads)),
  lane: of.find(({ lane }) => lane)?.lane ?? null,
  missing: of.flatMap(({ missing }) => missing ?? []),
  group: of.find(({ group }) => group)?.group ?? null,
});

/** What is staged for a card, or for the questions of one row of it. */
export function getStagedCardAttachments(cardId: string, part?: CardPart): StagedCardAttachments | null {
  const home = placeKey(cardId, part?.first);
  const places = stagedPlaces(cardId, part).filter((key) => readStaged(key));
  const of = places.map((key) => readStaged(key)!);
  if (of.length === 0 || (of.length === 1 && places[0] === home)) return of[0] ?? null;
  const key = `${home} ${part?.shows.join() ?? ''}`;
  const last = joined.get(key);
  if (last && last.of.length === of.length && last.of.every((one, at) => one === of[at])) return last.all;
  const all = asOne(of);
  joined.set(key, { of, all });
  return all;
}

/** After a reload a name is a reminder, never proof of a usable upload. */
function readStaged(cardId: string): StagedCardAttachments | null {
  const existing = stagedAttachmentsByCard.get(cardId);
  if (existing) return existing;
  try {
    const raw = window.sessionStorage.getItem(STAGED_PREFIX + cardId);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    if (!Array.isArray(saved.attachments)) return null;
    const staged: StagedCardAttachments = {
      ask: saved.ask ?? null,
      ...withPlaces(Array.isArray(saved.chosenFor) ? saved.chosenFor.filter(Number.isInteger) : []),
      files: [],
      uploads: {},
      lane: saved.lane === 'min' || saved.lane === 'max' ? saved.lane : null,
      missing: saved.attachments.filter((item: AttachmentReminder) => typeof item?.name === 'string'),
      ...(typeof saved.group === 'string' && saved.group ? { group: saved.group } : {}),
    };
    stagedAttachmentsByCard.set(cardId, staged);
    return staged;
  } catch {
    return null;
  }
}

/** Stages this for a card, or for one row of it, in place of all that was staged there. */
export function setStagedCardAttachments(cardId: string, state: StagedCardAttachments | null, part?: CardPart): void {
  const home = placeKey(cardId, part?.first);
  for (const key of stagedPlaces(cardId, part)) if (key !== home && readStaged(key)) writeStaged(key, null);
  writeStaged(home, state);
}

/**
 * What was staged on the row that a person looks at goes along when its questions become others, and stands with what the row it joins
 * had. Files that were chosen for a question that this row does not have say so, to be looked at before they go out here.
 */
export function carryStaged(cardId: string, before: CardPart | undefined, now: CardPart | undefined): void {
  const home = placeKey(cardId, now?.first);
  const places = stagedPlaces(cardId, before).filter((key) => readStaged(key));
  const isLost = lacksSome(before, now);
  if (places.length === 0 || (!isLost && places.every((key) => key === home))) return;
  const staged = getStagedCardAttachments(cardId, before)!;
  for (const key of places) writeStaged(key, null);
  const there = getStagedCardAttachments(cardId, now);
  const mine = { ...staged, ...withPlaces([...staged.chosenFor ?? [], ...(isLost ? before!.shows : [])]) };
  setStagedCardAttachments(cardId, there ? asOne([mine, there]) : mine, now);
}

function writeStaged(cardId: string, state: StagedCardAttachments | null): void {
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
        ask: state.ask, chosenFor: state.chosenFor, lane: state.lane, attachments, ...(state.group ? { group: state.group } : {}),
      }));
    } catch {
      // The in-memory record still prevents an automatic reload.
    }
  }
  for (const listener of stagedListeners) listener();
}

/** Its card can be another one by now, which took the place of the one it was attached to. An upload of a file that is no longer attached is ignored. */
export function updateStagedUpload(file: File, upload: UploadState) {
  for (const [cardId, current] of stagedAttachmentsByCard) {
    if (!current.files.includes(file)) continue;
    writeStaged(cardId, { ...current, uploads: { ...current.uploads, [fileKey(file)]: upload } });
  }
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

const BOX_PREFIX = 'ci.draft.';
export const draftStorageKey = (cardId: string): string => BOX_PREFIX + cardId;
export const subscribeCardDrafts = (reader: () => void): (() => void) => subscribeShared(BOX_PREFIX, reader);

/** What an earlier version kept for this window alone. It stands in the box as long as there is nothing else for it. */
function earlierDraft(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

/** What stands in the reply box of a card, in every window. */
export const readCardDraft = (key: string): string | null => readShared(key) ?? earlierDraft(key);

export function writeCardDraft(key: string, value: string | null): void {
  // A pre-upgrade per-tab draft in sessionStorage that a shared draft covers was never sent, so it stays hidden until
  // the shared draft is cleared and then surfaces so nothing typed is lost.
  if (readShared(key) === null && earlierDraft(key) !== null) {
    try {
      window.sessionStorage.removeItem(key);
    } catch {
      // ignore storage errors
    }
  }
  share(key, value);
}

/** The cards with something in their reply box: text in whichever window, files in this one. */
export const cardsWithInput = (): string[] => [
  ...sharedUnder(BOX_PREFIX).keys(),
  ...collectScopedDraftKeys(BOX_PREFIX).map((key) => key.slice(BOX_PREFIX.length)),
  ...[...stagedAttachmentsByCard.keys()].map(cardOfPlace),
];

/** The cards whose ID begins like this and that hold something typed, chosen or attached, open or not. */
export function cardsWithDrafts(prefix: string): string[] {
  const ids = [
    ...cardsWithInput(),
    ...collectScopedDraftKeys(STAGED_PREFIX).map((key) => cardOfPlace(key.slice(STAGED_PREFIX.length))),
  ];
  return [...new Set(ids.filter((id) => id.startsWith(prefix)))];
}

/**
 * Whether a reload of the page would lose something, also for a card that is not on the screen. The text of a reply
 * box outlasts it. Files that were attached for something that is over hold nothing up, unless its card is still open here.
 */
export function hasUnsentComposerInput(): boolean {
  const holds = (place: string) => !endsTyped(standsHere(cardOfPlace(place)));
  if (memoryDrafts.size || [...stagedAttachmentsByCard.keys()].some(holds) || holdsUnstored() || holdsFiles()) return true;
  if (typeof window === 'undefined') return false;
  try {
    const storage = window.sessionStorage;
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(DRAFT_PREFIX) || (key?.startsWith(STAGED_PREFIX) && holds(key.slice(STAGED_PREFIX.length)))) return true;
    }
    return false;
  } catch {
    return true;
  }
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
  /** On a paired machine's card, the hash of the words it showed when they were spoken. */
  question?: string | null,
  /** What the card is called, for the day when it is gone. */
  title?: string,
  /** The group the card stood in, for the day when it is gone or hidden. */
  group?: string | null,
  /** The first question of the row they were spoken on. */
  home = 0
): void {
  const key = draftStorageKey(cardId);
  const clean = transcript.trim();
  if (!clean) return;
  try {
    const raw = readCardDraft(key);
    let parsed: {
      askMessageId?: string | null;
      rows?: Record<string, unknown>;
      note?: string;
      notes?: Record<string, { note?: string }>;
      reopened?: number[];
      question?: string;
      askChanged?: string;
      title?: string;
      group?: string;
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
    // For a newer ask all that is typed is one text.
    const ofRow = home > 0 && !otherAsk;
    const typed = ofRow ? parsed.notes?.[home]?.note : parsed.note;
    const currentNote = typeof typed === 'string' ? typed : '';
    const nextNote = currentNote
      ? `${currentNote}${/\s$/.test(currentNote) ? '' : ' '}${clean}`
      : clean;
    const savedGroup = group || parsed.group;
    writeCardDraft(
      key,
      JSON.stringify({
        ...parsed,
        askMessageId: parsed.askMessageId ?? null,
        rows: parsed.rows ?? {},
        note: ofRow ? parsed.note ?? '' : nextNote,
        ...(ofRow && { notes: { ...parsed.notes, [home]: { ...parsed.notes?.[home], note: nextNote } } }),
        reopened: Array.isArray(parsed.reopened) ? parsed.reopened : [],
        ...(otherAsk ? { askChanged: parsed.askChanged ?? 'text' } : {}),
        title: parsed.title ?? title,
        ...(savedGroup ? { group: savedGroup } : {}),
      })
    );
  } catch {
    // ignore storage errors
  }
}

/** Keeps stored draft and staged attachment group metadata in step with the card's current group, without promoting legacy drafts. */
export function syncCardGroupMetadata(cardId: string, group: string | null): void {
  const next = group || null;
  const key = draftStorageKey(cardId);
  const updateRaw = (raw: string | null, save: (updated: string) => void) => {
    if (raw === null) return;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown> | null;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      const current = typeof parsed.group === 'string' && parsed.group ? parsed.group : null;
      if (current === next) return;
      if (next) parsed.group = next;
      else delete parsed.group;
      save(JSON.stringify(parsed));
    } catch {
      // ignore malformed draft
    }
  };
  updateRaw(readShared(key), (updated) => share(key, updated));
  updateRaw(earlierDraft(key), (updated) => {
    try { window.sessionStorage.setItem(key, updated); } catch { /* ignore storage errors */ }
  });
  for (const place of stagedPlaces(cardId)) {
    const staged = readStaged(place);
    if (staged && (staged.group ?? null) !== next) writeStaged(place, { ...staged, group: next });
  }
}

export function clearAllScopedDrafts(): void {
  memoryDrafts.clear();
  stagedAttachmentsByCard.clear();
  for (const cardId of sharedUnder(BOX_PREFIX).keys()) share(draftStorageKey(cardId), null);
  try {
    for (let i = window.sessionStorage.length - 1; i >= 0; i -= 1) {
      const k = window.sessionStorage.key(i);
      if (k && [DRAFT_PREFIX, STAGED_PREFIX, BOX_PREFIX].some((prefix) => k.startsWith(prefix))) {
        window.sessionStorage.removeItem(k);
      }
    }
  } catch {
    // ignore storage restrictions
  }
}
