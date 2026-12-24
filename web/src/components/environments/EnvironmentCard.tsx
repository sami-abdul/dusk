import { ExternalLink } from 'lucide-react';
import { InTheBrowser } from '@/components/inbox/InTheBrowser';
import { Button } from '@/components/ui/button';
import type { Source } from '@/lib/environments-api';
import { threadWords, useOpenInT3 } from '@/lib/open-in-t3';

export function MachineBadge({ item }: { item: object }) {
  const { environmentName, stale } = item as Partial<Source>;
  return environmentName ? <span className="text-xs text-ink-secondary">
    {environmentName}{stale && <strong className="text-[var(--u-high-ink)]"> · Out of date</strong>}
  </span> : null;
}

/** In place of the reply box, for a card of a paired machine that takes no answer here: where the person can give one. */
export function AnswerElsewhere({ source, threadLink }: { source: Source; threadLink: string | null }) {
  const { link, inBrowser, place } = useOpenInT3()(threadLink);
  if (!source.request) return <p data-read-only className="shrink-0 text-sm text-ink">
    {source.environmentName} can be read, but not answered from here.{' '}
    <a className="text-brand-ink" href="?view=settings&tab=connections">Allow replies in Connections</a>
  </p>;
  return <div data-answer-in-t3 className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-sm text-ink">
    <p>Answer this one in {place ?? 'T3'}.</p>
    {link && <Button asChild variant="secondary" trailingIcon={ExternalLink}>
      <a {...link}>{threadWords(inBrowser)}</a>
    </Button>}
    <InTheBrowser link={inBrowser} />
  </div>;
}
