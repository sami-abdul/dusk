import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { ToneBadge, type Tone } from '@/components/ToneBadge';
import { cn } from '@/lib/utils';

export interface ComposerFrameProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> {
  /** Whether something can be written here, and why. */
  chip: { tone: Tone; icon: LucideIcon; label: string };
  /** Who gets it and where. */
  to: ReactNode;
  /** A menu, when there is more than one way to answer. */
  menu?: ReactNode;
  children?: ReactNode;
  /** One line: what will happen, and as whom. */
  hint: ReactNode;
  /** Beside the hint: what opens after the send. */
  then?: ReactNode;
  /** Buttons at the left of the last row, and the one that sends at its right. */
  left?: ReactNode;
  right?: ReactNode;
}

/** The composer's one surface. Every kind of answer has the same places in it. */
export function ComposerFrame({ chip, to, menu, children, hint, then, left, right, className, ...props }: ComposerFrameProps) {
  const Icon = chip.icon;
  return (
    <div
      data-composer
      className={cn(
        'rounded-[18px] border border-[var(--hairline-strong)] bg-[var(--surface-raised)] px-3 pt-2.5 pb-2.5 shadow-[0_1px_2px_rgb(17_25_48/0.04)] transition-[border-color,box-shadow] focus-within:border-[var(--field-border)] sm:px-3.5',
        className
      )}
      {...props}
    >
      <div className="flex min-h-6 items-center gap-2">
        <ToneBadge
          tone={chip.tone}
          data-composer-chip
          icon={<Icon className="size-3" strokeWidth={2} aria-hidden />}
          className="shrink-0"
          // The quiet one stands on the grey frame, where its own grey would not show
          style={chip.tone === 'neutral' ? { backgroundColor: 'var(--surface-raised)' } : undefined}
        >
          {chip.label}
        </ToneBadge>
        <span className="min-w-0 flex-1 truncate text-[12px] leading-[16px] text-[var(--ink-tertiary)]">{to}</span>
        {menu}
      </div>
      {children}
      {/* On a phone on its side the two rows are one, under the hint */}
      <div className="low:sm:mt-1.5 low:sm:flex low:sm:flex-wrap low:sm:items-center low:sm:justify-end low:sm:gap-x-3">
        <div className="mt-2 flex flex-wrap items-start justify-between gap-x-4 gap-y-1 low:sm:contents">
          <p data-composer-hint className="min-w-[200px] flex-1 px-0.5 text-[12px] leading-[17px] text-[var(--ink-secondary)] low:sm:order-first low:sm:basis-full">
            {hint}
          </p>
          <div className="empty:hidden low:sm:order-1">{then}</div>
        </div>
        {(left || right) && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 max-sm:flex-col max-sm:items-stretch low:sm:contents">
            {left && <div className="flex flex-wrap items-center gap-1.5 max-sm:[&>button]:flex-1 low:sm:mr-auto">{left}</div>}
            {right && (
              <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2 max-sm:ml-0 max-sm:[&>button]:flex-1 low:sm:order-2 low:sm:ml-0">
                {right}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** The slider fills its parent and has no width of its own. On a phone it is as wide as the composer. */
export const SLIDER_BOX = 'w-[200px] max-w-full shrink-0 max-sm:w-full';

/** The class of every text field in the composer. 16px on touch screens, so a phone does not zoom in. */
export const COMPOSER_FIELD =
  'block w-full resize-none bg-transparent px-0.5 text-[14px] leading-[21px] text-[var(--ink)] outline-none placeholder:text-[var(--ink-muted)] disabled:opacity-70 pointer-coarse:text-[16px] pointer-coarse:leading-[23px]';
