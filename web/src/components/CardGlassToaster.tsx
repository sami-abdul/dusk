import { ArrowRight } from 'lucide-react';
import {
  GlassToast,
  GlassToastAction,
  GlassToastClose,
  GlassToastDescription,
  GlassToaster,
  GlassToastTitle,
  toast,
  type GlassToasterProps,
} from '@/components/liquid-glass/glass-toast';
import { extractCardToastData } from '@/lib/cardToast';

export interface CardGlassToasterProps extends Omit<GlassToasterProps, 'children'> {
  /** Navigates straight to the referenced card (switching workspace/tab if needed). */
  onJumpToCard: (cardId: string) => void;
}

/**
 * Composes around the stock `<GlassToaster />` without modifying `liquid-glass/glass-toast.tsx`.
 * Any toast emitted with `cardToast(...)` or `{ data: { cardId, cardTitle } }` gets a clickable
 * "Open card" button that jumps straight to that card, even alongside an `Undo` action.
 */
export function CardGlassToaster({ onJumpToCard, ...props }: CardGlassToasterProps) {
  return (
    <GlassToaster {...props}>
      {(item) => {
        const cardLink = extractCardToastData(item.data);
        return (
          <GlassToast>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5 py-0.5">
              <GlassToastTitle />
              <GlassToastDescription />
              {cardLink && (
                <button
                  type="button"
                  data-glass-pick=""
                  data-toast-open-card={cardLink.cardId}
                  title={cardLink.cardTitle ? `Open card: ${cardLink.cardTitle}` : 'Open card'}
                  onClick={() => {
                    onJumpToCard(cardLink.cardId);
                    toast.dismiss(item.id);
                  }}
                  className="mt-1 inline-flex w-fit cursor-pointer items-center gap-1 rounded-md text-[12px] leading-4 font-semibold opacity-85 underline-offset-2 transition-opacity hover:opacity-100 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)]"
                >
                  <span>Open card</span>
                  <ArrowRight className="size-3 shrink-0" aria-hidden />
                </button>
              )}
            </div>
            {item.cancel && (
              <GlassToastClose action={item.cancel.onCancel}>{item.cancel.label}</GlassToastClose>
            )}
            <GlassToastAction />
          </GlassToast>
        );
      }}
    </GlassToaster>
  );
}
