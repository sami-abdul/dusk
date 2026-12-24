import { useRef, useState } from 'react';
import { readOlderBuilds } from '@/lib/found-workstreams-api';
import type { FoundWorkstreamDetail, WorkBuild, WorkBuildsAnswer } from '@/lib/types';

/** What was merged earlier than the panel shows at once, read one press at a time. */
export function useOlderBuilds({ id, builds: shown, older: first }: Pick<FoundWorkstreamDetail, 'id' | 'builds' | 'older'>) {
  const [read, setRead] = useState<{ builds: WorkBuild[]; older: WorkBuildsAnswer['older'] } | null>(null);
  const [state, setState] = useState<'still' | 'reading' | 'failed'>('still');
  /** The panel leaves the oldest out when a newer one is merged. That one is no part of what was read, so it is kept here. */
  const merged = useRef(new Map<string, WorkBuild>());
  for (const build of shown) if (build.stage === 'landed') merged.current.set(build.id, build);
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
  const lately = new Set(shown.map((build) => build.id));
  const before = read ? [...new Map([...read.builds, ...merged.current.values()].map((build) => [build.id, build])).values()] : [];
  return {
    builds: before.filter((build) => !lately.has(build.id)).sort((a, b) => (b.landedAt ?? '').localeCompare(a.landedAt ?? '')),
    left: next?.landed ?? 0, state, more,
  };
}
