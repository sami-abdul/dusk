import { Fragment } from 'react';
import { rowKey, openPlacesOf, whenCardNeeded, type CardRow, type WhenHeading } from '@/lib/urgency';
import { cn } from '@/lib/utils';

/** What says of some questions when they are needed: "for Tue 29 Dec". */
const forWhen = ({ id, kind, label }: WhenHeading, count: number): string =>
  kind === 'overdue' ? (count === 1 ? 'that is overdue' : 'that are overdue')
    : kind === 'no_date' ? 'without a date'
      : id === 'today' || id === 'tomorrow' ? `for ${id}` : `for ${label}`;

/** The rest of a card whose questions stand under several days, below those of the open row. Each part of it leads to its row. */
export function OtherRows({ rows, nowMs, roomy, onOpen }: { rows: readonly CardRow[]; nowMs: number; roomy: boolean; onOpen: (key: string) => void }) {
  return (
    <p data-other-rows className="flex shrink-0 flex-wrap items-center gap-x-1.5 px-1 text-[12.5px] leading-[18px] text-[var(--ink-tertiary)]">
      {rows.map((row, at) => {
        const count = openPlacesOf(row).length;
        const when = forWhen(whenCardNeeded(row, nowMs).heading, count);
        const questions = `${count} more ${count === 1 ? 'question' : 'questions'} ${when}`;
        return (
          <Fragment key={rowKey(row)}>
            {at > 0 && <span aria-hidden>·</span>}
            <button
              type="button"
              aria-label={`Show ${questions}`}
              data-other-row={rowKey(row)}
              className={cn(
                'rounded text-[var(--ink-secondary)] underline-offset-2 outline-none hover:text-[var(--ink)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)] pointer-coarse:min-h-11',
                roomy && 'min-h-11'
              )}
              onClick={() => onOpen(rowKey(row))}
            >
              {at === 0 ? questions : `${count} ${when}`}
            </button>
          </Fragment>
        );
      })}
    </p>
  );
}
