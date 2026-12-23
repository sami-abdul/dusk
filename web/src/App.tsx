import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { BRAND, brandPageTitle, findCommsPerson } from '@dusk/shared';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  AlertTriangle,
  History,
  Inbox,
  Keyboard,
  MessageSquare,
  Moon,
  RefreshCw,
  Search,
  Server,
  Settings,
  Sun,
} from 'lucide-react';
import { AwayStrip } from '@/components/away/AwayStrip';
import { CardGlassToaster } from '@/components/CardGlassToaster';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { clearAllSentHistory } from '@/components/composer/useCardReply';
import { DuskLogo } from '@/components/DuskLogo';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { FluidLabel } from '@/components/FluidLabel';
import { InboxView } from '@/components/InboxView';
import { recallList, rememberList } from '@/components/inbox/queue-place';
import { AppBootSkeleton, SkeletonBone, ViewSkeleton } from '@/components/LoadingSkeleton';
import { OnboardingSettingsEntry } from '@/components/onboarding/OnboardingSettingsEntry';
import { phoneAddress } from '@/components/onboarding/phone-address';
import { PhoneReminder } from '@/components/onboarding/PhoneReminder';
import { useOnboardingController } from '@/components/onboarding/useOnboardingController';
import { useOnboardingSources } from '@/components/onboarding/live-sources';
import { useConnectorNudges } from '@/components/connectors/useConnectorNudges';
import type { OnboardingFinish } from '@/components/onboarding/onboarding-types';
import { AllContextsHidden } from '@/components/settings/AllContextsHidden';
import { GlassActionButton } from '@/components/liquid-glass/glass-action-button';
import { GlassCounter } from '@/components/liquid-glass/glass-counter';
import { GlassTabs } from '@/components/liquid-glass/glass-tabs';
import { toast } from '@/components/liquid-glass/glass-toast';
import { Button } from '@/components/ui/button';
import { NotLetIn } from '@/components/NotLetIn';
import { Tooltip, TooltipGroup } from '@/components/ui/tooltip';
import { safeT3Link } from '@/components/inbox/SecretRequestBanner';
import { useFluidHover, useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { useLock } from '@/hooks/useLock';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useRenewedAlerts } from '@/hooks/usePushNotifications';
import { ApiError, api, isValidDashboardSnapshot, setUnauthorizedHandler } from '@/lib/api';
import { useAway, watchDusk, type DuskWatch } from '@/lib/away';
import { preserveRetiredWorkspaceDrafts } from '@/lib/draft-store';
import { useRememberDusk } from '@/lib/dusk-about';
import { openThread } from '@/lib/environments-api';
import {
  notifyLiveSnapshot,
  notifyTimelineUpdated,
  notifyWorkstreamsUpdated,
  SSE_HEARTBEAT_WATCHDOG_MS,
  startManagedSseStream,
} from '@/lib/live-events';
import { FluidProvider } from '@/lib/fluid-provider';
import {
  sectionFromLocation, viewFromLocation, withoutParams, type SettingsSectionId, type ViewId,
} from '@/lib/location-links';
import { KeyCaps } from '@/lib/key-cap';
import { decisionDigitsClaimed } from '@/lib/key-scope';
import {
  ensureShortcutGuardInstalled,
  isShortcutSuppressedAfterInvoluntaryBlur,
  modalDialogOpen,
} from '@/lib/shortcut-guard';
import {
  type BadgeTone,
  computeRailBadges,
  getActionableHealthSummary,
  isSnapshotStale,
} from '@/lib/badges';
import { areAllContextsHidden } from '@/lib/contexts-api';
import { lazyPart, loadAhead } from '@/lib/chunk-recovery';
import { catalogProfileOf, normalizeProviderCatalogPayload, pr11Api } from '@/lib/pr11-api';
import type { ProviderCatalogEntry } from '@/lib/pr11-types';
import { NoAnswerError } from '@/lib/reach';
import { restartUnderWay } from '@/lib/restart-api';
import { spring } from '@/lib/springs';
import type { DashboardSnapshot, TimelineUpdatedEvent, Workstream } from '@/lib/types';

// Secondary views and dialogs load after the Inbox, which keeps its own bundle light
const WorkstreamsView = lazyPart(() =>
  import('@/components/WorkstreamsView').then((m) => ({ default: m.WorkstreamsView }))
);
const CommsView = lazyPart(() =>
  import('@/components/CommsView').then((m) => ({ default: m.CommsView }))
);
const HealthView = lazyPart(() =>
  import('@/components/HealthView').then((m) => ({ default: m.HealthView }))
);
const AutomationSettingsView = lazyPart(() =>
  import('@/components/AutomationSettingsView').then((m) => ({ default: m.AutomationSettingsView }))
);
const CommandPalette = lazyPart(() =>
  import('@/components/CommandPalette').then((m) => ({ default: m.CommandPalette }))
);
const ActivityDrawer = lazyPart(() =>
  import('@/components/ActivityDrawer').then((m) => ({ default: m.ActivityDrawer }))
);
const NewWorkstreamModal = lazyPart(() =>
  import('@/components/NewWorkstreamModal').then((m) => ({ default: m.NewWorkstreamModal }))
);
const ShortcutsModal = lazyPart(() =>
  import('@/components/ShortcutsModal').then((m) => ({ default: m.ShortcutsModal }))
);
const NO_HEALTH: DashboardSnapshot['health'] = [];

const OnboardingFlow = lazyPart(() =>
  import('@/components/onboarding/OnboardingFlow').then((m) => ({ default: m.OnboardingFlow }))
);


const BADGE_TONE_CLASS: Record<BadgeTone, string> = {
  crimson: 'bg-[var(--u-urgent-soft)] text-[var(--u-urgent-ink)] ring-1 ring-inset ring-[var(--u-urgent)]/25',
  amber: 'bg-[var(--u-high-soft)] text-[var(--u-high-ink)] ring-1 ring-inset ring-[var(--u-high)]/25',
  cobalt: 'bg-[var(--brand-soft)] text-[var(--brand-ink)] ring-1 ring-inset ring-[var(--brand)]/20',
};

/** The Inbox comes first. Then the rest loads, so every screen still opens when Dusk stops later. */
const LOAD_AHEAD_MS = 2_000;
const THEME_KEY = 'command-inbox-theme-v2';
const THEME_COLOR = { light: BRAND.theme.light.canvas, dark: BRAND.theme.dark.canvas } as const;

