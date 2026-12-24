import { ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { Source } from '@/lib/environments-api';

export function MachineBadge({ item }: { item: object }) {
  const { environmentName, stale } = item as Partial<Source>;
  return environmentName ? <span className="text-xs text-ink-secondary">
    {environmentName}{stale && <strong className="text-[var(--u-high-ink)]"> · Out of date</strong>}
  </span> : null;
}

/** In place of the reply box, for a card of a paired machine that takes no answer here: where the person can give one. */
export function AnswerElsewhere({ source, threadUrl }: { source: Source; threadUrl: string | null }) {
  if (!source.request) return <p data-read-only className="shrink-0 text-sm text-ink">
    {source.environmentName} can be read, but not answered from here.{' '}
    <a className="text-brand-ink" href="?view=settings&tab=connections">Allow replies in Connections</a>
  </p>;
  return <div data-answer-in-t3 className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-sm text-ink">
    <p>Answer this one in T3.</p>
    {threadUrl && <Button asChild variant="secondary" trailingIcon={ExternalLink}>
      <a href={threadUrl} target="_blank" rel="noopener noreferrer">Open in T3</a>
    </Button>}
  </div>;
}
