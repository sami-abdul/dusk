import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

const PLATE = {
  ok: 'bg-[var(--ok-soft)] text-[var(--ok-ink)]',
  care: 'bg-[var(--u-high-soft)] text-[var(--u-high-ink)]',
  quiet: 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]',
} as const;

/** One state in the middle of an area: what is so, why, and what to press next. */
export function CenterState({ icon: Icon, tone, title, line, children, ...props }: {
  icon: LucideIcon;
  tone: keyof typeof PLATE;
  title: string;
  line: string;
  children?: ReactNode;
} & { [key: `data-${string}`]: string | undefined }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center-safe overflow-y-auto px-6 py-10 text-center" {...props}>
      <div className={`mb-4 flex size-11 shrink-0 items-center justify-center rounded-2xl ${PLATE[tone]}`}>
        <Icon className="size-5" aria-hidden />
      </div>
      <h2 className="max-w-md text-[19px] leading-[26px] text-balance text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>
        {title}
      </h2>
      <p className="mt-1 max-w-sm text-[13px] leading-[19px] text-pretty text-[var(--ink-secondary)]">{line}</p>
      {children && <div className="mt-5 flex flex-wrap items-center justify-center gap-2">{children}</div>}
    </div>
  );
}
