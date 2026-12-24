import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { recallList, rememberList } from '@/components/inbox/queue-place';
import { resolveFilter } from '@/lib/groups';
import type { DashboardSnapshot } from '@/lib/types';

/** How long the filter waits for a group to show again. After that the person has gone on without it. */
const WAIT_MS = 10_000;

/**
 * The filter of the whole app: one of the groups of Workstreams, or all of them. A reload comes back to the last one, and
 * a link opens its card in whichever it is. Returns the filter, what chooses another one, and what goes back to a group
 * that was hidden by mistake. The state that shows that group again can still be on its way, so the filter waits for it
 * until something else is chosen.
 */
export function useGroupFilter(snapshot: DashboardSnapshot | null) {
  const [chosen, setChosen] = useState(() =>
    new URLSearchParams(window.location.search).has('card') ? 'all' : (recallList().workspace ?? 'all')
  );
  useEffect(() => rememberList({ workspace: chosen }), [chosen]);
  // Derived before the children render, so they never see an empty list for a moment
  const filter = resolveFilter(chosen, snapshot);
  const shown = useRef(filter);
  const awaited = useRef<{ group: string; until: number } | null>(null);
  useLayoutEffect(() => {
    const back = awaited.current && Date.now() < awaited.current.until ? resolveFilter(awaited.current.group, snapshot) : 'all';
    if (back !== 'all') awaited.current = null;
    shown.current = filter;
    const next = back === 'all' ? filter : back;
    if (next !== chosen) setChosen(next);
  }, [snapshot, chosen, filter]);
  const choose = useCallback((group: string) => {
    awaited.current = null;
    setChosen(group);
  }, []);
  const goBackTo = useCallback((group: string) => {
    if (shown.current !== 'all') return;
    awaited.current = { group, until: Date.now() + WAIT_MS };
    setChosen(group);
  }, []);
  return [filter, choose, goBackTo] as const;
}
