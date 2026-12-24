import { Loader2 } from 'lucide-react';
import { ToneBadge } from '@/components/ToneBadge';

export const READING_WORDS = 'Reading your answer';

/** Stands where the count of open items does while the plan reads which of them the person's words settle. */
export const ReadingBadge = () => (
  <ToneBadge data-answer-reading icon={<Loader2 className="size-2.5 motion-safe:animate-spin" strokeWidth={2.2} aria-hidden />}>
    {READING_WORDS}
  </ToneBadge>
);
