import { AlertTriangle } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import { Banner, BannerDescription, BannerTitle } from '@/components/ui/banner';
import type { T3Coverage } from '@/lib/types';

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What was left out of T3's history, in words, or null when all of it was read. */
export function coverageWords(coverage: T3Coverage | null | undefined): { title: string; line: string } | null {
  if (!coverage?.incomplete) return null;
  const { threadsScanned, threadsOmitted, messageWindowsTruncated, asksOmitted, draftsUnread = 0, threadsUnread = 0 } = coverage;
  const parts = [
    threadsUnread > 0 && `${count(threadsUnread, 'thread holds', 'threads hold')} something that cannot be read, so new questions there may be missing.`,
    threadsOmitted > 0 && `${BRAND.name} read your ${threadsScanned} newest threads. ${count(threadsOmitted, 'older one is', 'older ones are')} left out.`,
    messageWindowsTruncated > 0 && `In ${count(messageWindowsTruncated, 'long thread', 'long threads')} it read only the newest messages.`,
    asksOmitted > 0 && `${count(asksOmitted, 'more question is', 'more questions are')} not listed.`,
    draftsUnread > 0 && `In ${count(draftsUnread, 'very long message', 'very long messages')} it could not read every draft.`,
  ].filter(Boolean);
  return {
    title: threadsUnread > 0 ? 'Some threads were read only in part' : threadsOmitted > 0 ? 'Some older threads are left out'
      : asksOmitted > 0 ? 'Some questions are not listed'
      : messageWindowsTruncated > 0 || draftsUnread === 0 ? 'Some threads were read only in part'
      : 'Some drafts may be missing',
    line: [...parts, 'Look for the rest in T3.'].join(' '),
  };
}

export function T3CoverageBanner({
  coverage,
  className,
}: {
  coverage?: T3Coverage | null;
  className?: string;
}) {
  const words = coverageWords(coverage);
  if (!words) return null;
  return (
    <Banner
      status="warning"
      size="compact"
      icon={AlertTriangle}
      data-t3-coverage-warning
      className={className}
    >
      <BannerTitle>{words.title}</BannerTitle>
      <BannerDescription>{words.line}</BannerDescription>
    </Banner>
  );
}
