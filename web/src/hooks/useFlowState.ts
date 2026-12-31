import { useEffect, useRef, useState } from 'react';
import type { DashboardSnapshot, FlowState } from '@dusk/shared';

/** After a start Dusk says that it has a list only once it has read it. For so long the page takes it for there. */
export const FLOW_STAYS_MS = 30_000;
/** So long a page that opens on Flow waits for it. */
export const FLOW_COMES_MS = 5_000;

/**
 * What the state says of Flow. Dusk does not name its list for a moment after each start, and nobody loses an open question by
 * that: what was there stays for a while. `isAwaited` is for a page that opened on Flow and has not heard of a list yet.
 */
export function useFlowState(snapshot: DashboardSnapshot | null, opensOnFlow: boolean): { flow: FlowState | undefined; isAwaited: boolean } {
  const now = snapshot?.flow;
  const last = useRef<FlowState | undefined>(undefined);
  if (now) last.current = now;
  const [isOver, setOver] = useState(false);
  const isMissing = snapshot !== null && !now && !isOver && (last.current !== undefined || opensOnFlow);
  useEffect(() => {
    if (now) setOver(false);
    if (!isMissing) return;
    const timer = setTimeout(() => {
      last.current = undefined;
      setOver(true);
    }, last.current ? FLOW_STAYS_MS : FLOW_COMES_MS);
    return () => clearTimeout(timer);
  }, [isMissing, now === undefined]);
  return { flow: now ?? (isOver ? undefined : last.current), isAwaited: isMissing && !last.current };
}
