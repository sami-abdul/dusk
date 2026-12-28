import { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Trash2 } from 'lucide-react';
import type { InboxCard } from '@/lib/types';
import { CopyAction } from '@/components/rich/CopyAction';
import { SectionLabel } from '@/components/SectionLabel';
import { toast } from '@/components/liquid-glass/glass-toast';
import { Button } from '@/components/ui/button';
import { closedReason, doneLabel } from '@/lib/closed-reason';
import { spring } from '@/lib/springs';
import { cn } from '@/lib/utils';
import { showAbove } from './queue-place';
import { cardOf, deleteUnsent, useNotSent, type GroupScope, type NotSentCard } from './unsent';

/** What became of the card, and whether the words may have arrived all the same. */
function whatHappened(card: InboxCard | undefined, { mayHaveArrived }: NotSentCard): string {
  // One that is open is not on the page, such as on a machine that is off.
  const closed = !card || card.status === 'open' || card.status === 'snoozed' ? null
    : [card.status === 'hidden' ? 'Hidden' : doneLabel(card.resolutionNote), closedReason(card.resolutionNote)].filter(Boolean).join(' · ');
  return [closed, mayHaveArrived && 'It may have reached the agent. Look in T3 before you send it again.'].filter(Boolean).join('. ');
}

/** What a person wrote for cards that closed before it was sent, as long as it still waits for them, above the open ones. */
export function NotSent({ cards, scope, openCardId, shows, covered, onOpen }: {
  cards: readonly InboxCard[];
  /** Groups and hidden-group state so hidden-group cards never appear under Not sent. */
  scope?: GroupScope;
  /** The card on the screen, when the list marks it. */
  openCardId: string | null;
  /** Whether a filter of the list lets it through. A card that Dusk no longer has comes without one. */
  shows: (card: InboxCard | undefined, unsent: NotSentCard) => boolean;
  /** A card is on the screen in place of the list. */
  covered: boolean;
  onOpen: (cardId: string) => void;
}) {
  const known = new Map(cards.map((card) => [card.id, card]));
  const found = useNotSent(cards, scope).filter((one) => shows(cardOf(one.id, cards), one));
  const section = useRef<HTMLElement>(null);
  const wasCovered = useRef(true);
  const ids = found.map(({ id }) => id).join('|');
  // Not a layout effect: the list has to put itself where the person left it first.
  useEffect(() => {
    const list = section.current?.closest('[role="tabpanel"]');
    if (list) showAbove(list, found.map(({ id }) => id), { covered, wasCovered: wasCovered.current });
    wasCovered.current = covered;
  }, [ids, covered]);
  if (found.length === 0) return null;

  const remove = ({ id, title }: NotSentCard) => {
    const undo = deleteUnsent(id, cards);
    toast('Deleted', { description: `“${title}”`, action: { label: 'Undo', onAction: undo } });
  };

  return (
    <section ref={section} data-not-sent aria-labelledby="not-sent" className="pt-3 pb-1.5">
      <div id="not-sent" className="px-2.5 pb-1.5">
        <SectionLabel as="div" tone="high" count={found.length}>Not sent</SectionLabel>
      </div>
      <ul className="flex flex-col gap-1.5">
        <AnimatePresence initial={false}>
          {found.map((one) => {
            const { id, title, text, files } = one;
            const card = known.get(id);
            const happened = whatHappened(cardOf(id, cards), one);
            const words = (
              <>
                <span className="block truncate text-[12px] leading-[19px] text-[var(--ink-secondary)]">{title}</span>
                {text && (
                  <span className={cn('text-[13.5px] leading-[19px] wrap-anywhere whitespace-pre-line text-[var(--ink)]', card ? 'line-clamp-2' : 'line-clamp-6')}>
                    {text}
                  </span>
                )}
                {files.length > 0 && (
                  <span className="block text-[12.5px] leading-[18px] wrap-anywhere text-[var(--ink)]">{files.join(', ')}</span>
                )}
                {happened && <span className="mt-0.5 block text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">{happened}</span>}
              </>
            );
            return (
              <motion.li
                key={id}
                layout="position"
                data-not-sent-card={id}
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, transition: spring.fast.exit }}
                transition={spring.moderate}
                className={cn(
                  'rounded-xl border',
                  id === openCardId ? 'border-[var(--hairline-strong)] bg-[var(--selected)]' : 'border-[var(--hairline)] bg-[var(--surface-subtle)]'
                )}
              >
                {card ? (
                  <button
                    type="button"
                    aria-current={id === openCardId ? 'true' : undefined}
                    onClick={() => onOpen(id)}
                    className="block w-full rounded-xl px-2.5 pt-2 text-left focus-ring-on-top"
                  >
                    {words}
                  </button>
                ) : (
                  <div className="px-2.5 pt-2">{words}</div>
                )}
                <div className="flex flex-wrap items-center justify-end gap-1 px-1.5 pt-1 pb-1.5">
                  {text && <CopyAction label="Copy" getText={() => text} />}
                  <Button type="button" size="compact" variant="ghost" leadingIcon={Trash2} onClick={() => remove(one)}>
                    Delete
                  </Button>
                </div>
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ul>
    </section>
  );
}
