import type { DecisionChoice, DecisionSelection } from '@/lib/api';
import type { InboxCard, NeedsOperatorItem } from '@/lib/types';
import { proposedDefaultAction, requiresExplicitAnswer } from '../../../../server/src/services/decision-policy';

/** What the server recorded for an item the operator already answered. */
export interface StoredAnswer {
  choice: DecisionChoice;
  text: string;
  answeredAt: string;
}

/** What the agent says it will do with an item, and under which condition. */
export type ProposalKind = 'will' | 'needs_approval' | 'none';

export interface RowModel {
  index: number;
  /** The number the agent gave the item, used in the reply ("2. Override: ..."). */
  number: number;
  ask: string;
  context: string | null;
  defaultAction: string;
  hasDefault: boolean;
  reversible: boolean;
  requiresAnswer: boolean;
  proposal: ProposalKind;
  /**
   * A staged choice. Only `default` rows can also participate in Take all defaults.
   * Sign-ins and outbound messages require a separate human action.
   */
  accept: 'default' | 'approve' | null;
  /** The operator can report the step as done by hand (sign-ins and grants). */
  canDone: boolean;
  sensitive: boolean;
  deadline: string | null;
  answered: StoredAnswer | null;
}

export interface RowDraft {
  choice: DecisionChoice | null;
  text: string;
}

export interface DecisionDraft {
  /** The ask this draft was written against. A draft for an older ask is thrown away. */
  askMessageId: string | null;
  rows: Record<string, RowDraft>;
  /** Answered rows the operator opened again to change. */
  reopened: number[];
  /** The composer's text: a free reply, or a note that rides along with the answers. */
  note: string;
}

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
    };
  }
  return out;
}

function describeItem(
  card: Pick<InboxCard, 'kind' | 'items' | 'metadata'>,
  item: NeedsOperatorItem,
  index: number,
  answered: StoredAnswer | null
): RowModel {
  const defaultAction = item.hasDefault ? proposedDefaultAction(item.defaultAction) : '';
  const hasDefault = Boolean(defaultAction);
  const reversible = hasDefault && item.reversible;
  const requiresAnswer = !hasDefault && requiresExplicitAnswer(item.ask);
  const humanAction = card.kind === 'auth_grant' || card.kind === 'outbound_draft';
  const sensitive = Boolean(item.sensitive) || (humanAction && !card.items.some((row) => row.sensitive));
  const safe = reversible && !humanAction && !card.metadata?.t3RuntimeRequest;
  const accept = sensitive || requiresAnswer ? null : safe ? 'default' : 'approve';
  return {
    index,
    number: item.itemNumber ?? index + 1,
    ask: item.ask,
    context: item.context?.trim() ? item.context.trim() : null,
    defaultAction,
    hasDefault,
    reversible,
    requiresAnswer,
    proposal: !hasDefault ? 'none' : accept === 'default' ? 'will' : 'needs_approval',
    accept,
    canDone: sensitive && card.kind === 'auth_grant' && !card.metadata?.t3RuntimeRequest,
    sensitive,
    deadline: item.deadlinePkt ?? null,
    answered,
  };
}

/** One model per item of the card: what it asks, what the agent proposes, what can be chosen. */
export function buildRowModels(card: Pick<InboxCard, 'kind' | 'askMessageId' | 'items' | 'metadata'>): RowModel[] {
  const answered = readAnswered(card);
  return card.items.map((item, index) => describeItem(card, item, index, answered[index] ?? null));
}

/** The choices a row offers, in display order. Only what the server will accept. */
export function choicesFor(row: RowModel): DecisionChoice[] {
  if (row.requiresAnswer) return ['override', 'hold'];
  const choices: DecisionChoice[] = [row.accept ?? 'approve', 'override', 'hold'];
  if (row.canDone) choices.push('done');
  return choices;
}

export const CHOICE_LABELS: Record<DecisionChoice, string> = {
  default: 'Approve default',
  approve: 'Approve',
  override: 'Override',
  hold: 'Defer',
  done: 'Completed',
};

/** The line under an ask that says what the agent does next. */
export function proposalLead(row: RowModel): string {
  if (row.proposal === 'none') return 'No default. Agent waits.';
  if (row.sensitive) return 'Proposed step:';
  return row.proposal === 'will' ? 'Agent will:' : 'Agent will, once you approve:';
}

/** A row still needs the operator: not answered yet, or answered and opened again. */
export function isPending(row: RowModel, draft: DecisionDraft): boolean {
  return row.answered === null || draft.reopened.includes(row.index);
}

export function pendingRows(rows: RowModel[], draft: DecisionDraft): RowModel[] {
  return rows.filter((row) => isPending(row, draft));
}

/** Pending rows whose proposal is reversible and safe to accept in one click. */
export function safeDefaultRows(rows: RowModel[], draft: DecisionDraft): RowModel[] {
  return pendingRows(rows, draft).filter((row) => row.accept === 'default');
}

/** Every pending row is a safe default: the card can be answered in one action. */
export function canTakeAllDefaults(rows: RowModel[], draft: DecisionDraft): boolean {
  const pending = pendingRows(rows, draft);
  return pending.length > 0 && pending.every((row) => row.accept === 'default');
}

