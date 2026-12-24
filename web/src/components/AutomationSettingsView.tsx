import { EnvironmentsMapView } from '@/components/environments/EnvironmentsMapView';
import { Tabs, TabsItem, TabsPanel } from '@/components/ui/tabs';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  History,
  Info,
  Loader2,
  Network,
  Play,
  Plug,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  XCircle,
} from 'lucide-react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { SettingsSkeleton } from '@/components/LoadingSkeleton';
import { SectionLabel } from '@/components/SectionLabel';
import { AlertsSection } from '@/components/settings/AlertsSection';
import { ContextsSection } from '@/components/settings/ContextsSection';
import { SignedInSection } from '@/components/settings/SignedInSection';
import { ToggleSwitch } from '@/components/settings/ToggleSwitch';
import { VoiceSection } from '@/components/settings/VoiceSection';
import { TidyingPlanSection, type PlanChange } from '@/components/settings/TidyingPlanSection';
import { ToneBadge, type Tone } from '@/components/ToneBadge';
import { Button } from '@/components/ui/button';
import { useActionFeedback } from '@/hooks/useActionFeedback';
import { useBringIntoView } from '@/hooks/useBringIntoView';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import type { RenewedAlerts } from '@/hooks/useRenewedAlerts';
import { api, ApiError, formatLocalTime, formatRelativeTime } from '@/lib/api';
import { useAgainWhenBack } from '@/lib/away';
import { lazyPart } from '@/lib/chunk-recovery';
import { pr11Api } from '@/lib/pr11-api';
import { SETTINGS_AUTOMATION_TAB } from '@dusk/shared';
import type {
  AutomationIntervalMinutes,
  AutomationRunStatus,
  AutomationSettingsPatch,
  AutomationSettingsState,
  AutomationTaskConfig,
} from '@/lib/pr11-types';
import { spring } from '@/lib/springs';
import type { DashboardSnapshot } from '@/lib/types';
import { sectionFromLocation, SETTINGS_PARTS, SETTINGS_SECTIONS, type SettingsPart, type SettingsSectionId } from '@/lib/location-links';
import { cn } from '@/lib/utils';

const ConnectorsView = lazyPart(() =>
  import('@/components/connectors/ConnectorsView').then((m) => ({ default: m.ConnectorsView }))
);

const AboutSection = lazyPart(() =>
  import('@/components/settings/AboutSection').then((m) => ({ default: m.AboutSection }))
);

export { SETTINGS_SECTIONS, type SettingsSectionId } from '@/lib/location-links';

const SECTION_DESCRIPTIONS: Record<SettingsSectionId, string> = {
  general: 'Alerts, your phone, what your inbox shows, and the tidying that runs by itself.',
  connections: 'Manage the machines that feed your inbox.',
  connectors: 'What needs you in these tools shows up in your inbox.',
  about: 'Which version runs, how to update it, and the work of others in it.',
};

/** The section a `?tab=` link in the address names, when the view is shown on its own. */
function linkedSection(): SettingsSectionId | null {
  return typeof window === 'undefined' ? null : sectionFromLocation(window.location?.search ?? '');
}

const INTERVAL_OPTIONS: { value: AutomationIntervalMinutes; label: string }[] = [
  { value: 0, label: 'Only by hand' },
  { value: 2, label: '2 min' },
  { value: 5, label: '5 min' },
  { value: 10, label: '10 min' },
  { value: 15, label: '15 min' },
  { value: 30, label: '30 min' },
  { value: 60, label: '1 hour' },
];

const RUN_STATUS_META: Record<AutomationRunStatus, { label: string; tone: Tone }> = {
  ok: { label: 'Done', tone: 'ok' },
  running: { label: 'Running', tone: 'brand' },
  error: { label: 'Failed', tone: 'urgent' },
  skipped: { label: 'Skipped', tone: 'neutral' },
  idle: { label: 'Not run yet', tone: 'neutral' },
};

export const SETTINGS_SLOW_READ_MS = 15_000;

type PendingSave = { patch: AutomationSettingsPatch; retry: () => void };
/** `unread` says that the settings could not be read, so `retry` reads them again and saves nothing. */
type SettingsNotice = { message: string; retry?: () => void; unread?: boolean };
type SettingsMutation = AutomationSettingsPatch | 'run';

interface ActiveWrite {
  seq: number;
  key: string;
  mutation: SettingsMutation;
}

interface SupersededWrite {
  seq: number;
  mutation: SettingsMutation;
  outcome: 'succeeded' | 'uncertain';
  pendingSave?: PendingSave;
}

interface SettingsViewSubscriber {
  applySettings: (next: AutomationSettingsState) => void;
  setNotice: (notice: SettingsNotice | null) => void;
  setConfirmation: (key: string, label: string, tone?: 'ok' | 'high') => void;
  clearConfirmation: (key: string) => void;
  setBusyKeys: (keys: Set<string>) => void;
  onSnapshot: (snap: DashboardSnapshot) => void;
  getSettings: () => AutomationSettingsState | null;
}

