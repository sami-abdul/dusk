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
  /** Opens it right here. It leads nowhere else then. */
  onOpen?: () => void;
  index: number;
  register: RegisterLine;
  /** What can be done about it, at the end of how it stands. */
  children?: ReactNode;
}

/** One thing that waits in a workstream: its mark, what it is, how it stands, and at the end what its tool calls it. The whole line leads there. */
export function WorkLine({ mark, title, says, bad = false, out: { label, href }, onOpen, index, register, children, ...data }: WorkLineProps & { [key: `data-${string}`]: string | undefined }) {
  const ref = useRef<HTMLDivElement>(null);
  const plainTitle = plainWords(title);
  useRegisterFluidHoverItem(href || onOpen ? register : NOTHING, index, ref);
  const name = { className: 'work-line-name', ...whenCut(plainTitle) };
  const words = <InlineMarkdown plainLinks text={title} />;
  return (
    <div ref={ref} className="work-line" {...data}>
      <span className="work-line-mark">{mark}</span>
      {onOpen ? <button type="button" onClick={onOpen} {...name}>{words}</button> : href ? <a href={href} {...tab} {...name}>{words}</a> : <span {...name}>{words}</span>}
      <span className="work-line-out"><span>{label}</span>{href && !onOpen && <ArrowUpRight strokeWidth={1.8} aria-hidden />}</span>
      {says && <span className="work-line-says" data-bad={bad ? '' : undefined}>{says}</span>}
      {children}
    </div>
  );
}
