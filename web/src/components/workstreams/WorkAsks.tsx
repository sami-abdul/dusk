import { useState, type ReactNode } from 'react';
import { MessageCircleQuestion } from 'lucide-react';
import { CardDetail, type CardDetailProps } from '@/components/inbox/CardDetail';
import { sinceWords } from '@/lib/comms-words';
import type { InboxCard } from '@/lib/types';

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
              <div key={card.id} className="work-build-line work-ask" data-brief="" data-work-open={open ? '' : undefined}>
                <span className="work-build-mark"><MessageCircleQuestion className="size-3.5 text-[var(--ink-tertiary)]" strokeWidth={1.8} aria-hidden /></span>
                <button type="button" className="work-build-name" aria-expanded={open} onClick={() => setPicked(card.id)}>{card.items[0]?.ask ?? card.summary}</button>
                <span className="work-build-says">{sinceWords(card.askCreatedAt, nowMs)}</span>
              </div>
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
