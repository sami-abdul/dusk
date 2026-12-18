import type { CSSProperties, ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

export type Tone = 'urgent' | 'high' | 'normal' | 'low' | 'ok' | 'brand' | 'neutral';

/** Every pair here is checked for 4.5:1 in both themes by `lib/__tests__/contrast.test.ts`. */
export const TONE_STYLES: Record<Tone, { backgroundColor: string; color: string }> = {
  urgent: { backgroundColor: 'var(--u-urgent-soft)', color: 'var(--u-urgent-ink)' },
  high: { backgroundColor: 'var(--u-high-soft)', color: 'var(--u-high-ink)' },
  normal: { backgroundColor: 'var(--u-normal-soft)', color: 'var(--u-normal-ink)' },
  low: { backgroundColor: 'var(--u-low-soft)', color: 'var(--u-low-ink)' },
  ok: { backgroundColor: 'var(--ok-soft)', color: 'var(--ok-ink)' },
  brand: { backgroundColor: 'var(--brand-soft)', color: 'var(--brand-ink)' },
  neutral: { backgroundColor: 'var(--surface-subtle)', color: 'var(--ink-secondary)' },
};

/**
 * The Fluid badge in the app's own tones. It keeps the badge's shape and size ladder and swaps
 * the fixed palette for the urgency, success and brand tokens.
 */
export function ToneBadge({
  tone = 'neutral',
  numeric = false,
  icon,
  className,
  style,
  children,
  ...props
}: {
  tone?: Tone;
  /** Counts and times: tabular figures, so a changing number does not shift the pill. */
  numeric?: boolean;
  /** A small mark before the label. It shares the label's line and colour. */
  icon?: ReactNode;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
} & Omit<React.HTMLAttributes<HTMLSpanElement>, 'color'>) {
  return (
    <Badge
      size="compact"
      variant="solid"
      data-tone={tone}
      className={cn('font-medium', numeric && 'tabular-nums', className)}
      style={{ ...TONE_STYLES[tone], ...style }}
      {...props}
    >
      {icon ? (
        // The badge trims its label to the letterforms; an inline-flex box keeps a block-level
        // icon on the label's line.
        <span className="inline-flex items-center gap-1 align-top [&_svg]:shrink-0">
          {icon}
          {children}
        </span>
      ) : (
        children
      )}
    </Badge>
  );
}
