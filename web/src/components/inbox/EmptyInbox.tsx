import type { ReactNode } from 'react';
import { AlertCircle, CheckCheck, LoaderCircle, MonitorOff, type LucideIcon } from 'lucide-react';
import type { NothingComesIn } from '@/components/health/t3-words';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const CARE = 'bg-[var(--u-high-soft)] text-[var(--u-high-ink)]';
const QUIET = 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]';
const LOOKS: Record<'clear' | 'partial' | NothingComesIn['kind'], { icon: LucideIcon; plate: string; spin?: boolean }> = {
  clear: { icon: CheckCheck, plate: 'bg-[var(--ok-soft)] text-[var(--ok-ink)]' },
  partial: { icon: AlertCircle, plate: CARE },
  fault: { icon: AlertCircle, plate: CARE },
  connecting: { icon: LoaderCircle, plate: QUIET, spin: true },
  offline: { icon: MonitorOff, plate: QUIET },
};

export interface EmptyInboxWords extends Pick<NothingComesIn, 'title' | 'line' | 'fix'> {
  kind: keyof typeof LOOKS;
}

/** The Inbox without a card: what that means, and what to press when something is in the way. */
export function EmptyInbox({ words, onFix, children }: {
  words: EmptyInboxWords;
  onFix?: (place: 'connections') => void;
  /** Stands above, such as the way back to the list. */
  children?: ReactNode;
}) {
  const { kind, title, line, fix } = words;
  const { icon: Icon, plate, spin } = LOOKS[kind];
  return (
    <div data-inbox-empty={kind} className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
      {children}
      <div className={cn('mx-auto mb-4 flex size-11 items-center justify-center rounded-2xl', plate)}>
        <Icon className={cn('size-5', spin && 'motion-safe:animate-spin')} aria-hidden />
      </div>
      <h2 className="text-[19px] leading-[26px] text-balance text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>
        {title}
      </h2>
      <p className="mt-1 max-w-xs text-[13px] leading-[19px] text-pretty text-[var(--ink-secondary)] [overflow-wrap:anywhere]">{line}</p>
      {fix && onFix && (
        <Button type="button" variant="primary" className="mt-5 pointer-coarse:h-11" data-inbox-fix={fix.to} onClick={() => onFix(fix.to)}>
          {fix.text}
        </Button>
      )}
    </div>
  );
}
