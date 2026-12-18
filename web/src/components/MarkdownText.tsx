import type { ReactNode } from 'react';
import { safeHttpUrl } from '@/lib/api';

function renderInline(text: string, keyPrefix: string): ReactNode[] {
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
          className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[0.88em] text-[var(--ink)]"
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
      if (href) {
        nodes.push(
          <a
            key={key}
            href={href}
            target="_blank"
            rel="noreferrer"
            className="text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-2 hover:decoration-[var(--accent)]"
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
      if (href) {
        nodes.push(
          <a
            key={key}
            href={href}
            target="_blank"
            rel="noreferrer"
            className="break-all text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-2 hover:decoration-[var(--accent)]"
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

export function InlineMarkdown({ text }: { text: string }) {
  return <>{renderInline(text, 'inline')}</>;
}

export function MarkdownText({
  content,
  className = '',
  compact = false,
}: {
  content: string;
  className?: string;
  compact?: boolean;
}) {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Skip blank lines
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block (``` or ~~~)
    const fenceMatch = line.trim().match(/^(`{3,}|~{3,})([\w-]*)$/);
    if (fenceMatch) {
      const fence = fenceMatch[1][0];
      const fenceLen = fenceMatch[1].length;
      const lang = fenceMatch[2];
      const codeLines: string[] = [];
      i++;
      while (i < lines.length) {
        const trimmed = lines[i].trim();
        if (
          trimmed.startsWith(fence.repeat(fenceLen)) &&
          trimmed.replace(new RegExp(`\\${fence}`, 'g'), '').trim() === ''
        ) {
          i++;
          break;
        }
        codeLines.push(lines[i]);
        i++;
      }
      blocks.push(
        <div
          key={`b_${blockKey++}`}
          className="overflow-x-auto rounded-lg border border-[var(--hairline)] bg-[var(--surface-subtle)] px-3 py-2"
        >
          {lang && (
            <div className="mb-1 font-mono text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">
              {lang}
            </div>
          )}
          <pre className="m-0 font-mono text-[12px] leading-relaxed text-[var(--ink)]">
            <code>{codeLines.join('\n')}</code>
          </pre>
        </div>
      );
      continue;
    }

    // Horizontal rule
    if (/^[-*_]{3,}\s*$/.test(line.trim())) {
      blocks.push(<hr key={`b_${blockKey++}`} className="border-[var(--hairline)]" />);
      i++;
      continue;
    }

    // Heading (#, ##, ###)
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2].trim();
      const cls =
        level === 1
          ? 'text-[15px] font-semibold text-[var(--ink)]'
          : level === 2
            ? 'text-[14px] font-semibold text-[var(--ink)]'
            : 'text-[13px] font-semibold text-[var(--ink)]';
      blocks.push(
        <div key={`b_${blockKey++}`} className={cls}>
          {renderInline(text, `h_${blockKey}`)}
        </div>
      );
      i++;
      continue;
    }

    // Blockquote
    if (line.trim().startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push(
        <blockquote
          key={`b_${blockKey++}`}
          className="border-l-2 border-[var(--hairline-strong)] pl-3 text-[var(--ink-secondary)]"
        >
          {quoteLines.map((ql, qi) => (
            <p key={qi} className={qi > 0 ? 'mt-1' : ''}>
              {renderInline(ql, `q_${blockKey}_${qi}`)}
            </p>
          ))}
        </blockquote>
      );
      continue;
    }

    // Unordered list (- or *)
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*•]\s+/, ''));
        i++;
      }
      blocks.push(
        <ul key={`b_${blockKey++}`} className="list-disc space-y-1 pl-5">
          {items.map((it, idx) => (
            <li key={idx}>{renderInline(it, `ul_${blockKey}_${idx}`)}</li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list (1. )
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ''));
        i++;
      }
      blocks.push(
        <ol key={`b_${blockKey++}`} className="list-decimal space-y-1 pl-5">
          {items.map((it, idx) => (
            <li key={idx}>{renderInline(it, `ol_${blockKey}_${idx}`)}</li>
          ))}
        </ol>
      );
      continue;
    }

    // Paragraph (preserve deliberate single line breaks inside a paragraph block)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^(`{3,}|~{3,})/.test(lines[i].trim()) &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+[.)]\s+/.test(lines[i]) &&
      !lines[i].trim().startsWith('>') &&
      !/^[-*_]{3,}\s*$/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    const pKey = blockKey++;
    blocks.push(
      <p key={`b_${pKey}`} className="break-words">
        {paraLines.map((pl, pi) => (
          <span key={pi}>
            {pi > 0 && <br />}
            {renderInline(pl, `p_${pKey}_${pi}`)}
          </span>
        ))}
      </p>
    );
  }

  return (
    <div
      className={`${compact ? 'space-y-1.5 text-[13px]' : 'space-y-2.5 text-[13.5px]'} leading-relaxed ${className}`}
    >
      {blocks}
    </div>
  );
}