// Module-level mutation coordinator shared across unmount/remount cycles of AutomationSettingsView
// so an in-flight PATCH or run started before navigating away still updates a remounted view and
// concurrent uncertain saves / late writes never lose server truth.
let nextSettingsSeq = 0;
let latestWriteSeq = 0;
let latestReadSeq = 0;
let lastWriteAppliedSeq = 0;
let activePendingVerify: PendingSave | null = null;
const activeWrites = new Map<number, ActiveWrite>();
const activeReads = new Set<number>();
const supersededWrites: SupersededWrite[] = [];
let activeView: SettingsViewSubscriber | null = null;
/** When tidying changed elsewhere, until a read that began after that is done. */
let changedElsewhere = '';

function snapshotBusyKeys(): Set<string> {
  const keys = new Set<string>();
  for (const write of activeWrites.values()) {
    keys.add(write.key);
  }
  return keys;
}

function syncBusyKeys(): void {
  activeView?.setBusyKeys(snapshotBusyKeys());
}

function hasActiveWriteForKey(key: string): boolean {
  for (const write of activeWrites.values()) {
    if (write.key === key) return true;
  }
  return false;
}

/** Resets the module-level settings coordinator state (for deterministic unit tests). */
export function resetAutomationSettingsCoordinatorForTest(): void {
  nextSettingsSeq = 0;
  latestWriteSeq = 0;
  latestReadSeq = 0;
  lastWriteAppliedSeq = 0;
  activePendingVerify = null;
  activeWrites.clear();
  activeReads.clear();
  supersededWrites.length = 0;
  activeView = null;
  changedElsewhere = '';
}

function beginWrite(key: string, mutation: SettingsMutation): number {
  const seq = ++nextSettingsSeq;
  latestWriteSeq = seq;
  activePendingVerify = null;
  activeView?.clearConfirmation('interval');
  activeView?.clearConfirmation('model-effort');
  activeView?.setNotice(null);
  activeWrites.set(seq, { seq, key, mutation });
  syncBusyKeys();
  return seq;
}

function hasCurrentActiveRead(): boolean {
  for (const seq of activeReads) {
    if (seq >= latestReadSeq && seq >= latestWriteSeq && seq >= lastWriteAppliedSeq) {
      return true;
    }
  }
  return false;
}

function reconcileSupersededIfSettled(): void {
  if (activeWrites.size > 0 || hasCurrentActiveRead()) return;
  const view = activeView;
  const current = view?.getSettings() ?? null;
  if (!view || !current) return;
  const changes = supersededWrites.splice(0);
  const needsRefresh = changes.some((entry) =>
    entry.mutation === 'run'
      ? current.tasks.some((task) => task.lastStatus === 'running')
      : !matchesPatch(current, entry.mutation)
  );
  if (!needsRefresh) {
    if (changedElsewhere > (current.updatedAt ?? '')) readQuietly();
    return;
  }
  const unmatchedUncertain = changes.find(
    (entry) =>
      entry.outcome === 'uncertain' &&
      entry.pendingSave &&
      entry.mutation !== 'run' &&
      !matchesPatch(current, entry.mutation)
  );
  const carryPending = unmatchedUncertain?.pendingSave ?? activePendingVerify ?? undefined;
  void loadAutomationSettings(carryPending, {
    keepExistingNotice: Boolean(!unmatchedUncertain && !activePendingVerify),
  });
}

async function loadAutomationSettings(
  pending?: PendingSave,
  /** `quiet` leaves the page as it is when the read fails. */
  opts?: { keepExistingNotice?: boolean; quiet?: boolean }
): Promise<void> {
  const readSeq = ++nextSettingsSeq;
  latestReadSeq = readSeq;
  activeReads.add(readSeq);
  const known = changedElsewhere;
  // Kept from the start, so a read that overtakes this check can take it over.
  if (pending) activePendingVerify = pending;
  if (!opts?.keepExistingNotice) {
    activeView?.clearConfirmation('interval');
    activeView?.clearConfirmation('model-effort');
    activeView?.setNotice(
      pending ? { message: 'Could not confirm the save. Checking the server…' } : null
    );
  }
  try {
    const data = await pr11Api.getAutomationSettings();
    activeReads.delete(readSeq);
    if (
      readSeq < latestReadSeq ||
      readSeq < latestWriteSeq ||
      readSeq < lastWriteAppliedSeq
    ) {
      reconcileSupersededIfSettled();
      return;
    }
    if (changedElsewhere === known) changedElsewhere = '';
    const view = activeView;
    if (!view) return;
    view.applySettings(data);
    if (pending) {
      if (matchesPatch(data, pending.patch)) {
        activePendingVerify = null;
        view.setNotice({
          message: 'The save response was missing or invalid. The server now shows your change.',
        });
      } else {
        activePendingVerify = pending;
        view.setNotice({
          message: 'The server does not show your change. Retry to save it again.',
          retry: pending.retry,
        });
      }
    } else if (!opts?.keepExistingNotice) {
      activePendingVerify = null;
      view.setNotice(null);
    }
    reconcileSupersededIfSettled();
  } catch (err) {
    activeReads.delete(readSeq);
    if (
      readSeq < latestReadSeq ||
      readSeq < latestWriteSeq ||
      readSeq < lastWriteAppliedSeq
    ) {
      reconcileSupersededIfSettled();
      return;
    }
    // The next state names it again.
    if (changedElsewhere === known) changedElsewhere = '';
    const view = activeView;
    if (!view) return;
    if (opts?.quiet) {
      reconcileSupersededIfSettled();
      return;
    }
    const detail = err instanceof Error ? err.message : 'Server unavailable';
    if (pending) activePendingVerify = pending;
    view.setNotice({
      message: pending
        ? `Could not confirm the save. Showing the last known settings. Retry to check the server. ${detail}`
        : `Could not load these settings. ${detail}`,
      retry: () => void loadAutomationSettings(pending),
      unread: true,
    });
    reconcileSupersededIfSettled();
  }
}

