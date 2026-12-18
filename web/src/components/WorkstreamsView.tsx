import { useCallback, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowRightLeft,
  ChevronDown,
  ChevronUp,
  Cpu,
  ExternalLink,
  GitPullRequest,
  Layers,
  Loader2,
  MessageSquareText,
  Plus,
  RefreshCw,
  Search,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { GlassActionButton } from '@/components/liquid-glass/glass-action-button';
import { toast } from '@/components/liquid-glass/glass-toast';
import { MarkdownText } from '@/components/MarkdownText';
import { api, formatPktTime, formatRelativeTime, safeHttpUrl } from '@/lib/api';
import {
  chooseTargetModel,
  findBestFailoverTarget,
  inferProviderFamily,
  isSubscriptionStressed,
  MODEL_PRESETS_BY_PROVIDER,
  worstQuotaPct,
} from '@/lib/subscriptions';
import type { DashboardSnapshot, OpenPullRequest, ThreadMessageItem, Workstream } from '@/lib/types';

interface WorkstreamsViewProps {
  snapshot: DashboardSnapshot;
  workspaceFilter: string;
  onSnapshot: (snap: DashboardSnapshot) => void;
  onJumpToCard: (threadId: string) => void;
  onNewWorkstream?: () => void;
}

type StreamFilter = 'all' | 'needs_you' | 'running' | 'waiting' | 'compaction';

function ciDotClass(state: OpenPullRequest['checksState']): { cls: string; label: string } | null {
  if (state === 'passing') return { cls: 'bg-[var(--ok)]', label: 'CI passing' };
  if (state === 'failing') return { cls: 'bg-[var(--danger)]', label: 'CI failing' };
  if (state === 'pending') return { cls: 'bg-[var(--warn)]', label: 'CI pending' };
  return null;
}

export function WorkstreamsView({
  snapshot,
  workspaceFilter,
  onSnapshot,
  onJumpToCard,
  onNewWorkstream,
}: WorkstreamsViewProps) {
  const [statusFilter, setStatusFilter] = useState<StreamFilter>('all');
  const [query, setQuery] = useState('');
  const [configuringId, setConfiguringId] = useState<string | null>(null);
  const [selectedSub, setSelectedSub] = useState<string>('');
  const [selectedModel, setSelectedModel] = useState<string>('');
  const [peekThreadId, setPeekThreadId] = useState<string | null>(null);
  const [peekMessages, setPeekMessages] = useState<ThreadMessageItem[]>([]);
  const [peekLoading, setPeekLoading] = useState(false);
  const [peekError, setPeekError] = useState<string | null>(null);
  const peekCacheRef = useRef<Map<string, { versionKey: string; messages: ThreadMessageItem[] }>>(
    new Map()
  );
  const peekReqIdRef = useRef(0);
  const activePeekThreadRef = useRef<string | null>(null);

  const wsLabelMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const w of snapshot.workspaces) m.set(w.id, w.label);
    return m;
  }, [snapshot.workspaces]);

  const subByProviderId = useMemo(() => {
    const m = new Map<string, DashboardSnapshot['subscriptions'][number]>();
    for (const s of snapshot.subscriptions) m.set(s.providerId, s);
    return m;
  }, [snapshot.subscriptions]);

  const workspaceScoped = useMemo(() => {
    return snapshot.workstreams.filter(
      (w) => workspaceFilter === 'all' || w.workspace === workspaceFilter
    );
  }, [snapshot.workstreams, workspaceFilter]);

  const filterCounts = useMemo(() => {
    return {
      all: workspaceScoped.length,
      needs_you: workspaceScoped.filter((w) => w.status === 'needs_you' || w.status === 'failed').length,
      running: workspaceScoped.filter((w) => w.status === 'running').length,
      waiting: workspaceScoped.filter((w) => w.status === 'waiting_others' || w.openPrs.length > 0).length,
      compaction: workspaceScoped.filter((w) => w.compactionRisk).length,
    };
  }, [workspaceScoped]);

  const workstreams = useMemo(() => {
    const q = query.trim().toLowerCase();
    return workspaceScoped.filter((w) => {
      if (statusFilter === 'needs_you' && w.status !== 'needs_you' && w.status !== 'failed') {
        return false;
      }
      if (statusFilter === 'running' && w.status !== 'running') return false;
      if (statusFilter === 'waiting' && w.status !== 'waiting_others' && w.openPrs.length === 0) {
        return false;
      }
      if (statusFilter === 'compaction' && !w.compactionRisk) return false;
      if (!q) return true;
      const prText = w.openPrs.map((p) => `${p.repository}#${p.number} ${p.title ?? ''}`).join(' ');
      return `${w.title} ${w.activeProvider} ${w.activeModel} ${prText} ${w.blockedOnMeSummary.join(' ')}`
        .toLowerCase()
        .includes(q);
    });
  }, [workspaceScoped, statusFilter, query]);

  const healthySubs = useMemo(
    () => snapshot.subscriptions.filter((s) => s.canServe),
    [snapshot.subscriptions]
  );

  const totals = useMemo(() => {
    return {
      total: workspaceScoped.length,
      blockedOnMe: workspaceScoped.reduce((s, w) => s + w.blockedOnMeCount, 0),
      waitingOthers: workspaceScoped.reduce((s, w) => s + w.waitingOnOthersCount, 0),
      running: workspaceScoped.reduce((s, w) => s + w.runningWorkersCount, 0),
      compactionRisk: workspaceScoped.filter((w) => w.compactionRisk).length,
    };
  }, [workspaceScoped]);

  const loadPeekMessages = useCallback(
    async (threadId: string, versionKey: string, force = false) => {
      const reqId = ++peekReqIdRef.current;
      activePeekThreadRef.current = threadId;
      const cached = peekCacheRef.current.get(threadId);
      if (!force && cached && cached.versionKey === versionKey) {
        setPeekMessages(cached.messages);
        setPeekLoading(false);
        setPeekError(null);
        return;
      }
      setPeekMessages([]);
      setPeekLoading(true);
      setPeekError(null);
      try {
        const res = await api.getThreadMessages(threadId, 8);
        peekCacheRef.current.set(threadId, { versionKey, messages: res.messages });
        if (peekReqIdRef.current === reqId && activePeekThreadRef.current === threadId) {
          setPeekMessages(res.messages);
        }
      } catch (err) {
        if (peekReqIdRef.current === reqId && activePeekThreadRef.current === threadId) {
          setPeekError((err as Error).message);
        }
      } finally {
        if (peekReqIdRef.current === reqId && activePeekThreadRef.current === threadId) {
          setPeekLoading(false);
        }
      }
    },
    []
  );

  const togglePeek = (ws: Workstream) => {
    if (peekThreadId === ws.threadId) {
      peekReqIdRef.current += 1;
      activePeekThreadRef.current = null;
      setPeekThreadId(null);
      setPeekMessages([]);
      setPeekError(null);
      setPeekLoading(false);
      return;
    }
    const versionKey = `${ws.itemCount}:${ws.lastActivityAt}`;
    setPeekThreadId(ws.threadId);
    void loadPeekMessages(ws.threadId, versionKey, false);
  };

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

  const selectedConfigPresets = useMemo(() => {
    const sub = snapshot.subscriptions.find((s) => s.providerId === selectedSub);
    const family = inferProviderFamily(sub?.provider || selectedSub);
    return MODEL_PRESETS_BY_PROVIDER[family] ?? [];
  }, [snapshot.subscriptions, selectedSub]);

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

        {/* Filter bar: search + status pills */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {(
              [
                ['all', 'All'],
                ['needs_you', 'Needs you'],
                ['running', 'Running'],
                ['waiting', 'Waiting / PRs'],
                ['compaction', 'Compaction risk'],
              ] as [StreamFilter, string][]
            ).map(([k, label]) => {
              const count = filterCounts[k];
              if (k === 'compaction' && count === 0 && statusFilter !== k) return null;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => setStatusFilter(k)}
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 transition-colors ${
                    statusFilter === k
                      ? 'bg-[var(--ink)] font-medium text-[var(--surface)]'
                      : 'bg-[var(--surface)] text-[var(--ink-secondary)] shadow-[inset_0_0_0_1px_var(--hairline)] hover:text-[var(--ink)]'
                  }`}
                >
                  <span>{label}</span>
                  <span className="font-mono text-[10.5px] tabular-nums opacity-75">{count}</span>
                </button>
              );
            })}
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
            <input
              type="text"
              aria-label="Filter workstreams"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter streams, PRs, models..."
              className="h-8 w-full rounded-lg border border-[var(--hairline)] bg-[var(--surface)] pr-7 pl-8 text-xs text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear workstream filter"
                onClick={() => setQuery('')}
                className="absolute top-1/2 right-2 -translate-y-1/2 text-[var(--ink-muted)] hover:text-[var(--ink)]"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
        </div>

        {workstreams.length === 0 ? (
          <div className="mt-6 rounded-xl border border-[var(--hairline)] bg-[var(--surface)] p-8 text-center text-sm text-[var(--ink-muted)]">
            No workstreams match the current filter.
          </div>
        ) : (
          <div className="mt-4 divide-y divide-[var(--hairline)] overflow-hidden rounded-xl border border-[var(--hairline)] bg-[var(--surface)]">
            {workstreams.map((ws) => {
              const isConfigOpen = configuringId === ws.id;
              const isPeekOpen = peekThreadId === ws.threadId;
              const boundSub = subByProviderId.get(ws.activeProvider);
              const stressed = isSubscriptionStressed(boundSub);
              const failoverTarget = stressed
                ? findBestFailoverTarget(ws.activeProvider, snapshot.subscriptions)
                : null;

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
                        {stressed && boundSub && (
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10.5px] font-medium ${
                              !boundSub.canServe
                                ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                                : 'bg-[var(--warn-soft)] text-[var(--warn)]'
                            }`}
                          >
                            <AlertTriangle className="size-3" />
                            {!boundSub.canServe
                              ? `Slot ${boundSub.state.replace('_', ' ')}`
                              : `${Math.round(worstQuotaPct(boundSub))}% quota`}
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-3 font-mono text-[11.5px] tabular-nums text-[var(--ink-muted)]">
                        <span className="inline-flex items-center gap-1">
                          <Cpu className="size-3" />
                          {boundSub?.name ?? ws.activeProvider} · {ws.activeModel}
                        </span>
                        {ws.lane !== 'unknown' && <span>lane: {ws.lane}</span>}
                        <span>active {formatRelativeTime(ws.lastActivityAt)}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {failoverTarget && (
                        <GlassActionButton
                          size="sm"
                          material="tinted"
                          className="bg-[var(--warn)] text-white"
                          pendingLabel="Moving"
                          successLabel="Moved"
                          onAction={async () => {
                            const nextModel = chooseTargetModel(ws, failoverTarget.provider);
                            const res = await api.configureThread(
                              ws.threadId,
                              failoverTarget.providerId,
                              nextModel
                            );
                            onSnapshot(res.snapshot);
                            toast.success(`Moved ${ws.title} to ${failoverTarget.name}`);
                          }}
                          onActionError={(err) => {
                            toast.error('Failover failed', {
                              description: (err as Error)?.message ?? 'Configuration error',
                            });
                          }}
                        >
                          <span className="inline-flex items-center gap-1">
                            <ArrowRightLeft className="size-3" />
                            Move to {failoverTarget.name}
                          </span>
                        </GlassActionButton>
                      )}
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
                        onClick={() => togglePeek(ws)}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                          isPeekOpen
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'border-[var(--hairline-strong)] bg-[var(--surface-subtle)] text-[var(--ink)] hover:bg-[var(--bg-hover)]'
                        }`}
                      >
                        <MessageSquareText className="size-3" />
                        Peek
                        {isPeekOpen ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
                      </button>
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
                          const initialSub =
                            failoverTarget?.providerId ??
                            healthySubs[0]?.providerId ??
                            ws.activeProvider;
                          const subObj = snapshot.subscriptions.find(
                            (s) => s.providerId === initialSub
                          );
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

                  {/* Account switcher inline drawer with model presets */}
                  {isConfigOpen && (
                    <div className="mt-3 space-y-2 rounded-lg border border-[var(--hairline)] bg-[var(--surface-subtle)] p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          aria-label="Select subscription account"
                          value={selectedSub}
                          onChange={(e) => {
                            const nextId = e.target.value;
                            setSelectedSub(nextId);
                            const nextSub = snapshot.subscriptions.find(
                              (s) => s.providerId === nextId
                            );
                            setSelectedModel(chooseTargetModel(ws, nextSub?.provider));
                          }}
                          className="h-8 rounded-md border border-[var(--hairline-strong)] bg-[var(--surface)] px-2.5 text-xs text-[var(--ink)]"
                        >
                          {snapshot.subscriptions.map((s) => (
                            <option key={s.id} value={s.providerId}>
                              {s.name} ({s.provider}) -{' '}
                              {s.canServe ? `${s.sevenDayPct ?? '?'}% wk` : s.state.replace('_', ' ')}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          aria-label="Model identifier"
                          value={selectedModel}
                          onChange={(e) => setSelectedModel(e.target.value)}
                          placeholder="Model id"
                          className="h-8 w-48 rounded-md border border-[var(--hairline-strong)] bg-[var(--surface)] px-2.5 font-mono text-xs text-[var(--ink)]"
                        />
                        <GlassActionButton
                          size="sm"
                          material="tinted"
                          className="bg-[var(--ink)] text-[var(--surface)]"
                          disabled={!selectedModel.trim()}
                          pendingLabel="Switching"
                          successLabel="Switched"
                          onAction={async () => {
                            const sub = snapshot.subscriptions.find(
                              (s) => s.providerId === selectedSub
                            );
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
                      {selectedConfigPresets.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] text-[var(--ink-muted)]">Presets:</span>
                          {selectedConfigPresets.map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => setSelectedModel(preset)}
                              className={`rounded px-2 py-0.5 font-mono text-[10.5px] transition-colors ${
                                selectedModel === preset
                                  ? 'bg-[var(--ink)] text-[var(--surface)]'
                                  : 'bg-[var(--surface)] text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                              }`}
                            >
                              {preset}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Inline Recent Messages Peek */}
                  {isPeekOpen && (
                    <div className="mt-3 rounded-xl border border-[var(--hairline)] bg-[var(--surface-subtle)] p-3.5">
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-[var(--ink-secondary)]">
                          Recent thread messages
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            void loadPeekMessages(
                              ws.threadId,
                              `${ws.itemCount}:${ws.lastActivityAt}`,
                              true
                            )
                          }
                          disabled={peekLoading}
                          className="inline-flex items-center gap-1 text-[11px] text-[var(--ink-muted)] hover:text-[var(--ink)] disabled:opacity-50"
                        >
                          <RefreshCw className={`size-3 ${peekLoading ? 'animate-spin' : ''}`} />
                          Refresh
                        </button>
                      </div>
                      {peekLoading && peekMessages.length === 0 ? (
                        <div className="flex items-center gap-2 py-4 text-xs text-[var(--ink-muted)]">
                          <Loader2 className="size-3.5 animate-spin" />
                          Loading thread messages...
                        </div>
                      ) : peekError ? (
                        <p className="text-xs text-[var(--danger)]">{peekError}</p>
                      ) : peekMessages.length === 0 ? (
                        <p className="text-xs text-[var(--ink-muted)]">No messages available.</p>
                      ) : (
                        <div className="max-h-80 space-y-2.5 overflow-y-auto pr-1">
                          {peekMessages.map((msg) => (
                            <div
                              key={msg.id}
                              className="rounded-lg border border-[var(--hairline)] bg-[var(--surface)] p-2.5"
                            >
                              <div className="mb-1 flex items-center justify-between gap-2 text-[11px]">
                                <span
                                  className={`rounded-full px-2 py-0.5 font-medium ${
                                    msg.role === 'user'
                                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                                      : 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
                                  }`}
                                >
                                  {msg.role === 'user' ? 'You' : 'Agent'}
                                </span>
                                <span className="font-mono text-[10.5px] text-[var(--ink-muted)]">
                                  {formatPktTime(msg.createdAt)}
                                </span>
                              </div>
                              <MarkdownText
                                compact
                                content={
                                  msg.text.length > 900
                                    ? `${msg.text.slice(0, 900)}\n...`
                                    : msg.text
                                }
                                className="text-[var(--ink)]"
                              />
                            </div>
                          ))}
                        </div>
                      )}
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
                        <ul className="mt-1.5 space-y-1.5 text-xs text-[var(--ink-secondary)]">
                          {ws.openPrs.map((pr) => {
                            const href = safeHttpUrl(pr.url);
                            const ci = ciDotClass(pr.checksState);
                            const hasDiff =
                              typeof pr.additions === 'number' && typeof pr.deletions === 'number';
                            return (
                              <li key={`${pr.repository}#${pr.number}`} className="space-y-0.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <GitPullRequest className="size-3 shrink-0 text-[var(--accent)]" />
                                  {ci && (
                                    <span
                                      title={ci.label}
                                      aria-label={ci.label}
                                      className={`size-2 shrink-0 rounded-full ${ci.cls}`}
                                    />
                                  )}
                                  {href ? (
                                    <a
                                      href={href}
                                      target="_blank"
                                      rel="noreferrer"
                                      title={pr.title ?? `${pr.repository}#${pr.number}`}
                                      className="truncate font-mono text-[11.5px] text-[var(--accent)] hover:underline"
                                    >
                                      {pr.repository}#{pr.number}
                                    </a>
                                  ) : (
                                    <span className="truncate font-mono text-[11.5px] text-[var(--ink)]">
                                      {pr.repository}#{pr.number}
                                    </span>
                                  )}
                                  {pr.isDraft && (
                                    <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--ink-muted)]">
                                      Draft
                                    </span>
                                  )}
                                  {pr.checksState === 'failing' && (
                                    <span className="rounded bg-[var(--danger-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--danger)]">
                                      CI failing
                                    </span>
                                  )}
                                  {pr.waitingOn && (
                                    <span
                                      className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                                        pr.waitingOn === 'Changes requested'
                                          ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                                          : pr.waitingOn === 'Approved'
                                            ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
                                            : 'bg-[var(--surface-subtle)] text-[var(--ink-muted)]'
                                      }`}
                                    >
                                      {pr.waitingOn}
                                    </span>
                                  )}
                                  {hasDiff && (
                                    <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)]">
                                      <span className="text-[var(--ok)]">+{pr.additions}</span>/
                                      <span className="text-[var(--danger)]">-{pr.deletions}</span>
                                    </span>
                                  )}
                                </div>
                                {pr.title && (
                                  <div className="truncate pl-4 text-[11px] text-[var(--ink-muted)]">
                                    {pr.title}
                                  </div>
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
