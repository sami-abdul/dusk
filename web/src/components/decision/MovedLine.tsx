import { CalendarClock } from 'lucide-react';
import { lineThatMovesIt } from '@dusk/shared';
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
export const keptWords = ({ quote }: Kept): string => `Kept open, because you moved ${lineThatMovesIt(quote) === null ? 'something' : 'it'}`;

/** Why a card is still open when nobody could read what the person's words move, or to which day. Undo says that they move nothing. */
export function KeptLine({ kept, ...line }: { kept: Kept } & Pick<MovedLineProps, 'roomy' | 'disabled' | 'onUndo'>) {
  return <MovedLine says={keptWords(kept)} quote={kept.quote} undo="Undo, these words move nothing" {...line} />;
}
