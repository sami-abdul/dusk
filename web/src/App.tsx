import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
import { BRAND, brandPageTitle, conversationsIn, findCommsPerson, inGroup } from '@dusk/shared';
import { plainWords } from '@dusk/shared/markdown';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  ChartNoAxesGantt,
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
import { SignInPage } from '@/components/access/SignInPage';
import { AwayStrip } from '@/components/away/AwayStrip';
import { CardGlassToaster } from '@/components/CardGlassToaster';
import { NewCardNotices } from '@/components/NewCardNotices';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import type { CommsJump } from '@/components/comms/useAskedConversation';
import { DuskLogo } from '@/components/DuskLogo';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { FluidLabel } from '@/components/FluidLabel';
import { nextAskOf } from '@/components/inbox/card-actions';
import { T3Row, type RowTab } from '@/components/inside-t3/T3Row';
import { useAppInT3 } from '@/components/inside-t3/useAppInT3';
import { cardOfNotice } from '@/components/inside-t3/useT3Notices';
import { InboxView, type InboxJump } from '@/components/InboxView';
import { recallList, rememberList } from '@/components/inbox/queue-place';
import { syncUnsentGroups, useClosedCards } from '@/components/inbox/unsent';
import { AppBootSkeleton, SkeletonBone, ViewSkeleton } from '@/components/LoadingSkeleton';
import { OnboardingSettingsEntry } from '@/components/onboarding/OnboardingSettingsEntry';
import { PhoneReminder } from '@/components/onboarding/PhoneReminder';
import { MaintenanceButton } from '@/components/maintenance/MaintenanceButton';
import { MaintenanceChat } from '@/components/maintenance/MaintenanceChat';
import { TidyNowButton, type TidyNow } from '@/components/tidying/TidyNowButton';
import type { WorkJump } from '@/components/workstreams/useWorkJump';
import { useOnboardingController } from '@/components/onboarding/useOnboardingController';
import { useConnectorNudges } from '@/components/connectors/useConnectorNudges';
import { AllContextsHidden } from '@/components/settings/AllContextsHidden';
import { GlassCounter } from '@/components/liquid-glass/glass-counter';
import { GlassTabs } from '@/components/liquid-glass/glass-tabs';
import { toast } from '@/components/liquid-glass/glass-toast';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipGroup } from '@/components/ui/tooltip';
import { useFluidHover, useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { BACK, useBackLayer } from '@/hooks/useBackLayer';
import { useChosenInSight } from '@/hooks/useChosenInSight';
import { useDayClock } from '@/hooks/useDayClock';
import { useElementHeight } from '@/hooks/useElementHeight';
import { isFlowCard } from '@dusk/shared/flow';
import { useFlowCards } from '@/hooks/useFlowCards';
import { useFlowState } from '@/hooks/useFlowState';
import { useLock } from '@/hooks/useLock';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useFinger, useMediaQuery } from '@/hooks/useMediaQuery';
import { useRefusal } from '@/hooks/useRefusal';
import { useRenewedAlerts } from '@/hooks/useRenewedAlerts';
import { useT3Arrival } from '@/hooks/useT3Arrival';
import { ApiError, api, failureText, isValidDashboardSnapshot } from '@/lib/api';
import { useAgainWhenBack, useAway } from '@/lib/away';
import { noticesWithRoom, openAgain, openCardsWith, takeBackLast } from '@/lib/card-moves';
import { linkedCard } from '@/lib/card-request';
import { cardOfThread } from '@/lib/card-search';
import { followGroups, forgetEndedAnswers, preserveRetiredWorkspaceDrafts } from '@/lib/draft-store';
import { useRememberDusk } from '@/lib/dusk-about';
import {
  followDusk,
  notifyLiveSnapshot,
  notifyTimelineUpdated,
  SSE_HEARTBEAT_WATCHDOG_MS,
} from '@/lib/live-events';
import { FluidProvider } from '@/lib/fluid-provider';
import { newestState, noteState } from '@/lib/known-state';
import {
  addressOf, commsFromLocation, isSettingsPart, sectionFromLocation, settingsPlace, viewFromLocation, withoutParams, type CommsPlace, type SettingsPart,
  type SettingsPlace, type SettingsSectionId, type ViewId,
} from '@/lib/location-links';
import { KeyCaps } from '@/lib/key-cap';
import { cardKeysClaimed, decisionDigitsClaimed, isOverlayTarget, isTypingTarget } from '@/lib/key-scope';
import { isInsideT3, t3Draws, useT3Window } from '@/lib/inside-t3';
import { keysHere } from '@/lib/keys';
import { useNewestPage } from '@/lib/newest-page';
import {
  ensureShortcutGuardInstalled,
  isShortcutSuppressedAfterInvoluntaryBlur,
  modalDialogOpen,
} from '@/lib/shortcut-guard';
import {
  type BadgeTone,
  computeRailBadges,
  isSnapshotStale,
  needsYouBadgeTip,
} from '@/lib/badges';
import { HealthStrip } from '@/components/health/HealthStrip';
import { allGroupsLabel, areAllContextsHidden } from '@/lib/contexts-api';
import { resolveFilter, shownGroups } from '@/lib/groups';
import { lazyPart, loadAhead } from '@/lib/chunk-recovery';
import { closeChat, openChat, startSaying, useMaintenanceChat } from '@/lib/maintenance-chat';
import { follow, openThread, T3State } from '@/lib/open-in-t3';
import { catalogProfileOf, normalizeProviderCatalogPayload, pr11Api } from '@/lib/pr11-api';
import type { ProviderCatalogEntry } from '@/lib/pr11-types';
import { NoAnswerError } from '@/lib/reach';
import { followReplies, openConversationsWith } from '@/lib/comms-sending';
import { noteMachines, noteStarted, startSending } from '@/lib/sending';
import { laterSnapshot } from '@/lib/snapshot-order';
import { spring } from '@/lib/springs';
import { FLOW_CARDS, typedUnder } from '@/lib/finished-card';
import { flowThere } from '@/lib/flow-there';
import { useStillOpen } from '@/lib/still-open';
import { THEME_KEY, themeWords } from '@/lib/theme';
import { tidyNow, useTidying } from '@/lib/tidy-now';
import type { DashboardSnapshot, MaintenanceDoor, TimelineUpdatedEvent, Workstream } from '@/lib/types';
import { cn } from '@/lib/utils';

// Secondary views and dialogs load after the Inbox, which keeps its own bundle light
const WorkstreamsView = lazyPart(() =>
  import('@/components/WorkstreamsView').then((m) => ({ default: m.WorkstreamsView }))
);
const FlowPage = lazyPart(() => import('@/components/flow/FlowPage').then((m) => ({ default: m.FlowPage })), () => flowThere.is);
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

