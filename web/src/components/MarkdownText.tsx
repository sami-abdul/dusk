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
      if (href && !plainLinks) {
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
      if (href && !plainLinks) {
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

export function InlineMarkdown({ text, plainLinks = false }: { text: string; plainLinks?: boolean }) {
  return <>{renderInline(text, 'inline', plainLinks)}</>;
}

function parseFenceOpen(line: string): { fence: string; len: number; info: string } | null {
  const m = line.trim().match(/^(`{3,}|~{3,})(.*)$/);
  if (!m) return null;
  return { fence: m[1][0], len: m[1].length, info: m[2] };
}

function isHorizontalRule(line: string): boolean {
  return /^[-*_]{3,}\s*$/.test(line.trim());
}

function matchHeading(line: string): { level: number; text: string } | null {
  const m = line.match(/^(#{1,4})\s+(.+)$/);
  if (!m) return null;
  const text = m[2].trim();
  if (!text) return null;
  return { level: m[1].length, text };
}

function isBlockquote(line: string): boolean {
  return line.trim().startsWith('>');
}

function isUnorderedListItem(line: string): boolean {
  return /^\s*[-*•]\s+/.test(line);
}

function matchOrderedListItem(line: string): { num: number; text: string } | null {
  const m = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
  if (!m) return null;
  return { num: Number(m[1]), text: m[2] };
}

function isSpecialBlockStart(line: string): boolean {
  return (
    line.trim() === '' ||
    parseFenceOpen(line) !== null ||
    matchHeading(line) !== null ||
    isUnorderedListItem(line) ||
    matchOrderedListItem(line) !== null ||
    isBlockquote(line) ||
    isHorizontalRule(line)
  );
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

    // Fenced code block (``` or ~~~), supporting info strings with spaces and single-line fences
    const fenceOpen = parseFenceOpen(line);
    if (fenceOpen) {
      const { fence, len: fenceLen, info } = fenceOpen;
      const closingFence = fence.repeat(fenceLen);
      const trimmedInfo = info.trim();
      // Single-line fence like ```bash npm install``` or ```npm i```
      if (trimmedInfo.endsWith(closingFence) && trimmedInfo.length > closingFence.length) {
        const inlineCode = trimmedInfo.slice(0, -closingFence.length).trim();
        blocks.push(
          <div
            key={`b_${blockKey++}`}
            className="overflow-x-auto rounded-lg border border-[var(--hairline)] bg-[var(--surface-subtle)] px-3 py-2"
          >
            <pre className="m-0 font-mono text-[12px] leading-relaxed text-[var(--ink)]">
              <code>{inlineCode}</code>
            </pre>
          </div>
        );
        i++;
        continue;
      }

      const lang = trimmedInfo.split(/\s+/)[0] ?? '';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length) {
        const trimmed = lines[i].trim();
        if (
          trimmed.startsWith(closingFence) &&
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
    if (isHorizontalRule(line)) {
      blocks.push(<hr key={`b_${blockKey++}`} className="border-[var(--hairline)]" />);
      i++;
      continue;
    }

    // Heading (#, ##, ###)
    const heading = matchHeading(line);
    if (heading) {
      const cls =
        heading.level === 1
          ? 'text-[15px] font-semibold text-[var(--ink)]'
          : heading.level === 2
            ? 'text-[14px] font-semibold text-[var(--ink)]'
            : 'text-[13px] font-semibold text-[var(--ink)]';
      blocks.push(
        <div key={`b_${blockKey++}`} className={cls}>
          {renderInline(heading.text, `h_${blockKey}`)}
        </div>
      );
      i++;
      continue;
    }

    // Blockquote
    if (isBlockquote(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && isBlockquote(lines[i])) {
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
    if (isUnorderedListItem(line)) {
      const items: string[] = [];
      while (i < lines.length && isUnorderedListItem(lines[i])) {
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

    // Ordered list (preserve original item numbers via <ol start> and <li value>)
    if (matchOrderedListItem(line)) {
      const items: { num: number; text: string }[] = [];
      while (i < lines.length) {
        const m = matchOrderedListItem(lines[i]);
        if (!m) break;
        items.push(m);
        i++;
      }
      const startNum = items[0]?.num ?? 1;
      blocks.push(
        <ol key={`b_${blockKey++}`} start={startNum} className="list-decimal space-y-1 pl-5">
          {items.map((it, idx) => (
            <li key={idx} value={it.num}>
              {renderInline(it.text, `ol_${blockKey}_${idx}`)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // Paragraph (guaranteed to consume at least 1 line so parser can never stall)
    const paraLines: string[] = [lines[i]];
    i++;
    while (i < lines.length && !isSpecialBlockStart(lines[i])) {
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