/** Reads the settings again for the page itself. A save that is not confirmed yet is still checked, and its Retry stays. */
const reloadAutomationSettings = () => void loadAutomationSettings(activePendingVerify ?? undefined);

const readQuietly = () => void loadAutomationSettings(activePendingVerify ?? undefined, { keepExistingNotice: true, quiet: true });

/**
 * Reads them again, without a word, because they changed elsewhere. What the page itself reads or saves comes first. A
 * run saves no setting and can take minutes, so it holds nothing back.
 */
function followAutomationSettings(changedAt: string): void {
  changedElsewhere = changedAt;
  const saving = [...activeWrites.values()].some((write) => write.mutation !== 'run');
  if (!saving && !hasCurrentActiveRead()) readQuietly();
}

async function saveAutomationPatch(
  key: string,
  patch: AutomationSettingsPatch,
  confirmLabel = 'Saved'
): Promise<void> {
  if (hasActiveWriteForKey(key)) return;
  const writeSeq = beginWrite(key, patch);
  const retry = () => void saveAutomationPatch(key, patch, confirmLabel);
  let matchedResult: AutomationSettingsState | null = null;
  let definite4xxError: ApiError | null = null;
  let uncertain = false;

  try {
    const updated = await pr11Api.updateAutomationSettings(patch);
    if (matchesPatch(updated, patch)) {
      matchedResult = updated;
    } else {
      uncertain = true;
    }
  } catch (err) {
    if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 408) {
      definite4xxError = err;
    } else {
      uncertain = true;
    }
  } finally {
    activeWrites.delete(writeSeq);
    syncBusyKeys();
  }

  const superseded = writeSeq !== latestWriteSeq;
  if (superseded) {
    if (matchedResult) {
      supersededWrites.push({ seq: writeSeq, mutation: patch, outcome: 'succeeded' });
    } else if (uncertain) {
      supersededWrites.push({
        seq: writeSeq,
        mutation: patch,
        outcome: 'uncertain',
        pendingSave: { patch, retry },
      });
    }
    reconcileSupersededIfSettled();
    return;
  }

  if (matchedResult) {
    lastWriteAppliedSeq = ++nextSettingsSeq;
    activePendingVerify = null;
    activeView?.setNotice(null);
    activeView?.applySettings(matchedResult);
    activeView?.setConfirmation(key, confirmLabel);
    reconcileSupersededIfSettled();
    return;
  }

  if (definite4xxError) {
    toast.error('Settings update failed', { description: definite4xxError.message });
    reconcileSupersededIfSettled();
    // Refused because T3 moved to another profile: read the settings again, with that profile's offer.
    if (definite4xxError.status === 409) await loadAutomationSettings();
    return;
  }

  // A lost or invalid acknowledgement can follow a committed write. Read before retrying.
  await loadAutomationSettings({ patch, retry });
}

async function runAutomationAction(task?: AutomationTaskConfig): Promise<void> {
  const key = task ? `run-task:${task.id}` : 'run-all';
  if (hasActiveWriteForKey(key)) return;
  activeView?.clearConfirmation(key);
  const writeSeq = beginWrite(key, 'run');
  let runResult: Awaited<ReturnType<typeof pr11Api.runAllAutomation>> | null = null;
  let runError: unknown = null;

  try {
    runResult = await (task ? pr11Api.runAutomationTask(task.id) : pr11Api.runAllAutomation());
  } catch (err) {
    runError = err;
  } finally {
    activeWrites.delete(writeSeq);
    syncBusyKeys();
  }

  const superseded = writeSeq !== latestWriteSeq;
  if (superseded) {
    supersededWrites.push({
      seq: writeSeq,
      mutation: 'run',
      outcome: runResult ? 'succeeded' : 'uncertain',
    });
    reconcileSupersededIfSettled();
    return;
  }

  if (runResult) {
    lastWriteAppliedSeq = ++nextSettingsSeq;
    activePendingVerify = null;
    activeView?.setNotice(null);
    activeView?.applySettings(runResult.settings);
    activeView?.onSnapshot(runResult.snapshot);
    if (!runResult.runs.length || (task && runResult.settings.tasks.some(({ id, waitsFor }) => id === task.id && waitsFor))) {
      // Nothing could run. An older window offers a press on a part that has to wait.
      toast.info(task?.label ?? 'Tidying', { description: runResult.summary });
    } else if (runResult.runs.every((run) => run.status === 'skipped')) {
      activeView?.setConfirmation(key, 'Skipped', 'high');
      toast.info('Tidying is running already', { description: runResult.summary });
    } else if (runResult.runs.some((run) => run.status === 'skipped')) {
      // The scheduled run is still at one part, and this one did the others.
      activeView?.setConfirmation(key, 'Completed');
      toast.info('Part of tidying was running already', { description: runResult.summary });
    } else {
      activeView?.setConfirmation(key, task ? 'Ran now' : 'Completed');
      // The result says what came of it, which can be that tidying is off and nothing was done.
      toast.success(task?.label ?? 'Tidying', { description: runResult.summary });
    }
    reconcileSupersededIfSettled();
    return;
  }

  toast.error(task ? `${task.label}: this did not work` : 'Tidying did not work', {
    description: runError instanceof Error ? runError.message : undefined,
  });
  // A rejected run can still have changed task history. Never apply its response.
  if (runError instanceof ApiError && runError.status === 200) {
    await loadAutomationSettings();
  } else {
    reconcileSupersededIfSettled();
  }
}

