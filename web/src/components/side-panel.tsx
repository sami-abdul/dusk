import { useRef, type ReactNode } from 'react';
import { ArrowUpRight, type LucideIcon } from 'lucide-react';
import { useFingers } from '@/components/comms/controls';
import { useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { cn } from '@/lib/utils';

/** The parts of a panel that says everything about one person or one workstream. */

export type RegisterLine = (index: number, el: HTMLElement | null) => void;

export function SideSection({ title, count, empty = null, children }: { title: string; count?: number; empty?: string | null; children?: ReactNode }) {
  return (
    <section className="pt-4">
      <h3 className="flex items-baseline gap-1.5 px-2 text-[12px] leading-[17px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>
        {title}
        {count !== undefined && count > 0 && <span className="text-[11px] tabular-nums text-[var(--ink-tertiary)]" style={{ fontVariationSettings: '"wght" 440' }}>{count}</span>}
      </h3>
      {empty ? <p data-side-empty className="px-2 pt-0.5 text-[12.5px] leading-[18px] text-[var(--ink-tertiary)]">{empty}</p> : <div className="pt-0.5">{children}</div>}
    </section>
  );
}

const LINE = 'relative block w-full rounded-lg px-2 py-1.5 text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--brand)]';
const NOTHING: RegisterLine = () => {};

export interface SideLineProps {
  index: number;
  register: RegisterLine;
  icon?: LucideIcon;
  /** A face or a logo in place of the icon. */
  lead?: ReactNode;
  text: ReactNode;
  meta?: ReactNode;
  metaTitle?: string;
  late?: boolean;
  onPress?: () => void;
  /** A page opens in a tab of its own. The address of an app needs none. */
  href?: string | null;
  /** The mark at the end. A line that opens another window has one of its own. */
  end?: LucideIcon;
  clamp?: boolean;
}

/** One line of the panel. It leads somewhere, or it is only text. */
export function SideLine({
  index, register, icon: Icon, lead, text, meta, metaTitle, late = false, onPress, href, end: End = href ? ArrowUpRight : undefined, clamp = true, ...data
}: SideLineProps & { [key: `data-${string}`]: string | undefined }) {
  // What a finger needs is more than one line of text, so that stands in the middle
  const className = cn(LINE, useFingers() && 'flex min-h-11 flex-col justify-center');
  const ref = useRef<HTMLElement | null>(null);
  useRegisterFluidHoverItem(onPress || href ? register : NOTHING, index, ref);
  const body = (
    <span className="relative z-10 flex gap-2">
      {lead ?? (Icon && <Icon className="mt-[2px] size-3.5 shrink-0 text-[var(--ink-tertiary)]" strokeWidth={1.8} aria-hidden />)}
      <span className="min-w-0 flex-1">
        <span className={cn('block text-[13px] leading-[18px] break-words text-[var(--ink)]', clamp && 'line-clamp-3')}>{text}</span>
        {meta && (
          <span title={metaTitle} className={cn('block text-[11.5px] leading-[16px]', late ? 'text-[var(--u-urgent-ink)]' : 'text-[var(--ink-tertiary)]')}>{meta}</span>
        )}
      </span>
      {End && <End data-side-end="" className="mt-[2px] size-3.5 shrink-0 text-[var(--ink-muted)]" strokeWidth={1.8} aria-hidden />}
    </span>
  );
  if (href) {
    const tab = /^https?:/i.test(href) && { target: '_blank', rel: 'noopener noreferrer' };
    return <a ref={(el) => { ref.current = el; }} href={href} {...tab} className={className} {...data}>{body}</a>;
  }
  if (onPress) {
    return <button ref={(el) => { ref.current = el; }} type="button" onClick={onPress} className={className} {...data}>{body}</button>;
  }
  return <div className={LINE} {...data}>{body}</div>;
}
