import { useEffect, useRef } from 'react';
import { toast } from '@/components/liquid-glass/glass-toast';
import type { FoundWorkstream } from '@/lib/types';

/** When each one came back, for those that were said. */
const KEY = 'ci.workBack';
/** What came back longer ago is no news on a device that never showed it. */
const NEWS_MS = 3 * 86_400_000;

function told(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}

/** Says once that a dismissed one is in the list again, because the person wrote there. */
export function useWorkBack(rows: readonly FoundWorkstream[], nowMs: number): void {
  /** Those that this page said, also in a browser that blocks its storage. */
  const here = useRef<Record<string, string>>({});
  useEffect(() => {
    const before = { ...told(), ...here.current };
    const back = rows.filter(({ backSince }) => backSince !== null);
    const fresh = back.filter(({ id, backSince }) => before[id] !== backSince);
    if (fresh.length === 0) return;
    for (const { id, backSince } of fresh) here.current[id] = backSince!;
    try {
      // One that is away for a moment, such as in a group that is hidden, was said all the same
      const still = Object.entries(before).filter(([, at]) => nowMs - Date.parse(at) < NEWS_MS);
      localStorage.setItem(KEY, JSON.stringify(Object.fromEntries([...still, ...back.map(({ id, backSince }) => [id, backSince])])));
    } catch {
      // A browser that blocks its storage says it again after a reload.
    }
    const news = fresh.filter(({ backSince }) => nowMs - Date.parse(backSince!) < NEWS_MS);
    if (news.length === 1) toast.info(`“${news[0].name}” is in your list again`, { description: 'You wrote in one of its threads after you dismissed it.' });
    else if (news.length > 1) toast.info(`${news.length} workstreams are in your list again`, { description: `You wrote in ${news.map(({ name }) => `“${name}”`).join(', ')} after you dismissed them.` });
    // The clock does not make anything fresh
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);
}
