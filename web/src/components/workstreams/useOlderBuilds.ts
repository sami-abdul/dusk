import { useRef, useState } from 'react';
import { readOlderBuilds } from '@/lib/found-workstreams-api';
import type { FoundWorkstreamDetail, WorkBuild, WorkBuildsAnswer } from '@/lib/types';

/** What was merged earlier than the panel shows at once, read one press at a time. */
export function useOlderBuilds({ id, builds: shown, older: first }: Pick<FoundWorkstreamDetail, 'id' | 'builds' | 'older'>) {
  const [read, setRead] = useState<WorkBuildsAnswer | null>(null);
  const [state, setState] = useState<'still' | 'reading' | 'failed'>('still');
  const recent = shown.filter((build) => build.stage === 'landed');
  const history = useRef({ id, first, recent, merged: new Map<string, WorkBuild>() });
  const previous = history.current;
  const lately = new Set(shown.map((build) => build.id));
  const displaced = previous.recent.filter((build) => !lately.has(build.id));
  // Carry forward only a tail displaced by newer merges. A smaller or replaced history invalidates outstanding reads too.
  const same = first && previous.first && first.landed === previous.first.landed + displaced.length &&
    (displaced.length ? displaced.every((build) => build.landedAt! <= first.before) : first.key === previous.first.key);
  if (previous.id !== id || (!same && (first || previous.first))) {
    history.current = { id, first, recent, merged: new Map() };
    if (read) setRead(null);
    if (state !== 'still') setState('still');
  }
  const page = history.current;
  page.first = first;
  page.recent = recent;
  if (same && (read || state === 'reading')) for (const one of displaced) page.merged.set(one.id, one);
  const next = read ? read.older : first;
  const more = async () => {
    if (!next || state === 'reading') return;
    setState('reading');
    try {
      const { builds, older } = await readOlderBuilds(id, next.before);
      if (page !== history.current) return;
      setRead((was) => ({ builds: [...(was?.builds ?? []), ...builds], older }));
      setState('still');
    } catch {
      if (page === history.current) setState('failed');
    }
  };
  const before = read ? [...new Map([...read.builds, ...page.merged.values()].map((build) => [build.id, build])).values()] : [];
  return {
    builds: before.filter((build) => !lately.has(build.id)).sort((a, b) => (b.landedAt ?? '').localeCompare(a.landedAt ?? '')),
    left: next?.landed ?? 0, state, more,
  };
}
