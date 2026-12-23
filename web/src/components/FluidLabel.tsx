import type { ReactNode } from 'react';
import { fontWeights } from '@/lib/font-weight';
import type { Priority } from '@/lib/types';

/** Adapted from Fluid Functionalism: a hidden copy of the label in its heavy weight keeps the width, so nothing moves when it turns active. */
export function FluidLabel({
  children,
  active,
  className = '',
}: {
  children: string;
  active: boolean;
  className?: string;
}) {
  return (
    <span className={`inline-grid ${className}`}>
      <span
        className="col-start-1 row-start-1 transition-[color,font-variation-settings] duration-100"
        style={{
          fontVariationSettings: active ? fontWeights.semibold : fontWeights.normal,
        }}
      >
        {children}
      </span>
      <span
        aria-hidden="true"
        className="col-start-1 row-start-1 invisible select-none"
        style={{ fontVariationSettings: fontWeights.semibold }}
      >
        {children}
      </span>
    </span>
  );
}

export function PriorityPill({ priority }: { priority: Priority }) {
  const styles: Record<Priority, string> = {
    urgent: 'bg-[var(--u-urgent-soft)] text-[var(--u-urgent-ink)] border-[var(--u-urgent)]/30',
    high: 'bg-[var(--u-high-soft)] text-[var(--u-high-ink)] border-[var(--u-high)]/30',
    normal: 'bg-[var(--u-normal-soft)] text-[var(--u-normal-ink)] border-[var(--u-normal)]/25',
    low: 'bg-[var(--u-low-soft)] text-[var(--u-low-ink)] border-[var(--hairline-strong)]',
  };
  const labels: Record<Priority, string> = {
    urgent: 'Urgent',
    high: 'High',
    normal: 'Normal',
    low: 'Low',
  };
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium tracking-tight ${styles[priority]}`}
    >
      {labels[priority]}
    </span>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-1.5 font-mono text-[10px] font-medium text-[var(--ink-secondary)]">
      {children}
    </kbd>
  );
}
