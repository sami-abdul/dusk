import { CalendarClock } from 'lucide-react';
import { lineThatMovesIt, speaksOfMove } from '@dusk/shared';
import { plainWords } from '@dusk/shared/markdown';
import { Button } from '@/components/ui/button';
import type { InboxCard } from '@/lib/types';
import { cn } from '@/lib/utils';

interface MovedLineProps {
  /** What the person's own words did. */
  says: string;
  /** Those words. */
  quote: string;
  /** What a screen reader calls the way back. */
  undo: string;
  roomy: boolean;
  disabled: boolean;
  onUndo: () => void;
}

/** What the person moved in their own words, with those words, and the way back. */
export function MovedLine({ says, quote, undo, roomy, disabled, onUndo }: MovedLineProps) {
  const words = plainWords(quote).trim();
  return (
    <>
      <div className="flex items-center gap-1.5 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
        <CalendarClock size={13} className="shrink-0 text-[var(--ink-tertiary)]" aria-hidden />
        <span>{says}</span>
        <Button
          type="button"
          size={roomy ? 'default' : 'compact'}
          variant="ghost"
          className={cn('-my-1 text-[var(--brand-ink)]', roomy && 'h-11')}
          aria-label={undo}
          data-undo-move
          disabled={disabled}
          onClick={onUndo}
        >
          Undo
        </Button>
      </div>
      {words && (
        <p data-answer-words className="line-clamp-2 text-[12px] leading-[17px] text-[var(--ink-tertiary)] [overflow-wrap:anywhere]">
          “{words}”
        </p>
      )}
    </>
  );
}

type Kept = NonNullable<InboxCard['keptBy']>;
export const keptWords = ({ quote }: Kept): string =>
  `Kept open, because you ${!speaksOfMove(quote) ? 'put it off' : lineThatMovesIt(quote) === null ? 'moved something' : 'moved it'}`;

/** Why a card is still open when the person's words put something off without a day, or nobody could read what they move. Undo says that they do neither. */
export function KeptLine({ kept, ...line }: { kept: Kept } & Pick<MovedLineProps, 'roomy' | 'disabled' | 'onUndo'>) {
  return <MovedLine says={keptWords(kept)} quote={kept.quote} undo={`Undo, these words ${speaksOfMove(kept.quote) ? 'move nothing' : 'put nothing off'}`} {...line} />;
}
