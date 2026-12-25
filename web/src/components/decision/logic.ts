import type { DecisionChoice, DecisionSelection } from '@/lib/api';
import type { InboxCard, NeedsOperatorItem } from '@/lib/types';
import { formatWhenChip, whenItemNeeded, type DueChipInfo } from '@/lib/urgency';
import {
  agreesToWait,
  askedWords,
  doneAnswerText,
  isImplicitReferenceApproval,
  isPlainQuestion,
  itemPrefix,
  lineThatMovesIt,
  movesAway,
  movesItem,
  offeredWords,
  ownDefault,
  proposedDefaultAction,
  readDefaultNote,
  requiresExplicitAnswer,
  stepAsksForWords,
  type DefaultNote,
  type Needed,
  type OwnDefault,
} from '@dusk/shared';
import { plainWords } from '@dusk/shared/markdown';

/** What the server recorded for an item the operator already answered. */
export interface StoredAnswer {
  choice: DecisionChoice;
  text: string;
  answeredAt: string;
  /** No button was pressed: something the person wrote to the agent settled it, and `text` holds those words. */
  by?: 'words';
  /** Sent, but not known to have arrived. Until then it cannot be changed here. */
  onItsWay?: boolean;
}

/** What the agent says it will do with an item, and under which condition. */
export type ProposalKind = 'will' | 'needs_approval' | 'none';

export interface RowModel {
  index: number;
  /** The number the agent gave the item, used in the reply ("2. Answer: ..."). */
  number: number;
  ask: string;
  context: string | null;
  /** What the agent wrote near it that belongs to no ask. */
  beside?: string;
  defaultAction: string;
  hasDefault: boolean;
  reversible: boolean;
  requiresAnswer: boolean;
  proposal: ProposalKind;
  /** A default that names no step, such as "wait". `hasDefault` is false then, and the person can agree with it all the same. */
  own: OwnDefault | null;
  /** With nothing to agree with: why the agent waits, or what it does by itself. */
  note: DefaultNote | null;
  /**
   * What one press can answer, the first one first: the default, whatever it does, then "Done" where the ask names
   * something to do, then a yes to the ask. Empty where only words fit.
   */
  presses: ('default' | 'approve' | 'done')[];
  /**
   * One press can take its default together with the others: it can be undone, or nothing happens by it. Not for an ask
   * that only points at an earlier message, which the card does not show.
   */
  safe: boolean;
  sensitive: boolean;
  deadline: Pick<NeedsOperatorItem, 'deadlineAt' | 'deadlinePkt' | 'needed'>;
  answered: StoredAnswer | null;
  /** Latest server revision timestamp for this item (advances on answers and defers), or null if untouched. */
  revision: string | null;
  /** When the person said "Not now" to it, or told the agent to wait, unless something else has happened to it since. */
  heldAt?: string;
  /** The person moved it to another day in their own words. It is still open, and stands under that day. */
  moved?: Needed;
  /** What the picked plan read of this item. */
  reading?: NeedsOperatorItem['reading'];
}

export interface RowDraft {
  choice: DecisionChoice | null;
  text: string;
  /**
   * Server `answeredAt` observed when this row was first staged or reopened (`null` if unanswered).
   * Preserved across live SSE refreshes and reloads so stale drafts never silently overwrite a
   * newer answer saved in another tab.
   */
  baseAnsweredAt?: string | null;
  /**
   * Proposed default action observed when `'approve'` or `'default'` was staged (`''` when no
   * default existed at staging time). Preserved across live SSE refreshes and reloads so a staged
   * approval never silently adopts a changed or newly added proposal.
   */
  baseDefaultAction?: string;
  /**
   * Question text observed when this item draft was staged or reopened. Preserved across live SSE
   * refreshes, navigation, and reloads so edited, swapped, or shifted items never silently receive
   * a choice written for a different question.
   */
  baseAsk?: string;
  /** Context text observed when this item draft was staged or reopened (`''` if none). */
  baseContext?: string;
}

export type RowStaleReason = 'revision' | 'default_changed' | 'ask_changed' | null;

export interface DecisionDraft {
  /** The ask this draft was written against. Choices for an older ask are thrown away; everything typed is kept, as the note. */
  askMessageId: string | null;
  rows: Record<string, RowDraft>;
  /** Answered rows the operator opened again to change. */
  reopened: number[];
  /** The composer's text: a free reply, or a note that rides along with the answers. */
  note: string;
  /**
   * The hash of the words that this answers. Only on a card of a paired machine, where the words can
   * change while the ask keeps its ID. Other words then count as a newer ask.
   */
  question?: string;
  /**
   * Set when this note was written for an earlier ask and kept when a newer one arrived: `text`
   * for typed text, `reply` for a reply that may already have reached the agent. `again` is such a
   * reply too, taken back while its ask still stands. The composer
   * says so until the person edits, sends or clears the note. It is never sent by itself.
   */
  askChanged?: AskChangedMark;
}

const MARKS = ['text', 'reply', 'again'] as const;
export type AskChangedMark = (typeof MARKS)[number];

/**
 * The draft with a new composer note. Any new note drops the `askChanged` mark, since the person
 * has now looked at the text, unless `askChanged` sets it for text put back under a newer ask.
 */
export function withNote(
  current: DecisionDraft,
  note: string,
  askChanged?: AskChangedMark
): DecisionDraft {
  const next: DecisionDraft = { ...current, note };
  if (askChanged && note.trim() !== '') next.askChanged = askChanged;
  else delete next.askChanged;
  return next;
}

/** The draft once the person changes an answer in it: a message taken back is no longer the one that may have arrived. */
export function withoutAgain(draft: DecisionDraft): DecisionDraft {
  if (draft.askChanged !== 'again') return draft;
  const { askChanged: _, ...rest } = draft;
  return rest;
}

/** Whether an answer in the person's own words is being written for an item, and no other choice took its place. */
const isWritten = (row: RowDraft) => (row.choice === 'override' || row.choice === null) && row.text.trim() !== '';

/** Everything typed for a card, piece by piece: each answer in the person's own words, with the number of its item when there are several, and then the note. */
const typedPieces = ({ rows, note }: Pick<DecisionDraft, 'rows' | 'note'>, items: readonly Pick<NeedsOperatorItem, 'itemNumber'>[]): string[] => [
  ...Object.entries(rows).filter(([, row]) => isWritten(row))
    .map(([index, { text }]) => (items.length > 1 ? `${items[Number(index)]?.itemNumber ?? Number(index) + 1}. ${text}` : text)),
  note,
].filter(Boolean);
/** The same as one text. */
const typedText = (...typed: Parameters<typeof typedPieces>): string => typedPieces(...typed).join('\n');

