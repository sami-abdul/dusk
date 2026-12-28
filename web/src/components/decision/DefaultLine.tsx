import { useId } from 'react';
import { InlineMarkdown } from '@/components/MarkdownText';
import { cn } from '@/lib/utils';
import { approvesDefault, choiceLabel, type Once, type SharedDefault } from './logic';
import { OnceMore } from './OnceMore';
import { RowButton } from './RowButton';

/** Of several reasons for a second press, the heaviest one counts for all. */
const HEAVIEST: Once[] = ['final', 'outside', 'unsure'];

export interface DefaultLineProps {
  shared: SharedDefault;
  /** One press sends it: it is for every question in view, and nothing else is chosen or typed. */
  atOnce: boolean;
  roomy: boolean;
  disabled: boolean;
  /** The press is sending it right now. */
  going: boolean;
  /** Where it stands after a press: "Sent" or "Not sent". */
  stands: string | null;
  /** The plan still reads what the message asks. The place of the button waits for it. */
  reads: boolean;
  onTake: () => void;
}

/** A default that several questions share, once, below the last of them: which ones it is for, its words, and one button for all of them. */
export function DefaultLine({ shared: { key, rows, takes, lead, words, picked, pickedFor }, atOnce, roomy, disabled, going, stands, reads, onTake }: DefaultLineProps) {
  const id = useId();
  const presses = takes.map((row) => approvesDefault(row)!);
  const once = HEAVIEST.map((reason) => presses.find((press) => press.once === reason)).find(Boolean);
  const steps = rows.filter((row) => !row.reading && row.sensitive);
  const note = cn('text-[var(--ink-tertiary)]', roomy ? 'text-[12.5px] leading-[18px]' : 'text-[12px] leading-[17px]');
  return (
    <div
      data-shared-default={key}
      data-for={rows.map(({ index }) => index).join(' ')}
      className={cn('@container rounded-xl border px-3 pt-2.5 pb-3', picked ? 'border-[var(--hairline-strong)] bg-[var(--surface-raised)]' : 'border-transparent bg-[var(--surface-subtle)]')}
    >
      <p id={id} className={cn('text-[var(--ink-secondary)] [overflow-wrap:anywhere]', roomy ? 'text-[13.5px] leading-[19px]' : 'text-[12.5px] leading-[18px]')}>
        <span className="font-[580] text-[var(--ink)]">{lead}</span> <InlineMarkdown text={words} />
      </p>
      <div className={cn('mt-2.5 flex flex-wrap items-center', roomy ? 'min-h-11 gap-2' : 'min-h-7 gap-1.5 pointer-coarse:min-h-11')}>
        {!reads && (
          <RowButton
            roomy={roomy}
            variant={picked ? 'primary' : 'tertiary'}
            data-approve-shared
            aria-pressed={atOnce ? undefined : picked}
            aria-describedby={id}
            loading={going}
            disabled={disabled || takes.length === 0}
            onClick={onTake}
          >
            {choiceLabel('default', rows[0])}
          </RowButton>
        )}
        {pickedFor && !reads && <span data-picked-for className={cn('px-1.5', note)}>Chosen for {pickedFor}.</span>}
        {stands && (
          <span role="status" data-answer-stands className={cn('px-1.5 font-medium', note, stands === 'Sent' ? 'text-[var(--ok-ink)]' : stands !== 'Waiting' && 'text-[var(--u-urgent-ink)]')}>
            {stands}
          </span>
        )}
      </div>
      {/* The words of the agent stand right above, and those of a single question would leave out the others */}
      {(picked || pickedFor) && once && <OnceMore once={once.once!} says={once.says} rides="" roomy={roomy} />}
      {steps.length > 0 && (
        <p className={cn('mt-1.5', note)}>
          “{choiceLabel('default', rows[0])}” only says that the plan is fine. {steps.length === rows.length ? 'The questions stay open until you did your steps.' : 'A step of yours stays open until you did it.'}
        </p>
      )}
    </div>
  );
}
