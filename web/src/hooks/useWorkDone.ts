import { useEffect, useState } from 'react';
import { readFoundWorkstreams } from '@/lib/found-workstreams-api';
import { subscribeWorkstreamsFound } from '@/lib/live-events';

/** Whether an agent has finished something that the person has not looked at. */
export function useWorkDone(asks: boolean): boolean {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!asks) return;
    const controller = new AbortController();
    const read = () => void readFoundWorkstreams(controller.signal).then(({ groups, workstreams }) => {
      const hidden = new Set(groups.filter((group) => group.hidden).map(({ id }) => id));
      setDone(workstreams.some(({ finished, groupId }) => finished.length > 0 && !hidden.has(groupId)));
    }, () => {});
    read();
    const stop = subscribeWorkstreamsFound(read);
    return () => {
      stop();
      controller.abort();
    };
  }, [asks]);
  return done;
}
