import type { ReactNode } from 'react';
import { ALL_ANSWERED, RUN_STOPPED } from '@dusk/shared';
import { isFlowCard } from '@dusk/shared/flow';
import { approvalOf } from '@dusk/shared/t3-approvals';
import type { ToastOptions } from '@ui-sdk/react/toast';
import { toast } from '@/components/liquid-glass/glass-toast';
import { cardHeadline } from './card-kinds';
import { isStandIn } from './finished-card';
import type { InboxCard } from './types';

/**
 * Payload stored on `toast(..., { data })` so `<CardGlassToaster />` can name the card and open it
 * when the name is pressed, without modifying stock `liquid-glass/glass-toast.tsx`.
 */
export interface CardToastLinkData {
  cardId: string;
  cardTitle?: string;
  /** The name is shown as it was written, and no mark in it is read. */
  exact?: boolean;
  offer?: ToastOffer;
}

/** What a person may want to do next, as a button of its own beside Undo. */
export interface ToastOffer {
  label: string;
  /** The button waits for what this returns. */
  onPress: () => unknown;
}

export type CardToastOptions = Omit<ToastOptions<ReactNode>, 'data'> & {
  cardId: string;
  cardTitle?: string;
  /** Optional additional metadata merged alongside `cardId` / `cardTitle`. */
  data?: Record<string, unknown>;
};

/** What the server calls a card that has no words of its own: how its thread or the card stands. An earlier version said "Run failed". */
const STATE = new RegExp(`^(${RUN_STOPPED}(: .+)?|${ALL_ANSWERED}|Run failed|(Reply|Sign-in|Approval) requested|(Input requested|Review .+) in T3)$`);

/**
 * The card a toast is about, under the headline its row in the list has. Where that is only a state, as "The
 * run stopped", the thread names the card: under "Reply sent to Laptop" it would read as what became of the reply.
 * An approval has the same headline as many others.
 */
export function cardToastRef(
  card: Pick<InboxCard, 'id' | 'title' | 'summary'> & Partial<InboxCard>
): CardToastLinkData {
  const { kind, source, metadata, threadTitle } = card;
  const headline = (kind && source && metadata ? cardHeadline({ ...card, kind, source, metadata }) : card.summary)?.trim();
  const isPlain = headline && (STATE.test(headline) || (metadata && approvalOf({ metadata })));
  const name = (isPlain && threadTitle?.trim()) || headline || card.title?.trim();
  return { cardId: card.id, cardTitle: name || undefined, ...(isFlowCard(card) && { exact: true }) };
}

/**
 * Pure builder that attaches `{ cardId, cardTitle }` into `ToastOptions.data`
 * while preserving every other option (including `action` for Undo, `description`,
 * `cancel`, `duration`, etc.).
 */
export function buildCardToastOptions(
  options: CardToastOptions
): ToastOptions<ReactNode> {
  const { cardId, cardTitle, data, ...rest } = options;
  // Nothing opens under the ID of a card that stands for finished work or for a question of Flow
  const trimmedId = isStandIn(cardId) ? '' : cardId.trim();
  const trimmedTitle = cardTitle?.trim() || undefined;
  return {
    ...rest,
    data: {
      ...(data ?? {}),
      ...(trimmedId ? { cardId: trimmedId } : {}),
      ...(trimmedTitle ? { cardTitle: trimmedTitle } : {}),
    },
  };
}

/**
 * Safely extracts `{ cardId, cardTitle }` from `GlassToastData.data`.
 * Returns `null` for non-card toasts (e.g. "Synced live state").
 */
export function extractCardToastData(data: unknown): CardToastLinkData | null {
  if (!data || typeof data !== 'object') return null;
  const record = data as Record<string, unknown>;
  if (typeof record.cardId !== 'string') return null;
  const cardId = record.cardId.trim();
  if (!cardId) return null;
  const cardTitle =
    typeof record.cardTitle === 'string' && record.cardTitle.trim()
      ? record.cardTitle.trim()
      : undefined;
  return { cardId, cardTitle, exact: record.exact === true || undefined, offer: record.offer as ToastOffer | undefined };
}

type CardToastFn = ((message: ReactNode, options: CardToastOptions) => string) & {
  success: (message: ReactNode, options: CardToastOptions) => string;
  error: (message: ReactNode, options: CardToastOptions) => string;
  warning: (message: ReactNode, options: CardToastOptions) => string;
  info: (message: ReactNode, options: CardToastOptions) => string;
  loading: (message: ReactNode, options: CardToastOptions) => string;
  dismiss: typeof toast.dismiss;
};

const cardToastImpl = ((message: ReactNode, options: CardToastOptions) =>
  toast(message, buildCardToastOptions(options))) as CardToastFn;

cardToastImpl.success = (message, options) =>
  toast.success(message, buildCardToastOptions(options));

cardToastImpl.error = (message, options) =>
  toast.error(message, buildCardToastOptions(options));

cardToastImpl.warning = (message, options) =>
  toast.warning(message, buildCardToastOptions(options));

cardToastImpl.info = (message, options) =>
  toast.info(message, buildCardToastOptions(options));

cardToastImpl.loading = (message, options) =>
  toast.loading(message, buildCardToastOptions(options));

cardToastImpl.dismiss = toast.dismiss;

/**
 * Drop-in replacement for `toast` on every card-scoped notification
 * (Answer sent, Reply sent, Default accepted, Card snoozed, Marked done,
 * Moved to tomorrow, Reply not sent, etc.).
 */
export const cardToast: CardToastFn = cardToastImpl;
