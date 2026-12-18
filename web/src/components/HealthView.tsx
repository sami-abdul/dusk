import { useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  Bell,
  BellRing,
  Calendar,
  CheckCircle2,
  Cpu,
  ExternalLink,
  Loader2,
  Mic,
  Search,
  Server,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { PriorityPill } from '@/components/FluidLabel';
import { toast } from '@/components/liquid-glass/glass-toast';
import { usePushNotifications } from '@/hooks/usePushNotifications';
import {
  api,
  formatPktTime,
  formatRelativeTime,
  nextMondayPktDate,
  pktDateOffset,
  safeHttpUrl,
  tomorrowPktDate,
} from '@/lib/api';
import {
  chooseTargetModel,
  findBestFailoverTarget,
  isSubscriptionStressed,
} from '@/lib/subscriptions';
import type {
  DashboardSnapshot,
  HealthCheck,
  SubscriptionStatus,
  TrackerItem,
  Workstream,
} from '@/lib/types';

interface HealthViewProps {
  snapshot: DashboardSnapshot;
  workspaceFilter: string;
  onSnapshot: (snap: DashboardSnapshot) => void;
}

type DueBucket = 'all' | 'overdue' | 'today' | 'upcoming' | 'none';

function QuotaBar({
  label,
  pct,
  resetsAt,
  canServe,
}: {
  label: string;
  pct: number | null;
  resetsAt: string | null;
  canServe: boolean;
}) {
  const val = pct ?? 0;
  const isDanger = val >= 90 || (!canServe && pct !== 0);
  const isWarn = !isDanger && val >= 70 && val < 90;
  return (
    <div>
      <div className="flex items-center justify-between font-mono text-[11px] tabular-nums text-[var(--ink-secondary)]">
        <span>{label}</span>
        <span>{pct !== null ? `${Math.round(pct)}%` : 'OK'}</span>
      </div>
      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]">
        <div
          className="h-full rounded-full transition-all"
          style={{
            width: `${pct === 0 ? 0 : Math.min(100, Math.max(pct !== null ? val : 6, 4))}%`,
            backgroundColor: isDanger
              ? 'var(--danger)'
              : isWarn
                ? 'var(--warn)'
                : 'var(--ok)',
          }}
        />
      </div>
      {resetsAt && (
        <div className="mt-1 font-mono text-[10px] text-[var(--ink-muted)]">
          Resets {formatPktTime(resetsAt)}
        </div>
      )}
    </div>
  );
}