const onResize = (reader: () => void) => {
  window.addEventListener('resize', reader);
  return () => window.removeEventListener('resize', reader);
};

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
  badgeTip,
  tone,
  dot,
  stale,
  tight,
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
  badgeTip?: string;
  tone: BadgeTone;
  /** What a green dot stands for there. Left out while there is none. */
  dot?: string;
  stale: boolean;
  /** Six of them share the bar of a phone, so the count takes less room. */
  tight: boolean;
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
          aria-label={badgeTip ?? `${badge} waiting`}
          className={`z-10 inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full font-mono text-[10.5px] leading-none tabular-nums ${
            row ? 'relative' : tight ? 'absolute top-1 left-1/2 ml-2' : 'absolute top-1 left-1/2 ml-2.5'
          } ${BADGE_TONE_CLASS[tone]}`}
        >
          {badgeTip ? (
            <Tooltip content={badgeTip} side={row ? 'right' : 'top'}>
              <span className={`inline-flex h-full w-full items-center justify-center ${tight ? 'px-1' : 'px-1.5'}`}>
                <GlassCounter value={badge} follow />
              </span>
            </Tooltip>
          ) : (
            <span className={`inline-flex h-full w-full items-center justify-center ${tight ? 'px-1' : 'px-1.5'}`}>
              <GlassCounter value={badge} follow />
            </span>
          )}
        </motion.span>
      )}
      {dot && (
        <motion.span
          key="dot"
          initial={{ opacity: 0, scale: 0.4 }}
          animate={{ opacity: stale ? 0.5 : 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.4 }}
          transition={spring.fast}
          role="img"
          aria-label={dot}
          data-nav-dot
          className={`z-10 size-2 shrink-0 rounded-full bg-[var(--done)] ring-1 ring-[var(--ok)] ${row ? 'relative mr-[5px]' : 'absolute top-1.5 left-1/2 ml-2'}`}
        />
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
      className={`focus-ring-on-top relative flex min-w-0 transition-colors ${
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
        <span className="relative z-10 whitespace-nowrap">
          <FluidLabel active={active}>{shortLabel}</FluidLabel>
        </span>
      )}
      {counter}
    </button>
  );
}

export const BOOT_STALL_TIMEOUT_MS = 12_000;

/**
 * Whether a page has nothing to show because every group is hidden. What stands in no group is shown all the same, and
 * Workstreams lists the hidden groups itself.
 */
function hidesEverything(snapshot: DashboardSnapshot, view: ViewId): boolean {
  if (!areAllContextsHidden(snapshot)) return false;
  return (view === 'inbox' && snapshot.cards.length === 0) || (view === 'comms' && snapshot.comms.length === 0);
}

export function App() {
  const phone = usePhoneLayout();
  /** In the window of T3's desktop app, which has a side bar already and its own light and dark. */
  const inT3 = isInsideT3();
  const t3Window = useT3Window();
  /** On a phone the chat lies over everything, so whatever leads somewhere closes it. */
  const uncover = useCallback(() => { if (phone) closeChat(); }, [phone]);
  const [snapshot, setSnapshotRaw] = useState<DashboardSnapshot | null>(null);
  const hasSnapshotRef = useRef(false);
  hasSnapshotRef.current = snapshot !== null;
  const endedStartsRef = useRef<Set<string>>(new Set());
  const takeSnapshot = useCallback((next: DashboardSnapshot, isLive: boolean) => {
    if (isValidDashboardSnapshot(next)) setSnapshotRaw((shown) => laterSnapshot(shown, next, endedStartsRef.current, isLive));
  }, []);
  const setSnapshot = useCallback((next: DashboardSnapshot) => takeSnapshot(next, false), [takeSnapshot]);
  const [error, setError] = useState<string | null>(null);
  const [bootStalled, setBootStalled] = useState(false);
  // Any 401, also one of a background request, asks for a sign-in instead of leaving dead controls.
  const { refused: authRequired, leaving, waits, carryOn } = useRefusal(() => hasSnapshotRef.current);
  const lock = useLock(authRequired && !leaving);
  const [authNonce, setAuthNonce] = useState(0);
  const [chosenView, setView] = useState<ViewId>(() => viewFromLocation(window.location.search));
  const [opensOnFlow] = useState(chosenView === 'flow');
  const { flow, isAwaited: awaitsFlow } = useFlowState(snapshot, opensOnFlow && chosenView === 'flow');
  // Without a list Flow is not there, also for a link that leads to it
  const isWithoutFlow = chosenView === 'flow' && snapshot !== null && !flow && !awaitsFlow;
  const view = isWithoutFlow ? 'inbox' : chosenView;
  // A list that comes later than that leads nobody away from where they are by then
  useEffect(() => { if (isWithoutFlow) setView('inbox'); }, [isWithoutFlow]);
  // Settings opens on its first tab unless a link, such as a connector suggestion, names a section.
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>(() =>
    viewFromLocation(window.location.search) === 'settings' ? sectionFromLocation(window.location.search) ?? 'general' : 'general'
  );
  const [shownSection, setShownSection] = useState<SettingsSectionId>('general');
  // A link's `?view=`, `?tab=` and `?comms=` are read once. Left in the address, they would override every
  // later choice, such as a connector suggestion opening Settings on Connectors.
  useEffect(() => {
    const href = withoutParams(window.location.href, ['view', 'tab', 'comms', 'point']);
    if (href !== null) window.history.replaceState(window.history.state, '', href);
  }, []);
  // The part of Settings that a card, Health or Search asked for; cleared on leaving Settings.
  const [settingsFocus, setSettingsFocus] = useState<SettingsPart | null>(null);
  // Goes up each time one of them opens a place in Settings, so the page also goes there when it is open already.
  const [settingsVisit, setSettingsVisit] = useState(0);
  // The tool that a suggestion in the inbox or Health named, for Settings to open at its row.
  const [toolToConnect, setToolToConnect] = useState<string | null>(null);
  useEffect(() => {
    if (view !== 'settings') {
      setSettingsSection('general');
      setSettingsFocus(null);
      setSettingsVisit(0);
      setToolToConnect(null);
    }
  }, [view]);
  const openSettingsAt = useCallback((place: SettingsPlace, toolId: string | null = null) => {
    const part = isSettingsPart(place);
    setSettingsSection(part ? 'general' : place);
    setSettingsFocus(part ? place : null);
    setToolToConnect(toolId);
    setSettingsVisit((visits) => visits + 1);
    setView('settings');
    uncover();
  }, [uncover]);
  const openTidyingPlan = useCallback(() => openSettingsAt('tidying-plan'), [openSettingsAt]);
  const openConnectors = useCallback((toolId: string | null) => openSettingsAt('connectors', toolId), [openSettingsAt]);
  const [providerCatalog, setProviderCatalog] = useState<ProviderCatalogEntry[]>([]);
  // The T3 profile the catalog was read under, so Settings can tell when its plans are out of date.
  const [providerCatalogProfile, setProviderCatalogProfile] = useState<string | null>(null);
  // One of the groups of Workstreams, or all of them. A link opens its card in whichever it is. A reload comes back to the last one.
  const [selectedWorkspace, setWorkspaceFilter] = useState(() =>
    new URLSearchParams(window.location.search).has('card') ? 'all' : (recallList().workspace ?? 'all')
  );
  useEffect(() => rememberList({ workspace: selectedWorkspace }), [selectedWorkspace]);
  // Derive the effective filter before children render so they never see a transient empty queue.
  const workspaceFilter = resolveFilter(selectedWorkspace, snapshot);
  const previousSnapshot = useRef<DashboardSnapshot | null>(null);
  useLayoutEffect(() => {
    if (snapshot && previousSnapshot.current) preserveRetiredWorkspaceDrafts(previousSnapshot.current, snapshot);
    if (snapshot) forgetEndedAnswers(snapshot);
    previousSnapshot.current = snapshot;
    if (selectedWorkspace !== workspaceFilter) setWorkspaceFilter(workspaceFilter);
  }, [snapshot, selectedWorkspace, workspaceFilter]);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('card');
  });
  const [jumpRequest, setJumpRequest] = useState<InboxJump | null>(() => {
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
  const [linkedComms] = useState(() => commsFromLocation(window.location.search));
  const [selectedCommsId, setSelectedCommsId] = useState(linkedComms.itemId);
  const [commsJumpRequest, setCommsJumpRequest] = useState<CommsJump | null>(() =>
    linkedComms.itemId ? { commsId: linkedComms.itemId, tab: linkedComms.tab, nonce: 1 } : null
  );
  const [workJump, setWorkJump] = useState<WorkJump['jump']>(null);
  /** The card that Undo brought back while Workstreams showed. */
  const [wantedAsk, setWantedAsk] = useState<string | null>(null);
  const handleAskOpened = useCallback(() => setWantedAsk(null), []);
  /** What Comms shows, for a page that is loaded anew. At first it is what the link names. */
  const commsPlace = useRef(linkedComms);
  const noteCommsPlace = useCallback((place: CommsPlace) => { commsPlace.current = place; }, []);
  const [syncing, setSyncing] = useState(false);
  const [sseDisconnected, setSseDisconnected] = useState(false);
  // On a phone an open card or conversation lies over the top bar and the tab bar
  const [barsCovered, setBarsCovered] = useState(false);
  const [cardShown, setCardShown] = useState(false);
  // Whether Dusk answers at all. When it does again, everything is loaded anew.
  const away = useAway();
  useRememberDusk(snapshot?.hostName, snapshot?.serverBootId);
  const loaded = Boolean(snapshot);
  const isFlowThere = Boolean(flow);
  useEffect(() => {
    if (!loaded) return;
    flowThere.is = isFlowThere;
    const timer = setTimeout(() => void loadAhead(), LOAD_AHEAD_MS);
    return () => clearTimeout(timer);
  }, [loaded, isFlowThere]);
  useAgainWhenBack(true, () => void (loaded && loadAhead()));
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [newWorkstreamOpen, setNewWorkstreamOpen] = useState(false);
  useLayoutEffect(() => {
    // A window that is open goes on writing where it began. Its text follows once it is closed.
    if (snapshot && !newWorkstreamOpen) followGroups(snapshot);
  }, [snapshot, newWorkstreamOpen]);
  useLayoutEffect(() => {
    if (snapshot) syncUnsentGroups(snapshot.cards);
  }, [snapshot]);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [inboxBusy, setInboxBusy] = useState(false);
  const [commsBusy, setCommsBusy] = useState(false);
  // Keep overlays unmounted until first open (lazy chunk), then mounted so AnimatePresence exit springs play
  const [paletteEverOpened, setPaletteEverOpened] = useState(false);
  const [activityEverOpened, setActivityEverOpened] = useState(false);
  const [newWorkstreamEverOpened, setNewWorkstreamEverOpened] = useState(false);
  const [shortcutsEverOpened, setShortcutsEverOpened] = useState(false);

  const letIn = Boolean(snapshot) && !authRequired;
  // An answered card closes in the same moment as its message leaves the browser, so it never looks open again.
  useEffect(() => (letIn ? startSending((next) => flushSync(() => setSnapshot(next))) : undefined), [letIn, setSnapshot]);
  useEffect(() => {
    noteMachines(snapshot?.cards ?? []);
    noteStarted(snapshot?.cards ?? []);
  }, [snapshot?.cards]);
  // Here and not in Comms, because a reply goes out also while the person looks at something else.
  useEffect(() => (letIn && snapshot ? followReplies(snapshot.comms, setSnapshot) : undefined), [letIn, snapshot, setSnapshot]);
  /** A question opens in Needs you while that is on the screen and has its card, and else on the page of Flow. */
  const openQuestion = useRef<(fields: readonly string[]) => void>(() => undefined);
  // Also away from Flow somebody hears that an answer of theirs did not get through
  const [wantedQuestion, setWantedQuestion] = useState<{ fields: readonly string[] } | { point: string } | null>(() => {
    const point = opensOnFlow && new URLSearchParams(window.location.search).get('point');
    return point ? { point } : null;
  });
  useEffect(() => {
    if (!letIn || !flow) return;
    let stop: (() => void) | null = null;
    let left = false;
    void import('@/lib/flow-sending').then(({ followAnswers, openQuestionsWith }) => {
      if (left) return;
      openQuestionsWith((fields) => openQuestion.current(fields));
      stop = followAnswers(flow);
    }, () => undefined);
    return () => {
      left = true;
      stop?.();
    };
  }, [letIn, flow]);
  useEffect(() => { if (view !== 'flow') setWantedQuestion(null); }, [view]);
  useEffect(() => (letIn ? startSaying() : undefined), [letIn]);
  // The Inbox and the panel of a workstream keep a card that the person's own words closed for as long as they are at it.
  const inboxSnapshot = useFlowCards(useStillOpen(snapshot, setSnapshot), flow);
  useClosedCards(letIn ? inboxSnapshot : null, !sseDisconnected);
  // Runs again once the connection is back, because a restarted server may let the same browser in as somebody else.
  const alerts = useRenewedAlerts(letIn && !sseDisconnected && !inT3 ? (snapshot?.pushStatus.vapidPublicKey ?? null) : null);
  // Setup opens on its own only for a brand-new install, or as a replay with ?onboarding=1.
  const onboarding = useOnboardingController({ enabled: letIn });
  const onboardingOpen = onboarding.mode !== null;
  useT3Arrival(snapshot?.t3, onboardingOpen);
  // Suggestions to connect a tool an inbox card mentions (Phase 4), loaded while cards can be open.
  const connectorNudges = useConnectorNudges(
    letIn && (view === 'inbox' || view === 'workstreams'),
    snapshot?.health ?? NO_HEALTH
  );

  const chatOpen = useMaintenanceChat((chat) => chat.open) && letIn;
  const windowOpen = letIn && (paletteOpen || activityOpen || newWorkstreamOpen || shortcutsOpen || onboardingOpen);
  // The chat lies beside the work on a computer, which stays in use. On a phone it covers all of it.
  const anyOverlayOpen = windowOpen || (chatOpen && phone);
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
  const [ownDark, setDark] = useState(() => {
    if (themeQueryOverride === 'dark') return true;
    if (themeQueryOverride === 'light') return false;
    try {
      // Soft Light is the default. Dark applies only once the operator has chosen it.
      return localStorage.getItem(THEME_KEY) === 'dark';
    } catch {
      return false;
    }
  });
  // T3's desktop app has the browser prefer its own light or dark, so also one that says nothing is followed.
  const preferDark = useMediaQuery('(prefers-color-scheme: dark)');
  const dark = inT3 ? t3Window.dark ?? preferDark : ownDark;

  // Before the page is drawn, so that it does not go over in two steps.
  useLayoutEffect(() => {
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

  const closeWindows = useCallback(() => {
    setPaletteOpen(false);
    setActivityOpen(false);
    setShortcutsOpen(false);
    setNewWorkstreamOpen(false);
  }, []);
  // The back gesture, and the browser's back button, close what is open, then go to the inbox, and leave only from there.
  useBackLayer(BACK.window, paletteOpen || activityOpen || shortcutsOpen || newWorkstreamOpen, closeWindows);
  useBackLayer(BACK.view, view !== 'inbox' && !authRequired, () => setView('inbox'));

  // Clear any pending overlays and toasts whenever authentication lock activates.
  useEffect(() => {
    if (!authRequired) return;
    closeWindows();
    toast.dismiss();
  }, [authRequired, closeWindows]);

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

  useAgainWhenBack(true, refreshProviderCatalog);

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

    const loadSnapshot = (comes: () => void, signal: AbortSignal) =>
      api
        .getSnapshot(signal, comes)
        .then((snap) => {
          if (active) {
            markSnapshotDelivered();
            setSnapshot(snap);
            notifyLiveSnapshot(snap);
            setError(null);
          }
        })
        .catch((err) => {
          if (!active) return;
          if (err instanceof DOMException && err.name === 'AbortError') return;
          if (err instanceof ApiError && err.status === 401) {
            markSnapshotDelivered();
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

    const stopSse = followDusk({
      url: '/api/events',
      watchdogMs: SSE_HEARTBEAT_WATCHDOG_MS,
      knownState: newestState,
      onFetchSnapshot: loadSnapshot,
      onDisconnectedChange: (disconnected) => {
        if (active) setSseDisconnected(disconnected);
      },
      onActivity: () => {
        receivedSse = true;
      },
      onState: (next) => {
        if (!active) return false;
        if (!isValidDashboardSnapshot(next)) {
          // What is on the page stays, and it says that it connects again.
          setSseDisconnected(true);
          return false;
        }
        const firstSse = !receivedSse;
        receivedSse = true;
        markSnapshotDelivered();
        noteState(next, true);
        takeSnapshot(next, true);
        notifyLiveSnapshot(next);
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
      if (bootStallTimer !== null) window.clearTimeout(bootStallTimer);
      stopSse();
    };
  }, [authNonce, authRequired, setSnapshot, takeSnapshot, refreshProviderCatalog]);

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
          uncover();
        }
      } catch {
        // ignore invalid URL
      }
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [uncover]);

  // Global shortcuts outside inputs: Cmd+K palette, ? shortcuts guide, Z undo, T chat, and 1-6 view switching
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
      // Undo works with and without the modifier it has in other apps.
      const undo = e.key.toLowerCase() === 'z' && !e.altKey && !e.shiftKey;
      if (!undo && (e.metaKey || e.ctrlKey || e.altKey)) return;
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
      if (isOverlayTarget(target) || target?.closest('[role="slider"]')) return;
      if (undo) {
        // The Workstreams page took its own last change back with this press
        if (e.defaultPrevented) return;
        // Workstreams has cards too. Outside an open card, Z and Cmd+Z take a card back only while its notice shows.
        const withCards = view === 'inbox' || (view === 'workstreams' && cardKeysClaimed());
        if (e.repeat || takeBackLast(withCards)) e.preventDefault();
        return;
      }
      if (e.key.toLowerCase() === 't') {
        e.preventDefault();
        // Open already, it takes the caret back into its box
        if (!e.repeat) openChat();
        return;
      }
      if (((view === 'inbox' || view === 'workstreams') && inboxBusy) || (view === 'comms' && commsBusy)) return;
      // On a card with several open decisions the digits pick a decision, not a view.
      if (decisionDigitsClaimed()) return;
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
      } else if (e.key === '6' && isFlowThere) {
        // The last one, so that no other key changes its meaning when a list comes or goes
        e.preventDefault();
        setView('flow');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    authRequired,
    snapshot,
    isFlowThere,
    view,
    inboxBusy,
    commsBusy,
    paletteOpen,
    activityOpen,
    newWorkstreamOpen,
    shortcutsOpen,
    onboardingOpen,
  ]);

  /** Reads every source again. `quiet` is for a page that shows by itself that it is new. */
  const handleSync = useCallback(async (quiet = false) => {
    setSyncing(true);
    try {
      const snap = await api.syncNow({ everything: true });
      setSnapshot(snap);
      refreshProviderCatalog(true);
      if (!quiet) toast.success('Checked everything again');
    } catch (err) {
      toast.error('Could not check again', { description: failureText(err) });
    } finally {
      setSyncing(false);
    }
  }, [setSnapshot, refreshProviderCatalog]);

  const handleJumpToCard = useCallback(
    (cardId: string, question?: number) => {
      if (snapshot) {
        const card = linkedCard(snapshot.cards, cardId);
        if (card && !inGroup(card, workspaceFilter)) setWorkspaceFilter('all');
      }
      setView('inbox');
      setSelectedCardId(cardId);
      setJumpRequest({ cardId, question, nonce: Date.now() });
      uncover();
    },
    [snapshot, workspaceFilter, uncover]
  );

  const openFromNotice = useCallback((cardId: string, question?: number) => {
    // A press in a notice leaves the focus where it was, for example in the reply of the card that goes
    // now. The keys would then wait for the rest of a sentence that nobody is writing.
    const field = document.activeElement;
    if (isTypingTarget(field)) (field as HTMLElement).blur();
    // What the notice tells of went along to the newer ask of its thread.
    const card = snapshot?.cards.find(({ id }) => id === cardId);
    const next = card && nextAskOf(card, snapshot!.cards)?.id;
    // The place of a question is that on its own card.
    handleJumpToCard(next ?? cardId, next && next !== cardId ? undefined : question);
  }, [snapshot, handleJumpToCard]);

  useEffect(() => {
    openQuestion.current = (fields) => {
      const card = view === 'inbox' && fields.length === 1 ? snapshot?.cards.find((card) => isFlowCard(card) && typedUnder(card) === FLOW_CARDS + fields[0]) : undefined;
      if (card) return openFromNotice(card.id);
      setWantedQuestion({ fields });
      setView('flow');
      uncover();
    };
  }, [view, snapshot, openFromNotice, uncover]);

  // Undo opens the card it brings back, but never at the cost of a selection, a file that waits to be
  // sent or another screen. The notice names the card, and a press on the name opens it from anywhere.
  useEffect(() => openCardsWith((cardId, question) => {
    if (inboxBusy) return;
    if (view === 'inbox') openFromNotice(cardId, question);
    else if (view === 'workstreams') setWantedAsk(cardId);
  }), [view, inboxBusy, openFromNotice]);

  const handleJumpToThread = useCallback(
    (ws: Workstream) => {
      const card = cardOfThread(snapshot?.cards ?? [], ws.threadId);
      if (card) return handleJumpToCard(card.id);
      const { link, place } = openThread(ws.threadLink, snapshot?.t3);
      if (!link) {
        const why = place ? `It is in ${place}.` : 'It has no link to T3, and none of the cards listed here is from it.';
        return void toast.error('This thread cannot be opened from here', { description: why });
      }
      follow(link);
      toast('Opening in T3', { description: `“${plainWords(ws.title)}”` });
    },
    [snapshot, handleJumpToCard]
  );

  const handleJumpToComms = useCallback(
    (commsId: string, tab?: CommsJump['tab']) => {
      if (snapshot) {
        const person = findCommsPerson(snapshot.people ?? [], commsId)?.person;
        const item = snapshot.comms.find((c) => c.id === commsId);
        const listed = person ? conversationsIn(person, workspaceFilter).length > 0 : !item || inGroup(item, workspaceFilter);
        if (!listed) setWorkspaceFilter('all');
      }
      setSelectedCommsId(commsId);
      setCommsJumpRequest({ commsId, tab, nonce: Date.now() });
      setView('comms');
      uncover();
    },
    [snapshot, workspaceFilter, uncover]
  );

  // Undo and what went wrong with a reply lead to its conversation, unless that is in front already.
  useEffect(() => openConversationsWith((commsId) => {
    if (commsPlace.current.itemId !== commsId) handleJumpToComms(commsId, 'waiting_on_you');
  }), [handleJumpToComms]);

  const handleUndoComms = useCallback(
    async (commsId: string) => {
      const item = snapshot?.comms.find((c) => c.id === commsId);
      if (!item) return;
      try {
        const res = await api.confirmComms(item.id, 'undismiss', undefined, {
          expectedEventId: item.sourceMessageId ?? null,
          expectedLastInboundAt: item.lastInboundAt ?? item.lastActivityAt ?? item.createdAt ?? null,
        });
        setSnapshot(res.snapshot);
      } catch (err) {
        toast.error('Could not undo', {
          description: err instanceof Error ? err.message : 'Please try again.',
        });
      }
    },
    [snapshot]
  );

  const handleJumpToWork = useCallback((id: string, kind?: 'group') => {
    setWorkJump({ id, kind });
    setView('workstreams');
    uncover();
  }, [uncover]);
  const handleWorkJumped = useCallback(() => setWorkJump(null), []);
  // Whoever left before the page was there does not land on it the next time
  useEffect(() => {
    if (view === 'workstreams') return;
    setWorkJump(null);
    setWantedAsk(null);
  }, [view]);

  /** Where a line or a button in the chat leads. */
  const openDoor = useCallback((to: MaintenanceDoor) => {
    if (to.kind === 'card') handleJumpToCard(to.id);
    else if (to.kind === 'comms') handleJumpToComms(to.id);
    else if (to.kind === 'settings') openSettingsAt(settingsPlace(to.id));
    else if (to.kind === 'group') handleJumpToWork(to.id, 'group');
    // A repository or project stands in the workstream that holds it
    else if (to.kind === 'workstream' || to.kind === 'place') handleJumpToWork(to.kind === 'place' ? to.within ?? to.id : to.id);
  }, [handleJumpToCard, handleJumpToComms, handleJumpToWork, openSettingsAt]);

  const navRef = useRef<HTMLDivElement>(null);
  const navHover = useFluidHover(navRef, { axis: 'y' });

  /** The groups to choose from. None while there is only one, which shows everything anyway. */
  const groupTabs = useMemo(() => {
    const all = { value: 'all', label: allGroupsLabel(snapshot) };
    if (!snapshot) return [all];
    const groups = shownGroups(snapshot);
    return groups.length < 2 ? [] : [all, ...groups.map(({ contextId, label }) => ({ value: contextId, label }))];
  }, [snapshot]);
  const groupRow = useChosenInSight(groupTabs.find(({ value }) => value === workspaceFilter)?.value, groupTabs);

  const clockMs = useDayClock();

  const railBadges = useMemo(
    () => computeRailBadges(inboxSnapshot, workspaceFilter, clockMs),
    [inboxSnapshot, workspaceFilter, clockMs]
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

  const isDesktop = useIsDesktop() || inT3;
  const takeNewest = useNewestPage(inboxBusy || commsBusy, authRequired, () =>
    addressOf(window.location.search, view, shownSection, commsPlace.current)
  );
  const [sidebarFoot, sidebarFootHeight] = useElementHeight();
  const [notice, noticeHeight] = useElementHeight();
  // What a pile of notices takes up once a person opens it: 54 px for its two buttons, and 34 px of
  // edges and gap with each notice.
  const windowHeight = useSyncExternalStore(onResize, () => window.innerHeight);
  const noticesThatFit = Math.floor((windowHeight - sidebarFootHeight - 54) / (noticeHeight + 34));
  const noticesAtOnce = phone ? 3 : Math.min(3, Math.max(1, noticesThatFit));
  useEffect(() => noticesWithRoom(noticesAtOnce), [noticesAtOnce]);
  const touch = useFinger();
  const NAV_ITEMS: {
    id: ViewId;
    label: string;
    shortLabel: string;
    icon: typeof Inbox;
    badge?: keyof typeof railBadges;
  }[] = [
    { id: 'inbox', label: 'Needs you', shortLabel: 'Needs you', icon: Inbox, badge: 'inbox' },
    ...(flow ? [{ id: 'flow' as const, label: 'Flow', shortLabel: 'Flow', icon: ChartNoAxesGantt }] : []),
    { id: 'workstreams', label: 'Workstreams', shortLabel: 'Streams', icon: Activity },
    { id: 'comms', label: 'Comms', shortLabel: 'Comms', icon: MessageSquare, badge: 'comms' },
    { id: 'health', label: 'Health', shortLabel: 'Health', icon: Server, badge: 'health' },
    { id: 'settings', label: 'Settings', shortLabel: 'Settings', icon: Settings },
  ];
  const navItems = (layout: 'row' | 'tab') =>
    NAV_ITEMS.map((item, index) => {
      const count = item.badge ? railBadges[item.badge].count : 0;
      const badgeTip = item.id === 'inbox' ? needsYouBadgeTip(count) : undefined;
      return (
        <NavItem
          key={item.id}
          id={item.id}
          index={index}
          layout={layout}
          active={view === item.id}
          label={item.label}
          shortLabel={item.shortLabel}
          badge={count}
          badgeTip={badgeTip}
          tone={item.badge ? railBadges[item.badge].tone : 'cobalt'}
          dot={item.id === 'workstreams' && snapshot?.workDone ? 'Something is done' : undefined}
          stale={badgesStale}
          tight={layout === 'tab' && NAV_ITEMS.length > 5}
          icon={item.icon}
          registerItem={navHover.registerItem}
          onClick={() => setView(item.id)}
        />
      );
    });
  const rowTabs = NAV_ITEMS.map(({ id, label, badge }): RowTab => {
    const { count, tone } = badge ? railBadges[badge] : { count: 0, tone: 'cobalt' as const };
    return {
      id, name: label, count, here: view === id, badge: BADGE_TONE_CLASS[tone], tip: id === 'inbox' ? needsYouBadgeTip(count) : undefined,
      dot: id === 'workstreams' && snapshot?.workDone ? 'Something is done' : undefined,
    };
  });
  const goTo = (id: string) => {
    const place = NAV_ITEMS.find((item) => item.id === id);
    if (place) setView(place.id);
  };
  useAppInT3({
    count: railBadges.inbox.count,
    // Out of sight the page does not ask whether the server is there, but the lost connection says so.
    away: away !== null || sseDisconnected,
    places: letIn && !onboardingOpen ? rowTabs : null,
    onPress: (press) => {
      closeWindows();
      if ('go' in press) goTo(press.go);
      else if (snapshot) {
        const card = cardOfNotice(snapshot, press.open);
        openFromNotice(card, card === press.open ? press.question : undefined);
      }
    },
  });
  const reconnecting = sseDisconnected && !away && !authRequired;
  const cardInView = view === 'inbox' && cardShown && !(chatOpen && phone) ? selectedCardId : null;
  const brand = (
    <span className="flex min-w-0 items-center gap-2">
      <span className="flex size-6 shrink-0 items-center justify-center">
        <DuskLogo />
      </span>
      <span className={cn('truncate text-[14px] leading-none text-[var(--ink)] max-[379px]:hidden', reconnecting && 'max-sm:hidden')} style={{ fontVariationSettings: '"wght" 620' }}>
        {BRAND.name}
      </span>
      {reconnecting && (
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
  // What the server said last counts only while it can still say that a run has ended.
  const tidying = useTidying(Boolean(snapshot?.tidying) && !sseDisconnected);
  const tidyNowButton: TidyNow = { tidying, onClick: () => void tidyNow({ show: setSnapshot, openSettings: openSettingsAt }) };
  const utilities = (
    <TooltipGroup>
      {!authRequired && (
        <>
          {/* A phone has no room for it next to "Reconnecting", and no run starts then. A narrow one has none for the check either. */}
          {!isDesktop && <TidyNowButton {...tidyNowButton} iconOnly variant="ghost" className={cn(reconnecting && 'max-sm:hidden')} data-tidy-now />}
          {!isDesktop && <MaintenanceButton variant="ghost" />}
          <Tooltip content="Recent activity">
            <Button type="button" size="icon-compact" variant="ghost" aria-label="Recent activity" onClick={() => setActivityOpen(true)}>
              <History />
            </Button>
          </Tooltip>
          <Tooltip content="Check everything now">
            <Button type="button" size="icon-compact" variant="ghost" aria-label="Check everything now" className={cn(reconnecting && 'max-[379px]:hidden')} disabled={syncing} onClick={() => void handleSync()}>
              <RefreshCw className={syncing ? 'motion-safe:animate-spin' : ''} />
            </Button>
          </Tooltip>
        </>
      )}
      {!inT3 && (
        <Tooltip content={themeWords(dark)}>
          <Button type="button" size="icon-compact" variant="ghost" aria-label={themeWords(dark)} data-theme-toggle onClick={toggleTheme}>
            {dark ? <Sun /> : <Moon />}
          </Button>
        </Tooltip>
      )}
      {!authRequired && !touch && (
        <Tooltip content="Keyboard shortcuts" shortcut="?">
          <Button type="button" size="icon-compact" variant="ghost" aria-label="Keyboard shortcuts" onClick={() => setShortcutsOpen(true)}>
            <Keyboard />
          </Button>
        </Tooltip>
      )}
    </TooltipGroup>
  );

  return (
    <T3State.Provider value={snapshot?.t3}><FluidProvider>
      <div data-shell className="ha-shell h-dvh flex-col overflow-hidden text-[var(--ink)] md:flex-row">
        {/* Notices leave the work in view. On a computer they stand in the sidebar, right above its
            foot and as wide as its rows. On a phone they stand over the title bar, or under the head
            of a card that covers the phone. In T3's window, which has no sidebar of ours, they stand
            at the top right. Hidden while locked. */}
        {!authRequired && (
          <CardGlassToaster
            side={phone || inT3 ? 'top' : 'bottom'}
            align={phone ? 'center' : inT3 ? 'end' : 'start'}
            // 10 px is the room the sidebar keeps free around its rows.
            offset={phone ? (barsCovered || chatOpen ? 68 : undefined) : sidebarFootHeight + 10}
            // A turned device moves them from the top to the bottom. Without `top-auto` the browser's
            // own rule for a popover would hold them at the top. The sidebar is as wide with a larger
            // font, so they are too.
            className={phone ? undefined : inT3 ? cn('t3-notices', view === 'comms' && 't3-notices-low', view === 'flow' && 't3-notices-panel', chatOpen && 't3-notices-beside') : 'top-auto! start-[10px]! w-[216px]!'}
            maxVisible={noticesAtOnce}
            frontRef={notice}
            onJumpToCard={openFromNotice}
            openCardId={cardInView}
          />
        )}
        {!authRequired && (
          <NewCardNotices snapshot={snapshot} phone={phone || inT3} covered={onboardingOpen} openCardId={cardInView} tallHead={view === 'comms'} chatOpen={chatOpen} onOpen={openFromNotice} />
        )}

        <div
          ref={appLayoutRef}
          data-app-layout
          inert={anyOverlayOpen || undefined}
          className={cn('flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]', !inT3 && 'md:flex-row')}
        >
        {inT3 ? !authRequired && (
          <T3Row
            tabs={t3Window.settled && !t3Draws('places') ? rowTabs : null}
            onGo={goTo}
            groups={groupTabs}
            chosenGroup={workspaceFilter}
            onGroup={setWorkspaceFilter}
            reconnecting={reconnecting}
            onSearch={() => setPaletteOpen(true)}
            tidyNow={tidyNowButton}
            small={utilities}
            touch={touch}
            phone={{ show: onboarding.showPill, onDismiss: onboarding.dismissPill }}
            inert={barsCovered}
          />
        ) : isDesktop ? (
          /* Fog sidebar: brand, search, the four destinations, the groups, utilities */
          <aside aria-label="Sidebar" data-sidebar inert={barsCovered || undefined} className="flex w-[236px] shrink-0 flex-col px-2.5 pt-[max(12px,var(--edge-top,env(safe-area-inset-top)))] pb-[max(10px,env(safe-area-inset-bottom))]">
            <div className="flex h-8 shrink-0 items-center px-1.5">{brand}</div>

            {!authRequired && (
              <>
                <button
                  type="button"
                  onClick={() => setPaletteOpen(true)}
                  data-open-palette
                  className="mt-3 flex h-8 w-full shrink-0 items-center gap-2 rounded-lg border border-[var(--hairline)] bg-[var(--surface-raised)] px-2.5 text-[12.5px] text-[var(--ink-tertiary)] outline-none transition-colors hover:border-[var(--hairline-strong)] hover:text-[var(--ink-secondary)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
                >
                  <Search className="size-3.5 shrink-0" aria-hidden />
                  <span className="flex-1 text-left">Search</span>
                  {!touch && <KeyCaps keys={keysHere('⌘K')} />}
                </button>

                {/* With enough room only the groups scroll. In a low window all of these rows do, so a
                    notice covers none of them. */}
                <div data-sidebar-rows className="mt-3 flex min-h-10 grow shrink-[99] flex-col overflow-y-auto">
                  <nav aria-label="Primary navigation" className="shrink-0">
                    <div ref={navRef} {...navHover.handlers} className="relative flex flex-col gap-0.5">
                      <FluidHoverHighlight hover={navHover} className="rounded-lg" />
                      {navItems('row')}
                    </div>
                  </nav>

                  <div hidden={groupTabs.length === 0} className="mt-5 min-h-16 grow basis-16 overflow-y-auto">
                    <div className="px-2 pb-1 text-[11px] leading-[16px] text-[var(--ink-tertiary)]" style={{ fontVariationSettings: '"wght" 560' }}>
                      Groups
                    </div>
                    <div role="radiogroup" aria-label="Groups" className="flex flex-col gap-0.5">
                      {groupTabs.map((tab) => {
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
                </div>
              </>
            )}

            {/* The rows end above a notice, so each can still be reached. 54 px are the notice's own edges,
                two older ones behind it and a gap. Once the rows are down to one, this room gives way too,
                so the foot stays in view. */}
            {!phone && noticeHeight > 0 && <div aria-hidden style={{ flexBasis: noticeHeight + 54 }} />}

            <div ref={sidebarFoot} className="mt-auto pt-3">
              {!authRequired && (
                <div className="px-0.5 pb-2.5 empty:hidden">
                  <PhoneReminder show={onboarding.showPill && !phone} onDismiss={onboarding.dismissPill} />
                </div>
              )}
              {!authRequired && (
                <div className="mb-2 flex gap-1.5">
                  <TidyNowButton {...tidyNowButton} variant="secondary" className="h-8 min-w-0 flex-1" data-tidy-now />
                  <MaintenanceButton variant="secondary" className="size-8" />
                </div>
              )}
              <div className="flex items-center justify-between gap-1 px-0.5">{utilities}</div>
            </div>
          </aside>
        ) : (
          /* Phone: a slim top bar, the groups under it, the tab bar at the foot */
          <header data-topbar inert={barsCovered || undefined} className="shrink-0 px-2.5 pt-[max(8px,var(--edge-top,env(safe-area-inset-top)))] pb-1.5">
            <div className="flex min-h-8 items-center justify-between gap-2 px-1">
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
            {/* Flow has everything of its list, whatever the group */}
            {!authRequired && groupTabs.length > 0 && view !== 'flow' && (
              <div ref={groupRow} className="scrollbar-hide -mx-2.5 mt-1.5 overflow-x-auto px-2.5 motion-safe:scroll-smooth">
                <GlassTabs
                  aria-label="Groups"
                  size={touch ? 'lg' : 'sm'}
                  value={workspaceFilter}
                  onValueChange={setWorkspaceFilter}
                  options={groupTabs}
                />
              </div>
            )}
          </header>
        )}

        {/* The inset workspace: one rounded card the views live in */}
        <div className={`flex min-h-0 min-w-0 flex-1 flex-col ${inT3 ? '' : isDesktop ? 'pt-[max(8px,var(--edge-top,env(safe-area-inset-top)))] pr-2 pb-[max(8px,env(safe-area-inset-bottom))]' : cn('px-2', authRequired && 'pb-[env(safe-area-inset-bottom)]')}`}>
          <main className="ha-workspace" data-workspace-surface>
            <HealthStrip
              snapshot={snapshot}
              hidden={authRequired || view === 'health'}
              inert={barsCovered || undefined}
              onOpen={() => setView('health')}
            />

            <div className="min-h-0 flex-1 overflow-hidden">
            {authRequired && !lock ? (
              // Still loading until the server has said which of the two it is, so no wrong page flashes up.
              <AppBootSkeleton />
            ) : authRequired ? (
              <SignInPage
                lock={lock!}
                waits={waits}
                dark={dark}
                onSignedIn={carryOn}
                onRetry={carryOn}
              />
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
            ) : hidesEverything(snapshot, view) ? (
              <AllContextsHidden onOpenSettings={() => openSettingsAt('groups')} />
            ) : view === 'inbox' ? (
              <ChunkErrorBoundary key="inbox" label="Inbox" resetKey={`${selectedCardId} ${jumpRequest?.nonce}`}>
                <InboxView
                  snapshot={inboxSnapshot ?? snapshot}
                  flow={flow}
                  workspaceFilter={workspaceFilter}
                  selectedCardId={selectedCardId}
                  jumpRequest={jumpRequest}
                  onJumpHandled={() => setJumpRequest(null)}
                  paletteOpen={paletteOpen || activityOpen || newWorkstreamOpen || shortcutsOpen}
                  onSelectCard={setSelectedCardId}
                  onJumpToCard={handleJumpToCard}
                  onSnapshot={setSnapshot}
                  onOpenHealth={() => setView('health')}
                  onOpenTidyingPlan={openTidyingPlan}
                  onBusyChange={setInboxBusy}
                  providerCatalog={providerCatalog}
                  onRefreshCatalog={refreshProviderCatalog}
                  connectorNudges={connectorNudges}
                  onOpenComms={handleJumpToComms}
                  onOpenConnectors={openConnectors}
                  onOpenSettings={openSettingsAt}
                  onCover={setBarsCovered}
                  onCardShown={setCardShown}
                />
              </ChunkErrorBoundary>
            ) : view === 'flow' && !flow ? (
              <p role="status" className="px-5 pt-5 text-[13px] text-[var(--ink-tertiary)]">Looking for the list</p>
            ) : view === 'flow' && flow ? (
              <ChunkErrorBoundary key="flow" label="Flow">
                <Suspense fallback={null}>
                  <FlowPage
                    state={flow}
                    nowMs={clockMs}
                    wanted={wantedQuestion}
                    onCover={setBarsCovered}
                    own={{ snapshot, onSnapshot: setSnapshot, keysEnabled: !(paletteOpen || activityOpen || newWorkstreamOpen || shortcutsOpen) }}
                  />
                </Suspense>
              </ChunkErrorBoundary>
            ) : view === 'workstreams' ? (
              <ChunkErrorBoundary key="workstreams" label="Workstreams">
                <Suspense fallback={<ViewSkeleton view="workstreams" />}>
                  <WorkstreamsView
                    workspaceFilter={workspaceFilter}
                    contexts={snapshot.contextVisibility?.contexts}
                    nowMs={clockMs}
                    offline={away !== null}
                    asks={{
                      snapshot: inboxSnapshot ?? snapshot,
                      onSnapshot: setSnapshot,
                      onOpenHealth: () => setView('health'),
                      onBusyChange: setInboxBusy,
                      keysEnabled: !(paletteOpen || activityOpen || newWorkstreamOpen || shortcutsOpen),
                      providerCatalog,
                      onRefreshCatalog: refreshProviderCatalog,
                      connectorNudges,
                      onOpenComms: handleJumpToComms,
                      onOpenConnectors: openConnectors,
                      onOpenCard: openFromNotice,
                      wanted: wantedAsk,
                      onWanted: handleAskOpened,
                    }}
                    onOpenConnectors={openConnectors}
                    onOpenPlan={openTidyingPlan}
                    onWorkspaceFilter={setWorkspaceFilter}
                    onCover={setBarsCovered}
                    jump={workJump}
                    onJumped={handleWorkJumped}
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
                    initialTab={commsPlace.current.tab}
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
                    onOpenConnectors={() => openConnectors(null)}
                    onLeave={() => setView('inbox')}
                    onCover={setBarsCovered}
                    onShown={noteCommsPlace}
                  />
                </Suspense>
              </ChunkErrorBoundary>
            ) : view === 'health' ? (
              <ChunkErrorBoundary key="health" label="Health">
                <Suspense fallback={<ViewSkeleton view="health" />}>
                  <HealthView
                    snapshot={snapshot}
                    lost={sseDisconnected || away !== null}
                    syncing={syncing}
                    onCheckNow={() => handleSync(true)}
                    onOpenSettings={openSettingsAt}
                    nowMs={clockMs}
                  />
                </Suspense>
              </ChunkErrorBoundary>
            ) : (
              <ChunkErrorBoundary key="settings" label="Settings">
                <Suspense fallback={<ViewSkeleton view="settings" />}>
                  <AutomationSettingsView
                    initialSection={settingsSection}
                    onSection={setShownSection}
                    tidyNow={tidyNowButton}
                    part={settingsFocus}
                    openTool={toolToConnect}
                    visit={settingsVisit}
                    snapshot={snapshot}
                    providerCatalogProfile={providerCatalogProfile}
                    onRefreshCatalog={refreshProviderCatalog}
                    onSnapshot={setSnapshot}
                    alerts={alerts}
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
            <div ref={navRef} {...navHover.handlers} className={cn('relative grid', flow ? 'grid-cols-6 gap-0' : 'grid-cols-5 gap-1')}>
              <FluidHoverHighlight hover={navHover} className="rounded-xl" />
              {navItems('tab')}
            </div>
          </nav>
        )}
        </div>

        {snapshot && !authRequired && (
          <>
            <ChunkErrorBoundary label="the maintenance agent" inline resetKey={String(chatOpen)} onDismiss={closeChat}>
              <MaintenanceChat phone={phone} covered={windowOpen} onOpen={openDoor} onOpenPlan={openTidyingPlan} />
            </ChunkErrorBoundary>
            {(paletteEverOpened || paletteOpen) && (
              <ChunkErrorBoundary
                label="search"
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
                        label="search"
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
                    hasFlow={isFlowThere}
                    onNavigate={setView}
                    onSelectCard={handleJumpToCard}
                    onSelectWorkstream={handleJumpToThread}
                    onSelectWork={handleJumpToWork}
                    onSelectPoint={(point) => {
                      setWantedQuestion({ point });
                      setView('flow');
                      uncover();
                    }}
                    onSelectComms={handleJumpToComms}
                    onSyncNow={() => void handleSync()}
                    onOpenActivity={() => setActivityOpen(true)}
                    onNewWorkstream={() => setNewWorkstreamOpen(true)}
                    onOpenChat={() => openChat()}
                    onOpenSettings={openSettingsAt}
                    onShowShortcuts={() => setShortcutsOpen(true)}
                    dark={dark}
                    onToggleTheme={inT3 ? undefined : toggleTheme}
                  />
                </Suspense>
              </ChunkErrorBoundary>
            )}
            {(activityEverOpened || activityOpen) && (
              <ChunkErrorBoundary
                label="recent activity"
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
                        label="recent activity"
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
                    snapshot={snapshot}
                    onSelectCard={handleJumpToCard}
                    // Most entries are of a conversation that was archived just then. With its list named, it opens to be read.
                    onSelectComms={(commsId) => handleJumpToComms(commsId, 'all')}
                    onUndo={(closed) => void openAgain(closed, snapshot.cards, setSnapshot)}
                    onUndoComms={handleUndoComms}
                  />
                </Suspense>
              </ChunkErrorBoundary>
            )}
            {(newWorkstreamEverOpened || newWorkstreamOpen) && (
              <ChunkErrorBoundary
                label="the new thread window"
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
                        label="the new thread window"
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
                  <ShortcutsModal
                    open={shortcutsOpen}
                    hasFlow={isFlowThere}
                    card={view === 'inbox' ? snapshot.cards.find(({ id }) => id === selectedCardId) : null}
                    onClose={() => setShortcutsOpen(false)}
                  />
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
                    fromSettings={onboarding.fromSettings}
                    state={onboarding.state}
                    pushStatus={snapshot.pushStatus}
                    alerts={alerts}
                    dark={dark}
                    onToggleTheme={inT3 ? undefined : toggleTheme}
                    onDone={onboarding.finish}
                  />
                </Suspense>
              </ChunkErrorBoundary>
            )}
          </>
        )}
      </div>
      <AwayStrip hasState={Boolean(snapshot) && !authRequired} takeNewest={takeNewest} />
    </FluidProvider></T3State.Provider>
  );
}
export default App;
