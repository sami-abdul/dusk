import type { ThreadMessageItem } from '@/lib/types';

export function isOperatorTurn(item: ThreadMessageItem): boolean {
  return item.role === 'user' && (item.createdBy === 'user' || item.sentByOperator === true);
}

/** A reply with files and no words still needs a line for the agent to read. */
export const FILES_ONLY_MESSAGE = 'See the attached files.';

const squash = (value: string): string => value.replace(/\s+/g, ' ').trim();

/** The line of an outgoing message that is easiest to recognise again in the thread. */
export function replyNeedle(message: string): string {
  const lines = message
    .replace(/^\[Re: [^\n]+\]\r?\n\r?\n/i, '')
    .split('\n')
    .map(squash)
    .filter((line) => line && !/^(min|max) lane$/.test(line) && line !== 'Attached files:');
  const longest = lines.reduce((best, line) => (line.length > best.length ? line : best), '');
  return longest.slice(0, 120);
}

function basenameOf(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? filePath;
}

function stripEnvelopeForMatch(message: string): string {
  const lines = message
    .replace(/^\[Re: [^\n]+\]\r?\n\r?\n/i, '')
    .split('\n')
    .map(squash)
    .filter(Boolean);
  const kept: string[] = [];
  let inAttachments = false;
  for (const line of lines) {
    if (/^(?:min|max)\s+lane$/i.test(line)) continue;
    if (/^Attached files:$/i.test(line)) {
      inAttachments = true;
      continue;
    }
    if (inAttachments && line.startsWith('- ')) continue;
    inAttachments = false;
    kept.push(line);
  }
  return kept.join('\n').trim();
}

/**
 * Verifies whether a user turn in the thread matches a timed-out outgoing send.
 * - When attachments are present, every uploaded attachment basename must appear in the thread
 *   message (works even when the server resolves a symlinked uploads path, and prevents files-only
 *   replies from matching unrelated attachments).
 * - Compare the entire body after removing the context, lane and attachment envelope.
 *   An isolated word in a longer unrelated turn must never verify a short answer.
 */
export function matchesOutgoingMessage(
  threadMessageText: string,
  outgoingText: string,
  _needle: string,
  attachments: string[] = []
): boolean {
  const msgSq = squash(threadMessageText);
  const outSq = squash(outgoingText);
  if (!msgSq || !outSq) return false;

  if (attachments.length > 0) {
    for (const att of attachments) {
      const base = basenameOf(att);
      if (!base || !threadMessageText.includes(base)) return false;
    }
  }

  if (msgSq === outSq) return true;

  const coreMsgSq = squash(stripEnvelopeForMatch(threadMessageText));
  const coreOutSq = squash(stripEnvelopeForMatch(outgoingText));
  if (!coreOutSq) {
    return attachments.length > 0 && coreMsgSq === '';
  }
  return coreMsgSq === coreOutSq;
}

interface DeliveryAttempt {
  expectedAskMessageId: string | null;
  clientRequestId?: string;
  messageId?: string | null;
  startedAt: number;
  preSendMessageIds?: string[];
  outgoing: string;
  needle: string;
  attachments: string[];
}

/** An uncertain POST needs positive attribution. A fresh copy of the same words is insufficient. */
export function matchesDelivery(
  turn: ThreadMessageItem,
  cardId: string,
  attempt: DeliveryAttempt,
  confirmed = false
): boolean {
  if (!isOperatorTurn(turn) || attempt.preSendMessageIds?.includes(turn.id)) return false;
  if (turn.dispatchedCardId && turn.dispatchedCardId !== cardId) return false;
  if (turn.dispatchedAskMessageId && turn.dispatchedAskMessageId !== attempt.expectedAskMessageId) return false;
  if (turn.dispatchedRequestId && turn.dispatchedRequestId !== attempt.clientRequestId) return false;
  if (attempt.messageId) return turn.id === attempt.messageId;
  if (turn.dispatchedRequestId && turn.dispatchedCardId === cardId) return true;
  // Older receipts lack a request ID. Only a successful POST may fall back to an
  // unattributed native user turn. Verify always requires the original card.
  if (!confirmed && turn.dispatchedCardId !== cardId) return false;
  const at = Date.parse(turn.createdAt);
  if (!Number.isFinite(at) || at < attempt.startedAt || at > attempt.startedAt + 10 * 60_000) return false;
  return matchesOutgoingMessage(turn.text, attempt.outgoing, attempt.needle, attempt.attachments);
}