function matchesPatch(settings: AutomationSettingsState, patch: AutomationSettingsPatch) {
  const { tasks, ...fields } = patch;
  const keys = Object.keys(fields) as (keyof typeof fields)[];
  return (
    keys.every((key) => settings[key] === fields[key]) &&
    Object.entries(tasks ?? {}).every(([id, enabled]) =>
      settings.tasks.some((task) => task.id === id && task.enabled === enabled)
    )
  );
}

export interface AutomationSettingsViewProps {
  snapshot: DashboardSnapshot;
  /** The T3 profile the app's newest list of providers names, when the server said. */
  providerCatalogProfile?: string | null;
  onRefreshCatalog?: (force?: boolean) => void;
  onSnapshot: (snap: DashboardSnapshot) => void;
  /** How this browser's alerts are kept coming while the page is open. */
  alerts?: RenewedAlerts;
  /** A section shown under the page header, such as the setup tour entry. */
  intro?: ReactNode;
  /** The tab to open on. Without it, a `?tab=` link in the address decides, then General. */
  initialSection?: SettingsSectionId;
  /** Hears which section is on the screen. */
  onSection?: (section: SettingsSectionId) => void;
  /** The part of the first tab to bring into view, as the pick card or Search asks. */
  part?: SettingsPart | null;
  /** The tool whose row Connectors opens at, as a suggestion in the inbox asks. */
  openTool?: string | null;
  /** Goes up each time one of these three is asked for. Then an open page goes there, and keeps what was begun on it. */
  visit?: number;
}

/**
 * Unified Settings view:
 * - Tidying: its switch, its plan with setup's cards, how often it runs, "Tidy now", what it does,
 *   and the recent runs
 * - Connectors: the tools, the same list as in setup
 * - Alerts: this browser, the kinds of alert and quiet hours
 * - Priority & Noise Rules management, and whether answers can be spoken
 */