export const EMPTY_ROW: RowDraft = { choice: null, text: '' };

export function emptyDraft(askMessageId: string | null): DecisionDraft {
  return { askMessageId, rows: {}, reopened: [], note: '' };
}

/**
 * Answers the server already holds for this card. They count only for the ask they were given
 * to: once the agent asks again, the stored set belongs to an older message and is ignored.
 */
export function readAnswered(card: Pick<InboxCard, 'askMessageId' | 'items' | 'metadata'>): Record<number, StoredAnswer> {
  const raw = card.metadata?.answeredDecisions;
  if (!raw || typeof raw !== 'object') return {};
  const state = raw as { askMessageId?: unknown; items?: unknown };
  if (!state.items || typeof state.items !== 'object') return {};
  const storedAsk = typeof state.askMessageId === 'string' ? state.askMessageId : null;
  if (storedAsk !== (card.askMessageId ?? null)) return {};

  const out: Record<number, StoredAnswer> = {};
  const entries = state.items as Record<string, Partial<StoredAnswer> | undefined>;
  for (let i = 0; i < card.items.length; i++) {
    const entry = entries[String(i)];
    if (!entry || typeof entry !== 'object' || typeof entry.choice !== 'string') continue;
    out[i] = {
      choice: entry.choice as DecisionChoice,
      text: typeof entry.text === 'string' ? entry.text : '',
      answeredAt: typeof entry.answeredAt === 'string' ? entry.answeredAt : '',
      ...(entry.by === 'words' && { by: 'words' as const }),
      ...(entry.onItsWay && { onItsWay: entry.onItsWay }),
    };
  }
  return out;
}

/**
 * Per-item revision timestamps recorded by the server for this ask (advances on both answers and
 * defers so a deferred item still carries a newer revision even after `items[i]` is cleared).
 * `held` has those of a defer alone.
 */
export function readRevisions(
  card: Pick<InboxCard, 'askMessageId' | 'items' | 'metadata'>,
  of: 'revisions' | 'held' = 'revisions'
): Record<number, string> {
  const raw = card.metadata?.answeredDecisions;
  if (!raw || typeof raw !== 'object') return {};
  const state = raw as { askMessageId?: unknown; revisions?: unknown; held?: unknown };
  if (!state[of] || typeof state[of] !== 'object') return {};
  const storedAsk = typeof state.askMessageId === 'string' ? state.askMessageId : null;
  if (storedAsk !== (card.askMessageId ?? null)) return {};

  const out: Record<number, string> = {};
  const entries = state[of] as Record<string, unknown>;
  for (let i = 0; i < card.items.length; i++) {
    const rev = entries[String(i)];
    if (typeof rev === 'string' && rev.trim()) {
      out[i] = rev;
    }
  }
  return out;
}

/** Effective server revision for a row (`revisions[i] ?? answered?.answeredAt ?? null`). */
export function rowRevision(
  row: Pick<RowModel, 'answered'> & { revision?: string | null }
): string | null {
  return row.revision !== undefined ? row.revision : (row.answered?.answeredAt ?? null);
}

/** Whether the person's own words settled it. What they choose or type for it here counts more, so the two are no conflict. */
export const settledByWords = (row: Pick<RowModel, 'answered'>): boolean => row.answered?.by === 'words';

/** What an answer says about the default of its row. */
type RowDefault = Partial<Pick<RowModel, 'hasDefault' | 'defaultAction' | 'own' | 'sensitive'>>;

/** The default that a choice takes, as the agent wrote it, or `''`. A plain yes to the ask takes none that names no step. */
export function rowDefaultAction(row: RowDefault, choice: DecisionChoice | null = 'default'): string {
  if (row.hasDefault) return row.defaultAction ?? '';
  return choice === 'default' || (choice === 'approve' && isOwnPlan(row)) ? (row.own?.text ?? '') : '';
}

/** Normalized question text for a row, used to pin staged drafts to the exact question viewed. */
export function rowAskText(row: Partial<Pick<RowModel, 'ask'>>): string {
  return (row.ask ?? '').trim();
}

/** Normalized context text for a row, used to pin staged drafts to the exact context viewed. */
export function rowContextText(row: Partial<Pick<RowModel, 'context'>>): string {
  return (row.context ?? '').trim();
}

function describeItem(
  card: Pick<InboxCard, 'kind' | 'items' | 'metadata'>,
  item: NeedsOperatorItem,
  index: number,
  answered: StoredAnswer | null,
  revision: string | null
): RowModel {
  const defaultAction = item.hasDefault ? proposedDefaultAction(item.defaultAction) : '';
  const hasDefault = Boolean(defaultAction);
  const reversible = hasDefault && item.reversible;
  const own = item.reading ? null : ownDefault(item);
  const humanAction = card.kind === 'auth_grant' || card.kind === 'outbound_draft';
  const sensitive = Boolean(item.sensitive) || (humanAction && !card.items.some((row) => row.sensitive));
  const pointsBack = isImplicitReferenceApproval(item.ask);
  const yesNo = !sensitive && !requiresExplicitAnswer(item.ask) && !pointsBack;
  const canDo = !pointsBack && !isPlainQuestion(item.ask) && (!sensitive || !stepAsksForWords(item.ask));
  const wantsWords = !yesNo && !canDo;
  const undoable = (reversible || Boolean(own?.rests)) && !sensitive && !humanAction && !card.metadata?.t3RuntimeRequest && !pointsBack;
  const presses: RowModel['presses'] = [];
  if (own && !isOwnPlan({ own, sensitive })) presses.push('default');
  else if (hasDefault || own) presses.push(undoable ? 'default' : 'approve');
  // Every ask that names something to do gets "Done", first before a bare "Approve" (or "Go ahead") without a concrete default.
  if (canDo) presses.push('done');
  if (yesNo && !hasDefault) presses.push('approve');
  const moved = item.needed?.saidBy === 'person' ? item.needed : null;
  return {
    index,
    number: item.itemNumber ?? index + 1,
    ask: item.ask,
    context: item.context?.trim() ? item.context.trim() : null,
    ...(item.beside?.trim() && { beside: item.beside.trim() }),
    defaultAction,
    hasDefault,
    reversible,
    requiresAnswer: !hasDefault && wantsWords,
    proposal: !hasDefault ? 'none' : undoable ? 'will' : 'needs_approval',
    own,
    note: hasDefault || own ? null : readDefaultNote(item.defaultNote),
    presses: item.reading ? [] : presses,
    safe: undoable && !item.reading && !moved,
    sensitive,
    deadline: { deadlineAt: item.deadlineAt ?? null, deadlinePkt: item.deadlinePkt ?? null, needed: item.needed ?? null },
    answered,
    revision,
    ...(moved && { moved }),
    ...(item.reading && { reading: item.reading }),
  };
}

