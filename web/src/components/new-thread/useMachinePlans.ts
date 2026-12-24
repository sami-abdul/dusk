import { useCallback, useEffect, useState } from 'react';
import { pr11Api } from '@/lib/pr11-api';
import type { ProviderCatalogEntry } from '@/lib/pr11-types';

/**
 * The plans on a machine, read each time the window opens and whenever `read` is called, because somebody may
 * sign in there meanwhile. Null until they are known, and empty when they cannot be read.
 */
export function useMachinePlans(open: boolean, environmentId: string | undefined): { plans: ProviderCatalogEntry[] | null; read: () => void } {
  const [known, setKnown] = useState<Readonly<Record<string, ProviderCatalogEntry[]>>>({});
  const read = useCallback(() => {
    if (!environmentId) return;
    void pr11Api.getProviderCatalog(environmentId).then(
      (plans) => setKnown((all) => ({ ...all, [environmentId]: plans })),
      // The list from before stays. Without one T3 picks the plan.
      () => setKnown((all) => ({ [environmentId]: [], ...all })),
    );
  }, [environmentId]);
  useEffect(() => {
    if (open) read();
  }, [open, read]);
  return { plans: environmentId ? known[environmentId] ?? null : null, read };
}
