import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronsDownUp, ChevronsUpDown, ListChecks, Plug, RefreshCw, Search, X } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/liquid-glass/glass-toast';
import { ViewSkeleton } from '@/components/LoadingSkeleton';
import { formatRelativeTime } from '@/lib/api';
import { useAgainWhenBack } from '@/lib/away';
import { subscribeWorkstreamsUpdated } from '@/lib/live-events';
import { assignContext, fetchWorkstreams, type TrackerSnapshot, type WorkstreamSource } from '@/lib/workstreams-api';
import type { AssignContext } from './ContextPicker';
import { WorkstreamList } from './WorkstreamRow';
import { filterWorkstreams, withoutSources, type Focus, type WorkstreamFilters } from './filters';

type TrackerBoardProps = Pick<WorkstreamFilters, 'workspaceFilter' | 'contexts'> & { onOpenConnectors?: () => void };

/** The board from before workstreams were found. It stands for as long as nothing was looked for yet. */
export function TrackerBoardView(props: TrackerBoardProps) {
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
      // What a disconnected account brought leaves at once, so it never stays when the read after it
      // fails, and an answer asked for before the Disconnect is dropped so it cannot bring it back.
      if (disconnected?.length) {
        drop();
        if (!reload) readLater();
        setData(shown => shown && withoutSources(shown, disconnected));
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
          description: 'That workspace is hidden. Show it in Settings to see this again.',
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
  return <TrackerBoard {...props} data={data} failed={failed} busy={busy} refresh={() => void load(true)} assign={assign} />;
}

const control = 'h-9 min-w-0 rounded-xl border border-hairline-strong bg-surface px-3 text-body text-ink focus-visible:border-brand';
const sourceNames = { plane: 'Plane', linear: 'Linear', github: 'GitHub' };
const sources = Object.keys(sourceNames) as WorkstreamSource[];
/** GitHub's stand under the issues of the other tools too. */
const hasPullRequest = ({ unmatchedPrs, issues }: TrackerSnapshot['workstreams'][number]) =>
  unmatchedPrs.length > 0 || issues.some(issue => issue.pullRequests.length > 0);

export function TrackerBoard({ data, busy, failed, refresh, assign, workspaceFilter, contexts, onOpenConnectors }:
  TrackerBoardProps & { data?: TrackerSnapshot; busy: boolean; failed: boolean; refresh: () => void; assign: AssignContext }) {
  const [query, setQuery] = useState('');
  const [tracker, setTracker] = useState<WorkstreamSource | 'all'>('all');
  const [focus, setFocus] = useState<Focus>('active');
  /** The rows that the person opened or closed. The others are as they start. */
  const [opened, setOpened] = useState<ReadonlyMap<string, boolean>>(new Map());
  const shown = sources.filter(s => data?.configured.includes(s) || data?.workstreams.some(row => row.tracker === s));
  // One picked before its account went narrows nothing any more.
  const tool = shown.find(source => source === tracker) ?? 'all';
  const rows = useMemo(() => filterWorkstreams(data?.workstreams ?? [], {
    workspaceFilter, contexts, query, tracker: tool, focus,
  }), [data, workspaceFilter, contexts, query, tool, focus]);
  // Refreshing does nothing for these. The person has to connect them again.
  const signedOut: string[] = data?.signedOut ?? [];
  const configured = !!data?.configured.length;
  // GitHub alone holds nothing but what waits on the person, so its rows start open.
  const onlyGitHub = configured && data.configured.every(source => source === 'github');
  const expanded = new Set(rows.map(row => row.id).filter(id => opened.get(id) ?? onlyGitHub));
  const allExpanded = rows.length > 0 && expanded.size === rows.length;
  const unavailable = data?.unavailable.filter(s => !signedOut.includes(s)).map(s => sourceNames[s]).join(', ');
  const filtered = !!query || tool !== 'all' || focus !== 'active';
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
                Checked <time dateTime={data.syncedAt} title={new Date(data.syncedAt).toLocaleString()}>{formatRelativeTime(data.syncedAt)}</time>
              </span>
            )}
            <Button type="button" size="compact" variant="tertiary" leadingIcon={RefreshCw} loading={busy} onClick={refresh}>Refresh</Button>
          </div>
        </div>
        {data?.signedOut?.map(source => (
          <p key={source} role="status" className={notice}>
            {BRAND.name} can no longer read {sourceNames[source]}. Connect it again in Settings, Connectors.
            {rows.some(row => source === 'github' ? hasPullRequest(row) : row.tracker === source) &&
              ` Its ${source === 'github' ? 'pull requests' : 'issues'} here may be out of date.`}
          </p>
        ))}
        {(['plane', 'linear'] as const).map(source => {
          const count = data?.unreadable?.[source] ?? 0;
          const [issues, them] = count === 1 ? ['1 open issue', 'it'] : [`${count} open issues`, 'them'];
          return count > 0 && (tool === 'all' || tool === source) && (
            <p key={source} role="status" className={notice}>
              {issues} from {sourceNames[source]} could not be read. Open {sourceNames[source]} to see {them}.
            </p>
          );
        })}
        {error && (
          <p role="status" className={notice}>
            Could not refresh {failed ? 'workstreams' : unavailable}. {rows.length > 0 && 'Some results may be out of date or missing. '}Try refreshing again.
          </p>
        )}
        {configured && (
          <div className="mt-6 mb-4 flex flex-wrap items-center gap-2.5">
            <div className="relative min-w-0 basis-full @2xl:flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-secondary" aria-hidden />
              <input type="text" aria-label="Search workstreams" className={control + ' w-full pr-8 pl-9 pointer-coarse:pr-11 placeholder:text-ink-secondary'}
                placeholder="Search issues, people or PRs" value={query} onChange={e => setQuery(e.target.value)} />
              {query && (
                <button type="button" className="absolute top-0 right-0 grid size-9 cursor-pointer place-items-center rounded-lg text-ink-secondary hover:text-ink"
                  aria-label="Clear search" onClick={() => setQuery('')}><X className="size-4" aria-hidden /></button>
              )}
            </div>
            {shown.length > 1 && (
              <select aria-label="Tool" className={control + ' cursor-pointer'} value={tool} onChange={e => setTracker(e.target.value as WorkstreamSource | 'all')}>
                <option value="all">All tools</option>
                {shown.map(source => <option key={source} value={source}>{sourceNames[source]}</option>)}
              </select>
            )}
            <select aria-label="Focus" className={control + ' cursor-pointer'} value={focus} onChange={e => setFocus(e.target.value as Focus)}>
              <option value="active">All active</option>
              <option value="mine">Review by you</option>
              <option value="blocked">Blocked on review</option>
              <option value="all">Include completed</option>
            </select>
            <Button type="button" size="compact" variant="ghost" disabled={!rows.length}
              leadingIcon={allExpanded ? ChevronsDownUp : ChevronsUpDown}
              onClick={() => setOpened(before => new Map([...before, ...rows.map(r => [r.id, !allExpanded] as const)]))}>
              {allExpanded ? 'Collapse all' : 'Expand all'}
            </Button>
          </div>
        )}
        {rows.length ? (
          <WorkstreamList rows={rows} expanded={expanded} onToggle={id => setOpened(rows => new Map(rows).set(id, !expanded.has(id)))}
            contexts={contexts ?? []} onAssign={assign} />
        ) : !error && (!signedOut.length || !!data?.workstreams.length) && (
          <div role="status" className="mt-6 rounded-2xl border border-hairline bg-surface-subtle px-5 py-12 text-center">
            <ListChecks className="mx-auto mb-3 size-6 text-brand" aria-hidden />
            <h2 className="text-title font-semibold">
              {!configured ? 'See what your pull requests and issues wait for'
                : onlyGitHub && !data.workstreams.length ? 'No pull request waits on you' : 'No matching workstreams'}
            </h2>
            <p className="mt-1 text-body text-ink-secondary">
              {!configured ? 'Connect GitHub, Linear or Plane, and they show up here.'
                : onlyGitHub && !data.workstreams.length
                  ? 'Reviews you are asked for show up here, and your own pull requests when it is your turn. For issues, connect Linear or Plane.'
                  : filtered ? 'Try a different search or filter.'
                    : onlyGitHub ? 'There are pull requests in your other workspaces.' : 'No active issues here. Choose Include completed to see closed work.'}
            </p>
            {!configured && onOpenConnectors && (
              <Button type="button" variant="primary" leadingIcon={Plug} className="mt-4" onClick={onOpenConnectors}>Connect a tool</Button>
            )}
            {configured && filtered && <Button type="button" size="compact" variant="tertiary" className="mt-4"
              onClick={() => { setQuery(''); setTracker('all'); setFocus('active'); }}>Clear filters</Button>}
          </div>
        )}
      </div>
    </div>
  );
}
