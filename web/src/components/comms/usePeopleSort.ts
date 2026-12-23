import { useCallback, useState } from 'react';
import type { PeopleSort } from '@/lib/comms-people';

const KEY = 'ci.comms.sort';

/** The order of the list, remembered in this browser. */
export function usePeopleSort(): [PeopleSort, (sort: PeopleSort) => void] {
  const [sort, setSort] = useState<PeopleSort>(() => {
    try {
      return window.localStorage.getItem(KEY) === 'longest_wait' ? 'longest_wait' : 'newest';
    } catch {
      return 'newest';
    }
  });
  const choose = useCallback((next: PeopleSort) => {
    setSort(next);
    try {
      if (next === 'longest_wait') window.localStorage.setItem(KEY, next);
      else window.localStorage.removeItem(KEY);
    } catch {
      // Kept for this page
    }
  }, []);
  return [sort, choose];
}
