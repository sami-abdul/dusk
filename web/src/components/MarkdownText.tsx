import type { ReactNode } from 'react';
import { safeHttpUrl } from '@/lib/api';

function renderInline(text: string, keyPrefix: string, plainLinks = false): ReactNode[] {
  const nodes: ReactNode[] = [];
  // Matches: `code`, **bold**, *italic*, [label](url), or bare https?://url
  const tokenRe =
    /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>)`"]+))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}_${idx++}`;

    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key}
          className="rounded bg-[var(--surface-subtle)] px-1 py-px font-mono text-[0.88em] text-[var(--ink)]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={key} className="font-semibold text-[var(--ink)]">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('*') && token.endsWith('*') && token.length > 2) {
      nodes.push(
        <em key={key} className="italic">
          {token.slice(1, -1)}
        </em>
      );
    } else if (match[2] && match[3]) {
      const href = safeHttpUrl(match[3]);
      if (href && !plainLinks) {
        nodes.push(
          <a
            key={key}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[var(--brand-ink)] underline decoration-[var(--brand-ink)]/40 underline-offset-2 hover:decoration-[var(--brand-ink)]"
          >
            {match[2]}
          </a>
        );
      } else {
        nodes.push(match[2]);
      }
    } else if (match[4]) {
      // Strip trailing sentence punctuation from bare URLs
      let rawUrl = match[4];
      let trailing = '';
      while (/[.,;:!?]$/.test(rawUrl)) {
        trailing = rawUrl.slice(-1) + trailing;
        rawUrl = rawUrl.slice(0, -1);
      }
      const href = safeHttpUrl(rawUrl);
      if (href && !plainLinks) {
        nodes.push(
          <a
            key={key}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="break-all text-[var(--brand-ink)] underline decoration-[var(--brand-ink)]/40 underline-offset-2 hover:decoration-[var(--brand-ink)]"
          >
            {rawUrl}
          </a>
        );
        if (trailing) nodes.push(trailing);
      } else {
        nodes.push(token);
      }
    } else {
      nodes.push(token);
    }
    lastIndex = tokenRe.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

/**
 * One line of light Markdown (code, bold, italic, links) for places a full message renderer
 * does not fit: queue rows, decision asks, palette results.
 */
export function InlineMarkdown({ text, plainLinks = false }: { text: string; plainLinks?: boolean }) {
  return <>{renderInline(text, 'inline', plainLinks)}</>;
}

/**
 * Full messages render through the rich content pipeline (GFM tables, CSV, images, code, HTML
 * previews). `MarkdownText` is kept as the name the views already import.
 */
export { RichContent as MarkdownText } from '@/components/rich/RichContent';
export type { RichContentProps as MarkdownTextProps } from '@/components/rich/RichContent';
