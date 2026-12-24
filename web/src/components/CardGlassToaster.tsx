import type { MouseEvent, Ref } from 'react';
import { InlineMarkdown } from '@/components/MarkdownText';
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
import { takesBackNext } from '@/lib/card-moves';
import { extractCardToastData } from '@/lib/cardToast';
import { KeyCap } from '@/lib/key-cap';

export interface CardGlassToasterProps extends Omit<GlassToasterProps, 'children'> {
  /** Navigates straight to the referenced card (switching workspace/tab if needed). */
  onJumpToCard: (cardId: string) => void;
  /** Gets what the newest toast says and its buttons, to measure how much room they take. */
  frontRef?: Ref<HTMLDivElement>;
}

/** Notices do not end while one of them has the focus, so a press on a button there gives it up. */
const giveUpFocus = (event: MouseEvent<HTMLElement>) => event.currentTarget.blur();

/**
 * Composes around the stock `<GlassToaster />` without modifying `liquid-glass/glass-toast.tsx`.
 * A toast emitted with `cardToast(...)` or `{ data: { cardId, cardTitle } }` names its card, and the
 * name opens it. The name stands in the description, so a screen reader hears it with the title.
 *
 * The page stays as it is while a toast arrives. `gather` would bend a picture of it around the
 * toast, which shows an old list over the new one for a second.
 */
export function CardGlassToaster({ onJumpToCard, frontRef, ...props }: CardGlassToasterProps) {
  return (
    <GlassToaster gather={false} {...props}>
      {(item, { index, leaving }) => {
        const card = extractCardToastData(item.data);
        const withKey = takesBackNext(item.id);
        return (
          // A press with the mouse leaves the focus where it was, for example in the text that a person writes.
          <GlassToast onMouseDown={(event) => event.preventDefault()}>
            {/* The buttons stand beside the words, and under them where that leaves too little room. */}
            <div ref={index === 0 && !leaving ? frontRef : undefined} className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5">
              <div className="flex min-w-0 grow basis-40 flex-col gap-0.5 py-0.5 wrap-anywhere">
                <GlassToastTitle />
                {card ? (
                  <GlassToastDescription className="flex flex-col items-start gap-0.5 opacity-100!">
                    <button
                      type="button"
                      data-glass-pick=""
                      data-toast-open-card={card.cardId}
                      title="Open this card"
                      onClick={(event) => {
                        giveUpFocus(event);
                        onJumpToCard(card.cardId);
                        toast.dismiss(item.id);
                      }}
                      className="line-clamp-2 cursor-pointer rounded-md text-left underline decoration-current/30 underline-offset-2 transition-[text-decoration-color] hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)]"
                    >
                      <InlineMarkdown plainLinks text={card.cardTitle ?? 'Open the card'} />
                    </button>
                    {item.description && <span className="opacity-70">{item.description}</span>}
                  </GlassToastDescription>
                ) : (
                  <GlassToastDescription />
                )}
              </div>
              {item.cancel && (
                <GlassToastClose action={item.cancel.onCancel}>{item.cancel.label}</GlassToastClose>
              )}
              <GlassToastAction aria-keyshortcuts={withKey ? 'Z' : undefined} onClick={giveUpFocus}>
                {item.action?.label}
                {withKey && (
                  <KeyCap aria-hidden className="ml-2 -mr-1 bg-current/10 text-current pointer-coarse:hidden">
                    Z
                  </KeyCap>
                )}
              </GlassToastAction>
            </div>
          </GlassToast>
        );
      }}
    </GlassToaster>
  );
}