/** One model per item of the card: what it asks, what the agent proposes, what can be chosen. */
export function buildRowModels(card: Pick<InboxCard, 'kind' | 'askMessageId' | 'items' | 'metadata'>): RowModel[] {
  const answered = readAnswered(card);
  const revisions = readRevisions(card);
  const held = readRevisions(card, 'held');
  return card.items.map((item, index) => {
    const ans = answered[index] ?? null;
    const revision = revisions[index] ?? ans?.answeredAt ?? null;
    const row = describeItem(card, item, index, ans, revision);
    return !ans && revision && held[index] === revision ? { ...row, heldAt: revision } : row;
  });
}

/** The choices a row offers, in display order. Only what the server will accept. */
export const choicesFor = ({ presses }: Pick<RowModel, 'presses'>): DecisionChoice[] => [...presses, 'override', 'hold'];

/** A step of the person whose default does something later by itself. Agreeing with it leaves the step open, as with every plan for one. */
const isOwnPlan = ({ own, sensitive }: RowDefault): boolean => Boolean(sensitive && own && !own.rests);

/** What a choice is called on its row. Every default is approved by the same words. */
export function choiceLabel(choice: DecisionChoice, row: Pick<RowModel, 'hasDefault' | 'own' | 'sensitive' | 'requiresAnswer'>): string {
  if (choice === 'default' || (choice === 'approve' && (row.hasDefault || isOwnPlan(row)))) return 'Approve default';
  // Beside "Approve default" a bare "Approve" could be read as the same thing.
  if (choice === 'approve') return row.own ? 'Go ahead' : 'Approve';
  if (choice === 'override') return row.hasDefault || (row.own && !row.requiresAnswer) ? 'Something else' : 'Answer';
  return { done: 'Done', hold: 'Not now', offered: 'Answer' }[choice];
}

/** What the person told the agent, on the line of an answered item. */
export function answerWords({ choice, text }: Pick<StoredAnswer, 'choice' | 'text'>): string {
  if (choice === 'override' || choice === 'offered') return text ? `You said: ${plainWords(text)}` : 'You answered';
  return { default: 'You approved the default', approve: 'You approved', done: 'You did it', hold: 'You said not now' }[choice];
}

/** A default that only answers the question. "Agent will: yes" says nothing. */
const ONLY_ANSWERS = /^(?:yes|yep|no|nope|ok(?:ay)?|sure|both|neither|either|option|variant|version|choice)\b|^[\d\s.,:%$€£]+$/i;

/** The line under an ask that says what the agent does next: a lead, and its own words after it. */
export function proposalLine(row: RowModel): { lead: string; text: string | null } {
  if (row.own) return { lead: 'Default:', text: row.own.text };
  if (row.proposal === 'none') {
    const waits = row.sensitive ? 'The agent waits for you' : 'The agent waits for your answer';
    if (!row.note) return { lead: `${waits}.`, text: null };
    if (!row.note.waits) return { lead: 'If you do not answer:', text: row.note.text };
    const reason = row.note.text;
    // A reason that is a sentence of its own starts with a capital.
    return {
      lead: `${waits}${/^\p{Lu}/u.test(reason) ? '.' : ':'}`,
      text: /[!?]$/.test(reason) ? reason : `${reason}.`,
    };
  }
  const answers = ONLY_ANSWERS.test(row.defaultAction);
  const lead = row.sensitive
    ? 'Proposed step:'
    : row.proposal === 'will'
      ? answers ? 'The default is:' : 'Agent will:'
      : answers ? 'Once you approve:' : 'Agent will, once you approve:';
  return { lead, text: row.defaultAction };
}

/** When the row is due, worded as in the list and in the viewer's own time. */
export function rowDue(row: Pick<RowModel, 'deadline'>, nowMs = Date.now(), timeZone?: string): DueChipInfo | null {
  const when = whenItemNeeded(row.deadline, nowMs, timeZone);
  if (!when) return null;
  const due = formatWhenChip(when, nowMs, timeZone);
  return due.ms === null ? null : due;
}

/** "Tue 29 Dec", or "Tue 29 Dec, 09:30" where they named a time. A day alone is a date on a calendar, the same in every zone. */
export function dayWords({ day, at }: Pick<Needed, 'day' | 'at'>): string {
  const when = new Date(at ?? day);
  if (Number.isNaN(when.getTime())) return day;
  const say = (part: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { ...part, ...(!at && { timeZone: 'UTC' }) }).format(when);
  const date = `${say({ weekday: 'short' })} ${say({ day: 'numeric', month: 'short' })}`;
  return at ? `${date}, ${say({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}` : date;
}

/**
 * True when a staged `'approve'` or `'default'` choice was recorded against a different proposed
 * default (or is a legacy stored draft lacking `baseDefaultAction` while a concrete default now
 * exists), so Send never silently adopts a changed or newly added proposal.
 */
export function isRowDefaultStale(
  row: RowDefault,
  entry: RowDraft | undefined
): boolean {
  if (!entry || (entry.choice !== 'approve' && entry.choice !== 'default')) return false;
  const currentDefault = rowDefaultAction(row, entry.choice);
  if (entry.baseDefaultAction !== undefined) {
    return entry.baseDefaultAction !== currentDefault;
  }
  // Legacy stored drafts created before `baseDefaultAction` existed have unknown proposal
  // provenance; treat them conservatively as stale whenever a default is present.
  return Boolean(currentDefault);
}

/**
 * True when a staged or reopened draft row was recorded against a different question text
 * (or came from legacy storage lacking `baseAsk`), so edited, swapped, or shifted items
 * never silently receive an answer written for another question.
 */
export function isRowAskStale(
  row: Partial<Pick<RowModel, 'ask' | 'context'>>,
  entry: RowDraft | undefined,
  isReopened = false
): boolean {
  const hasEdits =
    isReopened || Boolean(entry && (entry.choice !== null || entry.text.trim().length > 0));
  if (!hasEdits) return false;
  const currentAsk = rowAskText(row);
  if (!currentAsk) return false;
  if (entry?.baseAsk === undefined) return true;
  if (entry.baseAsk.trim() !== currentAsk) return true;
  const currentContext = rowContextText(row);
  if (entry.baseContext !== undefined) {
    return entry.baseContext.trim() !== currentContext;
  }
  return false;
}

