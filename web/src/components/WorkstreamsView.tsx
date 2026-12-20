import { environmentsApi, openThread } from '@/lib/environments-api';
import { MachineBadge } from '@/components/environments/EnvironmentCard';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  ExternalLink,
  GitPullRequest,
  Loader2,
  MessageSquareText,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  buildFallbackProviderCatalog,
  ModelEffortPicker,
  reconcileSelectionWithCatalog,
  resolveValidEffort,
  resolveWorkstreamEffort,
} from '@/components/composer/ModelEffortPicker';
import { safeT3Link } from '@/components/inbox/SecretRequestBanner';
import { GlassActionButton } from '@/components/liquid-glass/glass-action-button';
import { toast } from '@/components/liquid-glass/glass-toast';
import { InlineMediaSkeleton, TimelineSkeleton } from '@/components/LoadingSkeleton';
import { MarkdownText } from '@/components/MarkdownText';
import { SectionLabel } from '@/components/SectionLabel';
import { SignalMeter } from '@/components/SignalMeter';
import { T3CoverageBanner } from '@/components/T3CoverageBanner';
import { ToneBadge } from '@/components/ToneBadge';
import { URGENCY_TONE } from '@/lib/card-kinds';
import {
  api,
  assertMutationResult,
  formatPktTime,
  formatRelativeTime,
  notifyUnauthorized,
  safeHttpUrl,
} from '@/lib/api';
import { pr11Api } from '@/lib/pr11-api';
import type { ProviderCatalogEntry } from '@/lib/pr11-types';
import { spring } from '@/lib/springs';
import { inferProviderFamily, MODEL_PRESETS_BY_PROVIDER } from '@/lib/subscriptions';
import type { DashboardSnapshot, InboxCard, OpenPullRequest, ThreadMessageItem, Workstream } from '@/lib/types';
import {
  formatDueChip,
  getRemainingDecisionItems,
  getUrgencyLevel,
  getUrgencyStyle,
  getWorkstreamBlockingMap,
  sortBlockedWorkstreams,
  sortOpenCards,
  type UrgencyLevel,
} from '@/lib/urgency';
import { cn } from '@/lib/utils';

/** One fact in a workstream's meta line, led by its own separator dot. */
const META_FACT =
  "relative pl-3.5 whitespace-nowrap before:absolute before:left-[5px] before:font-sans before:text-[12px] before:text-[var(--ink-tertiary)] before:content-['·']";

/** A pull request chip. Its parts stay whole and move to a second line when the card is narrow. */
const PR_CHIP =
  'inline-flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-1 rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2.5 py-1 text-xs';

export interface SettleT3Notice {
  message: string;
  threadLink: string | null;
}

export interface SettleWorkstreamResult {
  status: 'settled' | 'requires_t3_action' | 'error';
  message: string;
  threadLink?: string | null;
  snapshot?: DashboardSnapshot;
}

const inFlightSettleThreads = new Set<string>();
const settleT3NoticesByThread = new Map<string, SettleT3Notice>();

export function getSettleT3Notice(threadId: string): SettleT3Notice | null {
  return settleT3NoticesByThread.get(threadId) ?? null;
}

export function clearSettleT3Notices(): void {
  settleT3NoticesByThread.clear();
  inFlightSettleThreads.clear();
}

/**
 * Calls `POST /api/threads/:threadId/settle` and preserves structured `403` responses with
 * `requiresT3Action: true` and optional `threadLink` so full-access threads show an honest
 * notice with a validated `"Open in T3"` link instead of a generic failure.
 */
export async function requestSettleWorkstream(
  ws: Pick<Workstream, 'threadId' | 'title' | 'threadLink'>,
  fetchImpl: typeof fetch = fetch
): Promise<SettleWorkstreamResult> {
  let res: Response;
  try {
    res = await fetchImpl(`/api/threads/${encodeURIComponent(ws.threadId)}/settle`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
  } catch (err) {
    return {
      status: 'error',
      message: err instanceof Error && err.message ? err.message : 'Check the T3 connection.',
    };
  }

  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  let payload: Record<string, unknown> | null = null;
  if (contentType.includes('application/json')) {
    try {
      const parsed = (await res.json()) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        payload = parsed as Record<string, unknown>;
      }
    } catch {
      payload = null;
    }
  }

  if (!res.ok) {
    if (res.status === 401) notifyUnauthorized();
    const serverError =
      typeof payload?.error === 'string' && payload.error.trim()
        ? payload.error.trim()
        : `HTTP ${res.status}`;
    if (res.status === 403 && payload?.requiresT3Action === true) {
      const hasExplicitLink =
        typeof payload.threadLink === 'string' && payload.threadLink.trim().length > 0;
      const rawLink = hasExplicitLink ? (payload.threadLink as string) : ws.threadLink;
      const safeLink = safeT3Link(rawLink);
      return {
        status: 'requires_t3_action',
        message:
          typeof payload.error === 'string' && payload.error.trim()
            ? payload.error.trim()
            : 'T3 requires settling full-access threads directly in T3.',
        threadLink: safeLink,
      };
    }
    return { status: 'error', message: serverError };
  }

  try {
    const validated = assertMutationResult(
      (payload ?? {}) as { ok?: boolean; error?: string; snapshot?: DashboardSnapshot }
    );
    return {
      status: 'settled',
      message: `Settled ${ws.title}`,
      snapshot: validated.snapshot,
    };
  } catch (err) {
    return {
      status: 'error',
      message: err instanceof Error && err.message ? err.message : 'Incomplete or malformed response from server',
    };
  }
}

