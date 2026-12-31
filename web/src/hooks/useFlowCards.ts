import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { DashboardSnapshot, FlowState } from '@dusk/shared';

type Sending = typeof import('@/lib/flow-sending');
const never = () => () => undefined;
const zero = () => 0;

/** The state with the questions of Flow closed and opened as they were pressed here. Without a list none of that is loaded. */
export function useFlowCards(snapshot: DashboardSnapshot | null, flow: FlowState | undefined): DashboardSnapshot | null {
  const [sending, setSending] = useState<Sending | null>(null);
  const isThere = flow !== undefined;
  useEffect(() => {
    if (isThere) void import('@/lib/flow-sending').then(setSending, () => undefined);
  }, [isThere]);
  const at = useSyncExternalStore(sending?.subscribeAnswers ?? never, sending?.answersVersion ?? zero, zero);
  return useMemo(() => (snapshot && flow && sending ? sending.withAnswers(snapshot, flow) : snapshot), [snapshot, flow, sending, at]);
}
