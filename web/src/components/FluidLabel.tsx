import type { ReactNode } from 'react';
import { fontWeights } from '@/lib/font-weight';
import type { Priority } from '@/lib/types';

/** Ghost-span weight shift from Fluid Functionalism: zero reflow on active state. */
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
    urgent: 'bg-[var(--danger-soft)] text-[var(--danger)] border-[var(--danger)]/25',
    high: 'bg-[var(--warn-soft)] text-[var(--warn)] border-[var(--warn)]/25',
    normal: 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)] border-[var(--hairline)]',
    low: 'bg-transparent text-[var(--ink-muted)] border-[var(--hairline)]',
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