export async function settleWorkstreamWithFeedback(args: {
  stream: Pick<Workstream, 'threadId' | 'title' | 'threadLink'>;
  onSnapshot: (snap: DashboardSnapshot) => void;
  fetchImpl?: typeof fetch;
  openExternal?: (url: string) => void;
}): Promise<SettleWorkstreamResult> {
  const { stream, onSnapshot, fetchImpl = fetch, openExternal } = args;
  const result = await requestSettleWorkstream(stream, fetchImpl);
  if (result.status === 'settled' && result.snapshot) {
    settleT3NoticesByThread.delete(stream.threadId);
    onSnapshot(result.snapshot);
    toast.success(`Settled ${stream.title}`);
    return result;
  }
  if (result.status === 'requires_t3_action') {
    const safeLink = result.threadLink ?? null;
    settleT3NoticesByThread.set(stream.threadId, {
      message: result.message,
      threadLink: safeLink,
    });
    toast.warning('Settle directly in T3', {
      description: result.message,
      action: safeLink
        ? {
            label: 'Open in T3',
            onAction: () => {
              if (openExternal) {
                openExternal(safeLink);
              } else if (typeof window !== 'undefined') {
                window.open(safeLink, '_blank', 'noopener,noreferrer');
              }
            },
          }
        : undefined,
    });
    return result;
  }
  toast.error('Could not settle thread', {
    description: result.message || 'Check the T3 connection.',
  });
  return result;
}

interface WorkstreamsViewProps {
  settlingThreadIds: Readonly<Record<string, string>>;
  onSettle: (stream: Workstream) => void;
  snapshot: DashboardSnapshot;
  workspaceFilter: string;
  providerCatalog?: ProviderCatalogEntry[];
  onRefreshCatalog?: (force?: boolean) => void;
  highlightWorkstreamId?: string | null;
  onHighlightHandled?: () => void;
  onSnapshot: (snap: DashboardSnapshot) => void;
  onJumpToCard: (threadId: string, cardId?: string) => void;
  onNewWorkstream?: () => void;
  /** Optional clock override for deterministic deadline badges & ordering in tests. */
  nowMs?: number;
}

type StreamFilter = 'all' | 'blocked' | 'running';

export function matchesStreamFilter(stream: Workstream, filter: StreamFilter): boolean {
  if (filter === 'running') return stream.hasActiveRun === true;
  if (filter === 'blocked') return stream.blockedOnMeCount > 0;
  return true;
}

function ciDotClass(state: OpenPullRequest['checksState']): { cls: string; label: string } | null {
  if (state === 'passing') return { cls: 'bg-[var(--ok)]', label: 'CI passing' };
  if (state === 'failing') return { cls: 'bg-[var(--u-urgent)]', label: 'CI failing' };
  if (state === 'pending') return { cls: 'bg-[var(--u-high)]', label: 'CI pending' };
  return null;
}

