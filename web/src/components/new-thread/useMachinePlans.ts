import { useCallback, useEffect, useState } from 'react';
import { pr11Api } from '@/lib/pr11-api';
import type { ProviderCatalogEntry } from '@/lib/pr11-types';

/** What each machine said last while this page is open, so that its next card or window has its plans at once. */
let last: Readonly<Record<string, ProviderCatalogEntry[]>> = {};

/**
 * The plans on a machine, read each time a window or a card of it opens and whenever `read` is called, because
 * somebody may sign in there meanwhile. A card that stays open has them read again when its `news` of them is another
 * one. Null until they are known, and empty when they cannot be read.
 */
export function useMachinePlans(open: boolean, environmentId: string | undefined, news = ''): { plans: ProviderCatalogEntry[] | null; read: () => void } {
  const [known, setKnown] = useState(last);
  const read = useCallback(() => {
    if (!environmentId) return;
    void pr11Api.getProviderCatalog(environmentId).then(
      (plans) => { last = { ...last, [environmentId]: plans }; },
      // The list from before stays. Without one T3 picks the plan.
      () => { last = { [environmentId]: [], ...last }; },
    ).then(() => setKnown(last));
  }, [environmentId]);
  useEffect(() => {
    if (open) read();
  }, [open, read, news]);
  return { plans: environmentId ? known[environmentId] ?? null : null, read };
}