/**
 * Classifies why a staged or reopened draft row is stale, or `null` when it is still current:
 * - `'revision'`: server answer/deferral revision changed since staging/reopening (or legacy draft).
 * - `'default_changed'`: proposed default changed since `'approve'`/`'default'` was staged.
 * - `'ask_changed'`: question text changed or shifted since staging/reopening (or legacy draft lacking `baseAsk`).
 */
export function rowDraftStaleReason(
  row: Pick<RowModel, 'answered'> &
    RowDefault & Partial<Pick<RowModel, 'ask' | 'context'>> & { revision?: string | null },
  entry: RowDraft | undefined,
  isReopened: boolean
): RowStaleReason {
  const hasEdits =
    isReopened || Boolean(entry && (entry.choice !== null || entry.text.trim().length > 0));
  if (!hasEdits) return null;
  const currentRevision = rowRevision(row);
  // Legacy drafts (saved before `baseAnsweredAt` existed) have unknown provenance (`null`),
  // so any server answer or revision triggers a conflict instead of silently adopting it.
  const baseRevision = entry?.baseAnsweredAt !== undefined ? entry.baseAnsweredAt : null;
  if (currentRevision !== baseRevision && !settledByWords(row)) return 'revision';
  if (isRowDefaultStale(row, entry)) return 'default_changed';
  if (isRowAskStale(row, entry, isReopened)) return 'ask_changed';
  return null;
}

/**
 * True when a staged or reopened draft row was opened against an earlier server revision
 * (or legacy unknown revision when `baseAnsweredAt` is missing), or when the row's question
 * or proposed default changed since staging.
 */
export function isRowDraftStale(
  row: Pick<RowModel, 'answered'> &
    RowDefault & Partial<Pick<RowModel, 'ask' | 'context'>> & { revision?: string | null },
  entry: RowDraft | undefined,
  isReopened: boolean
): boolean {
  return rowDraftStaleReason(row, entry, isReopened) !== null;
}

/** A row still needs the operator: not answered yet, opened again, or holding an edit that is stale or newer than their words. */
export function isPending(row: RowModel, draft: DecisionDraft): boolean {
  const reopened = draft.reopened.includes(row.index);
  const entry = draft.rows[String(row.index)];
  return (
    row.answered === null ||
    reopened ||
    (settledByWords(row) && Boolean(entry && (entry.choice !== null || entry.text.trim()))) ||
    isRowDraftStale(row, entry, reopened)
  );
}

/**
 * The draft once later words of the person, or Undo, have opened items again that their words had settled. What was chosen or
 * typed for such an item stands as it is, and one that was only opened by hand is open by itself now.
 */
export function openedByWords(draft: DecisionDraft, before: RowModel[], now: RowModel[]): DecisionDraft {
  const opened = now.filter(({ index, ask, answered }) =>
    answered === null && before.some((row) => row.index === index && row.ask === ask && settledByWords(row)) &&
    (draft.rows[index] || draft.reopened.includes(index)));
  if (opened.length === 0) return draft;
  const rows = { ...draft.rows };
  for (const row of opened) {
    const entry = rows[row.index];
    if (entry?.choice || entry?.text.trim()) rows[row.index] = { ...entry, baseAnsweredAt: rowRevision(row) };
    else delete rows[row.index];
  }
  return { ...draft, rows, reopened: draft.reopened.filter((index) => !opened.some((row) => row.index === index)) };
}

export function pendingRows(rows: RowModel[], draft: DecisionDraft): RowModel[] {
  return rows.filter((row) => isPending(row, draft));
}

/** Pending rows whose default is safe to accept in one click. */
export function safeDefaultRows(rows: RowModel[], draft: DecisionDraft): RowModel[] {
  return pendingRows(rows, draft).filter((row) => row.safe);
}

/** Every pending row is a safe default: the card can be answered in one action. */
export function canTakeAllDefaults(rows: RowModel[], draft: DecisionDraft): boolean {
  const pending = pendingRows(rows, draft);
  return pending.length > 0 && pending.every((row) => row.safe);
}

/**
 * Resolves a stale per-row conflict when the operator clicks "Review latest":
 * - When another tab saved a confirmed answer (`row.answered !== null`), drops the stale draft
 *   for that row and collapses it back to the confirmed answer.
 * - When the staged `'approve'`/`'default'` proposal changed (`isRowDefaultStale`), clears the
 *   stale choice (and drops the row if no override text was typed) so the operator consciously
 *   re-selects against the latest proposal.
 * - When another tab deferred the item (`row.answered === null`) without changing the proposal,
 *   clears the reopened/stale flag and syncs `baseAnsweredAt` to `row.revision` so Send re-enables.
 */
export function applyReviewLatestToDraft(
  row: Pick<RowModel, 'index' | 'answered'> &
    RowDefault & Partial<Pick<RowModel, 'ask' | 'context'>> & { revision?: string | null },
  draft: DecisionDraft
): DecisionDraft {
  const index = row.index;
  const wasReopened = draft.reopened.includes(index);
  const nextReopened = draft.reopened.filter((n) => n !== index);
  const existing = draft.rows[String(index)];
  const defaultStale = isRowDefaultStale(row, existing);
  const askStale = isRowAskStale(row, existing, wasReopened);
  const currentAsk = rowAskText(row);
  if (
    row.answered !== null ||
    !existing ||
    (existing.choice === null && existing.text.trim() === '') ||
    ((defaultStale || askStale) && existing.text.trim() === '')
  ) {
    const rest = { ...draft.rows };
    delete rest[String(index)];
    return { ...draft, rows: rest, reopened: nextReopened };
  }
  if (defaultStale || askStale) {
    const currentContext = rowContextText(row);
    return {
      ...draft,
      rows: {
        ...draft.rows,
        [String(index)]: {
          choice: null,
          text: existing.text,
          baseAnsweredAt: rowRevision(row),
          ...(currentAsk ? { baseAsk: currentAsk } : {}),
          baseContext: currentContext,
        },
      },
      reopened: nextReopened,
    };
  }
  const currentContext = rowContextText(row);
  return {
    ...draft,
    rows: {
      ...draft.rows,
      [String(index)]: {
        ...existing,
        baseAnsweredAt: rowRevision(row),
        ...(currentAsk ? { baseAsk: currentAsk } : {}),
        baseContext: currentContext,
      },
    },
    reopened: nextReopened,
  };
}

