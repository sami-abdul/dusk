import { cn } from '@/lib/utils';
import { getUrgencyStyle, type UrgencyLevel } from '@/lib/urgency';

const BAR_HEIGHTS = [5, 8, 11, 14] as const;

/**
 * Four rising bars, like a signal meter. The number of lit bars carries the level, so the
 * reading never depends on colour alone: Urgent 4, High 3, Normal 2, Low 1.
 */
export function SignalMeter({
  level,
  pulse = false,
  className,
}: {
  level: UrgencyLevel;
  /** Breathe the lit bars. Reserved for the selected urgent row. */
  pulse?: boolean;
  className?: string;
}) {
  const style = getUrgencyStyle(level);
  return (
    <span
      role="img"
      aria-label={`${style.label}, ${style.bars} of 4`}
      data-signal-level={level}
      data-signal-bars={style.bars}
      className={cn('inline-flex h-3.5 shrink-0 items-end gap-[2px]', className)}
    >
      {BAR_HEIGHTS.map((height, i) => {
        const lit = i < style.bars;
        return (
          <span
            key={height}
            aria-hidden="true"
            data-lit={lit || undefined}
            className={cn('w-[3px] rounded-[1.5px]', lit && pulse && style.pulse && 'ci-breathe')}
            style={{
              height,
              backgroundColor: lit ? style.fill : 'var(--hairline-strong)',
              transformOrigin: 'bottom',
            }}
          />
        );
      })}
    </span>
  );
}
