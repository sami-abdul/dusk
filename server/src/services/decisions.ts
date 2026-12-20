import crypto from 'node:crypto';
import { classifyDefaultAction, inferCardKindAndPriority } from '../collectors/t3.js';
import type { InboxCard, NeedsOperatorItem, Priority } from '../types.js';
import { proposedDefaultAction, requiresExplicitAnswer } from './decision-policy.js';
import { resolveUploadedAttachmentPath } from './media.js';

export type DecisionChoice = 'default' | 'approve' | 'override' | 'hold' | 'done';

export interface DecisionSelectionInput {
  index: number;
  choice: DecisionChoice;
  overrideText?: string;
  /** Approve the plan only. The operator still has to complete the external step. */
  awaitOperator?: boolean;
  expectedDefaultAction?: string;
  expectedItemHash?: string;
  /** The last observed revision, including a deferral, or null for an untouched item. */
  expectedPriorAnsweredAt?: string | null;
}

export interface DecisionRequestPayload {
  decisions: DecisionSelectionInput[];
  clientRequestId?: string;
  note?: string;
  lane?: 'min' | 'max' | null;
  attachments?: { path: string }[];
  markDone?: boolean;
  expectedAskMessageId?: string | null;
}

export interface StoredAnsweredDecision {
  choice: DecisionChoice;
  text: string;
  answeredAt: string;
  itemHash: string;
  itemNumber: number;
}

export interface StoredAnsweredDecisionsState {
  askMessageId: string | null;
  items: Record<string, StoredAnsweredDecision>;
  revisions?: Record<string, string>;
  /** Older clients could defer an untouched item without sending any version fields. */
  legacyPending?: number[];
}

type DecisionProgress = StoredAnsweredDecisionsState & { revisions: Record<string, string> };

export interface DecisionCompositionResult {
  ok: true;
  message: string;
  allResolved: boolean;
  nextAnsweredDecisions: DecisionProgress;
  summaryLines: string[];
}

export interface DecisionCompositionError {
  ok: false;
  status: 400 | 409;
  error: string;
}

export function staleDecisionError(itemNumber: number): DecisionCompositionError {
  return {
    ok: false,
    status: 409,
    error: `Item ${itemNumber} was already answered or updated. Refresh to review the latest decision before sending.`,
  };
}

export function hashDecisionItem(item: Pick<NeedsOperatorItem, 'ask' | 'defaultAction'>): string {
  return crypto
    .createHash('sha1')
    .update(`${item.ask.trim().toLowerCase()}|${(item.defaultAction ?? '').trim().toLowerCase()}`)
    .digest('hex')
    .slice(0, 16);
}

export function extractDecisionProgress(
  card: Pick<InboxCard, 'askMessageId' | 'items' | 'metadata'>,
  previousItems = card.items
): DecisionProgress {
  const progress: DecisionProgress = { askMessageId: card.askMessageId ?? null, items: {}, revisions: {} };
  const raw = card.metadata?.answeredDecisions;
  if (!raw || typeof raw !== 'object') return progress;

  // Older flat records have neither an ask binding nor a separate revision map.
  const state = 'items' in raw && raw.items && typeof raw.items === 'object'
    ? raw as StoredAnsweredDecisionsState : null;
  if ((state?.askMessageId ?? null) !== progress.askMessageId) return progress;
  const entries = state?.items ?? (raw as Record<string, StoredAnsweredDecision>);

  for (let i = 0; i < card.items.length; i++) {
    const stored = entries[i];
    const revision = state?.revisions?.[i] ?? stored?.answeredAt;
    if (!stored && !revision) continue;
    const expectedHash = hashDecisionItem(card.items[i]);
    if (stored?.itemHash && stored.itemHash !== expectedHash) continue;
    // A held item has no stored answer hash. Bind its revision to the same
    // question and proposal when a collector refreshes the card.
    if (previousItems !== card.items && (!previousItems[i] || hashDecisionItem(previousItems[i]) !== expectedHash)) continue;
    if (typeof revision === 'string' && revision) progress.revisions[i] = revision;
    if (!stored || typeof stored !== 'object') {
      if (Array.isArray(state?.legacyPending) && state.legacyPending.includes(i)) {
        (progress.legacyPending ??= []).push(i);
      }
      continue;
    }
    progress.items[i] = {
      ...stored,
      itemHash: expectedHash,
      itemNumber: card.items[i].itemNumber ?? i + 1,
    };
  }
  return progress;
}

