import { useCallback, type Dispatch, type SetStateAction } from 'react';
import { api } from '@/lib/api';
import type { DashboardSnapshot } from '@/lib/types';

/**
 * Sets the filter back to a group that was hidden and shows again. The live state that says so can still be on its way, and
 * by the one before it the filter falls back to "All". So it is set once more when the newest state has been read.
 */
export function useFilterAgain(take: (state: DashboardSnapshot) => void, setFilter: Dispatch<SetStateAction<string>>): (group: string) => void {
  return useCallback((group: string) => {
    const back = () => setFilter((now) => (now === 'all' ? group : now));
    back();
    void api.getSnapshot().then(take).then(back, () => undefined);
  }, [take, setFilter]);
}
