import { useState, type ReactNode } from 'react';
import { CardDetail, type CardDetailProps } from '@/components/inbox/CardDetail';
import { sinceWords } from '@/lib/comms-words';
import type { InboxCard } from '@/lib/types';
import { cn } from '@/lib/utils';

/** What a card needs from the app around the page. */
export type AsksFromApp = Pick<CardDetailProps, 'snapshot' | 'onSnapshot' | 'onOpenHealth' | 'providerCatalog' | 'onRefreshCatalog' | 'connectorNudges' | 'onOpenComms' | 'onOpenConnectors'>;

/**
 * STAND-IN for the part of W25, for pictures alone. It never goes to main.
 * The asks of a workstream: a short list, and the first one open under it, ready to be answered.
 */
export function WorkAsks({ cards, nowMs, children, ...app }: AsksFromApp & { cards: readonly InboxCard[]; nowMs: number; children?: ReactNode }) {
  const [picked, setPicked] = useState<string | null>(null);
  const shown = cards.find(({ id }) => id === picked) ?? cards[0];
  if (!shown) return null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {(cards.length > 1 || children) && (
        <div className="shrink-0 border-b border-[var(--hairline)] px-3 pt-2 pb-2 max-md:px-2.5">
          {cards.length > 1 && cards.map((card) => {
            const open = card.id === shown.id;
            return (
              <button
                key={card.id}
                type="button"
                aria-expanded={open}
                onClick={() => setPicked(card.id)}
                className={cn('flex w-full items-baseline gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] leading-[18px] outline-none hover:bg-[var(--hover)] focus-visible:outline-2 focus-visible:outline-[var(--brand)] max-md:min-h-11 max-md:items-center', open ? 'bg-[var(--selected)] text-[var(--ink)]' : 'text-[var(--ink-secondary)]')}
                style={open ? { fontVariationSettings: '"wght" 560' } : undefined}
              >
                <span className="min-w-0 flex-1 truncate">{card.items[0]?.ask ?? card.summary}</span>
                <span className="shrink-0 text-[11.5px] text-[var(--ink-tertiary)]" style={{ fontVariationSettings: '"wght" 400' }}>{sinceWords(card.askCreatedAt, nowMs)}</span>
              </button>
            );
          })}
          {children}
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col">
        <CardDetail
          key={shown.id}
          card={shown}
          nowMs={nowMs}
          workspaceLabel={null}
          threadCount={1}
          threadFilterActive={false}
          onToggleThreadFilter={() => {}}
          keysEnabled={false}
          {...app}
        />
      </div>
    </div>
  );
}
