import { ArrowRight } from 'lucide-react';
import type { Ref } from 'react';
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
import { useVisualViewport } from '@/hooks/useVisualViewport';
import { extractCardToastData } from '@/lib/cardToast';

export interface CardGlassToasterProps extends Omit<GlassToasterProps, 'children'> {
  /** Navigates straight to the referenced card (switching workspace/tab if needed). */
  onJumpToCard: (cardId: string) => void;
  /** The card on the screen. A toast about it needs no way there. */
  openCardId?: string | null;
  /** Gets what the newest toast says and its buttons, to measure how much room they take. */
  frontRef?: Ref<HTMLDivElement>;
}

/**
 * Composes around the stock `<GlassToaster />` without modifying `liquid-glass/glass-toast.tsx`.
 * Any toast emitted with `cardToast(...)` or `{ data: { cardId, cardTitle } }` gets a clickable
 * "Open card" button that jumps straight to that card, even alongside an `Undo` action.
 *
 * The page stays as it is while a toast arrives. `gather` would bend a picture of it around the
 * toast, which shows an old list over the new one for a second.
 */
export function CardGlassToaster({ onJumpToCard, openCardId, frontRef, offset = 16, ...props }: CardGlassToasterProps) {
  // An iPhone pushes the page up under its keyboard. Notices at the top stay on what is seen of it.
  const pushed = useVisualViewport(props.side === 'top')?.top ?? 0;
  return (
    <GlassToaster gather={false} offset={offset + pushed} {...props}>
      {(item, { index, leaving }) => {
        const cardLink = extractCardToastData(item.data);
        return (
          <GlassToast className="pointer-coarse:[&>button]:after:absolute pointer-coarse:[&>button]:after:-inset-[11px]">
            {/* The buttons stand beside the words, and under them where that leaves too little room. */}
            <div ref={index === 0 && !leaving ? frontRef : undefined} className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5">
              <div className="flex min-w-0 grow basis-40 flex-col gap-0.5 py-0.5 wrap-anywhere">
                <GlassToastTitle />
                <GlassToastDescription />
                {cardLink && cardLink.cardId !== openCardId && (
                  <button
                    type="button"
                    data-glass-pick=""
                    data-toast-open-card={cardLink.cardId}
                    title={cardLink.cardTitle ? `Open card: ${cardLink.cardTitle}` : 'Open card'}
                    onClick={() => {
                      onJumpToCard(cardLink.cardId);
                      toast.dismiss(item.id);
                    }}
                    className="relative mt-1 inline-flex w-fit cursor-pointer items-center gap-1 rounded-md text-[12px] leading-4 font-semibold opacity-85 underline-offset-2 transition-opacity hover:opacity-100 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)] pointer-coarse:after:absolute pointer-coarse:after:-inset-x-2 pointer-coarse:after:-inset-y-3.5"
                  >
                    <span>Open card</span>
                    <ArrowRight className="size-3 shrink-0" aria-hidden />
                  </button>
                )}
              </div>
              {item.cancel && (
                <GlassToastClose action={item.cancel.onCancel} className="pointer-coarse:h-11">{item.cancel.label}</GlassToastClose>
              )}
              <GlassToastAction className="pointer-coarse:h-11" />
            </div>
          </GlassToast>
        );
      }}
    </GlassToaster>
  );
}