export function HealthView({ snapshot, workspaceFilter, onSnapshot }: HealthViewProps) {
  const [trackerFilter, setTrackerFilter] = useState<'me' | 'others' | 'all'>('me');
  const [dueBucket, setDueBucket] = useState<DueBucket>('all');
  const [trackerQuery, setTrackerQuery] = useState('');
  const [showAllTrackers, setShowAllTrackers] = useState(false);
  const [mutatingTrackerIds, setMutatingTrackerIds] = useState<Set<string>>(() => new Set());
  const [datePickerTrackerId, setDatePickerTrackerId] = useState<string | null>(null);
  const [customDate, setCustomDate] = useState('');
  const [reassigningSubId, setReassigningSubId] = useState<string | null>(null);
  const push = usePushNotifications(snapshot.pushStatus.vapidPublicKey);

  const boundStreamsByProvider = useMemo(() => {
    const m = new Map<string, Workstream[]>();
    for (const w of snapshot.workstreams) {
      if (workspaceFilter !== 'all' && w.workspace !== workspaceFilter) continue;
      const arr = m.get(w.activeProvider) ?? [];
      arr.push(w);
      m.set(w.activeProvider, arr);
    }
    return m;
  }, [snapshot.workstreams, workspaceFilter]);

  const ownerScopedTrackers = useMemo(() => {
    return snapshot.trackers.filter((t) => {
      if (workspaceFilter !== 'all' && t.workspace !== workspaceFilter) return false;
      if (trackerFilter === 'me') return t.ownerBucket === 'me';
      if (trackerFilter === 'others') return t.ownerBucket === 'others';
      return true;
    });
  }, [snapshot.trackers, workspaceFilter, trackerFilter]);

  const dueCounts = useMemo(() => {
    return {
      all: ownerScopedTrackers.length,
      overdue: ownerScopedTrackers.filter((t) => t.isOverdue).length,
      today: ownerScopedTrackers.filter((t) => t.isDueToday).length,
      upcoming: ownerScopedTrackers.filter((t) => Boolean(t.dueDate) && !t.isOverdue && !t.isDueToday)
        .length,
      none: ownerScopedTrackers.filter((t) => !t.dueDate).length,
    };
  }, [ownerScopedTrackers]);

  const trackers = useMemo(() => {
    const q = trackerQuery.trim().toLowerCase();
    return ownerScopedTrackers.filter((t) => {
      if (dueBucket === 'overdue' && !t.isOverdue) return false;
      if (dueBucket === 'today' && !t.isDueToday) return false;
      if (dueBucket === 'upcoming' && (!t.dueDate || t.isOverdue || t.isDueToday)) return false;
      if (dueBucket === 'none' && t.dueDate) return false;
      if (!q) return true;
      return `${t.issueKey} ${t.title} ${t.projectName ?? ''} ${t.assigneeName ?? ''} ${t.stateName}`
        .toLowerCase()
        .includes(q);
    });
  }, [ownerScopedTrackers, dueBucket, trackerQuery]);

  const visibleTrackers = showAllTrackers ? trackers : trackers.slice(0, 30);

  const brokenChecks = snapshot.health.filter((h) => h.state === 'broken');
  const degradedChecks = snapshot.health.filter((h) => h.state === 'degraded');
  const healthyChecks = snapshot.health.filter((h) => h.state === 'ok' || h.state === 'unknown');

  const handleTrackerAction = async (
    item: TrackerItem,
    mutation: { close?: boolean; dueDate?: string },
    successLabel: string
  ) => {
    if (mutatingTrackerIds.has(item.id)) return;
    setMutatingTrackerIds((prev) => {
      const next = new Set(prev);
      next.add(item.id);
      return next;
    });
    try {
      const res = await api.mutateTracker(item.id, mutation);
      onSnapshot(res.snapshot);
      setDatePickerTrackerId((cur) => (cur === item.id ? null : cur));
      toast.success(successLabel);
    } catch (err) {
      toast.error('Tracker mutation failed', { description: (err as Error).message });
    } finally {
      setMutatingTrackerIds((prev) => {
        const next = new Set(prev);
        next.delete(item.id);
        return next;
      });
    }
  };

  const handleBatchFailover = async (
    sourceSub: SubscriptionStatus,
    targetSub: SubscriptionStatus,
    streams: Workstream[]
  ) => {
    if (reassigningSubId || streams.length === 0) return;
    setReassigningSubId(sourceSub.id);
    let moved = 0;
    const failures: { title: string; reason: string }[] = [];
    let latestSnap: DashboardSnapshot | null = null;
    try {
      for (const ws of streams) {
        try {
          const nextModel = chooseTargetModel(ws, targetSub.provider);
          // Skip per-stream full sync so batch failover completes quickly; server still updates workstreams row immediately
          const res = await api.configureThread(
            ws.threadId,
            targetSub.providerId,
            nextModel,
            true
          );
          latestSnap = res.snapshot;
          moved++;
        } catch (err) {
          failures.push({
            title: ws.title,
            reason: (err as Error)?.message || 'Configuration error',
          });
        }
      }
      if (moved > 0) {
        try {
          onSnapshot(await api.syncNow());
        } catch {
          if (latestSnap) onSnapshot(latestSnap);
        }
      } else if (latestSnap) {
        onSnapshot(latestSnap);
      }
      const failSummary = failures
        .slice(0, 3)
        .map((f) => `${f.title}: ${f.reason}`)
        .join('; ');
      if (moved > 0 && failures.length === 0) {
        toast.success(`Reassigned ${moved} stream${moved === 1 ? '' : 's'} to ${targetSub.name}`);
      } else if (moved > 0) {
        toast.warning(`Moved ${moved} of ${streams.length} streams to ${targetSub.name}`, {
          description: `${failures.length} failed (${failSummary})`,
        });
      } else {
        toast.error(`Could not reassign streams to ${targetSub.name}`, {
          description: failSummary || 'Configuration error',
        });
      }
    } finally {
      setReassigningSubId(null);
    }
  };

  const renderHealthRow = (h: HealthCheck) => {
    const isBroken = h.state === 'broken';
    const isDegraded = h.state === 'degraded';
    return (
      <div
        key={h.id}
        className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 text-sm"
      >
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          {isBroken ? (
            <XCircle className="mt-0.5 size-4 shrink-0 text-[var(--danger)]" />
          ) : isDegraded ? (
            <ShieldAlert className="mt-0.5 size-4 shrink-0 text-[var(--warn)]" />
          ) : (
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-[var(--ok)]" />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-[var(--ink)]">{h.name}</span>
              <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] uppercase text-[var(--ink-muted)]">
                {h.category}
              </span>
            </div>
            <p
              className={`mt-0.5 text-xs ${
                isBroken
                  ? 'text-[var(--danger)]'
                  : isDegraded
                    ? 'text-[var(--warn)]'
                    : 'text-[var(--ink-secondary)]'
              }`}
            >
              {h.summary}
            </p>
            {h.repairHint && (
              <p className="mt-1 text-xs text-[var(--ink-muted)]">Fix: {h.repairHint}</p>
            )}
          </div>
        </div>
        <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--ink-muted)]">
          {formatRelativeTime(h.lastCheckedAt)}
        </span>
      </div>
    );
  };

  return (
    <div className="h-full overflow-y-auto px-5 py-6 sm:px-8">
      <div className="mx-auto max-w-5xl space-y-8">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--hairline)] pb-4">
          <div>
            <h1 className="font-editorial text-[26px] text-[var(--ink)]">
              Health, Subscriptions &amp; Trackers
            </h1>
            <p className="mt-1 text-sm text-[var(--ink-secondary)]">
              Out-of-band monitoring running on {snapshot.hostName}, independent of T3 threads.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4 font-mono text-xs tabular-nums">
            <span className={brokenChecks.length > 0 ? 'font-medium text-[var(--danger)]' : 'text-[var(--ok)]'}>
              {brokenChecks.length} broken
            </span>
            <span className={degradedChecks.length > 0 ? 'text-[var(--warn)]' : 'text-[var(--ink-muted)]'}>
              {degradedChecks.length} degraded
            </span>
            <span className="text-[var(--ink-muted)]">{healthyChecks.length} healthy</span>
          </div>
        </div>

        {/* 1. Subscriptions & Dual 5h/7d Quota Bars + One-Click Batch Failover */}
        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--ink)]">
              <Cpu className="size-4 text-[var(--ink-muted)]" />
              Subscriptions &amp; Quota
            </h2>
            <span className="font-mono text-xs text-[var(--ink-muted)]">
              {snapshot.subscriptions.filter((s) => s.canServe).length} of{' '}
              {snapshot.subscriptions.length} serving
            </span>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            {snapshot.subscriptions.map((sub) => {
              const pct = Math.max(sub.sevenDayPct ?? 0, sub.fiveHourPct ?? 0);
              const isCritical = !sub.canServe || pct >= 90;
              const isWarn = !isCritical && pct >= 70;
              const boundStreams = boundStreamsByProvider.get(sub.providerId) ?? [];
              const stressed = isSubscriptionStressed(sub);
              const failoverTarget =
                stressed && boundStreams.length > 0
                  ? findBestFailoverTarget(sub.providerId, snapshot.subscriptions)
                  : null;
              const isReassigning = reassigningSubId === sub.id;

              return (
                <div
                  key={sub.id}
                  className="flex flex-col justify-between rounded-xl border border-[var(--hairline)] bg-[var(--surface)] p-4"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-semibold text-[var(--ink)]">{sub.name}</span>
                          <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-muted)]">
                            {sub.provider}
                          </span>
                          {sub.routingOrder !== null && (
                            <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
                              #{sub.routingOrder}
                            </span>
                          )}
                          {sub.isLastResort && (
                            <span className="rounded bg-[var(--warn-soft)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--warn)]">
                              Last resort
                            </span>
                          )}
                        </div>
                        <div className="mt-1 font-mono text-[11px] tabular-nums text-[var(--ink-muted)]">
                          {sub.runs24h} runs / 24h
                          {sub.failedRuns24h > 0 ? ` · ${sub.failedRuns24h} failed` : ''}
                          {boundStreams.length > 0
                            ? ` · ${boundStreams.length} stream${boundStreams.length === 1 ? '' : 's'}`
                            : ''}
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                          isCritical
                            ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                            : isWarn
                              ? 'bg-[var(--warn-soft)] text-[var(--warn)]'
                              : 'bg-[var(--ok-soft)] text-[var(--ok)]'
                        }`}
                      >
                        {!sub.canServe
                          ? sub.state.replace('_', ' ')
                          : pct >= 90
                            ? 'Near limit'
                            : 'Serving'}
                      </span>
                    </div>

                    {/* Dual Quota Bars: 7-day + 5-hour when available */}
                    <div className="mt-3 space-y-2.5">
                      <QuotaBar
                        label={sub.sevenDayPct !== null ? '7-day quota' : 'Active account'}
                        pct={sub.sevenDayPct}
                        resetsAt={sub.sevenDayResetsAt}
                        canServe={sub.canServe}
                      />
                      {sub.fiveHourPct !== null && (
                        <QuotaBar
                          label="5-hour window"
                          pct={sub.fiveHourPct}
                          resetsAt={sub.fiveHourResetsAt}
                          canServe={sub.canServe}
                        />
                      )}
                    </div>
                  </div>

                  {/* One-click batch failover when constrained with bound streams */}
                  {failoverTarget && (
                    <div className="mt-3.5 border-t border-[var(--hairline)] pt-3">
                      <button
                        type="button"
                        disabled={reassigningSubId !== null}
                        onClick={() => void handleBatchFailover(sub, failoverTarget, boundStreams)}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--ink)] px-3 py-1.5 text-xs font-medium text-[var(--surface)] hover:opacity-90 disabled:opacity-50"
                      >
                        {isReassigning ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <ArrowRightLeft className="size-3.5" />
                        )}
                        {isReassigning
                          ? 'Reassigning...'
                          : `Reassign ${boundStreams.length} stream${boundStreams.length === 1 ? '' : 's'} to ${failoverTarget.name}`}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* 2. Out-of-Band Connectors & Host Health */}
        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--ink)]">
              <Server className="size-4 text-[var(--ink-muted)]" />
              Connectors, Host &amp; Watch Checks
            </h2>
            <span className="font-mono text-xs text-[var(--ink-muted)]">
              Synced {formatRelativeTime(snapshot.syncedAt)}
            </span>
          </div>
          <div className="divide-y divide-[var(--hairline)] overflow-hidden rounded-xl border border-[var(--hairline)] bg-[var(--surface)]">
            {[...brokenChecks, ...degradedChecks, ...healthyChecks].map(renderHealthRow)}
          </div>
        </section>

        {/* 3. Live Trackers (Plane + Linear) with search, due buckets, pagination & flexible rescheduling */}
        <section>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[var(--ink)]">
              Trackers (Plane &amp; Linear)
            </h2>
            <div className="flex items-center gap-1 text-xs">
              {(['me', 'others', 'all'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => {
                    setTrackerFilter(f);
                    setShowAllTrackers(false);
                  }}
                  className={`rounded-md px-2.5 py-1 capitalize ${
                    trackerFilter === f
                      ? 'bg-[var(--surface)] font-medium text-[var(--ink)] shadow-[inset_0_0_0_1px_var(--hairline-strong)]'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  {f === 'me' ? 'Assigned to me' : f === 'others' ? 'Waiting on others' : 'All'}
                </button>
              ))}
            </div>
          </div>

          {/* Tracker search + due-date pills */}
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              {(
                [
                  ['all', 'All'],
                  ['overdue', 'Overdue'],
                  ['today', 'Due today'],
                  ['upcoming', 'Upcoming'],
                  ['none', 'No date'],
                ] as [DueBucket, string][]
              ).map(([b, label]) => (
                <button
                  key={b}
                  type="button"
                  onClick={() => {
                    setDueBucket(b);
                    setShowAllTrackers(false);
                  }}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 transition-colors ${
                    dueBucket === b
                      ? 'bg-[var(--ink)] font-medium text-[var(--surface)]'
                      : b === 'overdue' && dueCounts.overdue > 0
                        ? 'bg-[var(--danger-soft)] text-[var(--danger)] hover:opacity-90'
                        : 'bg-[var(--surface)] text-[var(--ink-secondary)] shadow-[inset_0_0_0_1px_var(--hairline)] hover:text-[var(--ink)]'
                  }`}
                >
                  <span>{label}</span>
                  <span className="font-mono text-[10px] tabular-nums opacity-80">
                    {dueCounts[b]}
                  </span>
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
              <input
                type="text"
                aria-label="Filter tracker issues"
                value={trackerQuery}
                onChange={(e) => setTrackerQuery(e.target.value)}
                placeholder="Search key, title, project..."
                className="h-8 w-full rounded-lg border border-[var(--hairline)] bg-[var(--surface)] pr-7 pl-8 text-xs text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
              {trackerQuery && (
                <button
                  type="button"
                  aria-label="Clear tracker search"
                  onClick={() => setTrackerQuery('')}
                  className="absolute top-1/2 right-2 -translate-y-1/2 text-[var(--ink-muted)] hover:text-[var(--ink)]"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="overflow-hidden rounded-xl border border-[var(--hairline)] bg-[var(--surface)]">
            {trackers.length === 0 ? (
              <div className="p-6 text-center text-xs text-[var(--ink-muted)]">
                No open issues matching this filter.
              </div>
            ) : (
              <>
                <div className="divide-y divide-[var(--hairline)]">
                  {visibleTrackers.map((t) => {
                    const isMutating = mutatingTrackerIds.has(t.id);
                    const isDateOpen = datePickerTrackerId === t.id;
                    return (
                      <div key={t.id} className="px-4 py-2.5 text-sm">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] uppercase text-[var(--ink-muted)]">
                                {t.source}
                              </span>
                              <span className="font-mono text-xs font-medium text-[var(--accent)]">
                                {t.issueKey}
                              </span>
                              {(t.priority === 'urgent' || t.priority === 'high') && (
                                <PriorityPill priority={t.priority} />
                              )}
                              {safeHttpUrl(t.url) ? (
                                <a
                                  href={safeHttpUrl(t.url)!}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex min-w-0 items-center gap-1 truncate text-[var(--ink)] hover:underline"
                                >
                                  <span className="truncate">{t.title}</span>
                                  <ExternalLink className="size-3 shrink-0 opacity-60" />
                                </a>
                              ) : (
                                <span className="truncate text-[var(--ink)]">{t.title}</span>
                              )}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[var(--ink-muted)]">
                              <span>{t.stateName}</span>
                              {t.projectName && <span>· {t.projectName}</span>}
                              {t.assigneeName && <span>· {t.assigneeName}</span>}
                              {t.dueDate && (
                                <span
                                  className={`font-mono ${
                                    t.isOverdue
                                      ? 'font-medium text-[var(--danger)]'
                                      : t.isDueToday
                                        ? 'font-medium text-[var(--warn)]'
                                        : ''
                                  }`}
                                >
                                  · due {t.dueDate}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isMutating}
                              onClick={() =>
                                void handleTrackerAction(
                                  t,
                                  { dueDate: tomorrowPktDate() },
                                  `${t.issueKey} moved to tomorrow`
                                )
                              }
                              className="rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2 py-1 text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                            >
                              Tomorrow
                            </button>
                            <button
                              type="button"
                              disabled={isMutating}
                              onClick={() => {
                                const target = pktDateOffset(3);
                                void handleTrackerAction(
                                  t,
                                  { dueDate: target },
                                  `${t.issueKey} moved to ${target}`
                                );
                              }}
                              className="rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2 py-1 font-mono text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] disabled:opacity-50"
                            >
                              +3d
                            </button>
                            <button
                              type="button"
                              disabled={isMutating}
                              onClick={() => {
                                const target = nextMondayPktDate();
                                void handleTrackerAction(
                                  t,
                                  { dueDate: target },
                                  `${t.issueKey} moved to Mon ${target}`
                                );
                              }}
                              className="rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2 py-1 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] disabled:opacity-50"
                            >
                              Next Mon
                            </button>
                            <button
                              type="button"
                              aria-label={`Pick date for ${t.issueKey}`}
                              disabled={isMutating}
                              onClick={() => {
                                if (isDateOpen) {
                                  setDatePickerTrackerId(null);
                                } else {
                                  setDatePickerTrackerId(t.id);
                                  setCustomDate(t.dueDate ?? tomorrowPktDate());
                                }
                              }}
                              className={`inline-flex items-center justify-center rounded-lg border p-1.5 text-xs transition-colors ${
                                isDateOpen
                                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                  : 'border-[var(--hairline-strong)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                              }`}
                            >
                              <Calendar className="size-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={isMutating}
                              onClick={() =>
                                void handleTrackerAction(
                                  t,
                                  { close: true },
                                  `${t.issueKey} closed`
                                )
                              }
                              className="rounded-lg bg-[var(--ink)] px-2.5 py-1 text-xs font-medium text-[var(--surface)] hover:opacity-90 disabled:opacity-50"
                            >
                              Close
                            </button>
                          </div>
                        </div>

                        {isDateOpen && (
                          <div className="mt-2 flex flex-wrap items-center justify-end gap-2 border-t border-[var(--hairline)] pt-2">
                            <input
                              type="date"
                              aria-label="Custom due date"
                              value={customDate}
                              onChange={(e) => setCustomDate(e.target.value)}
                              className="h-8 rounded-md border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2.5 font-mono text-xs text-[var(--ink)]"
                            />
                            <button
                              type="button"
                              disabled={isMutating || !/^\d{4}-\d{2}-\d{2}$/.test(customDate)}
                              onClick={() =>
                                void handleTrackerAction(
                                  t,
                                  { dueDate: customDate },
                                  `${t.issueKey} moved to ${customDate}`
                                )
                              }
                              className="rounded-md bg-[var(--accent)] px-2.5 py-1 text-xs font-medium text-white disabled:opacity-40"
                            >
                              Set date
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {trackers.length > 30 && (
                  <div className="border-t border-[var(--hairline)] bg-[var(--surface-subtle)] px-4 py-2 text-center">
                    <button
                      type="button"
                      onClick={() => setShowAllTrackers((v) => !v)}
                      className="text-xs font-medium text-[var(--accent)] hover:underline"
                    >
                      {showAllTrackers
                        ? 'Show top 30 issues'
                        : `Show all ${trackers.length} matching issues`}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </section>

        {/* 4. Tier-1 Push, Local Voice & Preference Memory */}
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Push & Voice */}
          <div className="rounded-xl border border-[var(--hairline)] bg-[var(--surface)] p-4">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--ink)]">
              <Bell className="size-4 text-[var(--ink-muted)]" />
              Tier-1 Push &amp; Local Voice
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">
              Notifications fire only on new unresolved human blockers, auth/grant requests, and
              broken connectors. Routine agent turn completions are silenced. Quiet hours:{' '}
              <span className="font-mono">
                {String(snapshot.pushStatus.quietHoursPkt.start).padStart(2, '0')}:00-
                {String(snapshot.pushStatus.quietHoursPkt.end).padStart(2, '0')}:00 PKT
              </span>{' '}
              (Urgent overrides).
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={push.busy}
                onClick={async () => {
                  try {
                    const ok = await push.enable();
                    if (ok) {
                      const snap = await api.getSnapshot();
                      onSnapshot(snap);
                    }
                  } catch (err) {
                    toast.error('Push setup failed', { description: (err as Error).message });
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--ink)] px-3 py-1.5 text-xs font-medium text-[var(--surface)] disabled:opacity-50"
              >
                <BellRing className="size-3.5" />
                Enable Browser Push ({snapshot.pushStatus.subscriptionCount} active)
              </button>
              <button
                type="button"
                disabled={push.busy || snapshot.pushStatus.subscriptionCount === 0}
                onClick={() => void push.sendTest()}
                className="rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] disabled:opacity-40"
              >
                Send Test Push
              </button>
            </div>
            {push.status && (
              <p className="mt-2 text-xs text-[var(--ink-secondary)]">{push.status}</p>
            )}
            <div className="mt-4 flex items-center justify-between border-t border-[var(--hairline)] pt-3 text-xs">
              <span className="flex items-center gap-1.5 text-[var(--ink-secondary)]">
                <Mic className="size-3.5" />
                Local faster-whisper ({snapshot.voiceStatus.model})
              </span>
              <span
                className={`font-mono ${
                  snapshot.voiceStatus.available ? 'text-[var(--ok)]' : 'text-[var(--warn)]'
                }`}
              >
                {snapshot.voiceStatus.available
                  ? snapshot.voiceStatus.warm
                    ? 'Warm in memory'
                    : 'Ready on host'
                  : 'Not installed'}
              </span>
            </div>
          </div>

          {/* Learned Preference Rules */}
          <div className="rounded-xl border border-[var(--hairline)] bg-[var(--surface)] p-4">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--ink)]">
              <SlidersHorizontal className="size-4 text-[var(--ink-muted)]" />
              Learned Priority &amp; Noise Rules ({snapshot.rules.length})
            </h2>
            {snapshot.rules.length === 0 ? (
              <p className="mt-2 text-xs leading-relaxed text-[var(--ink-muted)]">
                No custom rules yet. Change a card&apos;s priority (P) or hide a noisy card with a
                reason (X) and your learned rules will appear here.
              </p>
            ) : (
              <div className="mt-3 divide-y divide-[var(--hairline)]">
                {snapshot.rules.map((r) => (
                  <div key={r.id} className="flex items-center justify-between gap-2 py-2 text-xs">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[10px] uppercase ${
                            r.ruleType === 'suppress'
                              ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                              : r.ruleType === 'boost'
                                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                                : 'bg-[var(--surface-subtle)] text-[var(--ink-muted)]'
                          }`}
                        >
                          {r.ruleType}
                        </span>
                        <span className="truncate font-medium text-[var(--ink)]">{r.reason}</span>
                      </div>
                      <div className="mt-0.5 font-mono text-[10.5px] text-[var(--ink-muted)]">
                        {r.matchField} = &ldquo;{r.matchValue}&rdquo;
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            const res = await api.toggleRule(r.id, !r.active);
                            onSnapshot(res.snapshot);
                          } catch (err) {
                            toast.error('Rule update failed', { description: (err as Error).message });
                          }
                        }}
                        className="rounded border border-[var(--hairline)] px-2 py-0.5 text-[11px] text-[var(--ink-secondary)]"
                      >
                        {r.active ? 'On' : 'Off'}
                      </button>
                      <button
                        type="button"
                        aria-label="Delete rule"
                        onClick={async () => {
                          try {
                            const res = await api.deleteRule(r.id);
                            onSnapshot(res.snapshot);
                          } catch (err) {
                            toast.error('Rule delete failed', { description: (err as Error).message });
                          }
                        }}
                        className="p-1 text-[var(--ink-muted)] hover:text-[var(--danger)]"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
