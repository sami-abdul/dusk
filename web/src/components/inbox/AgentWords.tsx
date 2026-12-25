import { Fragment, useMemo } from 'react';
import { linesOf, piecesOf } from '@/lib/agent-words';
import { cn } from '@/lib/utils';

const Mark = ({ name }: { name: string }) => <span data-letter-mark
  className="mx-px rounded-[4px] bg-[var(--u-high-soft)] px-1 font-sans text-[11px] whitespace-nowrap text-[var(--u-high-ink)]">{name}</span>;

/** A line with a mark where a page would show nothing. In code, words that read from right to left turn around alone. */
const Line = ({ text, isCode }: { text: string; isCode: boolean }) => piecesOf(text).map((piece, at) => (
  piece.name ? <Fragment key={at}>{piece.isForeign && piece.text}<Mark name={piece.name} /></Fragment>
    : piece.isRtl && isCode ? <bdi key={at}>{piece.text}</bdi> : piece.text));

/** An agent-supplied label (such as a tool field name) shown inline, with hidden letters and line breaks marked. */
export function AgentInline({ text }: { text: string }) {
  const parts = text.split('\n');
  return <span dir="ltr" className="font-mono [overflow-wrap:anywhere]">
    {parts.map((part, at) => <Fragment key={at}>{at > 0 && <Mark name="U+000A" />}<Line text={part} isCode /></Fragment>)}
  </span>;
}

/**
 * What an agent wrote, letter by letter and to its end, in a frame that nothing else on a card has. It is no Markdown, so
 * nothing in it can look like a link or a button. `isCode`: a command, a file or a folder. Its lines have numbers, so that
 * a long one cannot pass for two.
 */
export function AgentWords({ text, isCode = false }: { text: string; isCode?: boolean }) {
  const lines = useMemo(() => linesOf(text), [text]);
  const width = `${String(lines.at(-1)!.at).length}ch`;
  return <div data-agent-words={isCode ? 'code' : 'prose'} dir={isCode ? 'ltr' : undefined}
    className={cn('rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2.5 py-2', isCode && 'font-mono text-[12.5px] leading-[19px]')}>
    {lines.map(({ at, text: line, empty }) => <div key={at} className="flex gap-2.5">
      {isCode && lines.length > 1 && <span aria-hidden className="shrink-0 text-right text-[var(--ink-tertiary)] select-none" style={{ width }}>{at}</span>}
      <p dir={isCode ? undefined : 'auto'} className="min-h-[1lh] min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
        {empty ? <Mark name={`${empty} empty lines`} /> : <Line text={line} isCode={isCode} />}
      </p>
    </div>)}
  </div>;
}
