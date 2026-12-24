import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronsDownUp, ChevronsUpDown, ListChecks, RefreshCw, Search, X } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/liquid-glass/glass-toast';
import { ViewSkeleton } from '@/components/LoadingSkeleton';
import { formatRelativeTime } from '@/lib/api';
import { useAgainWhenBack } from '@/lib/away';
import { subscribeWorkstreamsUpdated } from '@/lib/live-events';
import { assignContext, fetchWorkstreams, type Tracker, type TrackerSnapshot } from '@/lib/workstreams-api';
import type { AssignContext } from './workstreams/ContextPicker';
import { WorkstreamList } from './workstreams/WorkstreamRow';
import { filterWorkstreams, toggleStream, type Focus, type WorkstreamFilters } from './workstreams/filters';

type WorkstreamsViewProps = Pick<WorkstreamFilters, 'workspaceFilter' | 'contexts'>;

export function WorkstreamsView(props: WorkstreamsViewProps) {
  const [data, setData] = useState<TrackerSnapshot>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(true);
  const current = useRef<AbortController | null>(null);
  /** A load that started before a Disconnect may hold the old rows: this starts a fresh one after it. */
  const again = useRef(false);
  /** A Disconnect seen while the window was hidden, read once it shows. */
  const owed = useRef(false);

  const load = useCallback(async (force = false, fresh = false) => {
    if (current.current) {
      if (fresh) again.current = true;
      return;
    }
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
        if (again.current) {
          again.current = false;
          void load(false, true);
        }
      }
    }
  }, []);

  // Also when nothing failed: what the server said of the trackers meanwhile never reached this page.
  useAgainWhenBack(true, () => void load(false, true));

  // The server reads the trackers on its own schedule and says so on the live stream, so this view
  // fetches only what the server already holds.
  const syncedAt = useRef<string | null>(null);
  useEffect(() => { syncedAt.current = data?.syncedAt ?? null; }, [data]);
  useEffect(() => {
    /** Reads again if the reload after a Disconnect never comes, as when the live stream dropped. */
    let lateReload: ReturnType<typeof setTimeout> | undefined;
    const readLater = () => {
      clearTimeout(lateReload);
      lateReload = setTimeout(() => {
        lateReload = undefined;
        if (document.hidden) owed.current = true;
        else void load(false, true);
      }, 10_000);
    };
    const drop = () => {
      current.current?.abort();
      current.current = null;
      again.current = false;
      setBusy(false);
    };
    const sync = () => {
      if (document.hidden) return;
      if (owed.current) {
        owed.current = false;
        drop();
        void load(false, true);
      } else void load();
    };
    void load();
    document.addEventListener('visibilitychange', sync);
    const stop = subscribeWorkstreamsUpdated(({ changed, syncedAt: read, reload, disconnected }) => {
      // A disconnected tracker's rows leave at once, so they never stay when the read after it fails,
      // and an answer asked for before the Disconnect is dropped so it cannot bring them back.
      if (disconnected?.length) {
        drop();
        if (!reload) readLater();
        setData(shown => shown && {
          ...shown, workstreams: shown.workstreams.filter(w => !(disconnected as string[]).includes(w.tracker)),
        });
      }
      if (changed.length) {
        const moved = new Map(changed.map(row => [row.id, row]));
        setData(shown => shown && {
          ...shown, workstreams: shown.workstreams.map(w => moved.has(w.id) ? { ...w, ...moved.get(w.id) } : w),
        });
      }
      // A Disconnect can leave the read time as it was, so it asks for a read of its own. An answer
      // still out was asked for before it, so it is dropped at once, not shown.
      if (reload) {
        clearTimeout(lateReload);
        lateReload = undefined;
        drop();
        if (document.hidden) owed.current = true;
        else void load(false, true);
      } else if (!disconnected?.length && read !== syncedAt.current && !document.hidden) void load();
    });
    return () => {
      clearTimeout(lateReload);
      stop();
      document.removeEventListener('visibilitychange', sync);
      current.current?.abort();
      current.current = null;
    };
  }, [load]);

  const assign: AssignContext = async (row, contextId) => {
    try {
      const saved = await assignContext(row.id, contextId);
      setData(shown => shown && {
        ...shown, workstreams: shown.workstreams.map(w => w.id === saved.id ? { ...w, ...saved } : w),
      });
      if (props.contexts?.some(context => context.hidden && context.contextId === saved.contextId)) {
        toast.info(`${row.title} moved to ${saved.contextLabel}`, {
          description: 'That context is hidden. Show it in Settings to see this workstream again.',
        });
      }
    } catch (err) {
      toast.error(`Could not move ${row.title}. ${err instanceof Error ? err.message : 'Server unavailable'}`);
    }
    // A read that was already on its way may still carry the old context, so start it again.
    if (current.current) {
      current.current.abort();
      current.current = null;
      void load();
    }
  };

  if (!data && !failed) return <ViewSkeleton view="workstreams" />;
  return <WorkstreamsBoard {...props} data={data} failed={failed} busy={busy} refresh={() => void load(true)} assign={assign} />;
}

