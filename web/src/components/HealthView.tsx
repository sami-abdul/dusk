import { useMemo, useState } from 'react';
import {
  Bell,
  BellRing,
  CheckCircle2,
  Cpu,
  ExternalLink,
  Mic,
  Server,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  XCircle,
} from 'lucide-react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { usePushNotifications } from '@/hooks/usePushNotifications';
import { api, formatPktTime, formatRelativeTime, safeHttpUrl, tomorrowPktDate } from '@/lib/api';
import type { DashboardSnapshot, HealthCheck, TrackerItem } from '@/lib/types';

interface HealthViewProps {
  snapshot: DashboardSnapshot;
  workspaceFilter: string;
  onSnapshot: (snap: DashboardSnapshot) => void;
}

export function HealthView({ snapshot, workspaceFilter, onSnapshot }: HealthViewProps) {
  const [trackerFilter, setTrackerFilter] = useState<'me' | 'others' | 'all'>('me');
  const push = usePushNotifications(snapshot.pushStatus.vapidPublicKey);

  const trackers = useMemo(() => {
    return snapshot.trackers.filter((t) => {
      if (workspaceFilter !== 'all' && t.workspace !== workspaceFilter) return false;
      if (trackerFilter === 'me') return t.ownerBucket === 'me';
      if (trackerFilter === 'others') return t.ownerBucket === 'others';
      return true;
    });
  }, [snapshot.trackers, workspaceFilter, trackerFilter]);

  const brokenChecks = snapshot.health.filter((h) => h.state === 'broken');
  const degradedChecks = snapshot.health.filter((h) => h.state === 'degraded');
  const healthyChecks = snapshot.health.filter((h) => h.state === 'ok' || h.state === 'unknown');

  const handleTrackerAction = async (item: TrackerItem, action: 'close' | 'tomorrow') => {
    try {
      const res = await api.mutateTracker(
        item.id,
        action === 'close' ? { close: true } : { dueDate: tomorrowPktDate() }
      );
      onSnapshot(res.snapshot);
      toast.success(
        action === 'close' ? `${item.issueKey} closed` : `${item.issueKey} moved to tomorrow`
      );
    } catch (err) {
      toast.error('Tracker mutation failed', { description: (err as Error).message });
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

        {/* 1. Subscriptions & Quota Bars */}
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
              const pct = sub.sevenDayPct ?? sub.fiveHourPct ?? 0;
              const isDanger = !sub.canServe || pct >= 90;
              const isWarn = sub.canServe && pct >= 70 && pct < 90;
              return (
                <div
                  key={sub.id}
                  className="rounded-xl border border-[var(--hairline)] bg-[var(--surface)] p-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-[var(--ink)]">{sub.name}</span>
                        <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-muted)]">
                          {sub.provider}
                        </span>
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--ink-muted)]">
                        {sub.runs24h} runs / 24h
                        {sub.failedRuns24h > 0 ? ` · ${sub.failedRuns24h} failed` : ''}
                      </div>
                    </div>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                        !sub.canServe
                          ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                          : isWarn
                            ? 'bg-[var(--warn-soft)] text-[var(--warn)]'
                            : 'bg-[var(--ok-soft)] text-[var(--ok)]'
                      }`}
                    >
                      {sub.canServe ? 'Serving' : sub.state.replace('_', ' ')}
                    </span>
                  </div>

                  {/* Quota Bar */}
                  <div className="mt-3">
                    <div className="flex items-center justify-between font-mono text-[11px] tabular-nums text-[var(--ink-secondary)]">
                      <span>
                        {sub.sevenDayPct !== null ? '7-day quota' : 'Active account'}
                      </span>
                      <span>
                        {sub.sevenDayPct !== null ? `${Math.round(sub.sevenDayPct)}%` : 'OK'}
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${Math.min(100, Math.max(sub.sevenDayPct !== null ? pct : 6, 4))}%`,
                          backgroundColor: isDanger
                            ? 'var(--danger)'
                            : isWarn
                              ? 'var(--warn)'
                              : 'var(--ok)',
                        }}
                      />
                    </div>
                    {sub.sevenDayResetsAt && (
                      <div className="mt-1.5 font-mono text-[10.5px] text-[var(--ink-muted)]">
                        Resets {formatPktTime(sub.sevenDayResetsAt)}
                      </div>
                    )}
                  </div>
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

        {/* 3. Live Trackers (Plane + Linear) */}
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
                  onClick={() => setTrackerFilter(f)}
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

          <div className="overflow-hidden rounded-xl border border-[var(--hairline)] bg-[var(--surface)]">
            {trackers.length === 0 ? (
              <div className="p-6 text-center text-xs text-[var(--ink-muted)]">
                No open issues matching this filter.
              </div>
            ) : (
              <div className="divide-y divide-[var(--hairline)]">
                {trackers.slice(0, 30).map((t) => (
                  <div
                    key={t.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-sm"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] uppercase text-[var(--ink-muted)]">
                          {t.source}
                        </span>
                        <span className="font-mono text-xs font-medium text-[var(--accent)]">
                          {t.issueKey}
                        </span>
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
                      <div className="mt-0.5 flex flex-wrap items-center gap-2.5 text-xs text-[var(--ink-muted)]">
                        <span>{t.stateName}</span>
                        {t.assigneeName && <span>· {t.assigneeName}</span>}
                        {t.dueDate && (
                          <span
                            className={`font-mono ${t.isOverdue ? 'font-medium text-[var(--danger)]' : ''}`}
                          >
                            · due {t.dueDate}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleTrackerAction(t, 'tomorrow')}
                        className="rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2.5 py-1 text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)]"
                      >
                        Tomorrow
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleTrackerAction(t, 'close')}
                        className="rounded-lg bg-[var(--ink)] px-2.5 py-1 text-xs font-medium text-[var(--surface)] hover:opacity-90"
                      >
                        Close
                      </button>
                    </div>
                  </div>
                ))}
              </div>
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
                {snapshot.voiceStatus.available ? 'Ready on host' : 'Not installed'}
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