export function WorkstreamsView({
  settlingThreadIds,
  onSettle: _onSettle,
  snapshot,
  workspaceFilter,
  providerCatalog = [],
  onRefreshCatalog,
  highlightWorkstreamId,
  onHighlightHandled,
  onSnapshot,
  onJumpToCard,
  onNewWorkstream,
  nowMs,
}: WorkstreamsViewProps) {
  const [clockNowMs, setClockNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (nowMs !== undefined) return;
    const timer = window.setInterval(() => setClockNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [nowMs]);
  const effectiveNowMs = nowMs ?? clockNowMs;
  const [statusFilter, setStatusFilter] = useState<StreamFilter>('all');
  const [query, setQuery] = useState('');
  const [idleOpen, setIdleOpen] = useState(true);
  const [configuringId, setConfiguringId] = useState<string | null>(null);
  const [selectedSub, setSelectedSub] = useState<string>('');
  const [selectedModel, setSelectedModel] = useState<string>('');
  const [selectedEffort, setSelectedEffort] = useState<string | null>(null);
  const [selectedEffortOptionId, setSelectedEffortOptionId] = useState<string | null>(null);
  const [laneBusyThreadIds, setLaneBusyThreadIds] = useState<Set<string>>(() => new Set());
  const [localSettlingIds, setLocalSettlingIds] = useState<Set<string>>(() => new Set(inFlightSettleThreads));
  const [settleNotices, setSettleNotices] = useState<Record<string, SettleT3Notice>>(() =>
    Object.fromEntries(settleT3NoticesByThread.entries())
  );
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleSettle = useCallback(
    async (ws: Workstream) => {
      if (inFlightSettleThreads.has(ws.threadId) || Object.hasOwn(settlingThreadIds, ws.threadId)) {
        return;
      }
      inFlightSettleThreads.add(ws.threadId);
      setLocalSettlingIds((prev) => {
        const next = new Set(prev);
        next.add(ws.threadId);
        return next;
      });
      try {
        await settleWorkstreamWithFeedback({ stream: ws, onSnapshot });
        if (mountedRef.current) {
          setSettleNotices(Object.fromEntries(settleT3NoticesByThread.entries()));
        }
      } finally {
        inFlightSettleThreads.delete(ws.threadId);
        if (mountedRef.current) {
          setLocalSettlingIds((prev) => {
            if (!prev.has(ws.threadId)) return prev;
            const next = new Set(prev);
            next.delete(ws.threadId);
            return next;
          });
        }
      }
    },
    [onSnapshot, settlingThreadIds]
  );

  const dismissSettleNotice = useCallback((threadId: string) => {
    settleT3NoticesByThread.delete(threadId);
    setSettleNotices((prev) => {
      if (!Object.hasOwn(prev, threadId)) return prev;
      const next = { ...prev };
      delete next[threadId];
      return next;
    });
  }, []);
  const [peekThreadId, setPeekThreadId] = useState<string | null>(null);
  const [peekMessages, setPeekMessages] = useState<ThreadMessageItem[]>([]);
  const [expandedPeekIds, setExpandedPeekIds] = useState<Set<string>>(() => new Set());
  const [peekFullTextById, setPeekFullTextById] = useState<Record<string, string>>({});
  const [peekFullLoadingIds, setPeekFullLoadingIds] = useState<Set<string>>(() => new Set());
  const [peekFullErrorById, setPeekFullErrorById] = useState<Record<string, string>>({});
  const [peekLoading, setPeekLoading] = useState(false);
  const [peekError, setPeekError] = useState<string | null>(null);
  const peekCacheRef = useRef<Map<string, { versionKey: string; messages: ThreadMessageItem[] }>>(
    new Map()
  );
  const peekReqIdRef = useRef(0);
  const activePeekThreadRef = useRef<string | null>(null);

  useEffect(() => {
    if (!highlightWorkstreamId) return;
    setStatusFilter('all');
    setQuery('');
    const target = snapshot.workstreams.find((w) => w.id === highlightWorkstreamId);
    if (target) {
      if (target.status === 'idle' && target.openPrs.length === 0) setIdleOpen(true);
      requestAnimationFrame(() => {
        document.querySelector<HTMLElement>(`[data-workstream-id="${CSS.escape(target.id)}"]`)?.scrollIntoView({
          behavior: 'smooth',
          block: 'center',
        });
      });
    }
    onHighlightHandled?.();
  }, [highlightWorkstreamId, snapshot.workstreams, onHighlightHandled]);

  const wsLabelMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const w of snapshot.workspaces) m.set(w.id, w.label);
    return m;
  }, [snapshot.workspaces]);

  const normalizedQuery = query.trim().toLowerCase();

  const matchedOpenCardByThread = useMemo(() => {
    const map = new Map<string, { card: InboxCard; effectiveCard: InboxCard; matchedItemAsk: string | null }>();
    if (!normalizedQuery) return map;
    const openByThread = new Map<string, InboxCard[]>();
    for (const c of snapshot.cards) {
      if (c.status !== 'open' || !c.threadId) continue;
      const list = openByThread.get(c.threadId);
      if (list) list.push(c);
      else openByThread.set(c.threadId, [c]);
    }
    for (const [threadId, threadCards] of openByThread) {
      const sorted = sortOpenCards(threadCards, effectiveNowMs);
      for (const c of sorted) {
        const remainingItems = getRemainingDecisionItems(c);
        const searchableItems = remainingItems.length > 0 ? remainingItems : (c.items ?? []);
        const matchedItem = searchableItems.find((it) =>
          `${it.ask} ${it.defaultAction}`.toLowerCase().includes(normalizedQuery)
        );
        if (matchedItem) {
          const effectiveCard: InboxCard =
            searchableItems.length > 1
              ? {
                  ...c,
                  summary: matchedItem.ask,
                  items: [matchedItem],
                  dueAt: matchedItem.deadlineAt ?? null,
                  defaultDeadlinePkt: matchedItem.deadlinePkt ?? null,
                  metadata: { ...c.metadata, answeredDecisions: undefined },
                }
              : c;
          map.set(threadId, { card: c, effectiveCard, matchedItemAsk: matchedItem.ask });
          break;
        }
        if (`${c.summary} ${c.title}`.toLowerCase().includes(normalizedQuery)) {
          map.set(threadId, { card: c, effectiveCard: c, matchedItemAsk: null });
          break;
        }
      }
    }
    return map;
  }, [snapshot.cards, normalizedQuery, effectiveNowMs]);

  const effectiveBlockingCards = useMemo(() => {
    if (!normalizedQuery || matchedOpenCardByThread.size === 0) return snapshot.cards;
    const out: InboxCard[] = [];
    const replaced = new Set<string>();
    for (const c of snapshot.cards) {
      if (c.status === 'open' && c.threadId) {
        const match = matchedOpenCardByThread.get(c.threadId);
        if (match) {
          if (!replaced.has(c.threadId)) {
            replaced.add(c.threadId);
            out.push(match.effectiveCard);
          }
          continue;
        }
      }
      out.push(c);
    }
    return out;
  }, [snapshot.cards, normalizedQuery, matchedOpenCardByThread]);

  const filtered = useMemo(() => {
    return snapshot.workstreams.filter((w) => {
      if (workspaceFilter !== 'all' && w.workspace !== workspaceFilter) return false;
      if (!matchesStreamFilter(w, statusFilter)) return false;
      if (!normalizedQuery) return true;
      if (matchedOpenCardByThread.has(w.threadId)) return true;
      const prText = w.openPrs.map((p) => `${p.repository}#${p.number} ${p.title ?? ''}`).join(' ');
      return `${w.title} ${w.activeModel} ${prText} ${w.blockedOnMeSummary.join(' ')}`
        .toLowerCase()
        .includes(normalizedQuery);
    });
  }, [snapshot.workstreams, workspaceFilter, statusFilter, normalizedQuery, matchedOpenCardByThread]);

  const blockingByThread = useMemo(
    () => getWorkstreamBlockingMap(effectiveBlockingCards, effectiveNowMs),
    [effectiveBlockingCards, effectiveNowMs]
  );

  const groups = useMemo(() => {
    const blocked: Workstream[] = [];
    const running: Workstream[] = [];
    const waiting: Workstream[] = [];
    const idle: Workstream[] = [];
    for (const w of filtered) {
      if (statusFilter === 'running') running.push(w);
      else if (statusFilter === 'blocked' || w.status === 'failed' || w.status === 'needs_you' || w.blockedOnMeCount > 0) {
        blocked.push(w);
      } else if (w.hasActiveRun) running.push(w);
      else if (w.status === 'waiting_others' || w.openPrs.length > 0) waiting.push(w);
      else idle.push(w);
    }
    return {
      blocked: sortBlockedWorkstreams(blocked, effectiveBlockingCards, effectiveNowMs),
      running,
      waiting,
      idle,
    };
  }, [filtered, statusFilter, effectiveBlockingCards, effectiveNowMs]);

  const healthySubs = useMemo(
    () => snapshot.subscriptions.filter((s) => s.canServe),
    [snapshot.subscriptions]
  );

  const catalogEntries = useMemo(
    () =>
      providerCatalog.length > 0
        ? providerCatalog
        : buildFallbackProviderCatalog(snapshot.subscriptions),
    [providerCatalog, snapshot.subscriptions]
  );

  const availableSubIds = useMemo(
    () => new Set([...snapshot.subscriptions.map((s) => s.providerId), ...catalogEntries.map((e) => e.providerId)]),
    [snapshot.subscriptions, catalogEntries]
  );

  const chooseTargetModel = useCallback(
    (targetProviderId: string, currentProvider: string, currentModel: string) => {
      const catEntry = catalogEntries.find((e) => e.providerId === targetProviderId);
      const targetSub = snapshot.subscriptions.find((s) => s.providerId === targetProviderId);
      const targetFamily = inferProviderFamily(catEntry?.provider || targetSub?.provider || targetProviderId);
      const hasLiveCatalog = Boolean(catEntry && catEntry.models.length > 0 && providerCatalog.length > 0);
      const presets =
        catEntry && catEntry.models.length > 0
          ? catEntry.models.map((m) => m.id)
          : (MODEL_PRESETS_BY_PROVIDER[targetFamily] ?? []);
      const currentSub = snapshot.subscriptions.find((s) => s.providerId === currentProvider);
      const currentFamily = inferProviderFamily(currentSub?.provider || currentProvider);
      if (hasLiveCatalog) {
        if (currentModel && presets.includes(currentModel)) return currentModel;
        return catEntry?.defaultModel ?? presets[0] ?? '';
      }
      if (
        currentModel &&
        currentModel !== 'unknown' &&
        (targetFamily === 'other' ||
          currentFamily === targetFamily ||
          presets.includes(currentModel))
      ) {
        return currentModel;
      }
      return catEntry?.defaultModel ?? presets[0] ?? '';
    },
    [catalogEntries, providerCatalog.length, snapshot.subscriptions]
  );

  // Immediately clear or replace retired models/providers from in-memory workstream config state on catalog refresh.
  useEffect(() => {
    if (!configuringId || providerCatalog.length === 0 || !selectedSub) return;
    const reconciled = reconcileSelectionWithCatalog(providerCatalog, {
      providerId: selectedSub,
      model: selectedModel,
      effort: selectedEffort,
      effortOptionId: selectedEffortOptionId,
    });
    if (!reconciled.changed) return;
    if (reconciled.providerRemoved) {
      const fallbackEntry = providerCatalog.find((e) => e.status === 'ok') ?? providerCatalog[0];
      const fallbackModel = fallbackEntry?.models[0] ?? null;
      const fallbackEff = resolveValidEffort(fallbackModel, null);
      setSelectedSub(fallbackEntry?.providerId ?? '');
      setSelectedModel(fallbackModel?.id ?? '');
      setSelectedEffort(fallbackEff.effort);
      setSelectedEffortOptionId(fallbackEff.optionId);
      return;
    }
    setSelectedSub(reconciled.providerId);
    setSelectedModel(reconciled.model);
    setSelectedEffort(reconciled.effort);
    setSelectedEffortOptionId(reconciled.effortOptionId);
  }, [configuringId, providerCatalog, selectedSub, selectedModel, selectedEffort, selectedEffortOptionId]);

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
        const res = threadId.startsWith('@')
          ? await environmentsApi.messages(threadId) : await api.getThreadMessages(threadId, 8);
        if (peekReqIdRef.current === reqId && activePeekThreadRef.current === threadId) {
          peekCacheRef.current.set(threadId, { versionKey, messages: res.messages });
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
    setExpandedPeekIds(new Set());
    void loadPeekMessages(ws.threadId, versionKey, false);
  };

  const renderStreamRow = (ws: Workstream) => {
    const isConfigOpen = configuringId === ws.id;
    const settling = Object.hasOwn(settlingThreadIds, ws.threadId) || localSettlingIds.has(ws.threadId);
    const settleNotice = settleNotices[ws.threadId] ?? null;
    const isPeekOpen = peekThreadId === ws.threadId;
    const matchedOpenEntry = normalizedQuery ? (matchedOpenCardByThread.get(ws.threadId) ?? null) : null;
    const matchedOpenCard = matchedOpenEntry?.card;
    const matchedSummary = normalizedQuery
      ? ws.blockedOnMeSummary.find((s) => s.toLowerCase().includes(normalizedQuery))
      : undefined;
    const topAsk =
      matchedOpenEntry?.matchedItemAsk ??
      (matchedOpenCard ? matchedOpenCard.summary || matchedOpenCard.title : null) ??
      matchedSummary ??
      ws.blockedOnMeSummary[0] ??
      null;
    const extraAsks = Math.max(0, ws.blockedOnMeSummary.length - 1);
    const isBlockedStream =
      ws.status === 'failed' || ws.status === 'needs_you' || ws.blockedOnMeCount > 0;
    const blockingMeta = isBlockedStream ? (blockingByThread.get(ws.threadId) ?? null) : null;
    const displayCard = matchedOpenEntry?.effectiveCard ?? blockingMeta?.primaryCard ?? null;
    const due = isBlockedStream
      ? displayCard
        ? formatDueChip(displayCard, effectiveNowMs)
        : (blockingMeta?.due ?? null)
      : null;
    const blockingUrgency: UrgencyLevel | null = isBlockedStream
      ? displayCard
        ? getUrgencyLevel(displayCard, effectiveNowMs)
        : ws.status === 'failed'
          ? 'urgent'
          : 'normal'
      : null;
    const blockingUrgencyStyle = blockingUrgency ? getUrgencyStyle(blockingUrgency) : null;

    const statusDot =
      isBlockedStream && blockingUrgency ? (
        <SignalMeter level={blockingUrgency} pulse={ws.status === 'failed'} />
      ) : ws.hasActiveRun ? (
        <span className="ci-breathe size-2 shrink-0 rounded-full bg-[var(--brand)]" />
      ) : (
        <span className="size-1.5 shrink-0 rounded-full bg-[var(--u-low)]" />
      );

    return (
      <div
        key={ws.id}
        data-workstream-id={ws.id}
        data-urgency={blockingUrgency ?? undefined}
        className={cn(
          'rounded-2xl border p-4 transition-colors hover:border-[var(--hairline-strong)]',
          blockingUrgency === 'urgent'
            ? 'border-[var(--u-urgent-edge)] bg-[var(--u-urgent-wash)]'
            : 'border-[var(--hairline)] bg-[var(--surface)]'
        )}
      >
        {/* The title column asks for 14rem before it shares the line, so on a phone the actions
            drop under it instead of squeezing the title into a sliver */}
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2.5">
          <div className="min-w-0 flex-[1_1_14rem]">
            <div className="flex flex-wrap items-center gap-2">
              {statusDot}
              <h3 className="text-[14.5px] font-semibold text-[var(--ink)]">{ws.title}</h3>
              <MachineBadge item={ws} />
              {workspaceFilter === 'all' && (
                <span className="rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--ink-tertiary)]">
                  {wsLabelMap.get(ws.workspace) ?? ws.workspace}
                </span>
              )}
              {ws.status === 'failed' && (
                <span className="rounded-full bg-[var(--u-urgent-soft)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--u-urgent-ink)]">
                  Failed
                </span>
              )}
              {blockingUrgency && blockingUrgencyStyle && (
                <ToneBadge
                  data-workstream-urgency={blockingUrgency}
                  tone={URGENCY_TONE[blockingUrgency]}
                >
                  {blockingUrgencyStyle.label}
                </ToneBadge>
              )}
              {due && (
                <ToneBadge
                  data-workstream-deadline
                  tone={due.tone === 'overdue' ? 'urgent' : due.tone === 'soon' ? 'high' : 'neutral'}
                  numeric
                  icon={<Clock className="size-2.5" strokeWidth={2} aria-hidden />}
                >
                  {due.label}
                </ToneBadge>
              )}
            </div>
            {/* Each fact brings its own dot and the row is pulled left by the dot's width under
                a clipping parent, so a wrapped line never starts or ends on a stray separator */}
            <div className="mt-1 overflow-hidden text-[12px] leading-[16px] text-[var(--ink-tertiary)]">
              <div className="-ml-3.5 flex flex-wrap gap-y-0.5">
                <span className={cn(META_FACT, 'font-mono text-[11px]')}>
                  {ws.activeModel !== 'unknown' ? ws.activeModel : ws.activeProvider}
                  {(() => {
                    const eff = resolveWorkstreamEffort(ws, catalogEntries).effort;
                    return eff ? ` · ${eff}` : '';
                  })()}
                </span>
                <span className={cn(META_FACT, 'tabular-nums')}>active {formatRelativeTime(ws.lastActivityAt)}</span>
                {ws.hasActiveRun && ws.runningWorkersCount > 0 && (
                  <span className={cn(META_FACT, 'text-[var(--brand-ink)]')}>
                    {ws.runningWorkersCount} worker{ws.runningWorkersCount === 1 ? '' : 's'} running
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {ws.blockedOnMeCount > 0 && (
              <button
                type="button"
                onClick={() => onJumpToCard(ws.threadId, matchedOpenCard?.id)}
                className="inline-flex h-7 items-center gap-1 rounded-lg bg-[var(--u-high-soft)] px-2.5 text-xs font-medium text-[var(--u-high-ink)] transition-opacity hover:opacity-90"
              >
                Answer
              </button>
            )}
            <button
              type="button"
              onClick={() => togglePeek(ws)}
              aria-expanded={isPeekOpen}
              className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-xs transition-colors ${
                isPeekOpen
                  ? 'border-[var(--brand)]/50 bg-[var(--brand-soft)] text-[var(--brand-ink)]'
                  : 'border-[var(--hairline-strong)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink)]'
              }`}
            >
              <MessageSquareText className="size-3" />
              <span>Peek</span>
              {isPeekOpen ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
            </button>
            {!ws.threadId.startsWith('@') && <>
            <button
              type="button"
              aria-label={`Settle ${ws.title}`}
              title="Settle in T3 and close outstanding asks"
              disabled={settling}
              aria-busy={settling}
              onClick={() => void handleSettle(ws)}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2 text-xs text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink)] disabled:opacity-60"
            >
              {settling ? <Loader2 className="size-3 motion-safe:animate-spin" aria-hidden /> : <CheckCircle2 className="size-3.5" />}
              {settling ? 'Settling…' : 'Settle'}
            </button>
            <button
              type="button"
              aria-label={`Configure ${ws.title}`}
              title="Model and lane"
              onClick={() => {
                if (isConfigOpen) {
                  setConfiguringId(null);
                } else {
                  onRefreshCatalog?.(false);
                  setConfiguringId(ws.id);
                  const current = snapshot.subscriptions.find(
                    (s) => s.providerId === ws.activeProvider && s.state !== 'signed_out'
                  );
                  const initialSub =
                    current?.providerId ??
                    healthySubs[0]?.providerId ??
                    snapshot.subscriptions.find((s) => s.state !== 'signed_out')?.providerId ??
                    catalogEntries[0]?.providerId ??
                    snapshot.subscriptions[0]?.providerId ??
                    '';
                  const resolvedEff = resolveWorkstreamEffort(ws, catalogEntries);
                  const targetModel = chooseTargetModel(initialSub, ws.activeProvider, ws.activeModel);
                  const targetEntry = catalogEntries.find((e) => e.providerId === initialSub);
                  const targetModelObj = targetEntry?.models.find((m) => m.id === targetModel) ?? targetEntry?.models[0] ?? null;
                  const validatedEffort =
                    initialSub === ws.activeProvider
                      ? resolvedEff
                      : targetModelObj
                        ? (() => {
                            const r = resolveValidEffort(targetModelObj, resolvedEff.effort);
                            return { effort: r.effort, effortOptionId: r.optionId };
                          })()
                        : { effort: null, effortOptionId: null };
                  setSelectedSub(initialSub);
                  setSelectedModel(targetModel);
                  setSelectedEffort(validatedEffort.effort);
                  setSelectedEffortOptionId(validatedEffort.effortOptionId);
                }
              }}
              className={`inline-flex size-7 items-center justify-center rounded-lg border transition-colors ${
                isConfigOpen
                  ? 'border-[var(--brand)]/50 bg-[var(--brand-soft)] text-[var(--brand-ink)]'
                  : 'border-[var(--hairline-strong)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink)]'
              }`}
            >
              <SlidersHorizontal className="size-3.5" />
            </button>
            </>}
            <a
              href={openThread(ws.threadLink, ws)}
              title="Open in T3"
              aria-label={`Open ${ws.title} in T3`}
              className="inline-flex size-7 items-center justify-center rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink)]"
            >
              <ExternalLink className="size-3.5" />
            </a>
          </div>
        </div>

        {/* Inline notice when T3 requires settling full-access threads directly in T3 */}
        {settleNotice && (
          <div
            role="alert"
            data-settle-t3-notice={ws.threadId}
            className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--u-high-edge)] bg-[var(--u-high-wash)] px-3 py-2 text-xs text-[var(--u-high-ink)]"
          >
            <span className="inline-flex min-w-0 flex-1 items-start gap-2">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span className="min-w-0 [overflow-wrap:anywhere]">{settleNotice.message}</span>
            </span>
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {settleNotice.threadLink && (
                <a
                  href={settleNotice.threadLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-settle-open-t3
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--u-high-edge)] bg-[var(--surface)] px-2.5 text-xs font-medium text-[var(--ink)] transition-colors hover:bg-[var(--hover)]"
                >
                  <span>Open in T3</span>
                  <ExternalLink className="size-3" aria-hidden />
                </a>
              )}
              <button
                type="button"
                aria-label="Dismiss settle notice"
                onClick={() => dismissSettleNotice(ws.threadId)}
                className="inline-flex h-7 items-center rounded-lg px-2 text-xs text-[var(--u-high-ink)] opacity-80 transition-opacity hover:opacity-100"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* Single-line top blocking ask */}
        {topAsk && (
          <button
            type="button"
            onClick={() => onJumpToCard(ws.threadId, matchedOpenCard?.id)}
            className="mt-3 flex w-full items-center justify-between gap-2 rounded-xl border border-[var(--u-high)]/20 bg-[var(--u-high-soft)]/50 px-3 py-2 text-left text-xs text-[var(--ink)] transition-colors hover:bg-[var(--u-high-soft)]"
          >
            <span className="line-clamp-1 font-medium">{topAsk}</span>
            {extraAsks > 0 && (
              <span className="shrink-0 font-mono text-[10.5px] text-[var(--u-high-ink)]">
                +{extraAsks} more
              </span>
            )}
          </button>
        )}

        {/* Open Pull Requests (shown ONLY when PRs exist) */}
        {ws.openPrs.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {ws.openPrs.map((pr) => {
              const safeUrl = safeHttpUrl(pr.url);
              const ci = ciDotClass(pr.checksState);
              const hasDiff =
                typeof pr.additions === 'number' && typeof pr.deletions === 'number';
              const inner = (
                <>
                  <GitPullRequest className="size-3 shrink-0 text-[var(--ink-tertiary)]" />
                  {ci && (
                    <span
                      title={ci.label}
                      aria-label={ci.label}
                      className={`size-1.5 shrink-0 rounded-full ${ci.cls}`}
                    />
                  )}
                  <span className="min-w-0 truncate font-mono text-[11px] font-medium text-[var(--ink)]">
                    {pr.repository}#{pr.number}
                  </span>
                  {pr.isDraft && (
                    <span className="rounded bg-[var(--surface)] px-1 text-[10px] whitespace-nowrap text-[var(--ink-tertiary)]">
                      Draft
                    </span>
                  )}
                  {pr.checksState === 'failing' && (
                    <span className="rounded bg-[var(--u-urgent-soft)] px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-[var(--u-urgent-ink)]">
                      CI failing
                    </span>
                  )}
                  {pr.checksState === 'pending' && (
                    <span className="rounded bg-[var(--u-high-soft)] px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-[var(--u-high-ink)]">
                      CI pending
                    </span>
                  )}
                  {pr.waitingOn && (
                    <span
                      className={`text-[10.5px] whitespace-nowrap ${
                        pr.waitingOn === 'Changes requested'
                          ? 'text-[var(--u-urgent-ink)]'
                          : pr.waitingOn === 'Approved'
                            ? 'text-[var(--ok-ink)]'
                            : 'text-[var(--ink-tertiary)]'
                      }`}
                    >
                      {pr.waitingOn}
                    </span>
                  )}
                  {hasDiff && (
                    <span className="font-mono text-[10px] whitespace-nowrap tabular-nums">
                      <span className="text-[var(--ok-ink)]">+{pr.additions}</span>
                      <span className="text-[var(--ink-tertiary)]">/</span>
                      <span className="text-[var(--u-urgent-ink)]">-{pr.deletions}</span>
                    </span>
                  )}
                </>
              );

              return safeUrl ? (
                <a
                  key={`${pr.repository}#${pr.number}`}
                  href={safeUrl}
                  target="_blank"
                  rel="noreferrer"
                  title={pr.title ?? `${pr.repository}#${pr.number}`}
                  className={cn(PR_CHIP, 'transition-colors hover:border-[var(--brand)]/40')}
                >
                  {inner}
                </a>
              ) : (
                <span
                  key={`${pr.repository}#${pr.number}`}
                  className={PR_CHIP}
                >
                  {inner}
                </span>
              );
            })}
          </div>
        )}

        {/* Inline 3-column model, effort & lane drawer */}
        <AnimatePresence>
          {isConfigOpen && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={spring.fast}
              className="overflow-hidden"
            >
              <div className="mt-3 space-y-2.5 rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] p-3">
                <ModelEffortPicker
                  entries={catalogEntries}
                  providerId={selectedSub}
                  model={selectedModel}
                  effort={selectedEffort}
                  mode="inline"
                  onSelect={(sel) => {
                    setSelectedSub(sel.providerId);
                    setSelectedModel(sel.model);
                    setSelectedEffort(sel.effort);
                    setSelectedEffortOptionId(sel.effortOptionId ?? null);
                  }}
                />
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <GlassActionButton
                    size="sm"
                    pendingLabel="Applying..."
                    successLabel="Updated"
                    resetAfter={1200}
                    disabled={!availableSubIds.has(selectedSub) || !selectedModel.trim()}
                    onAction={async () => {
                      if (!availableSubIds.has(selectedSub) || !selectedModel.trim()) {
                        throw new Error('Choose a valid provider and model');
                      }
                      const targetEntry = catalogEntries.find((e) => e.providerId === selectedSub);
                      const targetModelObj =
                        targetEntry?.models.find((m) => m.id === selectedModel.trim()) ?? null;
                      const safeEffort = targetModelObj
                        ? resolveValidEffort(targetModelObj, selectedEffort)
                        : { effort: selectedEffort, optionId: selectedEffortOptionId };
                      const res = await pr11Api.configureThreadWithEffort(
                        ws.threadId,
                        selectedSub,
                        selectedModel.trim(),
                        { effort: safeEffort.effort, effortOptionId: safeEffort.optionId }
                      );
                      onSnapshot(res.snapshot);
                      setConfiguringId(null);
                      toast.success(
                        `Switched ${ws.title} to ${selectedModel.trim()}${safeEffort.effort ? ` (${safeEffort.effort})` : ''}`
                      );
                    }}
                    onActionError={(err) => {
                      toast.error('Model update failed', {
                        description: (err as Error).message,
                      });
                    }}
                  >
                    Apply model
                  </GlassActionButton>
                  <div className="ml-auto flex items-center gap-1">
                    {(['min', 'max'] as const).map((laneVal) => {
                      const isCurrentLane = ws.lane === laneVal;
                      const isLaneBusy = laneBusyThreadIds.has(ws.threadId);
                      return (
                        <button
                          key={laneVal}
                          type="button"
                          disabled={isCurrentLane || isLaneBusy}
                          onClick={async () => {
                            if (isCurrentLane || isLaneBusy) return;
                            setLaneBusyThreadIds((prev) => {
                              const next = new Set(prev);
                              next.add(ws.threadId);
                              return next;
                            });
                            try {
                              const res = await api.setThreadLane(ws.threadId, laneVal);
                              onSnapshot(res.snapshot);
                              toast.success(`Switched ${ws.title} to ${laneVal} lane`);
                            } catch (err) {
                              toast.error('Lane switch failed', {
                                description: (err as Error).message,
                              });
                            } finally {
                              setLaneBusyThreadIds((prev) => {
                                if (!prev.has(ws.threadId)) return prev;
                                const next = new Set(prev);
                                next.delete(ws.threadId);
                                return next;
                              });
                            }
                          }}
                          className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 font-mono text-[11px] uppercase transition-colors disabled:cursor-default ${
                            isCurrentLane
                              ? 'border-[var(--brand)]/50 bg-[var(--brand-soft)] text-[var(--brand-ink)]'
                              : 'border-[var(--hairline-strong)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:text-[var(--ink)] disabled:opacity-50'
                          }`}
                        >
                          {isLaneBusy && !isCurrentLane && <Loader2 className="size-3 motion-safe:animate-spin" aria-hidden />}
                          {laneVal} lane
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Expandable inline recent thread peek */}
        <AnimatePresence>
          {isPeekOpen && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={spring.fast}
              className="overflow-hidden"
            >
              <div className="mt-3 rounded-xl border border-[var(--hairline)] bg-[var(--surface-subtle)] p-3">
                <div className="mb-2 flex items-center justify-between text-[11px] text-[var(--ink-tertiary)]">
                  <span>Recent messages</span>
                  <button
                    type="button"
                    disabled={peekLoading}
                    onClick={() =>
                      void loadPeekMessages(
                        ws.threadId,
                        `${ws.itemCount}:${ws.lastActivityAt}`,
                        true
                      )
                    }
                    className="inline-flex items-center gap-1 hover:text-[var(--ink)] disabled:opacity-50"
                  >
                    <RefreshCw className={`size-3 ${peekLoading ? 'motion-safe:animate-spin' : ''}`} aria-hidden />
                    Refresh
                  </button>
                </div>
                {peekLoading ? (
                  <TimelineSkeleton count={3} compact label="Loading recent turns" />
                ) : peekError ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs text-[var(--u-urgent-ink)]">
                    <span>{peekError}</span>
                    <button
                      type="button"
                      onClick={() =>
                        void loadPeekMessages(
                          ws.threadId,
                          `${ws.itemCount}:${ws.lastActivityAt}`,
                          true
                        )
                      }
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--hairline-strong)] bg-[var(--surface)] px-2 py-1 text-[11px] font-medium text-[var(--ink)] hover:bg-[var(--hover)]"
                    >
                      <RefreshCw className="size-3" aria-hidden />
                      Retry
                    </button>
                  </div>
                ) : peekMessages.length === 0 ? (
                  <p className="py-2 text-xs text-[var(--ink-tertiary)]">No messages available.</p>
                ) : (
                  <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
                    {peekMessages.map((m) => {
                      const fullLoaded = peekFullTextById[m.id];
                      const fullLoading = peekFullLoadingIds.has(m.id);
                      const fullError = peekFullErrorById[m.id];
                      const effectiveText = fullLoaded ?? m.text;
                      const stillServerTruncated = Boolean(m.truncated) && fullLoaded === undefined;
                      const isLong = effectiveText.length > 900 || Boolean(m.truncated);
                      const isExpanded = expandedPeekIds.has(m.id);
                      const shownText =
                        isLong && !isExpanded ? `${effectiveText.slice(0, 900)}…` : effectiveText;
                      const toggleExpand = async () => {
                        if (isExpanded && !stillServerTruncated) {
                          setExpandedPeekIds((prev) => {
                            const next = new Set(prev);
                            next.delete(m.id);
                            return next;
                          });
                          return;
                        }
                        if (stillServerTruncated && peekThreadId) {
                          setPeekFullLoadingIds((prev) => new Set(prev).add(m.id));
                          setPeekFullErrorById((prev) => {
                            const next = { ...prev };
                            delete next[m.id];
                            return next;
                          });
                          try {
                            const res = await api.getThreadMessage(peekThreadId, m.id);
                            setPeekFullTextById((prev) => ({ ...prev, [m.id]: res.message.text }));
                            setExpandedPeekIds((prev) => new Set(prev).add(m.id));
                          } catch (err) {
                            setPeekFullErrorById((prev) => ({
                              ...prev,
                              [m.id]: err instanceof Error ? err.message : 'Could not load full message',
                            }));
                            setExpandedPeekIds((prev) => new Set(prev).add(m.id));
                          } finally {
                            setPeekFullLoadingIds((prev) => {
                              const next = new Set(prev);
                              next.delete(m.id);
                              return next;
                            });
                          }
                          return;
                        }
                        setExpandedPeekIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(m.id)) next.delete(m.id);
                          else next.add(m.id);
                          return next;
                        });
                      };
                      return (
                        <div
                          key={m.id}
                          className={`rounded-xl border px-3 py-2 text-xs ${
                            m.role === 'user'
                              ? 'ml-8 border-[var(--brand)]/25 bg-[var(--brand-soft)]'
                              : 'mr-8 border-[var(--hairline)] bg-[var(--surface)]'
                          }`}
                        >
                          <div className="mb-1 flex items-center justify-between font-mono text-[10px] text-[var(--ink-tertiary)]">
                            <span>{m.role === 'user' ? 'You' : 'Agent'}</span>
                            <span>{formatPktTime(m.createdAt)}</span>
                          </div>
                          <MarkdownText content={shownText} compact />
                          {fullLoading && (
                            <InlineMediaSkeleton
                              variant="message"
                              label="Loading full message"
                              className="mt-1.5 border-t border-[var(--hairline)] pt-2"
                            />
                          )}
                          {isLong && (
                            <div className="mt-1.5 flex flex-wrap items-center gap-3 border-t border-[var(--hairline)] pt-1.5 text-[11px]">
                              <span className="text-[var(--ink-tertiary)]">
                                {fullLoading
                                  ? 'Fetching full message'
                                  : isExpanded && !stillServerTruncated
                                    ? 'Showing full message'
                                    : stillServerTruncated
                                      ? fullError
                                        ? `Excerpt only — middle omitted (${fullError})`
                                        : `Shortened excerpt (${m.text.length.toLocaleString()} chars shown, middle omitted)`
                                      : `Shortened (${effectiveText.length.toLocaleString()} chars)`}
                              </span>
                              <button
                                type="button"
                                disabled={fullLoading}
                                data-peek-expand={m.id}
                                onClick={() => void toggleExpand()}
                                className="inline-flex items-center gap-1 font-medium text-[var(--brand-ink)] underline-offset-2 hover:underline disabled:opacity-60"
                              >
                                {fullLoading ? (
                                  <>
                                    <Loader2 className="size-3 motion-safe:animate-spin" aria-hidden />
                                    <span>Loading</span>
                                  </>
                                ) : isExpanded && !stillServerTruncated ? (
                                  'Show less'
                                ) : stillServerTruncated ? (
                                  fullError ? (
                                    'Retry full message'
                                  ) : (
                                    'Load full message'
                                  )
                                ) : (
                                  'Show full message'
                                )}
                              </button>
                              {ws.blockedOnMeCount > 0 && (
                                <button
                                  type="button"
                                  onClick={() => onJumpToCard(ws.threadId)}
                                  className="font-medium text-[var(--brand-ink)] underline-offset-2 hover:underline"
                                >
                                  Open in Needs you
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  };

  return (
    <div className="ci-view-reveal h-full overflow-y-auto px-5 py-6 sm:px-8">
      <div className="mx-auto max-w-4xl">
        {/* Clean Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--hairline)] pb-4">
          <h1 className="font-display text-[22px] text-[var(--ink)]">Workstreams</h1>
          {onNewWorkstream && (
            <button
              type="button"
              onClick={onNewWorkstream}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-[var(--brand)] px-3 text-xs font-semibold text-[var(--on-brand)] shadow-sm transition-opacity hover:opacity-90"
            >
              <Plus className="size-3.5" />
              New workstream
            </button>
          )}
        </div>

        <T3CoverageBanner coverage={snapshot.t3Coverage} className="mt-4" />

        {/* Minimal Filter & Search Bar */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center rounded-xl border border-[var(--hairline)] bg-[var(--surface-subtle)] p-0.5 text-xs">
            {(
              [
                ['all', 'All'],
                ['blocked', 'Blocked on you'],
                ['running', 'Running'],
              ] as [StreamFilter, string][]
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setStatusFilter(k)}
                className={`relative rounded-lg px-3 py-1 font-medium transition-colors ${
                  statusFilter === k
                    ? 'text-[var(--ink)]'
                    : 'text-[var(--ink-tertiary)] hover:text-[var(--ink-secondary)]'
                }`}
              >
                {statusFilter === k && (
                  <motion.span
                    layoutId="ws-filter-pill"
                    transition={spring.moderate}
                    className="absolute inset-0 rounded-lg bg-[var(--surface)] shadow-xs"
                  />
                )}
                <span className="relative z-10">{label}</span>
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--ink-tertiary)]" />
            <input
              type="text"
              aria-label="Filter workstreams"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter streams, PRs, models..."
              className="h-8 w-full rounded-xl border border-[var(--hairline)] bg-[var(--surface)] pr-7 pl-8 text-xs text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--brand)] focus:outline-none"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear workstream filter"
                onClick={() => setQuery('')}
                className="absolute top-1/2 right-2 -translate-y-1/2 text-[var(--ink-tertiary)] hover:text-[var(--ink)]"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Grouped Streams */}
        {filtered.length === 0 ? (
          <div className="mt-8 rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] p-10 text-center">
            <p className="font-display text-lg text-[var(--ink)]">No matching workstreams</p>
            <p className="mt-1 text-xs text-[var(--ink-tertiary)]">
              Only threads opened directly by you appear here.
            </p>
          </div>
        ) : (
          <div className="mt-5 space-y-6 pb-8">
            {groups.blocked.length > 0 && (
              <section className="space-y-2.5">
                <SectionLabel tone="high" count={groups.blocked.length} className="px-1">
                  Blocked on you
                </SectionLabel>
                <div className="space-y-2.5">{groups.blocked.map(renderStreamRow)}</div>
              </section>
            )}

            {groups.running.length > 0 && (
              <section className="space-y-2.5">
                <SectionLabel tone="brand" count={groups.running.length} className="px-1">
                  Running
                </SectionLabel>
                <div className="space-y-2.5">{groups.running.map(renderStreamRow)}</div>
              </section>
            )}

            {groups.waiting.length > 0 && (
              <section className="space-y-2.5">
                <SectionLabel count={groups.waiting.length} className="px-1">
                  Waiting
                </SectionLabel>
                <div className="space-y-2.5">{groups.waiting.map(renderStreamRow)}</div>
              </section>
            )}

            {groups.idle.length > 0 && (
              <section className="space-y-2.5">
                <button
                  type="button"
                  onClick={() => setIdleOpen((v) => !v)}
                  aria-expanded={idleOpen || query.trim().length > 0}
                  className="inline-flex items-center gap-1 rounded px-1 text-[var(--ink-tertiary)] hover:text-[var(--ink-secondary)]"
                >
                  {idleOpen || query.trim().length > 0 ? (
                    <ChevronDown className="size-3.5" />
                  ) : (
                    <ChevronRight className="size-3.5" />
                  )}
                  <SectionLabel as="span" count={groups.idle.length} className="text-inherit">
                    Idle
                  </SectionLabel>
                </button>
                <AnimatePresence>
                  {(idleOpen || query.trim().length > 0) && (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={spring.fast}
                      className="space-y-2.5 overflow-hidden"
                    >
                      {groups.idle.map(renderStreamRow)}
                    </motion.div>
                  )}
                </AnimatePresence>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
