import { useId } from 'react';
import { InlineMarkdown } from '@/components/MarkdownText';
import { cn } from '@/lib/utils';
import { choiceLabel, proposalLine, type SharedDefault } from './logic';
import { OnceMore } from './OnceMore';
import { RowButton } from './RowButton';

export interface DefaultLineProps {
  shared: SharedDefault;
  roomy: boolean;
  disabled: boolean;
  /** The plan still reads what the message asks. The place of the button waits for it. */
  reads: boolean;
  onTake: () => void;
}

/** A default that several questions share, once, above the first of them: which ones it is for, its words, and one button for all of them. */
export function DefaultLine({ shared: { rows, takes, lead, isPicked, chosen }, roomy, disabled, reads, onTake }: DefaultLineProps) {
  const id = useId();
  const [row] = rows;
  const label = choiceLabel('default', row);
  return (
    <div
      data-shared-default
      className={cn('@container rounded-xl border px-3 pt-2.5 pb-3', isPicked ? 'border-[var(--hairline-strong)] bg-[var(--surface-raised)]' : 'border-transparent bg-[var(--surface-subtle)]')}
    >
      <p id={id} className={cn('text-[var(--ink-secondary)] [overflow-wrap:anywhere]', roomy ? 'text-[13.5px] leading-[19px]' : 'text-[12.5px] leading-[18px]')}>
        <span className="font-[580] text-[var(--ink)]">{lead}</span> <InlineMarkdown text={proposalLine(row).text ?? ''} />
      </p>
      <div className={cn('mt-2.5 flex items-center', roomy ? 'min-h-11' : 'min-h-7 pointer-coarse:min-h-11')}>
        {!reads && (
          <RowButton roomy={roomy} variant={isPicked ? 'primary' : 'tertiary'} data-approve-shared aria-pressed={isPicked} aria-describedby={id} disabled={disabled || takes.length === 0} onClick={onTake}>
            {label}
          </RowButton>
        )}
      </div>
      {chosen?.once && <OnceMore once={chosen.once} says={chosen.says} rides="" roomy={roomy} />}
      {!row.reading && row.sensitive && (
        <p className={cn('mt-1.5 text-[var(--ink-tertiary)]', roomy ? 'text-[12.5px] leading-[18px]' : 'text-[12px] leading-[17px]')}>
          “{label}” only says that the plan is fine. The questions stay open until you did your steps.
        </p>
      )}
    </div>
  );
}