export function extractValidAnsweredDecisions(
  card: Pick<InboxCard, 'askMessageId' | 'items' | 'metadata'>
): Record<string, StoredAnsweredDecision> {
  return extractDecisionProgress(card).items;
}

export function isDecisionItemSensitive(
  item: Pick<NeedsOperatorItem, 'ask' | 'context' | 'defaultAction'>
): boolean {
  const classified = inferCardKindAndPriority(
    'NEEDS YOU',
    [item.ask, item.context, item.defaultAction].filter(Boolean).join('\n'),
    false
  );
  return classified.kind === 'auth_grant' || classified.kind === 'outbound_draft';
}

// Keep the original item indices for subsequent decisions and stale-ask checks.
export function remainingDecisionSummary(card: InboxCard) {
  const { items: answered, revisions } = extractDecisionProgress(card);
  // Reopening the last answer must also restore the first ask and full count.
  if (!Object.keys(answered).length && !Object.keys(revisions).length && card.remainingCount === undefined) return null;
  const remaining = card.items.filter((_, i) => !answered[String(i)]);
  const first = remaining[0];
  const earliest = remaining.filter((item) => item.deadlineAt && Number.isFinite(Date.parse(item.deadlineAt)))
    .sort((a, b) => Date.parse(a.deadlineAt!) - Date.parse(b.deadlineAt!))[0];
  const priorities = remaining.map((item) => inferCardKindAndPriority(
    'NEEDS YOU', [item.ask, item.context, item.defaultAction].join(' '), false
  ).priority);
  const priority: Priority = priorities.includes('urgent') || (earliest && Date.parse(earliest.deadlineAt!) <= Date.now())
    ? 'urgent' : priorities.includes('high') ? 'high' : 'normal';
  const defaults = remaining.flatMap((item) => {
    const action = item.hasDefault && proposedDefaultAction(item.defaultAction);
    return action ? [remaining.length === 1 ? action : item.itemNumber + '. ' + action] : [];
  });
  const summary = first?.ask ?? 'All decisions answered';
  return {
    title: (card.threadTitle ? card.threadTitle + ': ' : '') + summary.slice(0, 90),
    summary,
    recommendedDefault: defaults.join(' | ') || null,
    dueAt: earliest?.deadlineAt ?? null,
    defaultDeadlinePkt: earliest ? earliest.deadlinePkt : first?.deadlinePkt ?? null,
    remainingCount: remaining.length,
    priority,
    basePriority: priority,
  };
}

function unversionedSelection(payload: DecisionRequestPayload, selection: DecisionSelectionInput) {
  return !payload.clientRequestId && selection.expectedPriorAnsweredAt === undefined &&
    selection.expectedItemHash === undefined;
}

/** Apply only the selected indices, preserving other answers that arrived during dispatch. */
export function mergeDecisionProgress(
  card: InboxCard,
  payload: DecisionRequestPayload,
  current: DecisionProgress,
  selected: Pick<DecisionProgress, 'items' | 'revisions'>
): Pick<DecisionCompositionResult, 'allResolved' | 'nextAnsweredDecisions'> {
  const items = { ...current.items };
  const revisions = { ...current.revisions };
  const legacyPending = new Set(current.legacyPending);
  for (const selection of payload.decisions ?? []) {
    const { index } = selection;
    revisions[index] = selected.revisions[index];
    if (selected.items[index]) items[index] = selected.items[index];
    else delete items[index]; // Deferred or waiting for the operator.
    // Only an entirely unversioned, never-answered flow can stay in legacy mode.
    if (!items[index] && unversionedSelection(payload, selection) &&
        (!current.revisions[index] || legacyPending.has(index))) {
      legacyPending.add(index);
    } else legacyPending.delete(index);
  }
  // Validation already requires a note or attachment when there are no items.
  return {
    allResolved: payload.markDone !== false && card.items.every((_, index) => Boolean(items[index])),
    nextAnsweredDecisions: {
      askMessageId: card.askMessageId ?? null, items, revisions,
      ...(legacyPending.size ? { legacyPending: [...legacyPending].sort((a, b) => a - b) } : {}),
    },
  };
}

