import type { ReactNode } from 'react';
import type { ToastOptions } from '@ui-sdk/react/toast';
import { toast } from '@/components/liquid-glass/glass-toast';
import type { InboxCard } from './types';

/**
 * Payload stored on `toast(..., { data })` so `<CardGlassToaster />` can render a
 * clickable "Open card" jump button alongside any Undo action without modifying
 * stock `liquid-glass/glass-toast.tsx`.
 */
export interface CardToastLinkData {
  cardId: string;
  cardTitle?: string;
}

export type CardToastOptions = Omit<ToastOptions<ReactNode>, 'data'> & {
  cardId: string;
  cardTitle?: string;
  /** Optional additional metadata merged alongside `cardId` / `cardTitle`. */
  data?: Record<string, unknown>;
};

/** Convenience helper to build the card link fields from an `InboxCard`. */
export function cardToastRef(
  card: Pick<InboxCard, 'id' | 'title' | 'summary'>
): CardToastLinkData {
  const title = card.title?.trim() || card.summary?.trim() || undefined;
  return { cardId: card.id, cardTitle: title };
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
  const trimmedId = cardId.trim();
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
  return { cardId, cardTitle };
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