/** Mark every safe row as "use default" without touching rows the operator already set. */
export function selectSafeDefaults(rows: RowModel[], draft: DecisionDraft): DecisionDraft {
  const next: Record<string, RowDraft> = { ...draft.rows };
  for (const row of safeDefaultRows(rows, draft)) {
    const current = next[String(row.index)];
    if (current?.choice) continue;
    const isReopened = draft.reopened.includes(row.index);
    const hasLegacyDraft =
      isReopened || Boolean(current && (current.choice !== null || current.text.trim().length > 0));
    const baseAnsweredAt =
      current?.baseAnsweredAt !== undefined
        ? current.baseAnsweredAt
        : hasLegacyDraft
          ? null
          : rowRevision(row);
    const baseAsk =
      current?.baseAsk !== undefined ? current.baseAsk : hasLegacyDraft ? undefined : rowAskText(row);
    const baseContext =
      current?.baseContext !== undefined ? current.baseContext : hasLegacyDraft ? undefined : rowContextText(row);
    next[String(row.index)] = {
      choice: 'default',
      text: current?.text ?? '',
      baseAnsweredAt,
      baseDefaultAction: rowDefaultAction(row),
      ...(baseAsk !== undefined ? { baseAsk } : {}),
      ...(baseContext !== undefined ? { baseContext } : {}),
    };
  }
  return { ...draft, rows: next };
}

export interface BuiltSelections {
  selections: DecisionSelection[];
  /** Rows that are chosen but cannot be sent yet, with the reason. */
  problems: { index: number; number: number; message: string }[];
}

/**
 * The decisions to send, from the draft. A `default` or an `approve` always carries the exact
 * proposal the operator saw, so the server can refuse it if the agent changed its mind since.
 * A choice the row does not offer is dropped: it can only come from a stale stored draft.
 */
export function buildSelections(rows: RowModel[], draft: DecisionDraft): BuiltSelections {
  const multi = rows.length > 1;
  const selections: DecisionSelection[] = [];
  const problems: BuiltSelections['problems'] = [];
  for (const row of rows) {
    if (!isPending(row, draft)) continue;
    const entry = draft.rows[String(row.index)];
    if (!entry?.choice) continue;
    if (!choicesFor(row).includes(entry.choice)) continue;
    const expectedPriorAnsweredAt = settledByWords(row) ? rowRevision(row) : (entry.baseAnsweredAt ?? null);
    const expectedAsk = entry.baseAsk !== undefined ? entry.baseAsk : rowAskText(row);
    const expectedContext =
      entry.baseContext !== undefined ? entry.baseContext : rowContextText(row);
    if (entry.choice === 'override') {
      const text = entry.text.trim();
      if (!text) {
        problems.push({ index: row.index, number: row.number, message: multi ? `Question ${row.number} needs your answer` : 'Write your answer first' });
        continue;
      }
      selections.push({
        index: row.index,
        choice: 'override',
        overrideText: text,
        expectedAsk,
        expectedContext,
        expectedPriorAnsweredAt,
      });
    } else if (entry.choice === 'approve' && row.sensitive) {
      selections.push({
        index: row.index,
        choice: 'approve',
        awaitOperator: true,
        expectedDefaultAction: isOwnPlan(row) ? (entry.baseDefaultAction ?? rowDefaultAction(row, 'approve')) : '',
        expectedAsk,
        expectedContext,
        expectedPriorAnsweredAt,
      });
    } else if (entry.choice === 'default' || entry.choice === 'approve') {
      selections.push({
        index: row.index,
        choice: entry.choice,
        expectedDefaultAction:
          entry.baseDefaultAction !== undefined
            ? entry.baseDefaultAction
            : rowDefaultAction(row, entry.choice),
        expectedAsk,
        expectedContext,
        expectedPriorAnsweredAt,
      });
    } else {
      selections.push({ index: row.index, choice: entry.choice, expectedAsk, expectedContext, expectedPriorAnsweredAt });
    }
  }
  return { selections, problems };
}

interface ConflictedDraft {
  currentDraft: DecisionDraft;
  previousDraft?: DecisionDraft | null;
  submittedDecisions?: DecisionSelection[];
  /** The items it answers, for their numbers. */
  submittedItems?: readonly Pick<NeedsOperatorItem, 'itemNumber'>[];
  refreshedCard: Pick<InboxCard, 'kind' | 'status' | 'askMessageId' | 'items' | 'metadata'>;
}

/**
 * Reconciles Tab A's unsent decision draft after a `409 Conflict` refresh:
 * - Drops any staged or reopened entry for items that are now answered/changed on the refreshed card
 *   so Tab B's confirmed answers render immediately (never staying stale or reopened).
 * - Preserves Tab A's staged choices, override text, and composer note for items that are STILL
 *   unanswered after the refresh.
 * - Everything typed that has no place left goes to the note, each answer with the number of its item:
 *   the ask changed, the card closed, or another window answered that item.
 */
export function reconcileDecisionDraftAfterConflict(args: ConflictedDraft): DecisionDraft {
  const { currentDraft, previousDraft, submittedDecisions = [], submittedItems, refreshedCard } = args;
  const askMessageId = refreshedCard.askMessageId ?? null;
  const sameAsk = !previousDraft || (previousDraft.askMessageId ?? null) === askMessageId;
  const rows = rowsThatStillFit({ ...args, submittedDecisions: sameAsk ? submittedDecisions : [] });
  const placeless = (typed: DecisionDraft['rows']) =>
    Object.fromEntries(Object.entries(typed).filter(([index, { text }]) => rows[index]?.text.trim() !== text.trim()));

  const refused = Object.fromEntries(submittedDecisions.map(({ index, choice, overrideText = '' }) => [index, { choice, text: overrideText }]));
  const itemsThen = submittedItems ?? refreshedCard.items;
  const since = typedText({ ...currentDraft, rows: placeless(currentDraft.rows) },
    (currentDraft.askMessageId ?? null) === askMessageId ? refreshedCard.items : itemsThen);
  const back = typedPieces({ rows: placeless({ ...previousDraft?.rows, ...refused }), note: previousDraft?.note ?? '' }, itemsThen)
    .filter((piece) => !`\n${since}\n`.includes(`\n${piece.trim()}\n`));
  const note = [back.join('\n'), since].filter(Boolean).join('\n\n');

  const askChanged = !sameAsk || submittedDecisions.some(({ index, expectedAsk, expectedContext }) => {
    const { ask, context } = refreshedCard.items[index] ?? { ask: '', context: '' };
    return (expectedAsk ?? ask).trim() !== ask.trim() || (expectedContext ?? context ?? '').trim() !== (context ?? '').trim();
  });
  // Never keep externally answered/updated items reopened after a conflict refresh.
  return { ...withNote(emptyDraft(askMessageId), note, currentDraft.askChanged ?? (askChanged && back.length > 0 ? 'text' : undefined)), rows };
}

