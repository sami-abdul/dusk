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
import { AnimatePresence, motion, MotionConfig } from 'motion/react';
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
import { GlassActionButton } from '@/components/liquid-glass/glass-action-button';
import { GlassCounter } from '@/components/liquid-glass/glass-counter';
import { GlassTabs } from '@/components/liquid-glass/glass-tabs';
import { GlassToaster, toast } from '@/components/liquid-glass/glass-toast';
import { useFluidHover, useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { ApiError, api } from '@/lib/api';
import {
  type BadgeTone,
  computeRailBadges,
  getActionableHealthSummary,
  isSnapshotStale,
} from '@/lib/badges';
import { spring } from '@/lib/springs';
import type { DashboardSnapshot } from '@/lib/types';

class ChunkErrorBoundary extends Component<
  {
    label: string;
    resetKey?: string;
    inline?: boolean;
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
      this.props.onDismiss?.();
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
              Finish any draft first, then reload to load this dialog on the latest build.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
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
            <h2 className="font-display text-xl text-[var(--ink)]">
              Could not load {this.props.label}
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-[var(--ink-secondary)]">
              {this.state.message}. Reload once connected to pick up the latest build.
            </p>
            <div className="mt-4 flex items-center justify-center">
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

// Lazy-load secondary views and on-demand dialogs to keep the initial Inbox bundle lightweight
const WorkstreamsView = lazy(() =>
  import('@/components/WorkstreamsView').then((m) => ({ default: m.WorkstreamsView }))
);
const CommsView = lazy(() =>
  import('@/components/CommsView').then((m) => ({ default: m.CommsView }))
);
const HealthView = lazy(() =>
  import('@/components/HealthView').then((m) => ({ default: m.HealthView }))
);
const CommandPalette = lazy(() =>
  import('@/components/CommandPalette').then((m) => ({ default: m.CommandPalette }))
);
const ActivityDrawer = lazy(() =>
  import('@/components/ActivityDrawer').then((m) => ({ default: m.ActivityDrawer }))
);
const NewWorkstreamModal = lazy(() =>
  import('@/components/NewWorkstreamModal').then((m) => ({ default: m.NewWorkstreamModal }))
);
const ShortcutsModal = lazy(() =>
  import('@/components/ShortcutsModal').then((m) => ({ default: m.ShortcutsModal }))
);

function ViewFallback() {
  return (
    <div className="flex h-full items-center justify-center p-8 text-xs text-[var(--ink-muted)]">
      Loading view...
    </div>
  );
}

type ViewId = 'inbox' | 'workstreams' | 'comms' | 'health';

const BADGE_TONE_CLASS: Record<BadgeTone, string> = {
  crimson: 'bg-[var(--u-urgent-soft)] text-[var(--u-urgent-ink)] ring-1 ring-inset ring-[var(--u-urgent)]/25',
  amber: 'bg-[var(--u-high-soft)] text-[var(--u-high-ink)] ring-1 ring-inset ring-[var(--u-high)]/25',
  cobalt: 'bg-[var(--accent-soft)] text-[var(--accent-ink)] ring-1 ring-inset ring-[var(--accent)]/20',
};

function NavItem({
  index,
  active,
  label,
  shortLabel,
  badge,
  tone,
  stale,
  icon: Icon,
  registerItem,
  onClick,
}: {
  index: number;
  active: boolean;
  label: string;
  shortLabel: string;
  badge: number;
  tone: BadgeTone;
  stale: boolean;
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
      aria-current={active ? 'page' : undefined}
      className={`relative flex w-full min-w-0 flex-col items-center justify-center gap-0.5 overflow-hidden rounded-xl px-1 py-1.5 text-[10.5px] transition-colors md:flex-row md:justify-between md:gap-1.5 md:px-3 md:py-2 md:text-[13.5px] ${
        active ? 'text-[var(--ink)]' : 'text-[var(--ink-secondary)] hover:text-[var(--ink)]'
      }`}
    >
      {active && (
        <motion.span
          layoutId="rail-active"
          transition={spring.moderate}
          className="pointer-events-none absolute inset-0 rounded-xl bg-[var(--surface)] shadow-[inset_0_0_0_1px_var(--hairline-strong),0_2px_10px_-4px_rgba(0,0,0,0.28)]"
        />
      )}
      <span className="relative z-10 flex flex-col items-center gap-0.5 md:flex-row md:gap-2.5">
        <span className="relative inline-flex items-center justify-center">
          <Icon
            className="size-4 shrink-0 transition-colors"
            style={{ color: active ? 'var(--accent)' : undefined }}
          />
        </span>
        <span className="font-medium md:hidden">{shortLabel}</span>
        <span className="hidden md:inline">
          <FluidLabel active={active}>{label}</FluidLabel>
        </span>
      </span>
      <AnimatePresence initial={false}>
        {badge > 0 && (
          <motion.span
            key="badge"
            initial={{ opacity: 0, scale: 0.65, filter: 'blur(4px)' }}
            animate={{ opacity: stale ? 0.5 : 1, scale: 1, filter: 'blur(0px)' }}
            exit={{ opacity: 0, scale: 0.65, filter: 'blur(4px)' }}
            transition={spring.fast}
            data-badge-tone={tone}
            data-badge-count={badge}
            className={`absolute top-1 right-2 z-10 inline-flex min-w-[17px] shrink-0 items-center justify-center rounded-full px-1 py-0 font-mono text-[9.5px] font-medium tabular-nums md:static md:min-w-[22px] md:px-1.5 md:py-0.5 md:text-[11px] ${BADGE_TONE_CLASS[tone]}`}
          >
            <GlassCounter value={badge} follow />
          </motion.span>
        )}
      </AnimatePresence>
    </button>
  );
}

export function App() {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [authTokenInput, setAuthTokenInput] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const authLockRef = useRef(false);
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
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [inboxBusy, setInboxBusy] = useState(false);
  const [commsBusy, setCommsBusy] = useState(false);
  // Keep overlays unmounted until first open (lazy chunk), then mounted so AnimatePresence exit springs play
  const [paletteEverOpened, setPaletteEverOpened] = useState(false);
  const [activityEverOpened, setActivityEverOpened] = useState(false);
  const [newWorkstreamEverOpened, setNewWorkstreamEverOpened] = useState(false);
  const [shortcutsEverOpened, setShortcutsEverOpened] = useState(false);

  useEffect(() => {
    if (paletteOpen && !paletteEverOpened) setPaletteEverOpened(true);
  }, [paletteOpen, paletteEverOpened]);

  useEffect(() => {
    if (activityOpen && !activityEverOpened) setActivityEverOpened(true);
  }, [activityOpen, activityEverOpened]);

  useEffect(() => {
    if (newWorkstreamOpen && !newWorkstreamEverOpened) setNewWorkstreamEverOpened(true);
  }, [newWorkstreamOpen, newWorkstreamEverOpened]);

  useEffect(() => {
    if (shortcutsOpen && !shortcutsEverOpened) setShortcutsEverOpened(true);
  }, [shortcutsOpen, shortcutsEverOpened]);
  const themeQueryOverride = useMemo(() => {
    const param = new URLSearchParams(window.location.search).get('theme');
    return param === 'dark' || param === 'light' ? param : null;
  }, []);
  const themeUserToggledRef = useRef(false);
  const [dark, setDark] = useState(() => {
    if (themeQueryOverride === 'dark') return true;
    if (themeQueryOverride === 'light') return false;
    try {
      const saved = localStorage.getItem('command-inbox-theme');
      // Nocturne dark is the default unless the operator explicitly chose light
      return saved !== 'light';
    } catch {
      return true;
    }
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    if (!themeQueryOverride || themeUserToggledRef.current) {
      try {
        localStorage.setItem('command-inbox-theme', dark ? 'dark' : 'light');
      } catch {
        // Ignore storage errors in restricted browsing modes
      }
    }
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute('content', dark ? '#070A13' : '#F2F5FC');
    }
  }, [dark, themeQueryOverride]);

  const authenticateUnlock = useCallback(async () => {
    const token = authTokenInput.trim();
    if (!token) {
      throw new Error('Enter an access token');
    }
    if (authLockRef.current) {
      throw new Error('Authentication already in progress');
    }
    authLockRef.current = true;
    setAuthSubmitting(true);
    setError(null);
    try {
      await api.authenticateSession(token);
    } catch (err) {
      setError((err as Error).message);
      authLockRef.current = false;
      setAuthSubmitting(false);
      throw err;
    }
  }, [authTokenInput]);

  const completeUnlock = useCallback(() => {
    authLockRef.current = false;
    setAuthSubmitting(false);
    setAuthTokenInput('');
    setAuthRequired(false);
    setAuthNonce((n) => n + 1);
  }, []);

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

  // Global shortcuts: Cmd+K palette, ? shortcuts guide, and 1-4 view switching outside inputs
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (authRequired || !snapshot) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const inEditable = Boolean(
        target?.closest('input, textarea, select, [contenteditable="true"]')
      );
      if (inEditable) return;

      if (e.key === '?') {
        if (paletteOpen || activityOpen || newWorkstreamOpen) return;
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }
      if (paletteOpen || activityOpen || newWorkstreamOpen || shortcutsOpen) return;
      if ((view === 'inbox' && inboxBusy) || (view === 'comms' && commsBusy)) return;
      if (target?.closest('[role="dialog"], [role="slider"]')) return;
      if (e.key === '1') {
        e.preventDefault();
        setView('inbox');
      } else if (e.key === '2') {
        e.preventDefault();
        setView('workstreams');
      } else if (e.key === '3') {
        e.preventDefault();
        setView('comms');
      } else if (e.key === '4') {
        e.preventDefault();
        setView('health');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    authRequired,
    snapshot,
    view,
    inboxBusy,
    commsBusy,
    paletteOpen,
    activityOpen,
    newWorkstreamOpen,
    shortcutsOpen,
  ]);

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

  const [clockMs, setClockMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setClockMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const railBadges = useMemo(
    () => computeRailBadges(snapshot, workspaceFilter, clockMs),
    [snapshot, workspaceFilter, clockMs]
  );

  const badgesStale = useMemo(
    () => sseDisconnected || isSnapshotStale(snapshot?.syncedAt, clockMs),
    [sseDisconnected, snapshot?.syncedAt, clockMs]
  );

  // Reflect urgent queue ambience on the ambient radial aura and live count in browser tab title
  useEffect(() => {
    if (railBadges.inbox.tone === 'crimson' && railBadges.inbox.count > 0) {
      document.documentElement.dataset.queueTone = 'urgent';
    } else {
      delete document.documentElement.dataset.queueTone;
    }
    document.title =
      railBadges.inbox.count > 0 ? `(${railBadges.inbox.count}) Command Inbox` : 'Command Inbox';
  }, [railBadges.inbox.count, railBadges.inbox.tone]);

  const actionableHealthAlerts = useMemo(
    () => getActionableHealthSummary(snapshot).labels,
    [snapshot]
  );

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex h-screen flex-col overflow-hidden bg-transparent text-[var(--ink)]">
        <GlassToaster side="top" align="end" />

        {/* Actionable Health strip: ONLY shown for broken connectors or subscriptions requiring re-auth */}
        <AnimatePresence>
          {actionableHealthAlerts.length > 0 && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={spring.fast}
              className="shrink-0 overflow-hidden border-b border-[var(--u-urgent)]/25 bg-[var(--u-urgent-soft)] backdrop-blur-md"
            >
              <div className="flex items-center justify-between gap-3 px-4 py-2 text-xs text-[var(--u-urgent-ink)]">
                <div className="flex min-w-0 items-center gap-2">
                  <AlertTriangle className="size-3.5 shrink-0" />
                  <span className="truncate font-medium">
                    {actionableHealthAlerts.length} connector or auth issue
                    {actionableHealthAlerts.length === 1 ? '' : 's'}:{' '}
                    {actionableHealthAlerts.join(', ')}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setView('health')}
                  className="shrink-0 rounded-lg bg-[var(--u-urgent)] px-2.5 py-1 text-[11px] font-semibold text-[var(--on-urgent)] hover:opacity-90"
                >
                  Inspect
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Top Chrome: translucent glass over the cool aura */}
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--hairline)] bg-[var(--rail)]/80 px-4 py-2.5 backdrop-blur-md">
          <div className="flex items-center gap-2.5">
            <div className="flex items-center gap-2.5">
              <span className="flex size-7 items-center justify-center rounded-lg bg-gradient-to-br from-[var(--accent)]/25 via-[var(--violet)]/20 to-[var(--cyan)]/20 ring-1 ring-inset ring-[var(--accent)]/30">
                <Inbox className="size-3.5 text-[var(--accent-ink)]" />
              </span>
              <span className="font-display text-[15px] text-[var(--ink)]">Command Inbox</span>
            </div>
            {sseDisconnected && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--u-high-soft)] px-2 py-0.5 font-mono text-[10.5px] font-medium text-[var(--u-high-ink)]">
                <span className="ci-breathe size-1.5 rounded-full bg-[var(--u-high)]" />
                Reconnecting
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
              className="inline-flex h-8 items-center gap-2 rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface)]/90 px-2.5 text-xs text-[var(--ink-secondary)] transition-colors hover:border-[var(--accent)]/40 hover:text-[var(--ink)]"
            >
              <Search className="size-3.5" />
              <span className="hidden md:inline">Search</span>
              <Kbd>⌘K</Kbd>
            </button>
            <button
              type="button"
              aria-label="Recent activity"
              title="Recent activity"
              onClick={() => setActivityOpen(true)}
              className="inline-flex size-8 items-center justify-center rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface)]/90 text-[var(--ink-secondary)] transition-colors hover:border-[var(--accent)]/40 hover:text-[var(--ink)]"
            >
              <History className="size-3.5" />
            </button>
            <button
              type="button"
              aria-label="Sync now"
              title="Sync now"
              disabled={syncing}
              onClick={() => void handleSync()}
              className="inline-flex size-8 items-center justify-center rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface)]/90 text-[var(--ink-secondary)] transition-colors hover:border-[var(--accent)]/40 hover:text-[var(--ink)] disabled:opacity-50"
            >
              <RefreshCw className={`size-3.5 ${syncing ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              aria-label="Toggle theme"
              title={dark ? 'Switch to Ice light theme' : 'Switch to Nocturne dark theme'}
              onClick={() => {
                themeUserToggledRef.current = true;
                setDark((d) => !d);
              }}
              className="inline-flex size-8 items-center justify-center rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface)]/90 text-[var(--ink-secondary)] transition-colors hover:border-[var(--accent)]/40 hover:text-[var(--ink)]"
            >
              {dark ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
            </button>
          </div>
        </header>

        {/* Main Workspace */}
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* Left Rail Navigation */}
          <nav
            aria-label="Primary navigation"
            className="flex shrink-0 flex-row items-center gap-1 border-b border-[var(--hairline)] bg-[var(--rail)]/75 px-2 py-1.5 backdrop-blur-md md:w-[220px] md:flex-col md:items-stretch md:border-r md:border-b-0 md:p-3"
          >
            <div
              ref={navRef}
              {...navHover.handlers}
              className="relative grid w-full grid-cols-4 gap-1 md:flex md:flex-col md:gap-1"
            >
              <FluidHoverHighlight hover={navHover} className="rounded-xl" />
              <NavItem
                index={0}
                active={view === 'inbox'}
                label="Needs you"
                shortLabel="Inbox"
                badge={railBadges.inbox.count}
                tone={railBadges.inbox.tone}
                stale={badgesStale}
                icon={Inbox}
                registerItem={navHover.registerItem}
                onClick={() => setView('inbox')}
              />
              <NavItem
                index={1}
                active={view === 'workstreams'}
                label="Workstreams"
                shortLabel="Streams"
                badge={railBadges.workstreams.count}
                tone={railBadges.workstreams.tone}
                stale={badgesStale}
                icon={Activity}
                registerItem={navHover.registerItem}
                onClick={() => setView('workstreams')}
              />
              <NavItem
                index={2}
                active={view === 'comms'}
                label="Comms"
                shortLabel="Comms"
                badge={railBadges.comms.count}
                tone={railBadges.comms.tone}
                stale={badgesStale}
                icon={MessageSquare}
                registerItem={navHover.registerItem}
                onClick={() => setView('comms')}
              />
              <NavItem
                index={3}
                active={view === 'health'}
                label="Health"
                shortLabel="Health"
                badge={railBadges.health.count}
                tone={railBadges.health.tone}
                stale={badgesStale}
                icon={Server}
                registerItem={navHover.registerItem}
                onClick={() => setView('health')}
              />
            </div>

            <div className="mt-auto hidden pt-3 md:block">
              <button
                type="button"
                aria-label="Keyboard shortcuts"
                onClick={() => setShortcutsOpen(true)}
                className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs text-[var(--ink-muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink-secondary)]"
              >
                <span>Shortcuts</span>
                <Kbd>?</Kbd>
              </button>
            </div>
          </nav>

          {/* Active View */}
          <main className="min-h-0 flex-1 overflow-hidden">
            {authRequired && !snapshot ? (
              <div className="flex h-full items-center justify-center p-8">
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!authTokenInput.trim() || authLockRef.current) return;
                    try {
                      await authenticateUnlock();
                      completeUnlock();
                    } catch {
                      // error already captured in authenticateUnlock
                    }
                  }}
                  className="w-full max-w-sm rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface)]/95 p-6 shadow-xl backdrop-blur-md"
                >
                  <h2 className="font-display text-xl text-[var(--ink)]">Unlock Command Inbox</h2>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">
                    This host requires an access token. Enter the configured API token to open a
                    same-origin browser session.
                  </p>
                  <input
                    type="password"
                    value={authTokenInput}
                    disabled={authSubmitting}
                    onChange={(e) => setAuthTokenInput(e.target.value)}
                    placeholder="Access token"
                    aria-label="Access token"
                    className="mt-4 w-full rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-3 py-2.5 text-sm text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none disabled:opacity-60"
                  />
                  {error && <p className="mt-2 text-xs text-[var(--u-urgent-ink)]">{error}</p>}
                  <div className="mt-4">
                    <GlassActionButton
                      type="button"
                      onAction={authenticateUnlock}
                      sweep={{
                        from: 'center',
                        colors: dark
                          ? ['#070A13', '#1E3A8A', '#4F8BFF', '#22D3EE']
                          : ['#F2F5FC', '#DBEAFE', '#4F8BFF', '#22D3EE'],
                        change: completeUnlock,
                      }}
                      pendingLabel="Unlocking..."
                      successLabel="Unlocked"
                      disabled={!authTokenInput.trim()}
                      className="w-full justify-center"
                    >
                      Unlock session
                    </GlassActionButton>
                  </div>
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
                onJumpHandled={() => setJumpRequest(null)}
                paletteOpen={paletteOpen || activityOpen || newWorkstreamOpen || shortcutsOpen}
                onSelectCard={setSelectedCardId}
                onSnapshot={setSnapshot}
                onOpenHealth={() => setView('health')}
                onBusyChange={setInboxBusy}
              />
            ) : view === 'workstreams' ? (
              <ChunkErrorBoundary key="workstreams" label="Workstreams">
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
              <ChunkErrorBoundary key="comms" label="Comms">
                <Suspense fallback={<ViewFallback />}>
                  <CommsView
                    snapshot={snapshot}
                    workspaceFilter={workspaceFilter}
                    selectedId={selectedCommsId}
                    jumpRequest={commsJumpRequest}
                    onJumpHandled={() => setCommsJumpRequest(null)}
                    onSelectId={setSelectedCommsId}
                    onSnapshot={setSnapshot}
                    onBusyChange={setCommsBusy}
                  />
                </Suspense>
              </ChunkErrorBoundary>
            ) : (
              <ChunkErrorBoundary key="health" label="Health">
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
                onDismiss={() => {
                  setPaletteOpen(false);
                  setPaletteEverOpened(false);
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
                onDismiss={() => {
                  setActivityOpen(false);
                  setActivityEverOpened(false);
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
                onDismiss={() => {
                  setNewWorkstreamOpen(false);
                  setNewWorkstreamEverOpened(false);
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
            {(shortcutsEverOpened || shortcutsOpen) && (
              <ChunkErrorBoundary
                label="Keyboard shortcuts"
                inline
                resetKey={String(shortcutsOpen)}
                onDismiss={() => {
                  setShortcutsOpen(false);
                  setShortcutsEverOpened(false);
                }}
              >
                <Suspense fallback={null}>
                  <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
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
