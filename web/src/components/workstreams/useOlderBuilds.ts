import { useState } from 'react';
import { readOlderBuilds } from '@/lib/found-workstreams-api';
import type { WorkBuild, WorkBuildsAnswer } from '@/lib/types';

/** What was merged earlier than the panel shows at once, read one press at a time. */
export function useOlderBuilds(id: string, first: WorkBuildsAnswer['older']) {
  const [read, setRead] = useState<{ builds: WorkBuild[]; older: WorkBuildsAnswer['older'] } | null>(null);
  const [state, setState] = useState<'still' | 'reading' | 'failed'>('still');
  const next = read ? read.older : first;
  const more = async () => {
    if (!next || state === 'reading') return;
    setState('reading');
    try {
      const { builds, older } = await readOlderBuilds(id, next.before);
      setRead((was) => ({ builds: [...(was?.builds ?? []), ...builds], older }));
      setState('still');
    } catch {
      setState('failed');
    }
  };
  return { builds: read?.builds ?? [], left: next?.landed ?? 0, state, more };
}