/** The staged answers that still fit the card: the same ask, an item nobody answered since, its question unchanged. */
function rowsThatStillFit({ currentDraft, previousDraft, submittedDecisions = [], refreshedCard }: ConflictedDraft): DecisionDraft['rows'] {
  const refreshedAskId = refreshedCard.askMessageId ?? null;
  if (refreshedCard.status !== 'open') {
    return {};
  }

  const answeredNow = readAnswered(refreshedCard);
  const byWords = (idx: number) => answeredNow[idx]?.by === 'words';
  // What the person's own words settled gives way to what they chose here.
  const latestAnswered = (idx: number) => Boolean(answeredNow[idx]) && !byWords(idx);
  const latestRevisions = readRevisions(refreshedCard);
  const priorBaseFor = (idx: number): string | null | undefined => {
    const fromPrev =
      previousDraft && (previousDraft.askMessageId ?? null) === refreshedAskId
        ? previousDraft.rows[String(idx)]?.baseAnsweredAt
        : undefined;
    if (fromPrev !== undefined) return fromPrev;
    const fromSubmitted = submittedDecisions.find((s) => s.index === idx)?.expectedPriorAnsweredAt;
    return fromSubmitted;
  };
  const revisionChanged = (idx: number): boolean => {
    const latestRev = latestRevisions[idx] ?? null;
    if (!latestRev || byWords(idx)) return false;
    const prior = priorBaseFor(idx) ?? null;
    return latestRev !== prior;
  };
  const latestRows = buildRowModels(refreshedCard);
  const latestDefaultFor = (idx: number, choice: DecisionChoice | null): string => (latestRows[idx] ? rowDefaultAction(latestRows[idx], choice) : '');
  const priorDefaultFor = (idx: number): string | undefined => {
    const fromPrev =
      previousDraft && (previousDraft.askMessageId ?? null) === refreshedAskId
        ? previousDraft.rows[String(idx)]?.baseDefaultAction
        : undefined;
    if (fromPrev !== undefined) return fromPrev;
    const fromSubmitted = submittedDecisions.find((s) => s.index === idx)?.expectedDefaultAction;
    return fromSubmitted;
  };
  const latestAskFor = (idx: number): string => (refreshedCard.items[idx]?.ask ?? '').trim();
  const latestContextFor = (idx: number): string => (refreshedCard.items[idx]?.context ?? '').trim();
  const priorAskFor = (idx: number): string | undefined => {
    const fromPrev =
      previousDraft && (previousDraft.askMessageId ?? null) === refreshedAskId
        ? previousDraft.rows[String(idx)]?.baseAsk
        : undefined;
    if (fromPrev !== undefined) return fromPrev;
    const fromSubmitted = submittedDecisions.find((s) => s.index === idx)?.expectedAsk;
    return fromSubmitted;
  };
  const priorContextFor = (idx: number): string | undefined => {
    const fromPrev =
      previousDraft && (previousDraft.askMessageId ?? null) === refreshedAskId
        ? previousDraft.rows[String(idx)]?.baseContext
        : undefined;
    if (fromPrev !== undefined) return fromPrev;
    const fromSubmitted = submittedDecisions.find((s) => s.index === idx)?.expectedContext;
    return typeof fromSubmitted === 'string' ? fromSubmitted : undefined;
  };
  const askChanged = (idx: number): boolean => {
    const prior = priorAskFor(idx);
    const latest = latestAskFor(idx);
    if (!latest) return false;
    if (prior === undefined) return true;
    if (prior.trim() !== latest) return true;
    const priorCtx = priorContextFor(idx);
    if (priorCtx !== undefined && priorCtx.trim() !== latestContextFor(idx)) return true;
    return false;
  };
  const defaultChanged = (idx: number, choice: DecisionChoice | null): boolean => {
    if (choice !== 'approve' && choice !== 'default') return false;
    const prior = priorDefaultFor(idx);
    const latest = latestDefaultFor(idx, choice);
    if (prior !== undefined) return prior !== latest;
    return Boolean(latest);
  };
  const nextRows: Record<string, RowDraft> = {};

  // 1. Seed from the pre-submit draft (if it belonged to this same ask).
  if (previousDraft && (previousDraft.askMessageId ?? null) === refreshedAskId) {
    for (const [key, row] of Object.entries(previousDraft.rows)) {
      const idx = Number(key);
      if (!Number.isInteger(idx) || idx < 0 || idx >= refreshedCard.items.length) continue;
      if (latestAnswered(idx) || revisionChanged(idx) || askChanged(idx) || defaultChanged(idx, row.choice)) continue;
      if (row.choice === null && row.text.trim() === '') continue;
      const entry: RowDraft = {
        choice: row.choice,
        text: row.text,
        baseAnsweredAt: latestRevisions[idx] ?? null,
        baseAsk: latestAskFor(idx),
        baseContext: latestContextFor(idx),
      };
      if (row.choice === 'approve' || row.choice === 'default') {
        entry.baseDefaultAction = priorDefaultFor(idx) ?? latestDefaultFor(idx, row.choice);
      }
      nextRows[key] = entry;
    }
  }

  // 2. Include any still-unanswered items from the rejected payload (covers Approve all defaults too).
  for (const sel of submittedDecisions) {
    // It belongs to a reading that the card may have no more, so it is chosen anew.
    if (sel.choice === 'offered') continue;
    if (!Number.isInteger(sel.index) || sel.index < 0 || sel.index >= refreshedCard.items.length) continue;
    if (latestAnswered(sel.index) || revisionChanged(sel.index) || askChanged(sel.index) || defaultChanged(sel.index, sel.choice)) continue;
    const key = String(sel.index);
    if (nextRows[key]?.choice) continue;
    const entry: RowDraft = {
      choice: sel.choice,
      text: sel.choice === 'override' ? (sel.overrideText ?? '') : (nextRows[key]?.text ?? ''),
      baseAnsweredAt: latestRevisions[sel.index] ?? null,
      baseAsk: latestAskFor(sel.index),
      baseContext: latestContextFor(sel.index),
    };
    if (sel.choice === 'approve' || sel.choice === 'default') {
      entry.baseDefaultAction =
        sel.expectedDefaultAction !== undefined
          ? sel.expectedDefaultAction
          : latestDefaultFor(sel.index, sel.choice);
    }
    nextRows[key] = entry;
  }

  // 3. Preserve any fresh edits the operator made while the 409 request was in flight (only for still-unanswered items).
  if ((currentDraft.askMessageId ?? null) === refreshedAskId) {
    for (const [key, row] of Object.entries(currentDraft.rows)) {
      const idx = Number(key);
      if (!Number.isInteger(idx) || idx < 0 || idx >= refreshedCard.items.length) continue;
      if (latestAnswered(idx)) continue;
      if (row.choice === null && row.text.trim() === '') continue;
      const entry: RowDraft = {
        choice: row.choice,
        text: row.text,
        baseAnsweredAt:
          row.baseAnsweredAt !== undefined ? row.baseAnsweredAt : (latestRevisions[idx] ?? null),
      };
      if (row.baseDefaultAction !== undefined) {
        entry.baseDefaultAction = row.baseDefaultAction;
      }
      if (row.baseAsk !== undefined) {
        entry.baseAsk = row.baseAsk;
      } else if (nextRows[key]?.baseAsk !== undefined) {
        entry.baseAsk = nextRows[key].baseAsk;
      }
      if (row.baseContext !== undefined) {
        entry.baseContext = row.baseContext;
      } else if (nextRows[key]?.baseContext !== undefined) {
        entry.baseContext = nextRows[key].baseContext;
      }
      nextRows[key] = entry;
    }
  }

  return nextRows;
}

