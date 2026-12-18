import {
  Component,
  type ErrorInfo,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { MotionConfig } from 'motion/react';
import {
  Activity,
  AlertTriangle,
  History,
  Inbox,
  MessageSquare,
  Moon,
  RefreshCw,
  Search,
  Server,
  Sun,
} from 'lucide-react';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { FluidLabel, Kbd } from '@/components/FluidLabel';
import { InboxView } from '@/components/InboxView';
import { GlassTabs } from '@/components/liquid-glass/glass-tabs';
import { GlassToaster, toast } from '@/components/liquid-glass/glass-toast';
import { useFluidHover, useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { ApiError, api, formatRelativeTime } from '@/lib/api';
import type { DashboardSnapshot } from '@/lib/types';

class ChunkErrorBoundary extends Component<
  {
    label: string;
    resetKey?: string;
    inline?: boolean;
    onReset?: () => void;
    onDismiss?: () => void;
    children: ReactNode;
  },
  { hasError: boolean; message: string }
> {
  state = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || 'Failed to load view' };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[ChunkErrorBoundary:${this.props.label}]`, error, info.componentStack);
  }

  componentDidUpdate(prevProps: { resetKey?: string }) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, message: '' });
      if (this.props.onDismiss) {
        this.props.onDismiss();
      } else {
        this.props.onReset?.();
      }
    }
  }

  componentWillUnmount() {
    if (this.state.hasError) {
      this.props.onReset?.();
    }
  }

  render() {
    if (this.state.hasError) {
      if (this.props.inline) {
        return (
          <div
            role="alert"
            className="fixed right-4 bottom-4 z-50 max-w-xs rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface)] p-4 shadow-xl"
          >
            <div className="text-xs font-semibold text-[var(--ink)]">
              Could not load {this.props.label}
            </div>
            <p className="mt-1 text-xs text-[var(--ink-secondary)]">
              Retry if you were offline, or reload if Command Inbox was updated.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {this.props.onReset && (
                <button
                  type="button"
                  onClick={() => {
                    this.props.onReset?.();
                    this.setState({ hasError: false, message: '' });
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)]"
                >
                  Retry
                </button>
              )}
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--ink)] px-3 py-1.5 text-xs font-medium text-[var(--surface)] hover:opacity-90"
              >
                <RefreshCw className="size-3" />
                Reload
              </button>
              <button
                type="button"
                onClick={() => {
                  this.setState({ hasError: false, message: '' });
                  this.props.onDismiss?.();
                }}
                className="rounded-lg px-2 py-1.5 text-xs text-[var(--ink-muted)] hover:text-[var(--ink)]"
              >
                Dismiss
              </button>
            </div>
          </div>
        );
      }
      return (
        <div className="flex h-full items-center justify-center p-8 text-center">
          <div className="max-w-sm rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface)] p-6 shadow-sm">
            <h2 className="font-editorial text-xl text-[var(--ink)]">
              Could not load {this.props.label}
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-[var(--ink-secondary)]">
              {this.state.message}. Retry if your connection dropped, or reload to pick up the
              latest build.
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              {this.props.onReset && (
                <button
                  type="button"
                  onClick={() => {
                    this.props.onReset?.();
                    this.setState({ hasError: false, message: '' });
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-3.5 py-2 text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)]"
                >
                  Retry
                </button>
              )}
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--ink)] px-3.5 py-2 text-xs font-medium text-[var(--surface)] hover:opacity-90"
              >
                <RefreshCw className="size-3.5" />
                Reload Command Inbox
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

// Dynamic import factories for lazy secondary views and overlays (re-instantiated cleanly on retry)
const loadWorkstreamsView = () =>
  import('@/components/WorkstreamsView').then((m) => ({ default: m.WorkstreamsView }));
const loadCommsView = () =>
  import('@/components/CommsView').then((m) => ({ default: m.CommsView }));
const loadHealthView = () =>
  import('@/components/HealthView').then((m) => ({ default: m.HealthView }));
const loadCommandPalette = () =>
  import('@/components/CommandPalette').then((m) => ({ default: m.CommandPalette }));
const loadActivityDrawer = () =>
  import('@/components/ActivityDrawer').then((m) => ({ default: m.ActivityDrawer }));
const loadNewWorkstreamModal = () =>
  import('@/components/NewWorkstreamModal').then((m) => ({ default: m.NewWorkstreamModal }));

function ViewFallback() {
  return (
    <div className="flex h-full items-center justify-center p-8 text-xs text-[var(--ink-muted)]">
      Loading view...
    </div>
  );
}

type ViewId = 'inbox' | 'workstreams' | 'comms' | 'health';

function NavItem({
  index,
  active,
  label,
  shortLabel,
  badge,
  dangerBadge,
  icon: Icon,
  registerItem,
  onClick,
}: {
  index: number;
  active: boolean;
  label: string;
  shortLabel: string;
  badge?: number;
  dangerBadge?: boolean;
  icon: typeof Inbox;
  registerItem: (index: number, el: HTMLElement | null) => void;
  onClick: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useRegisterFluidHoverItem(registerItem, index, ref);
  return (
    <button
      ref={ref}
      type="button"
      onClick={onClick}
      className={`relative flex w-full items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-xs transition-colors md:justify-between md:px-3 md:text-sm ${
        active
          ? 'bg-[var(--surface)] text-[var(--ink)] shadow-[inset_0_0_0_1px_var(--hairline-strong)]'
          : 'text-[var(--ink-secondary)]'
      }`}
    >
      <span className="relative z-10 flex items-center gap-1.5 md:gap-2.5">
        <Icon className="size-4 shrink-0" />
        <span className="md:hidden font-medium">{shortLabel}</span>
        <span className="hidden md:inline">
          <FluidLabel active={active}>{label}</FluidLabel>
        </span>
      </span>
      {badge !== undefined && badge > 0 && (
        <span
          className={`relative z-10 rounded-full px-1.5 py-0.5 font-mono text-[10.5px] font-medium tabular-nums ${
            dangerBadge
              ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
              : 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
          }`}
        >
          {badge}
        </span>
      )}
    </button>
  );
}

export function App() {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [authTokenInput, setAuthTokenInput] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authNonce, setAuthNonce] = useState(0);
  const [view, setView] = useState<ViewId>(() => {
    const v = new URLSearchParams(window.location.search).get('view');
    if (v === 'inbox' || v === 'workstreams' || v === 'comms' || v === 'health') return v;
    return 'inbox';
  });
  const [workspaceFilter, setWorkspaceFilter] = useState<string>('all');
  const [selectedCardId, setSelectedCardId] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('card');
  });
  const [jumpRequest, setJumpRequest] = useState<{ cardId: string; nonce: number } | null>(() => {
    const id = new URLSearchParams(window.location.search).get('card');
    return id ? { cardId: id, nonce: 1 } : null;
  });
  const [selectedCommsId, setSelectedCommsId] = useState<string | null>(null);
  const [commsJumpRequest, setCommsJumpRequest] = useState<{ commsId: string; nonce: number } | null>(
    null
  );
  const [syncing, setSyncing] = useState(false);
  const [sseDisconnected, setSseDisconnected] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [newWorkstreamOpen, setNewWorkstreamOpen] = useState(false);
  // Keep overlays unmounted until first open (lazy chunk), then mounted so AnimatePresence exit springs play
  const [paletteEverOpened, setPaletteEverOpened] = useState(false);
  const [activityEverOpened, setActivityEverOpened] = useState(false);
  const [newWorkstreamEverOpened, setNewWorkstreamEverOpened] = useState(false);
  // Retry nonces recreate React.lazy slots after a failed dynamic import without forcing a full page reload
  const [viewRetry, setViewRetry] = useState({ workstreams: 0, comms: 0, health: 0 });
  const [overlayRetry, setOverlayRetry] = useState({
    palette: 0,
    activity: 0,
    newWorkstream: 0,
  });

  const WorkstreamsView = useMemo(() => lazy(loadWorkstreamsView), [viewRetry.workstreams]);
  const CommsView = useMemo(() => lazy(loadCommsView), [viewRetry.comms]);
  const HealthView = useMemo(() => lazy(loadHealthView), [viewRetry.health]);
  const CommandPalette = useMemo(() => lazy(loadCommandPalette), [overlayRetry.palette]);
  const ActivityDrawer = useMemo(() => lazy(loadActivityDrawer), [overlayRetry.activity]);
  const NewWorkstreamModal = useMemo(
    () => lazy(loadNewWorkstreamModal),
    [overlayRetry.newWorkstream]
  );

  useEffect(() => {
    if (paletteOpen && !paletteEverOpened) setPaletteEverOpened(true);
  }, [paletteOpen, paletteEverOpened]);

  useEffect(() => {
    if (activityOpen && !activityEverOpened) setActivityEverOpened(true);
  }, [activityOpen, activityEverOpened]);

  useEffect(() => {
    if (newWorkstreamOpen && !newWorkstreamEverOpened) setNewWorkstreamEverOpened(true);
  }, [newWorkstreamOpen, newWorkstreamEverOpened]);
  const [dark, setDark] = useState(() => {
    const param = new URLSearchParams(window.location.search).get('theme');
    if (param === 'dark') return true;
    if (param === 'light') return false;
    const saved = localStorage.getItem('command-inbox-theme');
    return saved === 'dark';
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('command-inbox-theme', dark ? 'dark' : 'light');
  }, [dark]);

  // Initial load + live SSE subscription with reconnect indicator
  useEffect(() => {
    let active = true;
    let receivedSse = false;
    void api
      .getSnapshot()
      .then((snap) => {
        if (active && !receivedSse) {
          setSnapshot(snap);
          setAuthRequired(false);
          setError(null);
        }
      })
      .catch((err) => {
        if (!active || receivedSse) return;
        if (err instanceof ApiError && err.status === 401) {
          setAuthRequired(true);
          setError(null);
        } else {
          setError((err as Error).message);
        }
      });

    const es = new EventSource('/api/events');
    es.addEventListener('snapshot', (ev) => {
      try {
        const next = JSON.parse((ev as MessageEvent).data) as DashboardSnapshot;
        if (active) {
          receivedSse = true;
          setSnapshot(next);
          setAuthRequired(false);
          setError(null);
          setSseDisconnected(false);
        }
      } catch {
        // ignore parse glitch
      }
    });
    es.onerror = () => {
      if (active) setSseDisconnected(true);
    };
    return () => {
      active = false;
      es.close();
    };
  }, [authNonce]);

  // Listen for service-worker notification click deep-links
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (ev: MessageEvent) => {
      const payload = ev.data as { type?: string; url?: string } | null;
      if (payload?.type !== 'OPEN_CARD_URL' || !payload.url) return;
      try {
        const parsed = new URL(payload.url, window.location.origin);
        const cardId = parsed.searchParams.get('card');
        if (cardId) {
          setWorkspaceFilter('all');
          setView('inbox');
          setSelectedCardId(cardId);
          setJumpRequest({ cardId, nonce: Date.now() });
        }
      } catch {
        // ignore invalid URL
      }
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, []);

  // Global Cmd+K / Ctrl+K shortcut
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleSync = useCallback(async () => {
    setSyncing(true);
    try {
      const snap = await api.syncNow();
      setSnapshot(snap);
      toast.success('Synced live state');
    } catch (err) {
      toast.error('Sync failed', { description: (err as Error).message });
    } finally {
      setSyncing(false);
    }
  }, []);

  const handleJumpToCard = useCallback(
    (cardId: string) => {
      if (snapshot) {
        const card = snapshot.cards.find((c) => c.id === cardId);
        if (card && workspaceFilter !== 'all' && card.workspace !== workspaceFilter) {
          setWorkspaceFilter('all');
        }
      }
      setView('inbox');
      setSelectedCardId(cardId);
      setJumpRequest({ cardId, nonce: Date.now() });
    },
    [snapshot, workspaceFilter]
  );

  const handleJumpToThreadCard = useCallback(
    (threadId: string) => {
      if (!snapshot) return;
      const found = snapshot.cards.find((c) => c.status === 'open' && c.threadId === threadId);
      if (found) {
        handleJumpToCard(found.id);
      } else {
        setView('inbox');
      }
    },
    [snapshot, handleJumpToCard]
  );

  const handleJumpToComms = useCallback(
    (commsId: string) => {
      if (snapshot) {
        const item = snapshot.comms.find((c) => c.id === commsId);
        if (item && workspaceFilter !== 'all' && item.workspace !== workspaceFilter) {
          setWorkspaceFilter('all');
        }
      }
      setSelectedCommsId(commsId);
      setCommsJumpRequest({ commsId, nonce: Date.now() });
      setView('comms');
    },
    [snapshot, workspaceFilter]
  );

  const navRef = useRef<HTMLDivElement>(null);
  const navHover = useFluidHover(navRef, { axis: 'y' });

  const workspaceTabs = useMemo(() => {
    const base = [{ value: 'all', label: 'All' }];
    if (!snapshot) return base;
    return [
      ...base,
      ...snapshot.workspaces.map((w) => ({
        value: w.id,
        label: w.label,
      })),
    ];
  }, [snapshot]);

  const brokenAlerts = useMemo(
    () => (snapshot?.health ?? []).filter((h) => h.state === 'broken'),
    [snapshot]
  );

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex h-screen flex-col overflow-hidden bg-[var(--canvas)] text-[var(--ink)]">
        <GlassToaster side="top" align="end" />

        {/* Out-of-band broken connector banner: invisible when calm, crimson only when broken */}
        {brokenAlerts.length > 0 && (
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--danger)]/25 bg-[var(--danger-soft)] px-4 py-2 text-xs text-[var(--danger)]">
            <div className="flex min-w-0 items-center gap-2">
              <AlertTriangle className="size-3.5 shrink-0" />
              <span className="truncate font-medium">
                {brokenAlerts.length} health issue{brokenAlerts.length === 1 ? '' : 's'}:{' '}
                {brokenAlerts.map((b) => b.name).join(', ')}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setView('health')}
              className="shrink-0 rounded-md bg-[var(--danger)] px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90"
            >
              Inspect
            </button>
          </div>
        )}

        {/* Top Chrome */}
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--hairline)] bg-[var(--rail)] px-4 py-2.5">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <span
                className={`size-2 rounded-full ${
                  brokenAlerts.length > 0 ? 'bg-[var(--danger)]' : 'bg-[var(--ok)]'
                }`}
              />
              <span className="text-sm font-semibold tracking-tight text-[var(--ink)]">
                Command Inbox
              </span>
            </div>
            {snapshot && (
              <span className="hidden font-mono text-[11px] text-[var(--ink-muted)] sm:inline">
                {snapshot.hostName} ·{' '}
                {sseDisconnected
                  ? 'reconnecting...'
                  : (() => {
                      const rel = formatRelativeTime(snapshot.syncedAt);
                      return rel === 'syncing...' ? rel : `synced ${rel}`;
                    })()}
              </span>
            )}
          </div>

          {/* Workspace isolation GlassTabs */}
          <div className="order-3 flex w-full justify-center sm:order-2 sm:w-auto">
            <GlassTabs
              aria-label="Workspace filter"
              size="sm"
              value={workspaceFilter}
              onValueChange={setWorkspaceFilter}
              options={workspaceTabs}
            />
          </div>

          <div className="order-2 flex items-center gap-1.5 sm:order-3">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="inline-flex h-8 items-center gap-2 rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface)] px-2.5 text-xs text-[var(--ink-secondary)] hover:text-[var(--ink)]"
            >
              <Search className="size-3.5" />
              <span className="hidden md:inline">Search</span>
              <Kbd>⌘K</Kbd>
            </button>
            <button
              type="button"
              aria-label="Recent activity"
              onClick={() => setActivityOpen(true)}
              className="relative inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface)] px-2 text-xs text-[var(--ink-secondary)] hover:text-[var(--ink)]"
            >
              <History className="size-3.5" />
              {snapshot && snapshot.recentAudit.length > 0 && (
                <span className="font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)]">
                  {snapshot.recentAudit.length}
                </span>
              )}
            </button>
            <button
              type="button"
              aria-label="Sync now"
              disabled={syncing}
              onClick={() => void handleSync()}
              className="inline-flex size-8 items-center justify-center rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:text-[var(--ink)] disabled:opacity-50"
            >
              <RefreshCw className={`size-3.5 ${syncing ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              aria-label="Toggle theme"
              onClick={() => setDark((d) => !d)}
              className="inline-flex size-8 items-center justify-center rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:text-[var(--ink)]"
            >
              {dark ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
            </button>
          </div>
        </header>

        {/* Main Workspace */}
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* Left Rail Navigation */}
          <nav className="flex shrink-0 flex-row items-center gap-1 border-b border-[var(--hairline)] bg-[var(--rail)] px-2 py-1.5 md:w-[216px] md:flex-col md:items-stretch md:border-r md:border-b-0 md:p-3">
            <div ref={navRef} {...navHover.handlers} className="relative grid w-full grid-cols-4 gap-1 md:flex md:flex-col">
              <FluidHoverHighlight hover={navHover} className="rounded-lg" />
              <NavItem
                index={0}
                active={view === 'inbox'}
                label="Needs you"
                shortLabel="Inbox"
                badge={snapshot?.counts.needsYou}
                dangerBadge={(snapshot?.counts.urgent ?? 0) > 0}
                icon={Inbox}
                registerItem={navHover.registerItem}
                onClick={() => setView('inbox')}
              />
              <NavItem
                index={1}
                active={view === 'workstreams'}
                label="Workstreams"
                shortLabel="Streams"
                badge={snapshot?.workstreams.length}
                icon={Activity}
                registerItem={navHover.registerItem}
                onClick={() => setView('workstreams')}
              />
              <NavItem
                index={2}
                active={view === 'comms'}
                label="Comms"
                shortLabel="Comms"
                badge={snapshot?.counts.pendingDrafts}
                icon={MessageSquare}
                registerItem={navHover.registerItem}
                onClick={() => setView('comms')}
              />
              <NavItem
                index={3}
                active={view === 'health'}
                label="Health"
                shortLabel="Health"
                badge={snapshot?.counts.brokenHealth}
                dangerBadge={(snapshot?.counts.brokenHealth ?? 0) > 0}
                icon={Server}
                registerItem={navHover.registerItem}
                onClick={() => setView('health')}
              />
            </div>

            {/* Compact Subscription Pulse in Sidebar Footer (Desktop) */}
            {snapshot && snapshot.subscriptions.length > 0 && (
              <div className="mt-auto hidden border-t border-[var(--hairline)] pt-3 md:block">
                <div className="mb-2 px-1 text-[11px] font-medium text-[var(--ink-muted)]">
                  Subscriptions
                </div>
                <div className="space-y-1.5 px-1">
                  {snapshot.subscriptions.slice(0, 6).map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setView('health')}
                      className="flex w-full items-center justify-between text-left text-xs text-[var(--ink-secondary)] hover:text-[var(--ink)]"
                    >
                      <span className="flex items-center gap-1.5 truncate">
                        <span
                          className={`size-1.5 rounded-full ${
                            !s.canServe
                              ? 'bg-[var(--danger)]'
                              : (s.sevenDayPct ?? 0) >= 80
                                ? 'bg-[var(--warn)]'
                                : 'bg-[var(--ok)]'
                          }`}
                        />
                        <span className="truncate">{s.name}</span>
                      </span>
                      <span className="font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)]">
                        {!s.canServe
                          ? 'down'
                          : s.sevenDayPct !== null
                            ? `${Math.round(s.sevenDayPct)}%`
                            : `${s.runs24h}/d`}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </nav>

          {/* Active View */}
          <main className="min-h-0 flex-1 overflow-hidden">
            {authRequired && !snapshot ? (
              <div className="flex h-full items-center justify-center p-8">
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!authTokenInput.trim()) return;
                    setAuthSubmitting(true);
                    setError(null);
                    try {
                      await api.authenticateSession(authTokenInput.trim());
                      setAuthTokenInput('');
                      setAuthRequired(false);
                      setAuthNonce((n) => n + 1);
                    } catch (err) {
                      setError((err as Error).message);
                    } finally {
                      setAuthSubmitting(false);
                    }
                  }}
                  className="w-full max-w-sm rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] p-6 shadow-sm"
                >
                  <h2 className="font-editorial text-xl text-[var(--ink)]">Unlock Command Inbox</h2>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">
                    This host requires an access token. Enter the configured API token to open a
                    same-origin browser session.
                  </p>
                  <input
                    type="password"
                    value={authTokenInput}
                    onChange={(e) => setAuthTokenInput(e.target.value)}
                    placeholder="Access token"
                    aria-label="Access token"
                    className="mt-4 w-full rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-3 py-2 text-sm text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                  />
                  {error && <p className="mt-2 text-xs text-[var(--danger)]">{error}</p>}
                  <button
                    type="submit"
                    disabled={authSubmitting || !authTokenInput.trim()}
                    className="mt-4 w-full rounded-lg bg-[var(--ink)] px-4 py-2 text-sm font-medium text-[var(--surface)] disabled:opacity-50"
                  >
                    {authSubmitting ? 'Unlocking...' : 'Unlock session'}
                  </button>
                </form>
              </div>
            ) : error && !snapshot ? (
              <div className="flex h-full items-center justify-center p-8 text-center">
                <div className="max-w-sm rounded-xl border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-6 text-sm text-[var(--danger)]">
                  Could not connect to Command Inbox backend: {error}
                </div>
              </div>
            ) : !snapshot ? (
              <div className="flex h-full items-center justify-center p-8 text-sm text-[var(--ink-muted)]">
                Loading live control plane...
              </div>
            ) : view === 'inbox' ? (
              <InboxView
                snapshot={snapshot}
                workspaceFilter={workspaceFilter}
                selectedCardId={selectedCardId}
                jumpRequest={jumpRequest}
                paletteOpen={paletteOpen || activityOpen || newWorkstreamOpen}
                onSelectCard={setSelectedCardId}
                onSnapshot={setSnapshot}
                onOpenHealth={() => setView('health')}
              />
            ) : view === 'workstreams' ? (
              <ChunkErrorBoundary
                key="workstreams"
                label="Workstreams"
                onReset={() => setViewRetry((r) => ({ ...r, workstreams: r.workstreams + 1 }))}
              >
                <Suspense fallback={<ViewFallback />}>
                  <WorkstreamsView
                    snapshot={snapshot}
                    workspaceFilter={workspaceFilter}
                    onSnapshot={setSnapshot}
                    onJumpToCard={handleJumpToThreadCard}
                    onNewWorkstream={() => setNewWorkstreamOpen(true)}
                  />
                </Suspense>
              </ChunkErrorBoundary>
            ) : view === 'comms' ? (
              <ChunkErrorBoundary
                key="comms"
                label="Comms"
                onReset={() => setViewRetry((r) => ({ ...r, comms: r.comms + 1 }))}
              >
                <Suspense fallback={<ViewFallback />}>
                  <CommsView
                    snapshot={snapshot}
                    workspaceFilter={workspaceFilter}
                    selectedId={selectedCommsId}
                    jumpRequest={commsJumpRequest}
                    onJumpHandled={() => setCommsJumpRequest(null)}
                    onSelectId={setSelectedCommsId}
                    onSnapshot={setSnapshot}
                  />
                </Suspense>
              </ChunkErrorBoundary>
            ) : (
              <ChunkErrorBoundary
                key="health"
                label="Health"
                onReset={() => setViewRetry((r) => ({ ...r, health: r.health + 1 }))}
              >
                <Suspense fallback={<ViewFallback />}>
                  <HealthView
                    snapshot={snapshot}
                    workspaceFilter={workspaceFilter}
                    onSnapshot={setSnapshot}
                  />
                </Suspense>
              </ChunkErrorBoundary>
            )}
          </main>
        </div>

        {snapshot && (
          <>
            {(paletteEverOpened || paletteOpen) && (
              <ChunkErrorBoundary
                label="Command Palette"
                inline
                resetKey={String(paletteOpen)}
                onReset={() => setOverlayRetry((r) => ({ ...r, palette: r.palette + 1 }))}
                onDismiss={() => {
                  setPaletteOpen(false);
                  setPaletteEverOpened(false);
                  setOverlayRetry((r) => ({ ...r, palette: r.palette + 1 }));
                }}
              >
                <Suspense fallback={null}>
                  <CommandPalette
                    open={paletteOpen}
                    onClose={() => setPaletteOpen(false)}
                    snapshot={snapshot}
                    onNavigate={setView}
                    onSelectCard={handleJumpToCard}
                    onSelectComms={handleJumpToComms}
                    onSyncNow={() => void handleSync()}
                    onOpenActivity={() => setActivityOpen(true)}
                    onNewWorkstream={() => setNewWorkstreamOpen(true)}
                  />
                </Suspense>
              </ChunkErrorBoundary>
            )}
            {(activityEverOpened || activityOpen) && (
              <ChunkErrorBoundary
                label="Activity Drawer"
                inline
                resetKey={String(activityOpen)}
                onReset={() => setOverlayRetry((r) => ({ ...r, activity: r.activity + 1 }))}
                onDismiss={() => {
                  setActivityOpen(false);
                  setActivityEverOpened(false);
                  setOverlayRetry((r) => ({ ...r, activity: r.activity + 1 }));
                }}
              >
                <Suspense fallback={null}>
                  <ActivityDrawer
                    open={activityOpen}
                    onClose={() => setActivityOpen(false)}
                    entries={snapshot.recentAudit}
                  />
                </Suspense>
              </ChunkErrorBoundary>
            )}
            {(newWorkstreamEverOpened || newWorkstreamOpen) && (
              <ChunkErrorBoundary
                label="New Workstream dialog"
                inline
                resetKey={String(newWorkstreamOpen)}
                onReset={() =>
                  setOverlayRetry((r) => ({ ...r, newWorkstream: r.newWorkstream + 1 }))
                }
                onDismiss={() => {
                  setNewWorkstreamOpen(false);
                  setNewWorkstreamEverOpened(false);
                  setOverlayRetry((r) => ({ ...r, newWorkstream: r.newWorkstream + 1 }));
                }}
              >
                <Suspense fallback={null}>
                  <NewWorkstreamModal
                    open={newWorkstreamOpen}
                    onClose={() => setNewWorkstreamOpen(false)}
                    snapshot={snapshot}
                    workspaceFilter={workspaceFilter}
                    onSnapshot={setSnapshot}
                    onStarted={() => setView('workstreams')}
                  />
                </Suspense>
              </ChunkErrorBoundary>
            )}
          </>
        )}
      </div>
    </MotionConfig>
  );
}
export default App;