function useIsDesktop(): boolean {
  const [desktop, setDesktop] = useState(() => window.matchMedia('(min-width: 768px)').matches);
  useEffect(() => {
    const query = window.matchMedia('(min-width: 768px)');
    const onChange = () => setDesktop(query.matches);
    onChange();
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return desktop;
}

/**
 * One destination. In the sidebar it is a calm 30px row with its count on the right; in the
 * phone's tab bar it is an icon over a short word with the count on its corner.
 */
function NavItem({
  id,
  index,
  layout,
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
  id: ViewId;
  index: number;
  layout: 'row' | 'tab';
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
  const row = layout === 'row';
  const counter = (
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
          aria-label={`${badge} waiting`}
          className={`z-10 inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full px-1.5 font-mono text-[10.5px] leading-none tabular-nums ${
            row ? 'relative' : 'absolute top-1 left-1/2 ml-2.5'
          } ${BADGE_TONE_CLASS[tone]}`}
        >
          <GlassCounter value={badge} follow />
        </motion.span>
      )}
    </AnimatePresence>
  );

  return (
    <button
      ref={ref}
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      data-nav={id}
      className={`relative flex min-w-0 outline-none transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--brand)] ${
        row
          ? 'h-[30px] w-full items-center gap-2.5 rounded-lg px-2 text-[13px]'
          : 'h-12 w-full flex-col items-center justify-center gap-0.5 rounded-xl text-[10.5px]'
      } ${active ? 'text-[var(--ink)]' : 'text-[var(--ink-secondary)] hover:text-[var(--ink)]'}`}
    >
      {active && (
        <motion.span
          layoutId={row ? 'rail-active' : 'tabbar-active'}
          transition={spring.moderate}
          className={`pointer-events-none absolute inset-0 bg-[var(--selected)] ${row ? 'rounded-lg' : 'rounded-xl'}`}
        />
      )}
      <Icon
        className="relative z-10 size-4 shrink-0 transition-colors"
        style={{ color: active ? 'var(--brand-ink)' : 'var(--ink-tertiary)' }}
        aria-hidden
      />
      {row ? (
        <span className="relative z-10 min-w-0 flex-1 truncate text-left">
          <FluidLabel active={active}>{label}</FluidLabel>
        </span>
      ) : (
        <span className="relative z-10">
          <FluidLabel active={active}>{shortLabel}</FluidLabel>
        </span>
      )}
      {counter}
    </button>
  );
}

export const BOOT_STALL_TIMEOUT_MS = 12_000;

export function resolveWorkspaceFilter(selected: string, workspaces?: DashboardSnapshot['workspaces']): string {
  return selected === 'all' || !workspaces || workspaces.some((ws) => ws.id === selected) ? selected : 'all';
}

export function App() {
  const [snapshot, setSnapshotRaw] = useState<DashboardSnapshot | null>(null);
  const hasSnapshotRef = useRef(false);
  hasSnapshotRef.current = snapshot !== null;
  const retiredBootIdsRef = useRef<Set<string>>(new Set());
  const setSnapshot = useCallback((next: DashboardSnapshot) => {
    if (!isValidDashboardSnapshot(next)) return;
    setSnapshotRaw((prev) => {
      if (!prev) return next;
      const prevBoot = prev.serverBootId;
      const nextBoot = next.serverBootId;
      if (prevBoot && nextBoot) {
        if (nextBoot === prevBoot) {
          if (
            typeof prev.snapshotSeq === 'number' &&
            typeof next.snapshotSeq === 'number' &&
            next.snapshotSeq < prev.snapshotSeq
          ) {
            return prev;
          }
          return next;
        }
        // Reject late responses belonging to an earlier server boot that has already been superseded.
        if (retiredBootIdsRef.current.has(nextBoot)) {
          return prev;
        }
        const prevTime = Date.parse(prev.syncedAt);
        const nextTime = Date.parse(next.syncedAt);
        if (Number.isFinite(prevTime) && Number.isFinite(nextTime) && nextTime < prevTime) {
          retiredBootIdsRef.current.add(nextBoot);
          return prev;
        }
        retiredBootIdsRef.current.add(prevBoot);
        return next;
      }
      return next;
    });
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [bootStalled, setBootStalled] = useState(false);
  const lastBadSseNoticeMsRef = useRef(0);
  const [authRequired, setAuthRequired] = useState(false);
  const [authTokenInput, setAuthTokenInput] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const authLockRef = useRef(false);
  const [authNonce, setAuthNonce] = useState(0);
  const [view, setView] = useState<ViewId>(() => viewFromLocation(window.location.search));
  // Settings opens on Automation & Rules unless a link, such as a connector suggestion, names a section.
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>(() =>
    viewFromLocation(window.location.search) === 'settings' ? sectionFromLocation(window.location.search) ?? 'general' : 'general'
  );
  // A link's `?view=` and `?tab=` are read once. Left in the address, they would override every later
  // choice, such as a connector suggestion opening Settings on Connectors.
  useEffect(() => {
    const href = withoutParams(window.location.href, ['view', 'tab']);
    if (href !== null) window.history.replaceState(window.history.state, '', href);
  }, []);
  // Set when a card asks Settings to open on the tidying plan picker; cleared on leaving Settings.
  const [settingsFocus, setSettingsFocus] = useState<'tidying-plan' | null>(null);
  useEffect(() => {
    if (view !== 'settings') {
      setSettingsSection('general');
      setSettingsFocus(null);
    }
  }, [view]);
  const openTidyingPlan = useCallback(() => {
    setSettingsSection('general');
    setSettingsFocus('tidying-plan');
    setView('settings');
  }, []);
  const openConnectors = useCallback(() => {
    setSettingsSection('connectors');
    setView('settings');
  }, []);
  const [providerCatalog, setProviderCatalog] = useState<ProviderCatalogEntry[]>([]);
  // The T3 profile the catalog was read under, so Settings can tell when its plans are out of date.
  const [providerCatalogProfile, setProviderCatalogProfile] = useState<string | null>(null);
  // A link opens its card in whichever workspace it is. A reload comes back to the last one.
  const [selectedWorkspace, setWorkspaceFilter] = useState(() =>
    new URLSearchParams(window.location.search).has('card') ? 'all' : (recallList().workspace ?? 'all')
  );
  useEffect(() => rememberList({ workspace: selectedWorkspace }), [selectedWorkspace]);
  // Derive the effective filter before children render so they never see a transient empty queue.
  const workspaceFilter = resolveWorkspaceFilter(selectedWorkspace, snapshot?.workspaces);
  const previousSnapshot = useRef<DashboardSnapshot | null>(null);
  useLayoutEffect(() => {
    if (snapshot && previousSnapshot.current) preserveRetiredWorkspaceDrafts(previousSnapshot.current, snapshot);
    previousSnapshot.current = snapshot;
    if (selectedWorkspace !== workspaceFilter) setWorkspaceFilter('all');
  }, [snapshot, selectedWorkspace, workspaceFilter]);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('card');
  });
  const [jumpRequest, setJumpRequest] = useState<{ cardId: string; nonce: number } | null>(() => {
    const id = new URLSearchParams(window.location.search).get('card');
    return id ? { cardId: id, nonce: 1 } : null;
  });
  // A link's `?card=` stays until the Inbox has opened that card, so a reload during a slow start still
  // leads to it. After that it would override the card that is open at a later reload.
  useEffect(() => {
    if (jumpRequest) return;
    const href = withoutParams(window.location.href, ['card']);
    if (href !== null) window.history.replaceState(window.history.state, '', href);
  }, [jumpRequest]);
  const [selectedCommsId, setSelectedCommsId] = useState<string | null>(null);
  const [commsJumpRequest, setCommsJumpRequest] = useState<{ commsId: string; nonce: number } | null>(
    null
  );
  const [syncing, setSyncing] = useState(false);
  const [sseDisconnected, setSseDisconnected] = useState(false);
  // On a phone an open card or conversation lies over the top bar and the tab bar
  const [barsCovered, setBarsCovered] = useState(false);
  // Whether Dusk answers at all. When it does again, everything is loaded anew.
  const away = useAway();
  const duskWatch = useRef<DuskWatch | null>(null);
  useEffect(() => {
    if (authRequired) return;
    const watch = watchDusk({ connect: () => setAuthNonce((n) => n + 1), hushed: restartUnderWay });
    duskWatch.current = watch;
    return () => {
      duskWatch.current = null;
      watch.stop();
    };
  }, [authRequired]);
  useRememberDusk(snapshot?.hostName, snapshot?.serverBootId);
  const loaded = Boolean(snapshot);
  useEffect(() => {
    if (!loaded) return;
    const timer = setTimeout(() => void loadAhead(), LOAD_AHEAD_MS);
    return () => clearTimeout(timer);
  }, [loaded]);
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

  const letIn = Boolean(snapshot) && !authRequired;
  // Runs again once the connection is back, because a restarted server may let the same browser in as somebody else.
  const alerts = useRenewedAlerts(letIn && !sseDisconnected ? (snapshot?.pushStatus.vapidPublicKey ?? null) : null);
  // Setup opens on its own only for a brand-new install, or as a replay with ?onboarding=1.
  const onboarding = useOnboardingController({ enabled: letIn });
  const onboardingOpen = onboarding.mode !== null;
  // Suggestions to connect a tool an inbox card mentions (Phase 4), loaded while the inbox shows.
  const connectorNudges = useConnectorNudges(
    letIn && view === 'inbox',
    snapshot?.health ?? NO_HEALTH
  );
  // Live machines from Connections and T3 servers from Connectors for setup's screens 2 and 4.
  const onboardingSources = useOnboardingSources(onboarding.mode);
  const finishOnboarding = onboarding.finish;
  const applyOnboardingChoices = onboardingSources.applyChoices;
  const handleOnboardingDone = useCallback(
    (result: OnboardingFinish) => {
      finishOnboarding(result);
      if (result.outcome !== 'completed') return;
      void applyOnboardingChoices().then((problem) => {
        if (problem) toast.error('Some machine choices were not applied', { description: problem });
      });
    },
    [finishOnboarding, applyOnboardingChoices]
  );

  const anyOverlayOpen = Boolean(
    snapshot &&
      !authRequired &&
      (paletteOpen || activityOpen || newWorkstreamOpen || shortcutsOpen || onboardingOpen)
  );
  const appLayoutRef = useRef<HTMLDivElement>(null);
  const overlayReturnFocusRef = useRef<HTMLElement | null>(null);
  const wasOverlayOpenRef = useRef(false);

  // Capture focus synchronously before React commits `inert` onto the underlying app layout,
  // so cancelling a loading or loaded overlay always returns focus to the active draft/control.
  if (anyOverlayOpen && !wasOverlayOpenRef.current && !overlayReturnFocusRef.current) {
    if (
      typeof document !== 'undefined' &&
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body &&
      document.activeElement !== document.documentElement
    ) {
      overlayReturnFocusRef.current = document.activeElement;
    }
  }

  useLayoutEffect(() => {
    const layoutEl = appLayoutRef.current;
    if (layoutEl) {
      if (anyOverlayOpen) {
        layoutEl.setAttribute('inert', '');
        layoutEl.inert = true;
      } else {
        layoutEl.removeAttribute('inert');
        layoutEl.inert = false;
      }
    }
    const wasOpen = wasOverlayOpenRef.current;
    wasOverlayOpenRef.current = anyOverlayOpen;
    if (wasOpen && !anyOverlayOpen) {
      const target = overlayReturnFocusRef.current;
      overlayReturnFocusRef.current = null;
      if (target && document.contains(target)) {
        target.focus();
      }
    }
  }, [anyOverlayOpen]);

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
  const [dark, setDark] = useState(() => {
    if (themeQueryOverride === 'dark') return true;
    if (themeQueryOverride === 'light') return false;
    try {
      // Soft Light is the default. Dark applies only once the operator has chosen it.
      return localStorage.getItem(THEME_KEY) === 'dark';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) themeMeta.setAttribute('content', dark ? THEME_COLOR.dark : THEME_COLOR.light);
  }, [dark]);

  // The choice is stored only when the operator makes it, never as a side effect of loading.
  const toggleTheme = useCallback(() => {
    setDark((current) => {
      const next = !current;
      try {
        localStorage.setItem(THEME_KEY, next ? 'dark' : 'light');
      } catch {
        // Storage can be blocked: the theme still switches for this visit.
      }
      return next;
    });
  }, []);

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
    clearAllSentHistory();
    authLockRef.current = false;
    setAuthSubmitting(false);
    setAuthTokenInput('');
    setAuthRequired(false);
    setAuthNonce((n) => n + 1);
  }, []);

  // Any 401 from a mutation or background request prompts immediate re-authentication instead of leaving dead controls.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      setPaletteOpen(false);
      setActivityOpen(false);
      setShortcutsOpen(false);
      setNewWorkstreamOpen(false);
      setAuthRequired(true);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const lock = useLock(authRequired);

  // Clear any pending overlays and toasts whenever authentication lock activates.
  useEffect(() => {
    if (!authRequired) return;
    setPaletteOpen(false);
    setActivityOpen(false);
    setShortcutsOpen(false);
    setNewWorkstreamOpen(false);
    toast.dismiss();
  }, [authRequired]);

  // Fetch dynamic T3 provider + model + effort catalog and refresh on SSE updates, sync, or picker open.
  const catalogReqSeqRef = useRef(0);
  const lastCatalogFetchMsRef = useRef(0);
  const lastCatalogSyncedAtRef = useRef<string | null>(null);
  const refreshProviderCatalog = useCallback(
    (force = false) => {
      if (authRequired) return;
      const now = Date.now();
      if (!force && now - lastCatalogFetchMsRef.current < 1_000) return;
      lastCatalogFetchMsRef.current = now;
      const reqSeq = ++catalogReqSeqRef.current;
      void pr11Api
        .getProviderCatalogListing()
        .then(({ providers, profile }) => {
          if (reqSeq === catalogReqSeqRef.current) {
            setProviderCatalog(providers);
            setProviderCatalogProfile(profile);
          }
        })
        .catch(() => undefined);
    },
    [authRequired]
  );

  useEffect(() => {
    if (authRequired) {
      catalogReqSeqRef.current += 1;
      lastCatalogSyncedAtRef.current = null;
      return;
    }
    refreshProviderCatalog(true);
  }, [authRequired, authNonce, refreshProviderCatalog]);

  useEffect(() => {
    if (!authRequired && (view === 'settings' || newWorkstreamOpen)) {
      refreshProviderCatalog(true);
    }
  }, [authRequired, view, newWorkstreamOpen, refreshProviderCatalog]);

  // Initial load + live SSE subscription with heartbeat watchdog & automatic reconnect even after HTTP 503 closures.
  // Never keep an existing SSE stream open while locked on 401.
  useEffect(() => {
    if (authRequired) {
      setBootStalled(false);
      return;
    }
    let active = true;
    let receivedValidSnapshot = hasSnapshotRef.current;
    let receivedSse = false;
    let bootStallTimer: number | null = null;
    const snapshotController = new AbortController();

    setBootStalled(false);
    if (!receivedValidSnapshot) {
      bootStallTimer = window.setTimeout(() => {
        if (active && !receivedValidSnapshot) {
          setBootStalled(true);
        }
      }, BOOT_STALL_TIMEOUT_MS);
    }

    const markSnapshotDelivered = () => {
      receivedValidSnapshot = true;
      if (bootStallTimer !== null) {
        window.clearTimeout(bootStallTimer);
        bootStallTimer = null;
      }
      setBootStalled(false);
    };

    const loadSnapshot = (signal?: AbortSignal) =>
      api
        .getSnapshot(signal)
        .then((snap) => {
          if (active) {
            markSnapshotDelivered();
            setSnapshot(snap);
            notifyLiveSnapshot(snap);
            setAuthRequired(false);
            setError(null);
          }
        })
        .catch((err) => {
          if (!active) return;
          if (err instanceof DOMException && err.name === 'AbortError') return;
          if (err instanceof ApiError && err.status === 401) {
            markSnapshotDelivered();
            setAuthRequired(true);
            setError(null);
          } else if (!receivedSse && !hasSnapshotRef.current && !(err instanceof NoAnswerError)) {
            if (bootStallTimer !== null) {
              window.clearTimeout(bootStallTimer);
              bootStallTimer = null;
            }
            setBootStalled(false);
            setError((err as Error).message);
          }
        });

    void loadSnapshot(snapshotController.signal);

    const stopSse = startManagedSseStream({
      url: '/api/events',
      watchdogMs: SSE_HEARTBEAT_WATCHDOG_MS,
      onFetchSnapshot: () => loadSnapshot(),
      onDisconnectedChange: (disconnected) => {
        if (!active) return;
        setSseDisconnected(disconnected);
        if (disconnected) duskWatch.current?.broken();
      },
      onActivity: () => {
        receivedSse = true;
        duskWatch.current?.alive();
      },
      onSnapshotData: (rawData) => {
        try {
          const parsed = JSON.parse(rawData) as unknown;
          if (!active) return false;
          if (!isValidDashboardSnapshot(parsed)) {
            setSseDisconnected(true);
            if (hasSnapshotRef.current) {
              const now = Date.now();
              if (now - lastBadSseNoticeMsRef.current > 8_000) {
                lastBadSseNoticeMsRef.current = now;
                toast.warning('Received an incomplete live update', {
                  description: 'Kept the last valid view while reconnecting.',
                });
              }
            }
            return false;
          }
          const next = parsed;
          const firstSse = !receivedSse;
          receivedSse = true;
          markSnapshotDelivered();
          setSnapshot(next);
          notifyLiveSnapshot(next);
          setAuthRequired(false);
          setError(null);
          const syncedAtChanged =
            typeof next.syncedAt === 'string' &&
            next.syncedAt !== lastCatalogSyncedAtRef.current;
          if (syncedAtChanged) {
            lastCatalogSyncedAtRef.current = next.syncedAt;
          }
          if (!firstSse) {
            refreshProviderCatalog(syncedAtChanged);
          }
          return true;
        } catch {
          // ignore parse glitch without dropping existing snapshot
          if (active) setSseDisconnected(true);
          return false;
        }
      },
      onTimelineUpdatedData: (rawData) => {
        try {
          const next = JSON.parse(rawData) as Partial<TimelineUpdatedEvent>;
          if (active && next && typeof next === 'object') {
            notifyTimelineUpdated({
              threadIds: Array.isArray(next.threadIds)
                ? next.threadIds.filter((id): id is string => typeof id === 'string')
                : [],
              dbChanged: Boolean(next.dbChanged),
              updatedAt: typeof next.updatedAt === 'string' ? next.updatedAt : new Date().toISOString(),
            });
          }
        } catch {
          // ignore parse glitch
        }
      },
      onWorkstreamsUpdatedData: (rawData) => {
        try {
          if (active) notifyWorkstreamsUpdated(JSON.parse(rawData) as unknown);
        } catch {
          // ignore parse glitch
        }
      },
      onCatalogData: (rawData) => {
        try {
          const parsed = JSON.parse(rawData) as unknown;
          if (active) {
            catalogReqSeqRef.current += 1;
            lastCatalogFetchMsRef.current = Date.now();
            setProviderCatalog(normalizeProviderCatalogPayload(parsed));
            setProviderCatalogProfile(catalogProfileOf(parsed));
          }
        } catch {
          // ignore malformed SSE catalog event
        }
      },
    });

    return () => {
      active = false;
      snapshotController.abort();
      if (bootStallTimer !== null) window.clearTimeout(bootStallTimer);
      stopSse();
    };
  }, [authNonce, authRequired, setSnapshot, refreshProviderCatalog]);

  // Listen for service-worker notification click deep-links
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (ev: MessageEvent) => {
      const payload = ev.data as { type?: string; url?: string } | null;
      if (payload?.type !== 'OPEN_CARD_URL' || !payload.url) return;
      ev.ports?.[0]?.postMessage({ ok: true });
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

  // Global shortcuts: Cmd+K palette, ? shortcuts guide, and 1-5 view switching outside inputs
  useEffect(() => {
    ensureShortcutGuardInstalled();
    const onKey = (e: KeyboardEvent) => {
      // Setup owns the keyboard while it is open.
      if (authRequired || !snapshot || onboardingOpen) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        // Never stack CommandPalette on top of another open modal dialog, including ones this
        // component does not own, such as the Connectors dialogs in Settings.
        if (!paletteOpen && (activityOpen || newWorkstreamOpen || shortcutsOpen || modalDialogOpen())) return;
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isShortcutSuppressedAfterInvoluntaryBlur()) return;
      const target = e.target as HTMLElement | null;
      const inEditable = Boolean(
        target?.closest('input, textarea, select, [contenteditable="true"]')
      );
      if (inEditable) return;

      if (e.key === '?') {
        if (paletteOpen || activityOpen || newWorkstreamOpen) return;
        if (!shortcutsOpen && modalDialogOpen()) return;
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }
      if (paletteOpen || activityOpen || newWorkstreamOpen || shortcutsOpen || modalDialogOpen()) return;
      if ((view === 'inbox' && inboxBusy) || (view === 'comms' && commsBusy)) return;
      if (target?.closest('[role="dialog"], [role="slider"]')) return;
      // On a card with several open decisions the digits pick a decision, not a view.
      if (view === 'inbox' && decisionDigitsClaimed()) return;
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
      } else if (e.key === '5') {
        e.preventDefault();
        setView('settings');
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
    onboardingOpen,
  ]);

  const handleSync = useCallback(async () => {
    setSyncing(true);
    try {
      const snap = await api.syncNow();
      setSnapshot(snap);
      refreshProviderCatalog(true);
      toast.success('Synced live state');
    } catch (err) {
      toast.error('Sync failed', { description: (err as Error).message });
    } finally {
      setSyncing(false);
    }
  }, [setSnapshot, refreshProviderCatalog]);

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

  const handleJumpToThread = useCallback(
    (ws: Workstream) => {
      const card = snapshot?.cards.find(c => c.status === 'open' && c.threadId === ws.threadId);
      if (card) return handleJumpToCard(card.id);
      const url = safeT3Link(openThread(ws.threadLink, ws));
      if (url) window.open(url, '_blank', 'noopener,noreferrer');
      else toast.error('No link available for this thread');
    },
    [snapshot, handleJumpToCard]
  );

  const handleJumpToComms = useCallback(
    (commsId: string) => {
      if (snapshot) {
        const workspace = snapshot.comms.find((c) => c.id === commsId)?.workspace
          ?? findCommsPerson(snapshot.people ?? [], commsId)?.person.workspace;
        if (workspace && workspaceFilter !== 'all' && workspace !== workspaceFilter) setWorkspaceFilter('all');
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
    const base = [
      { value: 'all', label: snapshot?.contextVisibility?.hiddenContextIds.length ? 'All visible' : 'All' },
    ];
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

  // The open count rides in the browser tab title only when unlocked.
  useEffect(() => {
    if (authRequired) {
      document.title = brandPageTitle();
      return;
    }
    document.title = brandPageTitle(railBadges.inbox.count);
  }, [authRequired, railBadges.inbox.count]);

  const healthSummary = useMemo(() => getActionableHealthSummary(snapshot), [snapshot]);
  const actionableHealthAlerts = healthSummary.criticalLabels;
  const degradedOrUncheckedCount = healthSummary.nonOkConnectors.length;

  const isDesktop = useIsDesktop();
  const phone = usePhoneLayout();
  const NAV_ITEMS: {
    id: ViewId;
    label: string;
    shortLabel: string;
    icon: typeof Inbox;
    badge?: keyof typeof railBadges;
  }[] = [
    { id: 'inbox', label: 'Needs you', shortLabel: 'Inbox', icon: Inbox, badge: 'inbox' },
    { id: 'workstreams', label: 'Workstreams', shortLabel: 'Streams', icon: Activity },
    { id: 'comms', label: 'Comms', shortLabel: 'Comms', icon: MessageSquare, badge: 'comms' },
    { id: 'health', label: 'Health', shortLabel: 'Health', icon: Server, badge: 'health' },
    { id: 'settings', label: 'Settings', shortLabel: 'Settings', icon: Settings },
  ];
  const navItems = (layout: 'row' | 'tab') =>
    NAV_ITEMS.map((item, index) => (
      <NavItem
        key={item.id}
        id={item.id}
        index={index}
        layout={layout}
        active={view === item.id}
        label={item.label}
        shortLabel={item.shortLabel}
        badge={item.badge ? railBadges[item.badge].count : 0}
        tone={item.badge ? railBadges[item.badge].tone : 'cobalt'}
        stale={badgesStale}
        icon={item.icon}
        registerItem={navHover.registerItem}
        onClick={() => setView(item.id)}
      />
    ));
  const brand = (
    <span className="flex min-w-0 items-center gap-2">
      <span className="flex size-6 shrink-0 items-center justify-center">
        <DuskLogo />
      </span>
      <span className="truncate text-[14px] leading-none text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>
        {BRAND.name}
      </span>
      {sseDisconnected && !away && !authRequired && (
        <span
          data-reconnecting
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--u-high-soft)] px-2 py-0.5 text-[10.5px] text-[var(--u-high-ink)]"
        >
          <span className="ci-breathe size-1.5 rounded-full bg-[var(--u-high)]" />
          Reconnecting
        </span>
      )}
    </span>
  );
  const utilities = (
    <TooltipGroup>
      {!authRequired && (
        <>
          <Tooltip content="Recent activity">
            <Button type="button" size="icon-compact" variant="ghost" aria-label="Recent activity" onClick={() => setActivityOpen(true)}>
              <History />
            </Button>
          </Tooltip>
          <Tooltip content="Sync now">
            <Button type="button" size="icon-compact" variant="ghost" aria-label="Sync now" disabled={syncing} onClick={() => void handleSync()}>
              <RefreshCw className={syncing ? 'motion-safe:animate-spin' : ''} />
            </Button>
          </Tooltip>
        </>
      )}
      <Tooltip content={dark ? 'Switch to Soft Light' : 'Switch to Velvet Charcoal'}>
        <Button type="button" size="icon-compact" variant="ghost" aria-label="Toggle theme" data-theme-toggle onClick={toggleTheme}>
          {dark ? <Sun /> : <Moon />}
        </Button>
      </Tooltip>
      {!authRequired && (
        <Tooltip content="Keyboard shortcuts" shortcut="?">
          <Button type="button" size="icon-compact" variant="ghost" aria-label="Keyboard shortcuts" onClick={() => setShortcutsOpen(true)}>
            <Keyboard />
          </Button>
        </Tooltip>
      )}
    </TooltipGroup>
  );

  return (
    <FluidProvider>
      <div data-shell className="ha-shell h-dvh flex-col overflow-hidden text-[var(--ink)] md:flex-row">
        {/* Toasts stay clear of the card's action group in the top right corner and of the reply
            field: bottom left on a desktop, over the title bar on a phone, and under the head of a
            card that covers the phone. Hidden while locked. */}
        {!authRequired && (
          <CardGlassToaster
            side={phone ? 'top' : 'bottom'}
            align={phone ? 'center' : 'start'}
            offset={barsCovered ? 68 : undefined}
            // A turned device moves them from the top to the bottom. Without this the browser's own
            // rule for a popover would hold them at the top.
            className={phone ? undefined : 'top-auto!'}
            onJumpToCard={handleJumpToCard}
          />
        )}

        <div
          ref={appLayoutRef}
          data-app-layout
          inert={anyOverlayOpen || undefined}
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden md:flex-row"
        >
        {isDesktop ? (
          /* Fog sidebar: brand, search, the four destinations, the workspace, utilities */
          <aside aria-label="Sidebar" data-sidebar inert={barsCovered || undefined} className="flex w-[236px] shrink-0 flex-col px-2.5 pt-3 pb-2.5">
            <div className="flex h-8 items-center px-1.5">{brand}</div>

            {!authRequired && (
              <>
                <button
                  type="button"
                  onClick={() => setPaletteOpen(true)}
                  data-open-palette
                  className="mt-3 flex h-8 w-full items-center gap-2 rounded-lg border border-[var(--hairline)] bg-[var(--surface-raised)] px-2.5 text-[12.5px] text-[var(--ink-tertiary)] outline-none transition-colors hover:border-[var(--hairline-strong)] hover:text-[var(--ink-secondary)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
                >
                  <Search className="size-3.5 shrink-0" aria-hidden />
                  <span className="flex-1 text-left">Search</span>
                  <KeyCaps keys="⌘K" />
                </button>

                <nav aria-label="Primary navigation" className="mt-3">
                  <div ref={navRef} {...navHover.handlers} className="relative flex flex-col gap-0.5">
                    <FluidHoverHighlight hover={navHover} className="rounded-lg" />
                    {navItems('row')}
                  </div>
                </nav>

                <div className="mt-5 min-h-0 overflow-y-auto">
                  <div className="px-2 pb-1 text-[11px] leading-[16px] text-[var(--ink-tertiary)]" style={{ fontVariationSettings: '"wght" 560' }}>
                    Workspace
                  </div>
                  <div role="radiogroup" aria-label="Workspace filter" className="flex flex-col gap-0.5">
                    {workspaceTabs.map((tab) => {
                      const on = workspaceFilter === tab.value;
                      return (
                        <button
                          key={tab.value}
                          type="button"
                          role="radio"
                          aria-checked={on}
                          data-workspace={tab.value}
                          onClick={() => setWorkspaceFilter(tab.value)}
                          className={`flex h-[30px] w-full items-center gap-2.5 rounded-lg px-2 text-left text-[13px] outline-none transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--brand)] ${
                            on ? 'bg-[var(--selected)] text-[var(--ink)]' : 'text-[var(--ink-secondary)] hover:bg-[var(--hover)] hover:text-[var(--ink)]'
                          }`}
                        >
                          <span
                            aria-hidden
                            className="flex size-4 shrink-0 items-center justify-center"
                          >
                            <span
                              className="size-1.5 rounded-full transition-colors"
                              style={{ backgroundColor: on ? 'var(--brand)' : 'var(--hairline-strong)' }}
                            />
                          </span>
                          <span className="min-w-0 flex-1 truncate">
                            <FluidLabel active={on}>{tab.label}</FluidLabel>
                          </span>
                        </button>
                      );
                    })}
                    {!snapshot && (
                      <div aria-hidden="true" className="space-y-0.5 pt-0.5">
                        {[72, 58].map((w) => (
                          <div key={w} className="flex h-[30px] items-center gap-2.5 px-2">
                            <span className="flex size-4 shrink-0 items-center justify-center">
                              <SkeletonBone className="size-1.5 rounded-full" />
                            </span>
                            <SkeletonBone className="h-3" style={{ width: `${w}%` }} />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}

            <div className="mt-auto pt-3">
              {!authRequired && onboarding.showPill && (
                <div className="px-0.5 pb-2.5">
                  <PhoneReminder address={phoneAddress(snapshot?.tailscaleUrl)} onDismiss={onboarding.dismissPill} />
                </div>
              )}
              <div className="flex items-center justify-between gap-1 px-0.5">{utilities}</div>
            </div>
          </aside>
        ) : (
          /* Phone: a slim top bar, the workspace switch under it, the tab bar at the foot */
          <header data-topbar inert={barsCovered || undefined} className="shrink-0 px-2.5 pt-2 pb-1.5">
            <div className="flex h-8 items-center justify-between gap-2 px-1">
              {brand}
              <span className="flex shrink-0 items-center gap-0.5">
                {!authRequired && (
                  <Button type="button" size="icon-compact" variant="ghost" aria-label="Search" data-open-palette onClick={() => setPaletteOpen(true)}>
                    <Search />
                  </Button>
                )}
                {utilities}
              </span>
            </div>
            {!authRequired && (
              <div className="scrollbar-hide -mx-2.5 mt-1.5 overflow-x-auto px-2.5">
                <GlassTabs
                  aria-label="Workspace filter"
                  size="sm"
                  value={workspaceFilter}
                  onValueChange={setWorkspaceFilter}
                  options={workspaceTabs}
                />
              </div>
            )}
          </header>
        )}

        {/* The inset workspace: one rounded card the views live in */}
        <div className={`flex min-h-0 min-w-0 flex-1 flex-col ${isDesktop ? 'py-2 pr-2' : 'px-2'}`}>
          <main className="ha-workspace" data-workspace-surface>
            {/* Shown only for broken connectors or subscriptions that need a new sign-in */}
            <AnimatePresence>
              {!authRequired && actionableHealthAlerts.length > 0 && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={spring.fast}
                  data-health-strip
                  inert={barsCovered || undefined}
                  className="shrink-0 overflow-hidden border-b border-[var(--u-urgent-edge)] bg-[var(--u-urgent-soft)]"
                >
                  <div className="flex items-center justify-between gap-3 px-4 py-1.5 text-[12.5px] text-[var(--u-urgent-ink)]">
                    <div className="flex min-w-0 items-center gap-2">
                      <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
                      <span className="truncate">
                        {actionableHealthAlerts.length} connector or auth issue
                        {actionableHealthAlerts.length === 1 ? '' : 's'}: {actionableHealthAlerts.join(', ')}
                        {degradedOrUncheckedCount > 0
                          ? ` · ${degradedOrUncheckedCount} degraded or unchecked`
                          : ''}
                      </span>
                    </div>
                    <Button type="button" size="compact" variant="tertiary" onClick={() => setView('health')}>
                      Inspect
                    </Button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            <div className="min-h-0 flex-1 overflow-hidden">
            {authRequired && !lock ? (
              // Still loading until the server has said which of the two it is, so no wrong form flashes up.
              <AppBootSkeleton />
            ) : authRequired && !lock?.asksForToken ? (
              <div className="flex h-full items-center justify-center p-8">
                <NotLetIn
                  login={lock?.login ?? null}
                  onRetry={() => {
                    // Whoever was let in before may not be now, so the old inbox stays hidden until the answer.
                    setSnapshotRaw(null);
                    setAuthRequired(false);
                    setAuthNonce((n) => n + 1);
                  }}
                />
              </div>
            ) : authRequired ? (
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
                  <DuskLogo size={28} className="mb-3" />
                  <h2 className="font-display text-xl text-[var(--ink)]">Unlock {BRAND.name}</h2>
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
                    className="mt-4 w-full rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-3 py-2.5 text-sm text-[var(--ink)] focus:border-[var(--brand)] focus:outline-none disabled:opacity-60"
                  />
                  {error && <p className="mt-2 text-xs text-[var(--u-urgent-ink)]">{error}</p>}
                  <div className="mt-4">
                    <GlassActionButton
                      type="button"
                      onAction={authenticateUnlock}
                      sweep={{
                        from: 'center',
                        colors: dark
                          ? ['#1A1C1F', '#30333A', '#8FB2EA', '#6CC5D6']
                          : ['#F7F5F0', '#EAEEF7', '#3F5F9A', '#1F7A8C'],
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
                <div className="max-w-sm space-y-3 rounded-2xl border border-[var(--u-urgent-edge)] bg-[var(--u-urgent-soft)] p-6 text-sm text-[var(--u-urgent-ink)]">
                  <p>
                    {/incomplete or malformed/i.test(error)
                      ? `Could not load ${BRAND.name}: the server returned an unexpected response while starting up. Please retry.`
                      : /^HTTP\s*50[234]\b/i.test(error)
                        ? `${BRAND.name} is temporarily unavailable. Please retry in a moment.`
                        : /^HTTP\s*5\d\d\b/i.test(error)
                          ? `${BRAND.name} hit a temporary server error while loading. Please retry.`
                          : `Could not connect to ${BRAND.name}: ${error}`}
                  </p>
                  <div className="flex justify-center">
                    <Button
                      type="button"
                      size="compact"
                      variant="primary"
                      leadingIcon={RefreshCw}
                      data-retry-connection
                      onClick={() => {
                        setError(null);
                        setAuthNonce((n) => n + 1);
                      }}
                    >
                      Retry connection
                    </Button>
                  </div>
                </div>
              </div>
            ) : !snapshot ? (
              <AppBootSkeleton
                stalled={bootStalled && !away}
                onRetry={() => {
                  setBootStalled(false);
                  setError(null);
                  setAuthNonce((n) => n + 1);
                }}
              />
            ) : view !== 'health' && view !== 'settings' && areAllContextsHidden(snapshot) ? (
              <AllContextsHidden onOpenSettings={() => setView('settings')} />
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
                onOpenTidyingPlan={openTidyingPlan}
                onBusyChange={setInboxBusy}
                providerCatalog={providerCatalog}
                onRefreshCatalog={refreshProviderCatalog}
                connectorNudges={connectorNudges}
                onOpenComms={handleJumpToComms}
                onOpenConnectors={openConnectors}
                onCover={setBarsCovered}
              />
            ) : view === 'workstreams' ? (
              <ChunkErrorBoundary key="workstreams" label="Workstreams">
                <Suspense fallback={<ViewSkeleton view="workstreams" />}>
                  <WorkstreamsView
                    workspaceFilter={workspaceFilter}
                    contexts={snapshot.contextVisibility?.contexts}
                  />
                </Suspense>
              </ChunkErrorBoundary>
            ) : view === 'comms' ? (
              <ChunkErrorBoundary key="comms" label="Comms">
                <Suspense fallback={<ViewSkeleton view="comms" />}>
                  <CommsView
                    snapshot={snapshot}
                    workspaceFilter={workspaceFilter}
                    selectedId={selectedCommsId}
                    jumpRequest={commsJumpRequest}
                    onJumpHandled={() => setCommsJumpRequest(null)}
                    onSelectId={setSelectedCommsId}
                    onSnapshot={setSnapshot}
                    onBusyChange={setCommsBusy}
                    nowMs={clockMs}
                    offline={away !== null}
                    syncing={syncing}
                    onSync={() => void handleSync()}
                    onWorkspaceFilter={setWorkspaceFilter}
                    onOpenConnectors={openConnectors}
                    onLeave={() => setView('inbox')}
                    onCover={setBarsCovered}
                  />
                </Suspense>
              </ChunkErrorBoundary>
            ) : view === 'health' ? (
              <ChunkErrorBoundary key="health" label="Health">
                <Suspense fallback={<ViewSkeleton view="health" />}>
                  <HealthView
                    snapshot={snapshot}
                    workspaceFilter={workspaceFilter}
                    onSnapshot={setSnapshot}
                    onOpenSettings={() => setView('settings')}
                    onSyncNow={() => void handleSync()}
                    syncing={syncing}
                    onOpenActivity={() => setActivityOpen(true)}
                  />
                </Suspense>
              </ChunkErrorBoundary>
            ) : (
              <ChunkErrorBoundary key="settings" label="Settings">
                <Suspense fallback={<ViewSkeleton view="settings" />}>
                  <AutomationSettingsView
                    key={settingsSection}
                    initialSection={settingsSection}
                    focusTidyingPlan={settingsFocus === 'tidying-plan'}
                    snapshot={snapshot}
                    providerCatalogProfile={providerCatalogProfile}
                    onRefreshCatalog={refreshProviderCatalog}
                    onSnapshot={setSnapshot}
                    alerts={alerts}
                    onOpenHealth={() => setView('health')}
                    intro={
                      <OnboardingSettingsEntry
                        onReplay={onboarding.openPreview}
                        onRestart={() => void onboarding.restart()}
                      />
                    }
                  />
                </Suspense>
              </ChunkErrorBoundary>
            )}
            </div>
          </main>
        </div>

        {!isDesktop && !authRequired && (
          <nav
            aria-label="Primary navigation"
            data-tabbar
            inert={barsCovered || undefined}
            className="shrink-0 px-2 pt-1.5 pb-[max(6px,env(safe-area-inset-bottom))]"
          >
            <div ref={navRef} {...navHover.handlers} className="relative grid grid-cols-5 gap-1">
              <FluidHoverHighlight hover={navHover} className="rounded-xl" />
              {navItems('tab')}
            </div>
          </nav>
        )}
        </div>

        {snapshot && !authRequired && (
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
                <Suspense
                  fallback={
                    paletteOpen ? (
                      <ViewSkeleton
                        view="overlay"
                        label="Command Palette"
                        onCancel={() => {
                          setPaletteOpen(false);
                          setPaletteEverOpened(false);
                        }}
                      />
                    ) : null
                  }
                >
                  <CommandPalette
                    open={paletteOpen}
                    onClose={() => setPaletteOpen(false)}
                    snapshot={snapshot}
                    workspaceFilter={workspaceFilter}
                    onNavigate={setView}
                    onSelectCard={handleJumpToCard}
                    onSelectWorkstream={handleJumpToThread}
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
                <Suspense
                  fallback={
                    activityOpen ? (
                      <ViewSkeleton
                        view="drawer"
                        label="Activity Drawer"
                        onCancel={() => {
                          setActivityOpen(false);
                          setActivityEverOpened(false);
                        }}
                      />
                    ) : null
                  }
                >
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
                <Suspense
                  fallback={
                    newWorkstreamOpen ? (
                      <ViewSkeleton
                        view="modal"
                        label="New Workstream"
                        onCancel={() => {
                          setNewWorkstreamOpen(false);
                          setNewWorkstreamEverOpened(false);
                        }}
                      />
                    ) : null
                  }
                >
                  <NewWorkstreamModal
                    open={newWorkstreamOpen}
                    onClose={() => setNewWorkstreamOpen(false)}
                    snapshot={snapshot}
                    workspaceFilter={workspaceFilter}
                    providerCatalog={providerCatalog}
                    onRefreshCatalog={refreshProviderCatalog}
                    onSnapshot={setSnapshot}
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
                <Suspense
                  fallback={
                    shortcutsOpen ? (
                      <ViewSkeleton
                        view="modal"
                        label="Keyboard shortcuts"
                        onCancel={() => {
                          setShortcutsOpen(false);
                          setShortcutsEverOpened(false);
                        }}
                      />
                    ) : null
                  }
                >
                  <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
                </Suspense>
              </ChunkErrorBoundary>
            )}
            {onboarding.mode && (
              <ChunkErrorBoundary
                label={`${BRAND.name} setup`}
                inline
                onDismiss={() => onboarding.finish({ outcome: 'closed', state: null })}
              >
                <Suspense fallback={<div className="onb onb-overlay" aria-hidden="true" />}>
                  <OnboardingFlow
                    mode={onboarding.mode}
                    state={onboarding.state}
                    dark={dark}
                    onToggleTheme={toggleTheme}
                    onDone={handleOnboardingDone}
                    environments={onboardingSources.environments}
                    environmentSelection={onboardingSources.selection}
                    onEnvironmentsChange={onboardingSources.onEnvironmentsChange}
                    onSignInT3Connect={onboardingSources.onSignInT3Connect}
                    onDirectPair={onboardingSources.onDirectPair}
                    connectAvailable={onboardingSources.connectAvailable}
                    thisDevice={onboardingSources.thisDevice}
                    profileMessage={onboardingSources.profileMessage}
                    onConnectLocal={onboardingSources.onConnectLocal}
                    phoneAddress={phoneAddress(snapshot?.tailscaleUrl)}
                  />
                </Suspense>
              </ChunkErrorBoundary>
            )}
          </>
        )}
      </div>
      <AwayStrip hasState={Boolean(snapshot) && !authRequired} />
    </FluidProvider>
  );
}
export default App;
