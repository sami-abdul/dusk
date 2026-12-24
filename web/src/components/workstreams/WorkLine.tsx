import { plainWords } from '@dusk/shared/markdown';
import { useRef, type ReactNode } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { InlineMarkdown } from '@/components/MarkdownText';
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
  bad?: boolean;
  /** What its tool calls it, and the way there. */
  out: { label: string; href: string | null };
  index: number;
  register: RegisterLine;
}

/** One thing that waits in a workstream: its mark, what it is, how it stands, and at the end what its tool calls it. The whole line leads there. */
export function WorkLine({ mark, title, says, bad = false, out: { label, href }, index, register, ...data }: WorkLineProps & { [key: `data-${string}`]: string | undefined }) {
  const ref = useRef<HTMLDivElement>(null);
  const plainTitle = plainWords(title);
  useRegisterFluidHoverItem(href ? register : NOTHING, index, ref);
  return (
    <div ref={ref} className="work-line" {...data}>
      <span className="work-line-mark">{mark}</span>
      {href ? <a className="work-line-name" href={href} {...tab} {...whenCut(plainTitle)}><InlineMarkdown plainLinks text={title} /></a> : <span className="work-line-name" {...whenCut(plainTitle)}><InlineMarkdown plainLinks text={title} /></span>}
      <span className="work-line-out"><span>{label}</span>{href && <ArrowUpRight strokeWidth={1.8} aria-hidden />}</span>
      {says && <span className="work-line-says" data-bad={bad ? '' : undefined}>{says}</span>}
    </div>
  );
}