export function AutomationSettingsView({
  snapshot,
  providerCatalogProfile = null,
  onRefreshCatalog,
  onSnapshot,
  alerts,
  intro,
  initialSection,
  onSection,
  part = null,
  openTool,
  visit = 0,
}: AutomationSettingsViewProps) {
  // An explicit section wins, so a stale `?tab=` in the address never overrides an in-app choice.
  const [activeSection, setActiveSection] = useState<SettingsSectionId>(
    () => initialSection ?? linkedSection() ?? 'general'
  );
  useEffect(() => onSection?.(activeSection), [activeSection, onSection]);
  const [settings, setSettings] = useState<AutomationSettingsState | null>(null);
  const [notice, setNotice] = useState<SettingsNotice | null>(null);
  const [slowLoad, setSlowLoad] = useState(false);
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => snapshotBusyKeys());
  useAgainWhenBack(Boolean(notice?.unread), () => notice?.retry?.());
  // What this page was opened for comes into view once: another tab and back mounts it again, and must not scroll.
  const [movedOn, setMovedOn] = useState(false);
  const [visited, setVisited] = useState(visit);
  if (visit !== visited) {
    setVisited(visit);
    setActiveSection(initialSection ?? 'general');
    setMovedOn(false);
  }
  const loading = !settings && !notice;
  const settingsRef = useRef<AutomationSettingsState | null>(settings);
  settingsRef.current = settings;
  const onSnapshotRef = useRef(onSnapshot);
  onSnapshotRef.current = onSnapshot;
  const [runsOpen, setRunsOpen] = useState(false);

  const actions = useActionFeedback();
  const { clearConfirmation, setConfirmation } = actions;

  useEffect(() => {
    const subscriber: SettingsViewSubscriber = {
      applySettings: (next) => {
        settingsRef.current = next;
        setSettings(next);
        setSlowLoad(false);
        // They are here now, so a note that they could not be read is over.
        setNotice((now) => (now?.unread ? null : now));
      },
      setNotice: (next) => {
        setNotice(next);
        if (next) setSlowLoad(false);
      },
      setConfirmation: (key, label, tone) => setConfirmation(key, label, tone),
      clearConfirmation: (key) => clearConfirmation(key),
      setBusyKeys: (keys) => setBusyKeys(keys),
      onSnapshot: (snap) => onSnapshotRef.current(snap),
      getSettings: () => settingsRef.current,
    };
    activeView = subscriber;
    setBusyKeys(snapshotBusyKeys());
    void loadAutomationSettings();
    return () => {
      if (activeView === subscriber) {
        activeView = null;
      }
      if (activeWrites.size === 0) {
        supersededWrites.length = 0;
        activePendingVerify = null;
      }
    };
  }, [clearConfirmation, setConfirmation]);

  // Non-blocking slow-read affordance for initial read-only GET only (never blind-retrying writes).
  useEffect(() => {
    if (!loading) {
      setSlowLoad(false);
      return;
    }
    const timer = setTimeout(() => {
      setSlowLoad(true);
    }, SETTINGS_SLOW_READ_MS);
    return () => clearTimeout(timer);
  }, [loading, slowLoad]);

  // When the app's list of providers names another T3 profile than these settings, one of the two is out
  // of date, so both are read again.
  useEffect(() => {
    if (!settings || !providerCatalogProfile || providerCatalogProfile === settings.profile) return;
    reloadAutomationSettings();
    onRefreshCatalog?.(true);
  }, [providerCatalogProfile, settings?.profile, onRefreshCatalog]);

  // Tidying also runs by itself and is changed in other windows. A read that fails is tried again with the next state.
  useEffect(() => {
    const changedAt = snapshot.tidyingUpdatedAt ?? '';
    if (settings && changedAt > (settings.updatedAt ?? '')) followAutomationSettings(changedAt);
  }, [snapshot, settings?.updatedAt]);

  const savePatch = useCallback(
    async (key: string, patch: AutomationSettingsPatch, confirmLabel = 'Saved') => {
      await saveAutomationPatch(key, patch, confirmLabel);
    },
    []
  );

  // A change of plan names the T3 profile its list was read under; the server refuses it once T3 uses
  // another one.
  const savePlan = useCallback((change: PlanChange) => void savePatch('model-effort', { ...change }, 'Plan saved'), [savePatch]);

  const handleRun = useCallback(async (task?: AutomationTaskConfig) => {
    await runAutomationAction(task);
  }, []);

  const enabledTaskCount = useMemo(
    () => (settings ? settings.tasks.filter((t) => t.enabled).length : 0),
    [settings]
  );

  const page = useRef<HTMLDivElement>(null);
  // A tab that is asked for shows from its top, wherever the page was, and has the keyboard. A part or a tool then takes both.
  useEffect(() => {
    if (!visit || !page.current) return;
    page.current.scrollTop = 0;
    page.current.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
  }, [visit]);
  // On a computer that is no Mac a note about WhatsApp stands where its row would be.
  const place = openTool ? `[data-onb-service="${openTool}"], [data-no-${openTool}]` : part && `[${SETTINGS_PARTS[part]}]`;
  useBringIntoView(page, movedOn ? null : place, visit);

  const runAllBusy = busyKeys.has('run-all');
  const intervalConfirm = actions.getConfirmation('interval');
  const narrow = useMediaQuery('(max-width: 480px)');

  return (
    <div
      ref={page}
      data-settings-view
      // While the note below stays at the top, what the keyboard moves to stops under it, not behind it.
      className={cn('ci-view-reveal h-full overflow-y-auto px-5 py-6 sm:px-8', notice?.retry && 'scroll-pt-52 sm:scroll-pt-40')}
    >
      <div className="mx-auto max-w-4xl space-y-6 pb-10">
        {/* Header */}
        <div className="space-y-3 border-b border-[var(--hairline)] pb-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h1 className="font-display text-[22px] text-[var(--ink)]">
                Settings
              </h1>
              <p className="mt-1 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
                {SECTION_DESCRIPTIONS[activeSection]}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {activeSection === 'general' && (
                <Button
                  type="button"
                  size="compact"
                  variant="primary"
                  leadingIcon={Play}
                  loading={runAllBusy}
                  disabled={loading || !settings || enabledTaskCount === 0}
                  data-run-all-automation
                  onClick={() => void handleRun()}
                >
                  Tidy now
                </Button>
              )}
            </div>
          </div>

          <Tabs
            selectedIndex={SETTINGS_SECTIONS.indexOf(activeSection)}
            onSelect={(index) => {
              setMovedOn(true);
              setActiveSection(SETTINGS_SECTIONS[index] ?? 'general');
            }}
            size="compact"
            idPrefix="settings"
            aria-label="Settings sections"
            // Where even the names alone are too long for one line they take two, so that none is out of sight.
            className="flex-wrap"
          >
            <TabsItem index={0} label={SETTINGS_AUTOMATION_TAB} icon={narrow ? undefined : SlidersHorizontal} data-settings-tab="general" />
            <TabsItem index={1} label="Connections" icon={narrow ? undefined : Network} data-settings-tab="connections" />
            <TabsItem index={2} label="Connectors" icon={narrow ? undefined : Plug} data-settings-tab="connectors" />
            <TabsItem index={3} label="About" icon={narrow ? undefined : Info} data-settings-tab="about" />
          </Tabs>
        </div>

        <TabsPanel index={1} selectedIndex={SETTINGS_SECTIONS.indexOf(activeSection)} idPrefix="settings">
          <EnvironmentsMapView />
        </TabsPanel>
        <TabsPanel index={2} selectedIndex={SETTINGS_SECTIONS.indexOf(activeSection)} idPrefix="settings">
          <Suspense fallback={<SettingsSkeleton />}>
            <ConnectorsView
              workspaces={snapshot.workspaces}
              hiddenWorkspaceIds={snapshot.contextVisibility?.hiddenWorkspaceIds}
              openTool={movedOn ? null : openTool}
              visit={visit}
            />
          </Suspense>
        </TabsPanel>
        <TabsPanel index={3} selectedIndex={SETTINGS_SECTIONS.indexOf(activeSection)} idPrefix="settings">
          <Suspense fallback={<SettingsSkeleton />}>
            <AboutSection serverStart={snapshot.serverBootId} />
          </Suspense>
        </TabsPanel>
        <TabsPanel
          index={0}
          selectedIndex={SETTINGS_SECTIONS.indexOf(activeSection)}
          idPrefix="settings"
          className="space-y-6"
        >

        {intro}

        <AlertsSection pushStatus={snapshot.pushStatus} alerts={alerts} onSnapshot={onSnapshot} />

        <SignedInSection />

        <ContextsSection visibility={snapshot.contextVisibility} onSnapshot={onSnapshot} />

        {notice && (
          <div
            role="alert"
            className={cn(
              'flex flex-wrap items-center justify-between gap-3 rounded-2xl border bg-[var(--surface)] px-5 py-4 text-[13px]',
              // What failed may have been pressed far below, so the note stays in sight until it is settled.
              notice.retry && 'sticky top-3 z-[var(--z-sticky)]',
              settings
                ? 'border-[var(--u-high-edge)] bg-[image:linear-gradient(var(--u-high-soft),var(--u-high-soft))] text-[var(--u-high-ink)]'
                : 'border-[var(--u-urgent-edge)] bg-[image:linear-gradient(var(--u-urgent-soft),var(--u-urgent-soft))] text-[var(--u-urgent-ink)]'
            )}
          >
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="size-4 shrink-0" aria-hidden />
              <span>{notice.message}</span>
            </div>
            {notice.retry && (
              <Button
                type="button"
                size="compact"
                variant="secondary"
                leadingIcon={RefreshCw}
                onClick={notice.retry}
              >
                Retry
              </Button>
            )}
          </div>
        )}
        {loading ? (
          <div className="space-y-4">
            {slowLoad && (
              <div
                role="status"
                aria-live="polite"
                data-settings-slow-load
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--hairline)] bg-[var(--surface-subtle)] px-4 py-3 text-[12.5px] text-[var(--ink-secondary)]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Loader2
                    className="size-3.5 shrink-0 text-[var(--brand-ink)] motion-safe:animate-spin"
                    aria-hidden
                  />
                  <span>Still loading these settings…</span>
                </div>
                <Button
                  type="button"
                  size="compact"
                  variant="secondary"
                  leadingIcon={RefreshCw}
                  data-retry-settings-load
                  onClick={() => {
                    setSlowLoad(false);
                    void loadAutomationSettings();
                  }}
                >
                  Retry
                </Button>
              </div>
            )}
            <SettingsSkeleton />
          </div>
        ) : settings ? (
          <>
            {/* Master Controls Card */}
            <section data-settings-tidying className="divide-y divide-[var(--hairline)] rounded-2xl border border-[var(--hairline)] bg-[var(--surface)]">
              {/* Row 1: Master toggle */}
              <div className="flex items-center justify-between gap-4 px-5 py-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2
                      className="text-[14px] leading-[20px] text-[var(--ink)]"
                      style={{ fontVariationSettings: '"wght" 600' }}
                    >
                      Tidying
                    </h2>
                    <ToneBadge tone={settings.enabled ? 'ok' : 'neutral'}>
                      {settings.enabled ? 'On' : 'Off'}
                    </ToneBadge>
                  </div>
                  <p className="mt-0.5 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
                    Runs by itself, as often as you choose below. While it is off, nothing goes to a plan.
                  </p>
                </div>
                <ToggleSwitch
                  checked={settings.enabled}
                  disabled={busyKeys.has('master-toggle')}
                  label="Tidying"
                  dataAttr="master-automation"
                  onChange={(next) =>
                    void savePatch('master-toggle', { enabled: next }, next ? 'On' : 'Off')
                  }
                />
              </div>

              {/* Row 2: The plan that runs tidying */}
              <TidyingPlanSection
                settings={settings}
                saving={busyKeys.has('model-effort')}
                saved={actions.getConfirmation('model-effort')?.label}
                onSave={savePlan}
                onReload={reloadAutomationSettings}
              />

              {/* Row 3: How often it runs */}
              <div className="px-5 py-4">
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Clock className="size-3.5 text-[var(--ink-tertiary)]" aria-hidden />
                    <span
                      className="text-[13px] text-[var(--ink)]"
                      style={{ fontVariationSettings: '"wght" 600' }}
                    >
                      How often
                    </span>
                  </div>
                  {intervalConfirm && (
                    <ToneBadge
                      tone="ok"
                      icon={<Check className="size-2.5" strokeWidth={2.5} aria-hidden />}
                    >
                      {intervalConfirm.label}
                    </ToneBadge>
                  )}
                </div>
                <div
                  role="radiogroup"
                  aria-label="How often tidying runs"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {INTERVAL_OPTIONS.map((opt) => {
                    const active = settings.intervalMinutes === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        data-interval-pill={opt.value}
                        disabled={busyKeys.has('interval')}
                        onClick={() =>
                          void savePatch('interval', { intervalMinutes: opt.value }, 'Saved')
                        }
                        className={cn(
                          'h-8 cursor-pointer rounded-xl border px-3 text-[12.5px] leading-[18px] outline-none transition-colors focus-visible:outline-2 focus-visible:outline-[var(--brand)] disabled:opacity-50',
                          active
                            ? 'border-[var(--brand)]/55 bg-[var(--selected)] font-medium text-[var(--ink)]'
                            : 'border-[var(--hairline)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:border-[var(--hairline-strong)] hover:text-[var(--ink)]'
                        )}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* What tidying does */}
            <section className="space-y-3">
              <SectionLabel count={settings.tasks.length} className="px-1">
                What tidying does
              </SectionLabel>

              <div className="space-y-2.5" data-automation-task-list>
                {settings.tasks.map((task) => {
                  // While it can do nothing, the row says what it waits for and nothing of runs.
                  const waits = Boolean(task.waitsFor);
                  const failed = !waits && task.lastStatus === 'error';
                  const statusMeta = RUN_STATUS_META[task.lastStatus] ?? RUN_STATUS_META.idle;
                  const taskRunBusy = busyKeys.has(`run-task:${task.id}`) || task.lastStatus === 'running';
                  const taskToggleBusy = busyKeys.has(`toggle-task:${task.id}`);
                  const taskConfirm = actions.getConfirmation(`run-task:${task.id}`);

                  return (
                    <div
                      key={task.id}
                      data-automation-task={task.id}
                      className={cn(
                        'rounded-2xl border bg-[var(--surface)] p-4 transition-colors',
                        failed
                          ? 'border-[var(--u-urgent-edge)]'
                          : 'border-[var(--hairline)] hover:border-[var(--hairline-strong)]'
                      )}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 basis-full sm:basis-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3
                              className="text-[14px] leading-[20px] text-[var(--ink)]"
                              style={{ fontVariationSettings: '"wght" 600' }}
                            >
                              {task.label}
                            </h3>
                            {!waits && <ToneBadge tone={statusMeta.tone}>{statusMeta.label}</ToneBadge>}
                            {!waits && taskConfirm && (
                              <ToneBadge
                                tone="ok"
                                icon={<Check className="size-2.5" strokeWidth={2.5} aria-hidden />}
                              >
                                {taskConfirm.label}
                              </ToneBadge>
                            )}
                          </div>

                          <p className="mt-1 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
                            {task.description}
                          </p>

                          {waits && task.enabled && (
                            <p data-task-waits className="mt-2 text-[12.5px] leading-[18px] text-[var(--ink)]">
                              {task.waitsFor}
                            </p>
                          )}

                          {!waits && task.lastRunAt && (
                            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] leading-[17px] text-[var(--ink-tertiary)]">
                              <span className="tabular-nums">Last run {formatRelativeTime(task.lastRunAt)}</span>
                              {task.lastSummary && (
                                <span className="text-[var(--ink-secondary)]">
                                  {task.lastSummary}
                                </span>
                              )}
                            </div>
                          )}

                          {!waits && task.lastError && (
                            <p className="mt-2 rounded-lg bg-[var(--u-urgent-soft)] px-2.5 py-1.5 text-[12px] leading-[17px] text-[var(--u-urgent-ink)]">
                              {task.lastError}
                            </p>
                          )}
                        </div>

                        <div className={cn('flex w-full shrink-0 items-center gap-2.5 sm:w-auto', waits ? 'justify-end' : 'justify-between')}>
                          {!waits && (
                            <Button
                              type="button"
                              size="compact"
                              variant="secondary"
                              leadingIcon={Play}
                              loading={taskRunBusy}
                              disabled={runAllBusy}
                              data-run-task={task.id}
                              onClick={() => void handleRun(task)}
                            >
                              Run now
                            </Button>
                          )}
                          <ToggleSwitch
                            checked={task.enabled}
                            disabled={taskToggleBusy}
                            label={task.label}
                            dataAttr={`task:${task.id}`}
                            onChange={(next) =>
                              void savePatch(
                                `toggle-task:${task.id}`,
                                { tasks: { [task.id]: next } },
                                next ? 'On' : 'Off'
                              )
                            }
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Collapsible Compact Recent Runs Log */}
            <section className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)]">
              <button
                type="button"
                aria-expanded={runsOpen}
                data-recent-runs-toggle
                onClick={() => setRunsOpen((v) => !v)}
                className="flex w-full cursor-pointer items-center justify-between px-4 py-3.5 text-left outline-none focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
              >
                <div className="flex items-center gap-2.5">
                  <History className="size-4 text-[var(--ink-tertiary)]" aria-hidden />
                  <span className="text-[13.5px] font-medium text-[var(--ink)]">
                    Recent runs
                  </span>
                  <span className="font-mono text-[11.5px] tabular-nums text-[var(--ink-tertiary)]">
                    ({settings.recentRuns.length})
                  </span>
                </div>
                {runsOpen ? (
                  <ChevronDown className="size-4 text-[var(--ink-tertiary)]" aria-hidden />
                ) : (
                  <ChevronRight className="size-4 text-[var(--ink-tertiary)]" aria-hidden />
                )}
              </button>

              <AnimatePresence>
                {runsOpen && (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={spring.fast}
                    className="overflow-hidden border-t border-[var(--hairline)]"
                  >
                    {settings.recentRuns.length === 0 ? (
                      <p className="px-4 py-4 text-[12.5px] text-[var(--ink-tertiary)]">
                        Tidying has not run yet.
                      </p>
                    ) : (
                      <div className="divide-y divide-[var(--hairline)]">
                        {settings.recentRuns.map((run) => {
                          const ok = run.status === 'ok';
                          const err = run.status === 'error';
                          return (
                            <div
                              key={run.id}
                              className="flex flex-wrap items-start justify-between gap-2 px-4 py-2.5 text-[12px]"
                            >
                              <div className="flex min-w-0 flex-1 items-start gap-2">
                                {ok ? (
                                  <CheckCircle2
                                    className="mt-0.5 size-3.5 shrink-0 text-[var(--ok-ink)]"
                                    aria-hidden
                                  />
                                ) : err ? (
                                  <XCircle
                                    className="mt-0.5 size-3.5 shrink-0 text-[var(--u-urgent-ink)]"
                                    aria-hidden
                                  />
                                ) : (
                                  <Clock
                                    className="mt-0.5 size-3.5 shrink-0 text-[var(--ink-tertiary)]"
                                    aria-hidden
                                  />
                                )}
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-medium text-[var(--ink)]">
                                      {run.taskLabel || run.taskId}
                                    </span>
                                    {run.model && (
                                      <span className="font-mono text-[10.5px] text-[var(--ink-tertiary)]">
                                        {run.model}
                                        {run.effort ? ` · ${run.effort}` : ''}
                                      </span>
                                    )}
                                  </div>
                                  {run.summary && (
                                    <p className="mt-0.5 text-[var(--ink-secondary)]">
                                      {run.summary}
                                    </p>
                                  )}
                                  {run.error && (
                                    <p className="mt-0.5 text-[var(--u-urgent-ink)]">
                                      {run.error}
                                    </p>
                                  )}
                                </div>
                              </div>
                              <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--ink-tertiary)]">
                                {formatLocalTime(run.startedAt)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </section>
          </>
        ) : null}

        {/* Learned priority and noise rules */}
        <section
          aria-label="Priority and noise rules"
          data-settings-rules
          className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] p-4"
        >
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--ink)]">
            <SlidersHorizontal className="size-4 text-[var(--brand)]" aria-hidden />
            Priority &amp; Noise Rules ({snapshot.rules.length})
          </h2>
          {snapshot.rules.length === 0 ? (
            <p className="mt-2 text-xs leading-relaxed text-[var(--ink-tertiary)]">
              No custom rules yet. Change a card&apos;s priority or hide noisy alerts to teach the
              inbox.
            </p>
          ) : (
            <div className="mt-3 divide-y divide-[var(--hairline)]">
              {snapshot.rules.map((r) => (
                <div
                  key={r.id}
                  data-rule-row={r.id}
                  className="flex items-center justify-between gap-2 py-2 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`rounded-md px-1.5 py-0.5 text-[10.5px] font-medium capitalize ${
                          r.ruleType === 'suppress'
                            ? 'bg-[var(--u-urgent-soft)] text-[var(--u-urgent-ink)]'
                            : r.ruleType === 'boost'
                              ? 'bg-[var(--brand-soft)] text-[var(--brand-ink)]'
                              : 'bg-[var(--surface-subtle)] text-[var(--ink-tertiary)]'
                        }`}
                      >
                        {r.ruleType}
                      </span>
                      <span className="truncate font-medium text-[var(--ink)]">{r.reason}</span>
                    </div>
                    <div className="mt-0.5 font-mono text-[10.5px] text-[var(--ink-tertiary)]">
                      {r.matchField} = &ldquo;{r.matchValue}&rdquo;
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      aria-pressed={r.active}
                      aria-label={`${r.active ? 'Disable' : 'Enable'} rule ${r.reason}`}
                      data-rule-toggle={r.id}
                      onClick={async () => {
                        try {
                          const res = await api.toggleRule(r.id, !r.active);
                          onSnapshot(res.snapshot);
                        } catch (err) {
                          toast.error('Rule update failed', { description: (err as Error).message });
                        }
                      }}
                      className="cursor-pointer rounded-lg border border-[var(--hairline-strong)] px-2 py-0.5 text-[11px] text-[var(--ink-secondary)] outline-none pointer-coarse:min-w-11 hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
                    >
                      {r.active ? 'On' : 'Off'}
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete rule ${r.reason}`}
                      data-rule-delete={r.id}
                      onClick={async () => {
                        try {
                          const res = await api.deleteRule(r.id);
                          onSnapshot(res.snapshot);
                        } catch (err) {
                          toast.error('Rule delete failed', { description: (err as Error).message });
                        }
                      }}
                      className="grid cursor-pointer place-items-center rounded p-1 text-[var(--ink-tertiary)] outline-none pointer-coarse:min-w-11 hover:text-[var(--u-urgent-ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
                    >
                      <Trash2 className="size-3.5" aria-hidden />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <VoiceSection available={snapshot.voiceStatus.available} />
        </TabsPanel>
      </div>
    </div>
  );
}
