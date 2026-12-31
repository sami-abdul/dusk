import type { FocusEvent, MouseEvent, Ref } from 'react';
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
import { useVisualViewport } from '@/hooks/useVisualViewport';
import { takesBackNext } from '@/lib/card-moves';
import { extractCardToastData } from '@/lib/cardToast';
import { KeyCap } from '@/lib/key-cap';

export interface CardGlassToasterProps extends Omit<GlassToasterProps, 'children'> {
  /** Navigates straight to the referenced card (switching group/tab if needed). */
  onJumpToCard: (cardId: string) => void;
  /** The card on the screen. A toast about it needs no way there. */
  openCardId?: string | null;
  /** Gets what the newest toast says and its buttons, to measure how much room they take. */
  frontRef?: Ref<HTMLDivElement>;
}

/** What had the focus before a person went into the notices with the keyboard. */
let cameFrom: HTMLElement | null = null;
const comeIn = ({ relatedTarget: from }: FocusEvent) => {
  if (!from?.closest('[data-slot="toast-region"]')) cameFrom = from as HTMLElement | null;
};
/** Notices do not end while one of them has the focus, so it goes back once a person has pressed something there. */
const goBack = ({ currentTarget: button }: MouseEvent<HTMLElement>) => {
  if (!button.matches(':focus')) return;
  button.blur();
  cameFrom?.focus({ preventScroll: true });
};

/**
 * Composes around the stock `<GlassToaster />` without modifying `liquid-glass/glass-toast.tsx`.
 * A toast emitted with `cardToast(...)` or `{ data: { cardId, cardTitle } }` names its card, and the
 * name opens it, unless that card is on the screen. The name stands in the description, so a screen
 * reader hears it with the title.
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
        const card = extractCardToastData(item.data);
        const withKey = takesBackNext(item.id);
        // In quotes it reads as a name, and not as what the action led to.
        const name = card?.cardTitle && <>“<InlineMarkdown plainLinks exact={card.exact} text={card.cardTitle} />”</>;
        return (
          <GlassToast
            className="pointer-coarse:[&>button]:after:absolute pointer-coarse:[&>button]:after:-inset-[11px]"
            // A press with the mouse leaves the focus where it was, for example in the text that a person writes.
            onMouseDown={(event) => event.preventDefault()}
            onFocus={comeIn}
          >
            {/* The buttons stand beside the words, and under them where that leaves too little room. */}
            <div ref={index === 0 && !leaving ? frontRef : undefined} className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5">
              <div className="flex min-w-0 grow basis-40 flex-col gap-0.5 py-0.5 wrap-anywhere">
                <GlassToastTitle />
                {card ? (
                  <GlassToastDescription className="flex flex-col items-start gap-0.5 opacity-100!">
                    {card.cardId === openCardId ? name && <span className="line-clamp-2">{name}</span> : (
                      <button
                        type="button"
                        data-glass-pick=""
                        data-toast-open-card={card.cardId}
                        title="Open this card"
                        onClick={(event) => {
                          goBack(event);
                          onJumpToCard(card.cardId);
                          toast.dismiss(item.id);
                        }}
                        className="relative cursor-pointer rounded-md text-left underline decoration-current/30 underline-offset-2 transition-[text-decoration-color] hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)] pointer-coarse:after:absolute pointer-coarse:after:-inset-x-2 pointer-coarse:after:-inset-y-3.5"
                      >
                        <span className="line-clamp-2">{name ?? 'Open the card'}</span>
                      </button>
                    )}
                    {item.description && <span className="opacity-70">{item.description}</span>}
                  </GlassToastDescription>
                ) : (
                  <GlassToastDescription />
                )}
              </div>
              {/* `relative` puts these over the name's larger area for a finger where they stand under it. */}
              {item.cancel && (
                <GlassToastClose action={item.cancel.onCancel} className="relative pointer-coarse:h-11">{item.cancel.label}</GlassToastClose>
              )}
              <GlassToastAction className="relative pointer-coarse:h-11" aria-keyshortcuts={withKey ? 'Z' : undefined} onClick={goBack}>
                {item.action?.label}
                {withKey && (
                  <KeyCap aria-hidden className="ml-2 -mr-1 bg-current/10 text-current pointer-coarse:hidden">
                    Z
                  </KeyCap>
                )}
              </GlassToastAction>
              {card?.offer && (
                <GlassToastAction
                  data-toast-offer=""
                  className="relative h-auto! min-h-8 basis-full px-3! py-1.5 leading-[18px] whitespace-normal! pointer-coarse:min-h-11"
                  onAction={card.offer.onPress}
                  dismiss={false}
                  onClick={goBack}
                >
                  {card.offer.label}
                </GlassToastAction>
              )}
            </div>
          </GlassToast>
        );
      }}
    </GlassToaster>
  );
}
