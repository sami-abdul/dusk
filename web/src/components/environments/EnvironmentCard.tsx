import type { Source } from '@/lib/environments-api';

export function MachineBadge({ item }: { item: object }) {
  const { environmentName, stale } = item as Partial<Source>;
  return environmentName ? <span className="text-xs text-ink-secondary">
    {environmentName}{stale && <strong className="text-[var(--u-high-ink)]"> · Out of date</strong>}
  </span> : null;
}

/** In place of the reply box of a paired machine that may only be read. */
export function AnswerElsewhere({ source }: { source: Source }) {
  return <p data-read-only className="shrink-0 text-sm text-ink">
    {source.environmentName} can be read, but not answered from here.{' '}
    <a className="text-brand-ink" href="?view=settings&tab=connections">Allow replies in Connections</a>
  </p>;
}
