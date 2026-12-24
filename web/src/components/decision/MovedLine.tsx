import { CalendarClock } from 'lucide-react';
import { plainWords } from '@dusk/shared/markdown';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { dayWords, type RowModel } from './logic';

interface MovedLineProps {
  moved: NonNullable<RowModel['moved']>;
  /** What a screen reader calls the item. */
  item: string;
  roomy: boolean;
  disabled: boolean;
  onUndo: () => void;
}

/** The day that the person moved an item to, with their own words, and the way back to the old one. */
export function MovedLine({ moved, item, roomy, disabled, onUndo }: MovedLineProps) {
  const words = plainWords(moved.quote).trim();
  return (
    <div data-decision-moved className="mt-1">
      <div className="flex items-center gap-1.5 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
        <CalendarClock size={13} className="shrink-0 text-[var(--ink-tertiary)]" aria-hidden />
        <span>Moved to {dayWords(moved)}</span>
        <Button
          type="button"
          size={roomy ? 'default' : 'compact'}
          variant="ghost"
          className={cn('-my-1 text-[var(--brand-ink)]', roomy && 'h-11')}
          aria-label={`Undo the move of ${item}`}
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
    </div>
  );
}
