import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

const TONE = {
  urgent: 'text-[var(--u-urgent-ink)]',
  high: 'text-[var(--u-high-ink)]',
  brand: 'text-[var(--brand-ink)]',
  muted: 'text-[var(--ink-tertiary)]',
} as const;

export type SectionTone = keyof typeof TONE;

/**
 * The small heading over a group of rows, in the group's ink, with its count when there is
 * one. One definition so the queue, the workstreams, the health list and the shortcut guide
 * label their groups the same way.
 */
export function SectionLabel({
  as: Tag = 'h2',
  tone = 'muted',
  count,
  className,
  children,
}: {
  as?: 'h2' | 'h3' | 'div' | 'span';
  tone?: SectionTone;
  count?: number;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Tag
      className={cn('flex items-center gap-1.5 text-[11px] leading-[16px]', TONE[tone], className)}
      style={{ fontVariationSettings: '"wght" 600' }}
    >
      {children}
      {count !== undefined && <span className="font-mono tabular-nums opacity-80">{count}</span>}
    </Tag>
  );
}