/**
 * The ask text for the first selected decision row (in item order), used as the `[Re: ...]`
 * context prefix when previewing or dispatching `/decide` selections so partial answers and
 * reopened overrides always reference the item being answered, never an unselected card summary.
 */
export function selectedDecisionAsk(
  rows: Pick<RowModel, 'index' | 'ask' | 'reading'>[],
  selections: Pick<DecisionSelection, 'index'>[]
): string | null {
  if (selections.length === 0) return null;
  const byIndex = new Map(rows.map((row) => [row.index, row]));
  const ordered = selections.slice().sort((a, b) => a.index - b.index);
  for (const selection of ordered) {
    const row = byIndex.get(selection.index);
    const ask = row && askedWords(row).trim();
    if (ask) return ask;
  }
  return null;
}

/**
 * True when the active decision surface spans more than one item (`|unansweredIndices ∪ selectedIndices| > 1`),
 * matching the server's `[Re: ...]` reply-context rule when reopening an answered item alongside an unanswered one.
 */
export function hasMultipleDecisionAsksInPlay(
  rows: Pick<RowModel, 'index' | 'answered'>[],
  selections: Pick<DecisionSelection, 'index'>[]
): boolean {
  const active = new Set<number>();
  for (const row of rows) {
    if (row.answered === null) active.add(row.index);
  }
  for (const sel of selections) {
    active.add(sel.index);
  }
  return active.size > 1;
}

export function decisionContextCard<
  T extends { summary: string; title: string; buriedTurns: number; askCreatedAt: string },
>(
  card: T,
  rows: Pick<RowModel, 'index' | 'ask'>[],
  selections: Pick<DecisionSelection, 'index'>[]
): T {
  const ask = selectedDecisionAsk(rows, selections);
  return ask ? { ...card, summary: ask } : card;
}

const typedOn = (s: DecisionSelection): string => (s.choice === 'override' ? s.overrideText ?? '' : '');
/** Whether these words, typed on an item, move it to another day. That is no answer to it. */
const isMove = (s: DecisionSelection): boolean => movesItem(typedOn(s));

/** Whether an item stays open after this answer: it is deferred, moved to another day, waits for the person, or asks for what is missing. */
const leavesItOpen = (s: DecisionSelection): boolean =>
  s.choice === 'hold' || Boolean(s.awaitOperator) || (s.choice === 'offered' && s.offered === 'missing') || isMove(s);

/** Whether sending these selections answers every item and so closes the card. "Move it to Tuesday" beside them is about the only one there is. */
export function willResolve(rows: RowModel[], selections: DecisionSelection[], note = ''): boolean {
  if (rows.length === 0) return false;
  if (selections.some(leavesItOpen) || (rows.length === 1 && lineThatMovesIt(note) !== null)) return false;
  const sent = new Set(selections.map((s) => s.index));
  return rows.every((row) => sent.has(row.index) || row.answered !== null);
}

/** How many items stay open after sending these selections. */
export function remainingAfter(rows: RowModel[], selections: DecisionSelection[]): number {
  const closing = new Set(selections.filter((s) => !leavesItOpen(s)).map((s) => s.index));
  const holding = new Set(selections.filter(leavesItOpen).map((s) => s.index));
  return rows.filter((row) => holding.has(row.index) || (!closing.has(row.index) && row.answered === null)).length;
}

/** What Send does to the card, or what has to be done before it. */
export function outcomeWords(
  rows: RowModel[],
  draft: DecisionDraft,
  { selections, problems }: BuiltSelections,
  staleRows: RowModel[]
): string {
  const multi = rows.length > 1;
  if (staleRows.length > 0) {
    const newDefaults = staleRows.every(
      (row) => rowDraftStaleReason(row, draft.rows[String(row.index)], draft.reopened.includes(row.index)) === 'default_changed'
    );
    if (staleRows.length > 1) {
      return newDefaults ? `${staleRows.length} defaults changed. Review them first.` : `${staleRows.length} questions changed meanwhile. Review them first.`;
    }
    if (newDefaults) return `${multi ? `The default of question ${staleRows[0].number}` : 'The default'} changed. Review it first.`;
    return `${multi ? `Question ${staleRows[0].number}` : 'This question'} changed meanwhile. Review it first.`;
  }
  if (problems.length > 0) return problems[0].message;
  if (willResolve(rows, selections, draft.note)) {
    // Only a reader can tell what "Move the standup too" is about, and an item that it moves is open again.
    const mayMove = [draft.note, ...selections.map(typedOn)].some(movesAway);
    return mayMove ? 'Closes the card, unless your words move something' : 'Closes the card';
  }
  if (!multi) return 'The card stays open';
  const left = remainingAfter(rows, selections);
  return left === 1 ? '1 question stays open' : `${left} questions stay open`;
}

function decisionLine(row: RowModel, selection: DecisionSelection, several: boolean): string {
  const prefix = itemPrefix({ itemNumber: row.number, reading: row.reading }, row.index, several);
  if (selection.awaitOperator) return `${prefix}I approve the plan. Wait for me to complete this step.`;
  switch (selection.choice) {
    case 'default': {
      if (row.own?.rests) return agreesToWait(row.own.text, prefix ? row.number : null);
      const taken = rowDefaultAction(row);
      return prefix ? `${prefix}Default: ${taken}` : `Go with your default: ${taken}`;
    }
    case 'approve':
      return row.hasDefault ? `${prefix}Approved: ${row.defaultAction}` : `${prefix}Approved. Please proceed.`;
    case 'override':
      return `${prefix}${prefix && !isMove(selection) ? 'Answer: ' : ''}${(selection.overrideText ?? '').trim()}`;
    case 'done':
      return doneAnswerText(row.ask, prefix);
    case 'hold':
      return `${prefix}Not now. Do not act on this yet.`;
    case 'offered':
      return `${prefix}${offeredWords(row, selection) ?? ''}`;
  }
}