const control = 'h-9 min-w-0 rounded-xl border border-hairline-strong bg-surface px-3 text-body text-ink focus-visible:border-brand';
const sourceNames = { plane: 'Plane', linear: 'Linear', github: 'GitHub' };

export function WorkstreamsBoard({ data, busy, failed, refresh, assign, workspaceFilter, contexts }:
  WorkstreamsViewProps & { data?: TrackerSnapshot; busy: boolean; failed: boolean; refresh: () => void; assign: AssignContext }) {
  const [query, setQuery] = useState('');
  const [tracker, setTracker] = useState<Tracker | 'all'>('all');
  const [focus, setFocus] = useState<Focus>('active');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const rows = useMemo(() => filterWorkstreams(data?.workstreams ?? [], {
    workspaceFilter, contexts, query, tracker, focus,
  }), [data, workspaceFilter, contexts, query, tracker, focus]);
  const allExpanded = rows.length > 0 && rows.every(row => expanded.has(row.id));
  // Refreshing does nothing for these. The person has to connect them again.
  const signedOut: string[] = data?.signedOut ?? [];
  const unavailable = data?.unavailable.filter(s => !signedOut.includes(s)).map(s => sourceNames[s]).join(', ');
  const configured = !!data?.configured.length;
  const filtered = !!query || tracker !== 'all' || focus !== 'active';
  const error = failed || !!unavailable;
  const notice = 'mt-5 rounded-xl bg-[var(--u-high-soft)] px-4 py-3 text-[var(--u-high-ink)]';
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
        {data?.signedOut?.map(source => (
          <p key={source} role="status" className={notice}>
            {BRAND.name} can no longer read {sourceNames[source]}. Connect it again in Settings, Connectors.
            {rows.some(row => row.tracker === source) && ' Its issues here may be out of date.'}
          </p>
        ))}
        {error && (
          <p role="status" className={notice}>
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
          <WorkstreamList rows={rows} expanded={expanded} onToggle={id => setExpanded(ids => toggleStream(ids, id))}
            contexts={contexts ?? []} onAssign={assign} />
        ) : !error && (!signedOut.length || !!data?.workstreams.length) && (
          <div role="status" className="mt-6 rounded-2xl border border-hairline bg-surface-subtle px-5 py-12 text-center">
            <ListChecks className="mx-auto mb-3 size-6 text-brand" aria-hidden />
            <h2 className="text-title font-semibold">{configured ? 'No matching workstreams' : 'No issue tracker set up'}</h2>
            <p className="mt-1 text-body text-ink-secondary">
              {configured
                ? filtered ? 'Try a different search or filter.' : 'No active issues here. Choose Include completed to see closed work.'
                : 'Connect Linear or Plane in Settings, Connectors to see your issues and pull requests here.'}
            </p>
            {configured && filtered && <Button type="button" size="compact" variant="tertiary" className="mt-4"
              onClick={() => { setQuery(''); setTracker('all'); setFocus('active'); }}>Clear filters</Button>}
          </div>
        )}
      </div>
    </div>
  );
}
