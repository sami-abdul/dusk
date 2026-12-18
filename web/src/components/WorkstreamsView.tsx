import { useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Cpu,
  ExternalLink,
  GitPullRequest,
  Layers,
  Plus,
  UserCheck,
  Users,
} from 'lucide-react';
import { GlassActionButton } from '@/components/liquid-glass/glass-action-button';
import { toast } from '@/components/liquid-glass/glass-toast';
import { api, formatRelativeTime, safeHttpUrl } from '@/lib/api';
import type { DashboardSnapshot, Workstream } from '@/lib/types';

interface WorkstreamsViewProps {
  snapshot: DashboardSnapshot;
  workspaceFilter: string;
  onSnapshot: (snap: DashboardSnapshot) => void;
  onJumpToCard: (threadId: string) => void;
  onNewWorkstream?: () => void;
}

const DEFAULT_MODEL_BY_PROVIDER: Record<string, string> = {
  claude: 'claude-opus-5-5',
  codex: 'gpt-6.2-sol',
  antigravity: 'gemini-4-neon',
};

function inferProviderFamily(providerId: string): string {
  const low = providerId.toLowerCase();
  if (low.startsWith('claude')) return 'claude';
  if (low.startsWith('codex')) return 'codex';
  if (low.startsWith('antigravity')) return 'antigravity';
  return 'other';
}

function chooseTargetModel(
  ws: Workstream,
  targetProvider: string | undefined
): string {
  const currentFamily = inferProviderFamily(ws.activeProvider);
  if (
    ws.activeModel &&
    ws.activeModel !== 'unknown' &&
    (!targetProvider || targetProvider === currentFamily || targetProvider === 'other')
  ) {
    return ws.activeModel;
  }
  return (targetProvider && DEFAULT_MODEL_BY_PROVIDER[targetProvider]) || ws.activeModel || 'claude-opus-5-5';
}