/** Mark every safe row as "use default" without touching rows the operator already set. */
export function selectSafeDefaults(rows: RowModel[], draft: DecisionDraft): DecisionDraft {
  const next: Record<string, RowDraft> = { ...draft.rows };
  for (const row of safeDefaultRows(rows, draft)) {
    const current = next[String(row.index)];
    if (current?.choice) continue;
    next[String(row.index)] = { choice: 'default', text: current?.text ?? '' };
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
  const selections: DecisionSelection[] = [];
  const problems: BuiltSelections['problems'] = [];
  for (const row of rows) {
    if (!isPending(row, draft)) continue;
    const entry = draft.rows[String(row.index)];
    if (!entry?.choice) continue;
    if (!choicesFor(row).includes(entry.choice)) continue;
    if (entry.choice === 'override') {
      const text = entry.text.trim();
      if (!text) {
        problems.push({ index: row.index, number: row.number, message: `Item ${row.number} needs your answer` });
        continue;
      }
      selections.push({ index: row.index, choice: 'override', overrideText: text });
    } else if (entry.choice === 'approve' && row.sensitive) {
      selections.push({ index: row.index, choice: 'approve', awaitOperator: true, expectedDefaultAction: '' });
    } else if (entry.choice === 'default' || entry.choice === 'approve') {
      selections.push({ index: row.index, choice: entry.choice, expectedDefaultAction: row.hasDefault ? row.defaultAction : '' });
    } else {
      selections.push({ index: row.index, choice: entry.choice });
    }
  }
  return { selections, problems };
}

/** Whether sending these selections answers every item and so closes the card. */
export function willResolve(rows: RowModel[], selections: DecisionSelection[]): boolean {
  if (rows.length === 0) return false;
  if (selections.some((s) => s.choice === 'hold' || s.awaitOperator)) return false;
  const sent = new Set(selections.map((s) => s.index));
  return rows.every((row) => sent.has(row.index) || row.answered !== null);
}

/** How many items stay open after sending these selections. */
export function remainingAfter(rows: RowModel[], selections: DecisionSelection[]): number {
  const closing = new Set(selections.filter((s) => s.choice !== 'hold' && !s.awaitOperator).map((s) => s.index));
  const holding = new Set(selections.filter((s) => s.choice === 'hold' || s.awaitOperator).map((s) => s.index));
  return rows.filter((row) => holding.has(row.index) || (!closing.has(row.index) && row.answered === null)).length;
}

function decisionLine(row: RowModel, selection: DecisionSelection, multi: boolean): string {
  const prefix = multi ? `${row.number}. ` : '';
  if (selection.awaitOperator) return `${prefix}I approve the plan. Wait for me to complete this step.`;
  switch (selection.choice) {
    case 'default':
      return multi ? `${prefix}Default: ${row.defaultAction}` : `Go with your default: ${row.defaultAction}`;
    case 'approve':
      return row.hasDefault ? `${prefix}Approved: ${row.defaultAction}` : `${prefix}Approved. Please proceed.`;
    case 'override':
      return multi ? `${prefix}Override: ${(selection.overrideText ?? '').trim()}` : (selection.overrideText ?? '').trim();
    case 'done':
      return `${prefix}Completed.`;
    case 'hold':
      return `${prefix}Defer for now. Do not act on this yet.`;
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
  const multi = rows.length > 1;
  const byIndex = new Map(rows.map((row) => [row.index, row]));
  const lines = selections
    .slice()
    .sort((a, b) => a.index - b.index)
    .map((selection) => {
      const row = byIndex.get(selection.index);
      return row ? decisionLine(row, selection, multi) : '';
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

/** A stored draft, read back defensively: storage can hold anything. */
export function parseStoredDraft(raw: string | null, askMessageId: string | null): DecisionDraft {
  if (!raw) return emptyDraft(askMessageId);
  try {
    const parsed = JSON.parse(raw) as Partial<DecisionDraft> | null;
    if (!parsed || typeof parsed !== 'object') return emptyDraft(askMessageId);
    // A draft written against an older ask answers questions that are no longer on the card.
    if ((parsed.askMessageId ?? null) !== askMessageId) return emptyDraft(askMessageId);
    const rows: Record<string, RowDraft> = {};
    const valid: DecisionChoice[] = ['default', 'approve', 'override', 'hold', 'done'];
    for (const [key, value] of Object.entries(parsed.rows ?? {})) {
      if (!/^\d+$/.test(key) || !value || typeof value !== 'object') continue;
      const choice = valid.includes(value.choice as DecisionChoice) ? (value.choice as DecisionChoice) : null;
      rows[key] = { choice, text: typeof value.text === 'string' ? value.text : '' };
    }
    const reopened = Array.isArray(parsed.reopened)
      ? parsed.reopened.filter((n): n is number => Number.isInteger(n) && n >= 0)
      : [];
    return { askMessageId, rows, reopened, note: typeof parsed.note === 'string' ? parsed.note : '' };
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
