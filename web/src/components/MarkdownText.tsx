import { Fragment, memo, type ReactNode } from 'react';
import { phrasesOf, type Phrase } from '@dusk/shared/markdown';
import { safeHttpUrl } from '@/lib/api';
import { cn } from '@/lib/utils';

const LINK =
  'text-[var(--brand-ink)] underline decoration-[var(--brand-ink)]/40 underline-offset-2 hover:decoration-[var(--brand-ink)]';
/** A link that says nothing but its address breaks anywhere. */
const ADDRESS = /^(?:https?:\/\/|www\.)\S+$/i;

function Words({ text, bold, italic, struck, code }: Phrase) {
  let words: ReactNode = text;
  if (code) words = <code className="rounded bg-[var(--surface-subtle)] px-1 py-px font-mono text-[0.88em] text-[var(--ink)]">{words}</code>;
  if (struck) words = <del>{words}</del>;
  if (italic) words = <em className="italic">{words}</em>;
  if (bold) words = <strong className="font-semibold text-[var(--ink)]">{words}</strong>;
  return words;
}

/**
 * A text in Markdown as one line, for the places a whole message does not fit: queue rows, decision
 * asks, results of Search. It is read as `MarkdownText` reads it, so neither shows a mark.
 */
export const InlineMarkdown = memo(function InlineMarkdown({ text, plainLinks = false, exact }: { text: string; plainLinks?: boolean; exact?: boolean }) {
  if (exact) return text;
  const phrases = phrasesOf(text);
  const line: ReactNode[] = [];
  for (let from = 0, to: number; from < phrases.length; from = to) {
    const { href } = phrases[from];
    // A link with a bold word in it is several phrases, and one link.
    to = from + 1;
    while (href && phrases[to]?.href === href) to++;
    const words = phrases.slice(from, to).map((phrase, index) => <Words key={index} {...phrase} />);
    const address = href && !plainLinks ? safeHttpUrl(href) : null;
    line.push(address
      ? <a key={from} href={address} target="_blank" rel="noopener noreferrer" className={cn(LINK, ADDRESS.test(phrases[from].text) && 'break-all')}>{words}</a>
      : <Fragment key={from}>{words}</Fragment>);
  }
  return <>{line}</>;
});

/**
 * Full messages render through the rich content pipeline (GFM tables, CSV, images, code, HTML
 * previews). `MarkdownText` is kept as the name the views already import.
 */
export { RichContent as MarkdownText } from '@/components/rich/RichContent';
export type { RichContentProps as MarkdownTextProps } from '@/components/rich/RichContent';
