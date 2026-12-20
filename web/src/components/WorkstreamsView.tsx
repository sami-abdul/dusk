import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronsDownUp, ChevronsUpDown, ListChecks, RefreshCw, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ViewSkeleton } from '@/components/LoadingSkeleton';
import { formatRelativeTime } from '@/lib/api';
import { fetchWorkstreams, type TrackerSnapshot, type Tracker } from '@/lib/workstreams-api';
import { WorkstreamList } from './workstreams/WorkstreamRow';
import { filterWorkstreams, toggleStream, type Focus, type WorkstreamFilters } from './workstreams/filters';

type WorkstreamsViewProps = Pick<WorkstreamFilters, 'workspaceFilter' | 'visibleWorkspaceIds'> & {
  onOpenSettings?: () => void;
};

export function WorkstreamsView(props: WorkstreamsViewProps) {
  const [data, setData] = useState<TrackerSnapshot>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(true);
  const current = useRef<AbortController | null>(null);

  const load = useCallback(async (force = false) => {
    if (current.current) return;
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    try {
      const snapshot = await fetchWorkstreams(force, controller.signal);
      if (controller.signal.aborted) return;
      setData(snapshot);
      setFailed(false);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (current.current === controller) {
        current.current = null;
        setBusy(false);
      }
    }
  }, []);

  useEffect(() => {
    const sync = () => { if (!document.hidden) void load(); };
    void load();
    const interval = window.setInterval(sync, 120_000);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', sync);
      current.current?.abort();
      current.current = null;
    };
  }, [load]);

  if (!data && !failed) return <ViewSkeleton view="workstreams" />;
  return <WorkstreamsBoard {...props} data={data} failed={failed} busy={busy} refresh={() => void load(true)} />;
}

const control = 'h-9 min-w-0 rounded-xl border border-hairline-strong bg-surface px-3 text-body text-ink focus-visible:border-brand';
const sourceNames = { plane: 'Plane', linear: 'Linear', github: 'GitHub' };

export function WorkstreamsBoard({ data, busy, failed, refresh, onOpenSettings, workspaceFilter, visibleWorkspaceIds }:
  WorkstreamsViewProps & { data?: TrackerSnapshot; busy: boolean; failed: boolean; refresh: () => void }) {
  const [query, setQuery] = useState('');
  const [tracker, setTracker] = useState<Tracker | 'all'>('all');
  const [focus, setFocus] = useState<Focus>('active');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const rows = useMemo(() => filterWorkstreams(data?.workstreams ?? [], {
    workspaceFilter, visibleWorkspaceIds, query, tracker, focus,
  }), [data, workspaceFilter, visibleWorkspaceIds, query, tracker, focus]);
  const allExpanded = rows.length > 0 && rows.every(row => expanded.has(row.id));
  const unavailable = data?.unavailable.map(s => sourceNames[s]).join(', ');
  const configured = !!data?.configured.length;
  const filtered = !!query || tracker !== 'all' || focus !== 'active';
  const error = failed || !!unavailable;
  return (
    <div className="ci-view-reveal h-full overflow-y-auto px-4 py-5 text-ink sm:px-8 sm:py-7">
      <div className="@container mx-auto max-w-5xl pb-8">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="font-display text-[22px] leading-7 font-semibold tracking-tight">Workstreams</h1>
          <div className="flex flex-wrap items-center gap-3">
            {data?.syncedAt && (
              <span className="text-caption text-ink-secondary" aria-live="polite">
                Synced <time dateTime={data.syncedAt} title={new Date(data.syncedAt).toLocaleString()}>{formatRelativeTime(data.syncedAt)}</time>
              </span>
            )}
            <Button type="button" size="compact" variant="tertiary" leadingIcon={RefreshCw} loading={busy} onClick={refresh}>Refresh</Button>
          </div>
        </div>
        {error && (
          <p role="status" className="mt-5 rounded-xl bg-[var(--u-high-soft)] px-4 py-3 text-[var(--u-high-ink)]">
            Could not refresh {failed ? 'workstreams' : unavailable}. {rows.length > 0 && 'Some results may be out of date. '}Try refreshing again.
          </p>
        )}
        {configured && (
          <div className="mt-6 mb-4 flex flex-wrap items-center gap-2.5">
            <div className="relative min-w-0 basis-full @2xl:flex-1">
              <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-ink-secondary" aria-hidden />
              <input type="text" aria-label="Search workstreams" className={control + ' w-full pr-8 pl-9 placeholder:text-ink-secondary'}
                placeholder="Search issues, people or PRs" value={query} onChange={e => setQuery(e.target.value)} />
              {query && (
                <button type="button" className="absolute top-0 right-0 grid size-9 cursor-pointer place-items-center rounded-lg text-ink-secondary hover:text-ink"
                  aria-label="Clear search" onClick={() => setQuery('')}><X className="size-4" aria-hidden /></button>
              )}
            </div>
            <select aria-label="Tracker" className={control + ' cursor-pointer'} value={tracker} onChange={e => setTracker(e.target.value as Tracker | 'all')}>
              <option value="all">All trackers</option>
              <option value="plane">Plane</option>
              <option value="linear">Linear</option>
            </select>
            <select aria-label="Focus" className={control + ' cursor-pointer'} value={focus} onChange={e => setFocus(e.target.value as Focus)}>
              <option value="active">All active</option>
              <option value="mine">Review by you</option>
              <option value="blocked">Blocked on review</option>
              <option value="all">Include completed</option>
            </select>
            <Button type="button" size="compact" variant="ghost" disabled={!rows.length}
              leadingIcon={allExpanded ? ChevronsDownUp : ChevronsUpDown}
              onClick={() => setExpanded(new Set(allExpanded ? [] : rows.map(r => r.id)))}>
              {allExpanded ? 'Collapse all' : 'Expand all'}
            </Button>
          </div>
        )}
        {rows.length ? (
          <WorkstreamList rows={rows} expanded={expanded} onToggle={id => setExpanded(ids => toggleStream(ids, id))} />
        ) : !error && (
          <div role="status" className="mt-6 rounded-2xl border border-hairline bg-surface-subtle px-5 py-12 text-center">
            <ListChecks className="mx-auto mb-3 size-6 text-brand" aria-hidden />
            <h2 className="text-title font-semibold">{configured ? 'No matching workstreams' : 'Connect an issue tracker'}</h2>
            <p className="mt-1 text-body text-ink-secondary">
              {configured
                ? filtered ? 'Try a different search or filter.' : 'No active issues here. Choose Include completed to see closed work.'
                : 'Set up Plane or Linear in Settings under Connectors to see issues and pull requests.'}
            </p>
            {configured && filtered && <Button type="button" size="compact" variant="tertiary" className="mt-4"
              onClick={() => { setQuery(''); setTracker('all'); setFocus('active'); }}>Clear filters</Button>}
            {!configured && onOpenSettings && <Button type="button" variant="tertiary" size="compact" className="mt-4"
              onClick={onOpenSettings}>Open Settings</Button>}
          </div>
        )}
      </div>
    </div>
  );
}
