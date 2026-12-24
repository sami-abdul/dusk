import { useRef, type ReactNode } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { RegisterLine } from '@/components/side-panel';
import { useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { whenCut } from '@/lib/cut-text';

const tab = { target: '_blank', rel: 'noopener noreferrer' } as const;
const NOTHING: RegisterLine = () => {};

export interface WorkLineProps {
  mark: ReactNode;
  title: string;
  /** How it stands, in a few words. */
  says?: string;
  saysTitle?: string;
  bad?: boolean;
  /** What its tool calls it, and the way there. */
  out: { label: string; href: string | null };
  index: number;
  register: RegisterLine;
}

/** One thing that waits in a workstream: its mark, what it is, how it stands, and at the end what its tool calls it. The whole line leads there. */
export function WorkLine({ mark, title, says, saysTitle, bad = false, out: { label, href }, index, register, ...data }: WorkLineProps & { [key: `data-${string}`]: string | undefined }) {
  const ref = useRef<HTMLDivElement>(null);
  useRegisterFluidHoverItem(href ? register : NOTHING, index, ref);
  return (
    <div ref={ref} className="work-build-line" {...data}>
      <span className="work-build-mark">{mark}</span>
      {href ? <a className="work-build-name" href={href} {...tab} {...whenCut(title)}>{title}</a> : <span className="work-build-name" {...whenCut(title)}>{title}</span>}
      <span className="work-build-out"><span>{label}</span>{href && <ArrowUpRight strokeWidth={1.8} aria-hidden />}</span>
      {says && <span className="work-build-says" data-bad={bad ? '' : undefined} title={saysTitle || undefined}>{says}</span>}
    </div>
  );
}
