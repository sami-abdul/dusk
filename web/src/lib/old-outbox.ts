import { BRAND } from '@dusk/shared/brand';
import type { DecisionSelection, ReplyAttachment } from './api';
import { outgoing, putBack } from './outgoing';

/** Where a window kept, before `outgoing.ts`, what had not gone to the T3 of this computer. */
const KEY = 'command-inbox:outbox:v1';

interface OldMessage {
  id: string;
  createdAt: string;
  delivery: 'queued' | 'sending' | 'failed';
  timedOut: boolean;
  outgoingText: string;
  payload: {
    text: string;
    expectedAskMessageId: string | null;
    lane: 'min' | 'max' | null;
    attachments: ReplyAttachment[];
    decisions?: DecisionSelection[];
    itemNumbers?: number[];
    clientRequestId?: string;
  };
}

function takeOver(cardId: string, { id, createdAt, delivery, timedOut, outgoingText, payload }: OldMessage): void {
  const { text, expectedAskMessageId, lane, attachments, decisions = [], itemNumbers, clientRequestId } = payload;
  const about = { expectedAskMessageId, lane, attachments };
  const mayHaveArrived = timedOut || delivery === 'sending';
  const pressedAt = Date.parse(createdAt) || 0;
  const at = Math.max(pressedAt, (outgoing().at(-1)?.at ?? 0) + 1);
  putBack({
    id: clientRequestId ?? id,
    cardId,
    title: '',
    machine: null,
    ask: `${expectedAskMessageId ?? ''}/`,
    at,
    ...(pressedAt > 0 && at > pressedAt && { pressedAt }),
    text: outgoingText,
    draft: JSON.stringify({ askMessageId: expectedAskMessageId, note: text, numbers: itemNumbers }),
    request: decisions.length > 0 ? { to: 'decide', options: { ...about, decisions } } : { to: 'reply', message: text, options: about },
    tries: 1,
    nextAt: 0,
    stopped: true,
    mayHaveArrived,
    reason: `${BRAND.name} was updated before ${mayHaveArrived ? 'T3 confirmed it' : 'it went out'}.`,
  });
}

/**
 * Takes over what a window had not sent when it got this version. It does not say which words of the card it
 * was for, so none of it goes out by itself: it waits under its conversation, to be edited, copied or removed.
 */
export function takeOverOldOutbox(): void {
  try {
    const old = window.sessionStorage.getItem(KEY);
    if (!old) return;
    // First of all, or what the person removed would come back with the next reload.
    window.sessionStorage.removeItem(KEY);
    const { itemsByCard } = JSON.parse(old) as { itemsByCard: Record<string, OldMessage[]> };
    for (const [cardId, messages] of Object.entries(itemsByCard)) {
      for (const message of Array.isArray(messages) ? messages : []) {
        try {
          takeOver(cardId, message);
        } catch {
          // One that cannot be read keeps none of the others back.
        }
      }
    }
  } catch {
    // A browser that blocks its storage has nothing from before.
  }
}
