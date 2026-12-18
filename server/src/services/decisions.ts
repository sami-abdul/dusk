import type { InboxCard } from '../types.js';
import { isPathInsideUploadsDir } from './media.js';

export type DecisionChoice = 'default' | 'approve' | 'override' | 'hold' | 'done';

export interface DecisionSelectionInput {
  index: number;
  choice: DecisionChoice;
  overrideText?: string;
}

export interface DecisionRequestPayload {
  decisions: DecisionSelectionInput[];
  note?: string;
  lane?: 'min' | 'max' | null;
  attachments?: { path: string }[];
  markDone?: boolean;
}

export interface StoredAnsweredDecision {
  choice: DecisionChoice;
  text: string;
  answeredAt: string;
}

export interface DecisionCompositionResult {
  ok: true;
  message: string;
  allResolved: boolean;
  nextAnsweredDecisions: Record<string, StoredAnsweredDecision>;
  summaryLines: string[];
}

export interface DecisionCompositionError {
  ok: false;
  status: 400;
  error: string;
}

export function validateAndComposeDecisions(
  card: InboxCard,
  payload: DecisionRequestPayload,
  uploadsDir: string
): DecisionCompositionResult | DecisionCompositionError {
  const note = (payload.note ?? '').trim();
  const attachments = payload.attachments ?? [];
  const lane = payload.lane ?? null;

  for (const att of attachments) {
    if (!isPathInsideUploadsDir(att.path, uploadsDir)) {
      return {
        ok: false,
        status: 400,
        error: 'Attachment path must be a valid uploaded file',
      };
    }
  }

  const seenIndices = new Set<number>();
  const decisions = payload.decisions ?? [];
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
    const hasRealDefault = Boolean(item.hasDefault && item.defaultAction.trim().length > 0);

    if (d.choice === 'default' || d.choice === 'approve') {
      if (card.kind === 'outbound_draft' || card.kind === 'auth_grant') {
        return {
          ok: false,
          status: 400,
          error: 'Outbound drafts and auth grants require explicit operator action.',
        };
      }
      if (!hasRealDefault) {
        return {
          ok: false,
          status: 400,
          error: `Item ${d.index + 1} has no proposed default; send an explicit override instead.`,
        };
      }
      if (d.choice === 'default' && !item.reversible) {
        return {
          ok: false,
          status: 400,
          error: `Item ${d.index + 1} is irreversible and requires explicit approval or override.`,
        };
      }
    }

    if (d.choice === 'override' && !(d.overrideText ?? '').trim()) {
      return {
        ok: false,
        status: 400,
        error: `Item ${d.index + 1} override requires a non-empty response.`,
      };
    }
  }

  if (decisions.length === 0 && !note && attachments.length === 0) {
    return {
      ok: false,
      status: 400,
      error: 'Select at least one decision or enter a reply note.',
    };
  }

  const sortedDecisions = decisions.slice().sort((a, b) => a.index - b.index);
  const nowIso = new Date().toISOString();
  const prevAnswered =
    card.metadata &&
    typeof card.metadata.answeredDecisions === 'object' &&
    card.metadata.answeredDecisions !== null
      ? { ...(card.metadata.answeredDecisions as Record<string, StoredAnsweredDecision>) }
      : {};

  const summaryLines: string[] = [];
  const multi = card.items.length > 1;

  for (const d of sortedDecisions) {
    const item = card.items[d.index];
    const numPrefix = multi ? `${d.index + 1}. ` : '';
    let line = '';
    let storedText = '';

    if (d.choice === 'default') {
      storedText = item.defaultAction.trim();
      line = multi
        ? `${numPrefix}Default: ${storedText}`
        : `Go with your default: ${storedText}`;
    } else if (d.choice === 'approve') {
      storedText = item.defaultAction.trim();
      line = multi
        ? `${numPrefix}Approved: ${storedText}`
        : `Approved: ${storedText}`;
    } else if (d.choice === 'override') {
      storedText = (d.overrideText ?? '').trim();
      line = multi ? `${numPrefix}Override: ${storedText}` : storedText;
    } else if (d.choice === 'done') {
      storedText = 'Done on my side.';
      line = multi ? `${numPrefix}Done on my side.` : 'Done on my side.';
    } else if (d.choice === 'hold') {
      storedText = 'Hold on this for now.';
      line = multi ? `${numPrefix}Hold. Do not act on this yet.` : 'Hold on this for now.';
    }

    if (line) summaryLines.push(line);

    if (d.choice === 'hold') {
      delete prevAnswered[String(d.index)];
    } else {
      prevAnswered[String(d.index)] = {
        choice: d.choice,
        text: storedText,
        answeredAt: nowIso,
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
  if (attachments.length > 0) {
    sections.push(`Attached files:\n${attachments.map((a) => `- ${a.path}`).join('\n')}`);
  }

  const message = sections.join('\n\n').trim();
  const hasHold = sortedDecisions.some((d) => d.choice === 'hold');
  const everyItemAnswered =
    card.items.length === 0
      ? Boolean(note || attachments.length > 0)
      : card.items.every((_it, idx) => Boolean(prevAnswered[String(idx)]));
  const allResolved = !hasHold && everyItemAnswered && payload.markDone !== false;

  return {
    ok: true,
    message,
    allResolved,
    nextAnsweredDecisions: prevAnswered,
    summaryLines,
  };
}
