import { Loader2 } from 'lucide-react';
import { ToneBadge } from '@/components/ToneBadge';

export const READING_WORDS = 'Reading your answer';

/**
 * Stands where the count of open items does while the plan reads which of them the person's words settle. In a list
 * it takes the room of `count`, the words it stands for, because a wider one would move the rows below.
 */
export function ReadingBadge({ count }: { count?: string }) {
  const sign = <Loader2 className="size-2.5 shrink-0 motion-safe:animate-spin" strokeWidth={2.2} aria-hidden />;
  if (!count) return <ToneBadge data-answer-reading icon={sign}>{READING_WORDS}</ToneBadge>;
  return (
    <ToneBadge data-answer-reading numeric className="relative">
      <span className="invisible" aria-hidden>{count}</span>
      <span className="absolute inset-0 flex items-center justify-center gap-1">
        {sign}
        <span>Reading<span className="sr-only"> your answer</span></span>
      </span>
    </ToneBadge>
  );
}