/**
 * The message the agent will receive, built the way the server builds it: lane, decisions in
 * item order, the note, then the attached files. Shown as a live preview before sending, so
 * the wording here follows `server/src/services/decisions.ts` line for line.
 */
export function previewReply(
  rows: RowModel[],
  selections: DecisionSelection[],
  opts: { note?: string; lane?: 'min' | 'max' | null; attachments?: string[] } = {}
): string {
  const byIndex = new Map(rows.map((row) => [row.index, row]));
  const lines = selections
    .slice()
    .sort((a, b) => a.index - b.index)
    .map((selection) => {
      const row = byIndex.get(selection.index);
      return row ? decisionLine(row, selection, rows.length > 1) : '';
    })
    .filter(Boolean);

  const sections: string[] = [];
  if (opts.lane) sections.push(`${opts.lane} lane`);
  if (lines.length > 0) sections.push(lines.join('\n'));
  const note = (opts.note ?? '').trim();
  if (note) sections.push(note);
  if (opts.attachments && opts.attachments.length > 0) {
    sections.push(`Attached files:\n${opts.attachments.map((name) => `- ${name}`).join('\n')}`);
  }
  return sections.join('\n\n').trim();
}

/** `Send 3 answers + note`, `Send 1 answer`, `Send note`, `Send 2 files`. */
export function sendSummary(answers: number, hasNote: boolean, files: number): string {
  const parts: string[] = [];
  if (answers > 0) parts.push(`${answers} ${answers === 1 ? 'answer' : 'answers'}`);
  if (hasNote) parts.push('note');
  if (files > 0) parts.push(`${files} ${files === 1 ? 'file' : 'files'}`);
  return parts.length === 0 ? 'Send' : `Send ${parts.join(' + ')}`;
}

/** The line beside Send: with one answer the very words that go out, else how many do, and all that goes with them. */
export function sendsWords(
  rows: RowModel[],
  selections: DecisionSelection[],
  { hasNote, files, lane }: { hasNote: boolean; files: number; lane: 'min' | 'max' | null }
): string {
  const words = `${sendSummary(selections.length, hasNote, files).replace('Send', 'Sends')}${lane ? ` + ${lane} lane` : ''}`;
  return selections.length === 1 ? words.replace('1 answer', () => `“${previewReply(rows, selections)}”`) : words;
}

/** A draft for storage, with the numbers of its questions: once the ask has changed, the card no longer has them. */
export const storedDraft = (draft: DecisionDraft, items: InboxCard['items']): string =>
  JSON.stringify({ ...draft, ...(items.length > 1 && { numbers: items.map((item, index) => item.itemNumber ?? index + 1) }) });

/** The questions a stored draft was written for, as far as `typedText` needs them. */
export const questionsOf = ({ numbers }: { numbers?: unknown }): { itemNumber?: number }[] =>
  (Array.isArray(numbers) ? numbers : []).map((number) => (Number.isInteger(number) ? { itemNumber: number } : {}));

/** A stored draft, read back defensively: storage can hold anything. `question` is the hash of the words the card has now. */
export function parseStoredDraft(raw: string | null, askMessageId: string | null, question: string | null = null): DecisionDraft {
  if (!raw) return emptyDraft(askMessageId);
  try {
    const parsed = JSON.parse(raw) as (Partial<DecisionDraft> & { numbers?: unknown }) | null;
    if (!parsed || typeof parsed !== 'object') return emptyDraft(askMessageId);
    const rows: Record<string, RowDraft> = {};
    const valid: DecisionChoice[] = ['default', 'approve', 'override', 'hold', 'done'];
    for (const [key, value] of Object.entries(parsed.rows ?? {})) {
      if (!/^\d+$/.test(key) || !value || typeof value !== 'object') continue;
      const choice = valid.includes(value.choice as DecisionChoice) ? (value.choice as DecisionChoice) : null;
      const baseAnsweredAt =
        typeof value.baseAnsweredAt === 'string'
          ? value.baseAnsweredAt
          : value.baseAnsweredAt === null
            ? null
            : undefined;
      const baseDefaultAction =
        typeof value.baseDefaultAction === 'string' ? value.baseDefaultAction : undefined;
      const baseAsk = typeof value.baseAsk === 'string' ? value.baseAsk : undefined;
      const baseContext = typeof value.baseContext === 'string' ? value.baseContext : undefined;
      const rowDraft: RowDraft = { choice, text: typeof value.text === 'string' ? value.text : '' };
      if (baseAnsweredAt !== undefined) rowDraft.baseAnsweredAt = baseAnsweredAt;
      if (baseDefaultAction !== undefined) rowDraft.baseDefaultAction = baseDefaultAction;
      if (baseAsk !== undefined) rowDraft.baseAsk = baseAsk;
      if (baseContext !== undefined) rowDraft.baseContext = baseContext;
      rows[key] = rowDraft;
    }
    const note = typeof parsed.note === 'string' ? parsed.note : '';
    const mark = MARKS.find((one) => one === parsed.askChanged);
    const answers = typeof parsed.question === 'string' ? parsed.question : null;
    // A draft written against an older ask answers questions that are no longer on the card, so its choices
    // go. Everything typed stays as the note, marked, each answer with the number of its question.
    if ((parsed.askMessageId ?? null) !== askMessageId || (question && answers && answers !== question)) {
      const kept = typedText({ rows, note }, questionsOf(parsed));
      const askChanged = mark === 'reply' || mark === 'again' ? 'reply' : 'text';
      return kept.trim() ? { ...emptyDraft(askMessageId), note: kept, askChanged } : emptyDraft(askMessageId);
    }
    const reopened = Array.isArray(parsed.reopened)
      ? parsed.reopened.filter((n): n is number => Number.isInteger(n) && n >= 0)
      : [];
    return {
      askMessageId,
      rows,
      reopened,
      note,
      ...(answers ? { question: answers } : {}),
      // A choice alone can have reached the agent too.
      ...(mark && (note.trim() || mark === 'again') ? { askChanged: mark } : {}),
    };
  } catch {
    return emptyDraft(askMessageId);
  }
}

/** Nothing chosen, nothing typed, nothing reopened: not worth keeping in storage. */
export function isDraftEmpty(draft: DecisionDraft): boolean {
  return (
    draft.note.trim() === '' &&
    draft.reopened.length === 0 &&
    Object.values(draft.rows).every((row) => row.choice === null && row.text.trim() === '')
  );
}

export const draftStorageKey = (cardId: string): string => `ci.draft.${cardId}`;
