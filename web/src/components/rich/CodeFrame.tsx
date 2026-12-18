import { CodeBlock } from '@/components/ui/code-block';
import { cn } from '@/lib/utils';
import { looksLikeDiff } from './text';

const LANGUAGE_LABELS: Record<string, string> = {
  js: 'JavaScript',
  jsx: 'JSX',
  ts: 'TypeScript',
  tsx: 'TSX',
  py: 'Python',
  python: 'Python',
  sh: 'Shell',
  bash: 'Shell',
  zsh: 'Shell',
  shell: 'Shell',
  json: 'JSON',
  yaml: 'YAML',
  yml: 'YAML',
  sql: 'SQL',
  md: 'Markdown',
  markdown: 'Markdown',
  html: 'HTML',
  css: 'CSS',
  diff: 'Diff',
  patch: 'Diff',
  csv: 'CSV',
  tsv: 'TSV',
  text: 'Text',
  txt: 'Text',
};

export function languageLabel(lang: string | null | undefined): string {
  if (!lang) return 'Code';
  return LANGUAGE_LABELS[lang.toLowerCase()] ?? lang;
}

function DiffLines({ code }: { code: string }) {
  const lines = code.replace(/\n$/, '').split('\n');
  return (
    <pre>
      <code>
        {lines.map((line, i) => {
          const added = line.startsWith('+') && !line.startsWith('+++');
          const removed = line.startsWith('-') && !line.startsWith('---');
          const hunk = line.startsWith('@@');
          return (
            <span
              key={i}
              data-diff={added ? 'add' : removed ? 'remove' : hunk ? 'hunk' : undefined}
              className={cn(
                '-mx-[1em] block px-[1em]',
                added && 'bg-[var(--ok-soft)] text-[var(--ok-ink)]',
                removed && 'bg-[var(--u-urgent-soft)] text-[var(--u-urgent-ink)]',
                hunk && 'text-[var(--brand-ink)]'
              )}
            >
              {line || '\n'}
            </span>
          );
        })}
      </code>
    </pre>
  );
}

/**
 * A fenced code block in the Fluid code frame: language pill, animated copy button, a height
 * cap with scroll, and tinted added and removed lines for a diff.
 */
export function CodeFrame({
  code,
  lang,
  maxHeight = 440,
  className,
}: {
  code: string;
  lang?: string | null;
  maxHeight?: number;
  className?: string;
}) {
  const normalized = (lang ?? '').toLowerCase();
  const isDiff = normalized === 'diff' || normalized === 'patch' || (!normalized && looksLikeDiff(code));
  const lineCount = code.split('\n').length;
  return (
    <CodeBlock
      code={code}
      language={isDiff ? 'Diff' : languageLabel(lang)}
      // Short snippets take their own height; long ones scroll inside the cap.
      maxHeight={lineCount > 22 ? maxHeight : undefined}
      size="compact"
      data-code-frame={isDiff ? 'diff' : normalized || 'plain'}
      className={cn('not-typeset', className)}
    >
      {isDiff ? <DiffLines code={code} /> : undefined}
    </CodeBlock>
  );
}