export function validateAndComposeDecisions(
  card: InboxCard,
  payload: DecisionRequestPayload,
  uploadsDir: string
): DecisionCompositionResult | DecisionCompositionError {
  const note = (payload.note ?? '').trim();
  const rawAttachments = payload.attachments ?? [];
  const lane = payload.lane ?? null;

  // Reject stale ask versions BEFORE any dispatch when the client supplies expectedAskMessageId
  if (
    payload.expectedAskMessageId !== undefined &&
    (card.askMessageId ?? null) !== (payload.expectedAskMessageId ?? null)
  ) {
    return {
      ok: false,
      status: 409,
      error: 'This card updated with a newer ask; refresh and review before confirming.',
    };
  }

  // Validate and resolve canonical paths inside uploadsDir (never dispatch caller-supplied raw strings)
  const canonicalAttachmentPaths: string[] = [];
  for (const att of rawAttachments) {
    const canonical = resolveUploadedAttachmentPath(att.path, uploadsDir);
    if (!canonical) {
      return {
        ok: false,
        status: 400,
        error: 'Attachment path must be a valid uploaded file',
      };
    }
    canonicalAttachmentPaths.push(canonical);
  }

  const seenIndices = new Set<number>();
  const decisions = payload.decisions ?? [];
  const previous = extractDecisionProgress(card);
  let answeredAtMs = Date.now();
  for (const d of decisions) {
    if (!Number.isInteger(d.index) || d.index < 0 || d.index >= card.items.length) {
      return {
        ok: false,
        status: 400,
        error: `Decision index ${d.index} is out of range`,
      };
    }
    if (seenIndices.has(d.index)) {
      return {
        ok: false,
        status: 400,
        error: `Duplicate decision for item ${d.index + 1}`,
      };
    }
    seenIndices.add(d.index);

    const item = card.items[d.index];
    const itemNum = item.itemNumber ?? d.index + 1;
    const revision = previous.revisions[d.index] ?? null;
    if (revision !== (d.expectedPriorAnsweredAt ?? null) &&
        !(previous.legacyPending?.includes(d.index) && unversionedSelection(payload, d))) {
      return staleDecisionError(itemNum);
    }
    // An intentional change needs a fresh version even in the same clock tick.
    if (revision) {
      const previousMs = Date.parse(revision);
      if (previousMs >= answeredAtMs) answeredAtMs = previousMs + 1;
    }
    const defaultInfo = classifyDefaultAction(item.defaultAction, item.ask + ' ' + (item.context ?? ''));
    const hasRealDefault = Boolean(item.hasDefault && defaultInfo.hasDefault);
    if (d.choice === 'approve' && !hasRealDefault && requiresExplicitAnswer(item.ask)) {
      return {
        ok: false,
        status: 400,
        error: `Item ${itemNum} needs an explicit answer. Use Override to provide one or Defer to leave it open.`,
      };
    }
    const sensitiveItem = isDecisionItemSensitive(item);
    const effectiveReversible = Boolean(item.reversible) && defaultInfo.reversible;

    const sensitiveCard = card.kind === 'outbound_draft' || card.kind === 'auth_grant';
    const requiresOperator = sensitiveItem || (sensitiveCard && !card.items.some(isDecisionItemSensitive));
    if (d.awaitOperator) {
      // This sends a fixed wait instruction, never a grant or an outbound default.
      if (!requiresOperator || d.choice !== 'approve' || d.expectedDefaultAction !== '' ||
          payload.expectedAskMessageId === undefined) {
        return { ok: false, status: 409, error: `Review the operator action for item ${itemNum}.` };
      }
    } else if (d.choice === 'default' || d.choice === 'approve') {
      if (requiresOperator) {
        return {
          ok: false,
          status: 400,
          error: `Item ${itemNum} requires explicit operator action (outbound message or auth grant).`,
        };
      }
      if (!hasRealDefault && d.choice === 'default') {
        return { ok: false, status: 400, error: `Item ${itemNum} has no proposed default.` };
      }
      if (d.choice === 'default' && !effectiveReversible) {
        return {
          ok: false,
          status: 400,
          error: `Item ${itemNum} is irreversible and requires explicit approval or override.`,
        };
      }
      if (d.choice === 'approve' && !hasRealDefault) {
        // An explicit empty proposal distinguishes a staged approval of the ask
        // from accepting a concrete default that disappeared before Send.
        if (d.expectedDefaultAction !== '' || payload.expectedAskMessageId === undefined) {
          return { ok: false, status: 409, error: `Review item ${itemNum} before approving this ask.` };
        }
      } else if (d.choice === 'approve') {
        const expectedDef = (d.expectedDefaultAction ?? '').trim();
        if (!expectedDef) {
          return {
            ok: false,
            status: 400,
            error: `Item ${itemNum} approval must confirm the exact proposed default action.`,
          };
        }
        if (expectedDef !== item.defaultAction.trim()) {
          return {
            ok: false,
            status: 409,
            error: `Item ${itemNum} proposed default changed since you viewed it; review before approving.`,
          };
        }
      } else if (
        d.expectedDefaultAction !== undefined &&
        d.expectedDefaultAction.trim() !== item.defaultAction.trim()
      ) {
        return {
          ok: false,
          status: 409,
          error: `Item ${itemNum} proposed default changed since you viewed it.`,
        };
      }
    }

    if (d.expectedItemHash !== undefined && d.expectedItemHash !== hashDecisionItem(item)) {
      return {
        ok: false,
        status: 409,
        error: `Item ${itemNum} changed since you viewed it; refresh before dispatching.`,
      };
    }

    if (d.choice === 'override' && !(d.overrideText ?? '').trim()) {
      return {
        ok: false,
        status: 400,
        error: `Item ${itemNum} override requires a non-empty response.`,
      };
    }
  }

  if (decisions.length === 0 && !note && canonicalAttachmentPaths.length === 0) {
    return {
      ok: false,
      status: 400,
      error: 'Select at least one decision or enter a reply note.',
    };
  }

  const sortedDecisions = decisions.slice().sort((a, b) => a.index - b.index);
  const nowIso = new Date(answeredAtMs).toISOString();
  const selected: Pick<DecisionProgress, 'items' | 'revisions'> = { items: {}, revisions: {} };

  const summaryLines: string[] = [];
  const multi = card.items.length > 1;

  for (const d of sortedDecisions) {
    const item = card.items[d.index];
    const itemNum = item.itemNumber ?? d.index + 1;
    const numPrefix = multi ? `${itemNum}. ` : '';
    let line = '';
    let storedText = '';

    if (d.awaitOperator) {
      line = `${numPrefix}I approve the plan. Wait for me to complete this step.`;
    } else if (d.choice === 'default') {
      storedText = item.defaultAction.trim();
      line = multi
        ? `${numPrefix}Default: ${storedText}`
        : `Go with your default: ${storedText}`;
    } else if (d.choice === 'approve') {
      storedText = d.expectedDefaultAction?.trim() || 'Approved. Please proceed.';
      line = d.expectedDefaultAction ? `${numPrefix}Approved: ${storedText}` : `${numPrefix}${storedText}`;
    } else if (d.choice === 'override') {
      storedText = (d.overrideText ?? '').trim();
      line = multi ? `${numPrefix}Override: ${storedText}` : storedText;
    } else if (d.choice === 'done') {
      storedText = 'Completed.';
      line = `${numPrefix}${storedText}`;
    } else if (d.choice === 'hold') {
      storedText = 'Defer for now. Do not act on this yet.';
      line = `${numPrefix}${storedText}`;
    }

    if (line) summaryLines.push(line);

    selected.revisions[d.index] = nowIso;
    if (d.choice !== 'hold' && !d.awaitOperator) {
      selected.items[d.index] = {
        choice: d.choice,
        text: storedText,
        answeredAt: nowIso,
        itemHash: hashDecisionItem(item),
        itemNumber: itemNum,
      };
    }
  }

  const sections: string[] = [];
  if (lane) {
    sections.push(`${lane} lane`);
  }
  if (summaryLines.length > 0) {
    sections.push(summaryLines.join('\n'));
  }
  if (note) {
    sections.push(note);
  }
  if (canonicalAttachmentPaths.length > 0) {
    sections.push(`Attached files:\n${canonicalAttachmentPaths.map((p) => `- ${p}`).join('\n')}`);
  }

  const message = sections.join('\n\n').trim();
  return {
    ok: true,
    message,
    ...mergeDecisionProgress(card, payload, previous, selected),
    summaryLines,
  };
}