export function WorkstreamsView({
  snapshot,
  workspaceFilter,
  onSnapshot,
  onJumpToCard,
  onNewWorkstream,
}: WorkstreamsViewProps) {
  const [configuringId, setConfiguringId] = useState<string | null>(null);
  const [selectedSub, setSelectedSub] = useState<string>('');
  const [selectedModel, setSelectedModel] = useState<string>('');

  const wsLabelMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const w of snapshot.workspaces) m.set(w.id, w.label);
    return m;
  }, [snapshot.workspaces]);

  const workstreams = useMemo(() => {
    return snapshot.workstreams.filter(
      (w) => workspaceFilter === 'all' || w.workspace === workspaceFilter
    );
  }, [snapshot.workstreams, workspaceFilter]);

  const healthySubs = useMemo(
    () => snapshot.subscriptions.filter((s) => s.canServe),
    [snapshot.subscriptions]
  );

  const totals = useMemo(() => {
    return {
      total: workstreams.length,
      blockedOnMe: workstreams.reduce((s, w) => s + w.blockedOnMeCount, 0),
      waitingOthers: workstreams.reduce((s, w) => s + w.waitingOnOthersCount, 0),
      running: workstreams.reduce((s, w) => s + w.runningWorkersCount, 0),
      compactionRisk: workstreams.filter((w) => w.compactionRisk).length,
    };
  }, [workstreams]);

  const statusTone = (status: Workstream['status']) => {
    switch (status) {
      case 'failed':
        return 'bg-[var(--danger-soft)] text-[var(--danger)]';
      case 'needs_you':
        return 'bg-[var(--warn-soft)] text-[var(--warn)]';
      case 'running':
        return 'bg-[var(--accent-soft)] text-[var(--accent)]';
      case 'waiting_others':
        return 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]';
      default:
        return 'bg-[var(--surface-subtle)] text-[var(--ink-muted)]';
    }
  };

  return (
    <div className="h-full overflow-y-auto px-5 py-6 sm:px-8">
      <div className="mx-auto max-w-5xl">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--hairline)] pb-4">
          <div>
            <h1 className="font-editorial text-[26px] text-[var(--ink)]">Workstreams</h1>
            <p className="mt-1 text-sm text-[var(--ink-secondary)]">
              Every active agent stream grouped by who owns the next move.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex flex-wrap items-center gap-4 font-mono text-xs tabular-nums text-[var(--ink-secondary)]">
              <span>
                <strong className="text-[var(--ink)]">{totals.total}</strong> active
              </span>
              <span className={totals.blockedOnMe > 0 ? 'text-[var(--danger)]' : ''}>
                <strong>{totals.blockedOnMe}</strong> blocked on me
              </span>
              <span>
                <strong className="text-[var(--ink)]">{totals.waitingOthers}</strong> waiting on others
              </span>
              <span>
                <strong className="text-[var(--ink)]">{totals.running}</strong> running workers
              </span>
            </div>
            {onNewWorkstream && (
              <button
                type="button"
                onClick={onNewWorkstream}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--ink)] px-3 text-xs font-medium text-[var(--surface)] hover:opacity-90"
              >
                <Plus className="size-3.5" />
                New workstream
              </button>
            )}
          </div>
        </div>

        {workstreams.length === 0 ? (
          <div className="mt-10 rounded-xl border border-[var(--hairline)] bg-[var(--surface)] p-8 text-center text-sm text-[var(--ink-muted)]">
            No active workstreams found in this workspace.
          </div>
        ) : (
          <div className="mt-5 divide-y divide-[var(--hairline)] overflow-hidden rounded-xl border border-[var(--hairline)] bg-[var(--surface)]">
            {workstreams.map((ws) => {
              const isConfigOpen = configuringId === ws.id;
              return (
                <div key={ws.id} className="p-4 sm:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-[15px] font-semibold text-[var(--ink)]">{ws.title}</h2>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-medium capitalize ${statusTone(ws.status)}`}
                        >
                          {ws.status.replace('_', ' ')}
                        </span>
                        <span className="rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 text-[11px] text-[var(--ink-muted)]">
                          {wsLabelMap.get(ws.workspace) ?? ws.workspace}
                        </span>
                        {ws.compactionRisk && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-[var(--warn-soft)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--warn)]">
                            <Layers className="size-3" />
                            {ws.itemCount.toLocaleString()} msgs · compact soon
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-3 font-mono text-[11.5px] tabular-nums text-[var(--ink-muted)]">
                        <span className="inline-flex items-center gap-1">
                          <Cpu className="size-3" />
                          {ws.activeProvider} · {ws.activeModel}
                        </span>
                        {ws.lane !== 'unknown' && <span>lane: {ws.lane}</span>}
                        <span>active {formatRelativeTime(ws.lastActivityAt)}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {ws.blockedOnMeCount > 0 && (
                        <button
                          type="button"
                          onClick={() => onJumpToCard(ws.threadId)}
                          className="rounded-lg bg-[var(--danger-soft)] px-2.5 py-1 text-xs font-medium text-[var(--danger)] hover:opacity-90"
                        >
                          Review ask
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={async () => {
                          const nextLane = ws.lane === 'max' ? 'min' : 'max';
                          try {
                            const res = await api.setThreadLane(ws.threadId, nextLane);
                            onSnapshot(res.snapshot);
                            toast.success(`Switched ${ws.title} to ${nextLane} lane`);
                          } catch (err) {
                            toast.error('Lane switch failed', {
                              description: (err as Error).message,
                            });
                          }
                        }}
                        className="rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2.5 py-1 font-mono text-xs text-[var(--ink)] hover:bg-[var(--bg-hover)]"
                      >
                        Switch to {ws.lane === 'max' ? 'min' : 'max'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (isConfigOpen) {
                            setConfiguringId(null);
                            return;
                          }
                          const initialSub = healthySubs[0]?.providerId ?? ws.activeProvider;
                          const subObj = snapshot.subscriptions.find((s) => s.providerId === initialSub);
                          setConfiguringId(ws.id);
                          setSelectedSub(initialSub);
                          setSelectedModel(chooseTargetModel(ws, subObj?.provider));
                        }}
                        className="rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2.5 py-1 text-xs text-[var(--ink)] hover:bg-[var(--bg-hover)]"
                      >
                        Switch account
                      </button>
                      <a
                        href={ws.threadLink}
                        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-[var(--accent)] hover:underline"
                      >
                        T3
                        <ExternalLink className="size-3" />
                      </a>
                    </div>
                  </div>

                  {/* Account switcher inline drawer */}
                  {isConfigOpen && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--hairline)] bg-[var(--surface-subtle)] p-3">
                      <select
                        aria-label="Select subscription account"
                        value={selectedSub}
                        onChange={(e) => {
                          const nextId = e.target.value;
                          setSelectedSub(nextId);
                          const nextSub = snapshot.subscriptions.find((s) => s.providerId === nextId);
                          setSelectedModel(chooseTargetModel(ws, nextSub?.provider));
                        }}
                        className="h-8 rounded-md border border-[var(--hairline-strong)] bg-[var(--surface)] px-2.5 text-xs text-[var(--ink)]"
                      >
                        {snapshot.subscriptions.map((s) => (
                          <option key={s.id} value={s.providerId}>
                            {s.name} ({s.provider}) - {s.canServe ? `${s.sevenDayPct ?? '?'}% wk` : s.state}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        aria-label="Model identifier"
                        value={selectedModel}
                        onChange={(e) => setSelectedModel(e.target.value)}
                        placeholder="Model id"
                        className="h-8 w-44 rounded-md border border-[var(--hairline-strong)] bg-[var(--surface)] px-2.5 font-mono text-xs text-[var(--ink)]"
                      />
                      <GlassActionButton
                        size="sm"
                        material="tinted"
                        className="bg-[var(--ink)] text-[var(--surface)]"
                        disabled={!selectedModel.trim()}
                        pendingLabel="Switching"
                        successLabel="Switched"
                        onAction={async () => {
                          const sub = snapshot.subscriptions.find((s) => s.providerId === selectedSub);
                          const res = await api.configureThread(
                            ws.threadId,
                            selectedSub,
                            selectedModel.trim()
                          );
                          onSnapshot(res.snapshot);
                          setConfiguringId(null);
                          toast.success(`Moved ${ws.title} to ${sub?.name ?? selectedSub}`);
                        }}
                        onActionError={(err) => {
                          toast.error('Account switch failed', {
                            description: (err as Error)?.message ?? 'Configuration error',
                          });
                        }}
                      >
                        Apply account
                      </GlassActionButton>
                    </div>
                  )}

                  {/* Three explicit blocking columns */}
                  <div className="mt-4 grid grid-cols-1 gap-3 border-t border-[var(--hairline)] pt-3.5 md:grid-cols-3">
                    <div>
                      <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--ink-secondary)]">
                        <UserCheck className="size-3.5 text-[var(--danger)]" />
                        Blocked on me ({ws.blockedOnMeCount})
                      </div>
                      {ws.blockedOnMeSummary.length === 0 ? (
                        <p className="mt-1 text-xs text-[var(--ink-muted)]">Clear</p>
                      ) : (
                        <ul className="mt-1.5 space-y-1 text-xs text-[var(--ink)]">
                          {ws.blockedOnMeSummary.slice(0, 3).map((item, idx) => (
                            <li key={idx} className="line-clamp-2">
                              {item}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>

                    <div>
                      <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--ink-secondary)]">
                        <Users className="size-3.5 text-[var(--warn)]" />
                        Waiting on others ({ws.waitingOnOthersCount})
                      </div>
                      {ws.waitingOnOthersSummary.length === 0 && ws.openPrs.length === 0 ? (
                        <p className="mt-1 text-xs text-[var(--ink-muted)]">None</p>
                      ) : (
                        <ul className="mt-1.5 space-y-1 text-xs text-[var(--ink-secondary)]">
                          {ws.openPrs.map((pr) => {
                            const href = safeHttpUrl(pr.url);
                            return (
                              <li key={`${pr.repository}#${pr.number}`} className="flex items-center gap-1.5">
                                <GitPullRequest className="size-3 shrink-0 text-[var(--accent)]" />
                                {href ? (
                                  <a
                                    href={href}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="truncate text-[var(--accent)] hover:underline"
                                  >
                                    {pr.repository}#{pr.number}
                                  </a>
                                ) : (
                                  <span className="truncate text-[var(--ink)]">
                                    {pr.repository}#{pr.number}
                                  </span>
                                )}
                                {pr.waitingOn && (
                                  <span className="shrink-0 text-[11px] text-[var(--ink-muted)]">
                                    ({pr.waitingOn})
                                  </span>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>

                    <div>
                      <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--ink-secondary)]">
                        <Activity className="size-3.5 text-[var(--accent)]" />
                        Running ({ws.runningWorkersCount})
                      </div>
                      {ws.runningSummary.length === 0 ? (
                        <p className="mt-1 text-xs text-[var(--ink-muted)]">Idle</p>
                      ) : (
                        <ul className="mt-1.5 space-y-1 text-xs text-[var(--ink-secondary)]">
                          {ws.runningSummary.slice(0, 3).map((r, idx) => (
                            <li key={idx} className="truncate">
                              {r}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Reminder on trackers waiting on teammates */}
        {snapshot.trackers.some((t) => t.ownerBucket === 'others') && (
          <div className="mt-6 rounded-xl border border-[var(--hairline)] bg-[var(--surface)] p-4">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--ink)]">
              <AlertCircle className="size-3.5 text-[var(--warn)]" />
              Tracker issues currently assigned to others (
              {
                snapshot.trackers.filter(
                  (t) =>
                    t.ownerBucket === 'others' &&
                    (workspaceFilter === 'all' || t.workspace === workspaceFilter)
                ).length
              }
              )
            </div>
            <div className="mt-2.5 divide-y divide-[var(--hairline)]">
              {snapshot.trackers
                .filter(
                  (t) =>
                    t.ownerBucket === 'others' &&
                    (workspaceFilter === 'all' || t.workspace === workspaceFilter)
                )
                .slice(0, 10)
                .map((t) => (
                  <div
                    key={t.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="font-mono font-medium text-[var(--accent)]">
                        {t.issueKey}
                      </span>
                      <span className="truncate text-[var(--ink)]">{t.title}</span>
                    </div>
                    <div className="flex items-center gap-2.5 text-[var(--ink-muted)]">
                      <span>{t.assigneeName}</span>
                      <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5">
                        {t.stateName}
                      </span>
                      {t.dueDate && (
                        <span
                          className={`font-mono ${t.isOverdue ? 'text-[var(--danger)]' : ''}`}
                        >
                          {t.dueDate}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
