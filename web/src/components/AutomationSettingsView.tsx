import { EnvironmentsMapView } from '@/components/environments/EnvironmentsMapView';
import { Tabs, TabsItem, TabsPanel } from '@/components/ui/tabs';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  Bell,
  BellRing,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  History,
  Loader2,
  Mic,
  Network,
  Play,
  Plug,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  buildFallbackProviderCatalog,
  ModelEffortPicker,
} from '@/components/composer/ModelEffortPicker';
import { toast } from '@/components/liquid-glass/glass-toast';
import { SettingsSkeleton } from '@/components/LoadingSkeleton';
import { SectionLabel } from '@/components/SectionLabel';
import { ContextsSection } from '@/components/settings/ContextsSection';
import { ToneBadge, type Tone } from '@/components/ToneBadge';
import { Button } from '@/components/ui/button';
import { useActionFeedback } from '@/hooks/useActionFeedback';
import { usePushNotifications, type RenewedAlerts } from '@/hooks/usePushNotifications';
import { api, ApiError, formatLocalTime, formatRelativeTime, pktHourOnLocalClock } from '@/lib/api';
import { useAgainWhenBack } from '@/lib/away';
import { lazyPart } from '@/lib/chunk-recovery';
import { pr11Api } from '@/lib/pr11-api';
import { SETTINGS_AUTOMATION_TAB, TIDYING_DISCLOSURE } from '@dusk/shared';
import type {
  AutomationIntervalMinutes,
  AutomationRunStatus,
  AutomationSettingsPatch,
  AutomationSettingsState,
  AutomationTaskConfig,
  ModelEffortSelection,
  ProviderCatalogEntry,
} from '@/lib/pr11-types';
import { spring } from '@/lib/springs';
import type { DashboardSnapshot } from '@/lib/types';
import { sectionFromLocation, SETTINGS_SECTIONS, type SettingsSectionId } from '@/lib/location-links';
import { cn } from '@/lib/utils';

const ConnectorsView = lazyPart(() =>
  import('@/components/connectors/ConnectorsView').then((m) => ({ default: m.ConnectorsView }))
);

export { SETTINGS_SECTIONS, type SettingsSectionId } from '@/lib/location-links';

const SECTION_DESCRIPTIONS: Record<SettingsSectionId, string> = {
  general: 'Automation & cleanup, push notifications, local voice, and inbox priority rules.',
  connections: 'Manage the machines that feed your inbox.',
  connectors: 'Bring trackers, mail and chat into the inbox, each only after you agree to its access.',
};

/** The section a `?tab=` link in the address names, when the view is shown on its own. */
function linkedSection(): SettingsSectionId | null {
  return typeof window === 'undefined' ? null : sectionFromLocation(window.location?.search ?? '');
}

const INTERVAL_OPTIONS: { value: AutomationIntervalMinutes; label: string }[] = [
  { value: 0, label: 'Manual only' },
  { value: 2, label: '2m' },
  { value: 5, label: '5m' },
  { value: 10, label: '10m' },
  { value: 15, label: '15m' },
  { value: 30, label: '30m' },
  { value: 60, label: '60m' },
];

const RUN_STATUS_META: Record<AutomationRunStatus, { label: string; tone: Tone }> = {
  ok: { label: 'Succeeded', tone: 'ok' },
  running: { label: 'Running', tone: 'brand' },
  error: { label: 'Failed', tone: 'urgent' },
  skipped: { label: 'Skipped', tone: 'neutral' },
  idle: { label: 'Never run', tone: 'neutral' },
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
  if (supersededWrites.length === 0) return;
  const view = activeView;
  const current = view?.getSettings() ?? null;
  if (!view || !current) return;
  const changes = supersededWrites.splice(0);
  const needsRefresh = changes.some((entry) =>
    entry.mutation === 'run'
      ? current.tasks.some((task) => task.lastStatus === 'running')
      : !matchesPatch(current, entry.mutation)
  );
  if (!needsRefresh) return;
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
  opts?: { keepExistingNotice?: boolean }
): Promise<void> {
  const readSeq = ++nextSettingsSeq;
  latestReadSeq = readSeq;
  activeReads.add(readSeq);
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
    const view = activeView;
    if (!view) return;
    const detail = err instanceof Error ? err.message : 'Server unavailable';
    if (pending) activePendingVerify = pending;
    view.setNotice({
      message: pending
        ? `Could not confirm the save. Showing the last known settings. Retry to check the server. ${detail}`
        : `Could not load automation settings. ${detail}`,
      retry: () => void loadAutomationSettings(pending),
      unread: true,
    });
    reconcileSupersededIfSettled();
  }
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
    if (runResult.runs.length && runResult.runs.every((run) => run.status === 'skipped')) {
      activeView?.setConfirmation(key, 'Skipped', 'high');
      toast.warning(task ? `${task.label} skipped` : 'Maintenance tasks skipped', {
        description: runResult.summary || 'No tasks needed work.',
      });
    } else {
      activeView?.setConfirmation(key, task ? 'Ran now' : 'Completed');
      toast.success(task ? `${task.label} finished` : 'Maintenance run finished', {
        description: runResult.summary || 'All enabled tasks completed.',
      });
    }
    reconcileSupersededIfSettled();
    return;
  }

  toast.error(task ? `${task.label} failed` : 'Maintenance run failed', {
    description: runError instanceof Error ? runError.message : 'Run failed',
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

function ToggleSwitch({
  checked,
  disabled,
  label,
  onChange,
  dataAttr,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (next: boolean) => void;
  dataAttr?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      data-toggle={dataAttr}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-6 w-10 shrink-0 cursor-pointer items-center rounded-full border p-0.5 outline-none transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)] disabled:pointer-events-none disabled:opacity-50',
        checked
          ? 'border-[var(--brand)] bg-[var(--brand)]'
          : 'border-[var(--hairline-strong)] bg-[var(--surface-subtle)]'
      )}
    >
      <span
        aria-hidden
        className={cn(
          'block size-4.5 rounded-full bg-[var(--surface-raised)] shadow-xs transition-transform duration-150',
          checked ? 'translate-x-4' : 'translate-x-0'
        )}
      />
    </button>
  );
}

export interface AutomationSettingsViewProps {
  snapshot: DashboardSnapshot;
  /** Dynamic provider catalog when pre-loaded by App; falls back to `GET /api/providers/catalog` + `snapshot.subscriptions`. */
  providerCatalog?: ProviderCatalogEntry[];
  /** The T3 profile `providerCatalog` was read under, when the server said. */
  providerCatalogProfile?: string | null;
  onRefreshCatalog?: (force?: boolean) => void;
  onSnapshot: (snap: DashboardSnapshot) => void;
  /** Whether the alerts of this browser still come, as far as the page could find out. */
  alerts?: RenewedAlerts;
  onOpenHealth?: () => void;
  /** A section shown under the page header, such as the setup tour entry. */
  intro?: ReactNode;
  /** The tab to open on. Without it, a `?tab=` link in the address decides, then General. */
  initialSection?: SettingsSectionId;
  /** Scroll the tidying plan picker into view once Settings has loaded, as the pick card asks. */
  focusTidyingPlan?: boolean;
}

/**
 * Unified Settings view:
 * - Automation & Cleanup: master toggle, single Subscription + Model + Effort selector,
 *   schedule interval pills, "Run all now", extensible task list, collapsible recent runs
 * - Connectors: consent-first Tier A (T3 MCP reuse), Tier B (OAuth PKCE), Tier C (Remote & Imported MCP)
 * - Push & Local Voice notifications and faster-whisper status
 * - Priority & Noise Rules management
 */
export function AutomationSettingsView({
  snapshot,
  providerCatalog,
  providerCatalogProfile = null,
  onRefreshCatalog,
  onSnapshot,
  alerts,
  onOpenHealth,
  intro,
  initialSection,
  focusTidyingPlan = false,
}: AutomationSettingsViewProps) {
  // An explicit section wins, so a stale `?tab=` in the address never overrides an in-app choice.
  const [activeSection, setActiveSection] = useState<SettingsSectionId>(
    () => initialSection ?? linkedSection() ?? 'general'
  );
  const [settings, setSettings] = useState<AutomationSettingsState | null>(null);
  const [notice, setNotice] = useState<SettingsNotice | null>(null);
  const [slowLoad, setSlowLoad] = useState(false);
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => snapshotBusyKeys());
  useAgainWhenBack(Boolean(notice?.unread), () => notice?.retry?.());
  const loading = !settings && !notice;
  const loaded = settings !== null;
  useEffect(() => {
    if (!focusTidyingPlan || !loaded || typeof document === 'undefined') return;
    const frame = requestAnimationFrame(() => {
      document.querySelector('[data-tidy-disclosure]')?.scrollIntoView({ block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusTidyingPlan, loaded]);
  const settingsRef = useRef<AutomationSettingsState | null>(settings);
  settingsRef.current = settings;
  const onSnapshotRef = useRef(onSnapshot);
  onSnapshotRef.current = onSnapshot;
  const [fetchedCatalog, setFetchedCatalog] = useState<ProviderCatalogEntry[]>([]);
  const [fetchedProfile, setFetchedProfile] = useState<string | null>(null);
  // Bumped to read this page's own plan list again, as when it names another T3 profile.
  const [catalogReads, setCatalogReads] = useState(0);
  const [runsOpen, setRunsOpen] = useState(false);
  const [pushAction, setPushAction] = useState<'enable' | 'test' | null>(null);

  const actions = useActionFeedback();
  const { clearConfirmation, setConfirmation } = actions;
  const push = usePushNotifications(snapshot.pushStatus.vapidPublicKey);
  const enablePush = async () => {
    setPushAction('enable');
    try {
      const ok = await push.enable();
      if (ok) {
        alerts?.settled();
        const snap = await api.getSnapshot();
        onSnapshot(snap);
      }
    } catch (err) {
      toast.error('Push setup failed', { description: (err as Error).message });
    } finally {
      setPushAction(null);
    }
  };

  useEffect(() => {
    const subscriber: SettingsViewSubscriber = {
      applySettings: (next) => {
        settingsRef.current = next;
        setSettings(next);
        setSlowLoad(false);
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

  // Load and refresh dynamic provider catalog if parent did not supply one.
  useEffect(() => {
    if (providerCatalog && providerCatalog.length > 0) return;
    let active = true;
    void pr11Api
      .getProviderCatalogListing()
      .then(({ providers, profile }) => {
        if (!active) return;
        setFetchedCatalog(providers);
        setFetchedProfile(profile);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [providerCatalog, snapshot.syncedAt, catalogReads]);

  const activeLiveCatalog = useMemo(() => {
    if (providerCatalog && providerCatalog.length > 0) return providerCatalog;
    if (fetchedCatalog.length > 0) return fetchedCatalog;
    return [];
  }, [providerCatalog, fetchedCatalog]);

  // The T3 profile of the plan list on screen, and the newest profile the app's own list names, even
  // when that list is empty. When either is not the one these settings were read under, T3 has moved
  // to another profile: no list is shown, and the settings and both lists are read again.
  const shownProfile = providerCatalog && providerCatalog.length > 0
    ? providerCatalogProfile
    : fetchedCatalog.length > 0 ? fetchedProfile : null;
  const listOutOfDate = Boolean(
    settings && [shownProfile, providerCatalogProfile].some((profile) => profile && profile !== settings.profile)
  );
  useEffect(() => {
    if (!listOutOfDate) return;
    void loadAutomationSettings();
    onRefreshCatalog?.(true);
    setCatalogReads((n) => n + 1);
  }, [listOutOfDate, shownProfile, providerCatalogProfile, settings?.profile, onRefreshCatalog]);

  const catalogEntries = useMemo(() => {
    if (listOutOfDate) return [];
    if (activeLiveCatalog.length > 0) return activeLiveCatalog;
    return buildFallbackProviderCatalog(snapshot.subscriptions, {
      activeProviderId: settings?.provider,
      activeModel: settings?.model,
    });
  }, [listOutOfDate, activeLiveCatalog, snapshot.subscriptions, settings?.provider, settings?.model]);

  const savedModelRetired = useMemo(() => {
    if (!settings?.provider || !settings?.model || activeLiveCatalog.length === 0) return false;
    const entry = activeLiveCatalog.find((e) => e.providerId === settings.provider);
    if (!entry) return true;
    return entry.models.length > 0 && !entry.models.some((m) => m.id === settings.model);
  }, [settings?.provider, settings?.model, activeLiveCatalog]);

  const savePatch = useCallback(
    async (key: string, patch: AutomationSettingsPatch, confirmLabel = 'Saved') => {
      await saveAutomationPatch(key, patch, confirmLabel);
    },
    []
  );

  // Every change to the plan names the T3 profile its list was read under; the server refuses it
  // once T3 uses another one.
  const handleModelEffortSelect = useCallback(
    (selection: ModelEffortSelection, profile = settingsRef.current?.profile) => {
      if (!profile) {
        // These settings do not say which T3 profile they came from: read them again, not a silent no-op.
        toast.error('Settings update failed', { description: 'Reload Settings and pick the plan again.' });
        void loadAutomationSettings();
        return;
      }
      void savePatch(
        'model-effort',
        {
          provider: selection.providerId,
          model: selection.model,
          effort: selection.effort,
          profile,
        },
        'Model updated'
      );
    },
    [savePatch]
  );

  const handleRun = useCallback(async (task?: AutomationTaskConfig) => {
    await runAutomationAction(task);
  }, []);

  const enabledTaskCount = useMemo(
    () => (settings ? settings.tasks.filter((t) => t.enabled).length : 0),
    [settings]
  );

  const runAllBusy = busyKeys.has('run-all');
  const modelConfirm = actions.getConfirmation('model-effort');
  const intervalConfirm = actions.getConfirmation('interval');

  return (
    <div
      data-settings-view
      className="ci-view-reveal h-full overflow-y-auto px-5 py-6 sm:px-8"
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
              {onOpenHealth && activeSection !== 'connections' && (
                <Button
                  type="button"
                  size="compact"
                  variant="tertiary"
                  onClick={onOpenHealth}
                >
                  Inspect Health
                </Button>
              )}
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
                  Run all now
                </Button>
              )}
            </div>
          </div>

          <Tabs
            selectedIndex={SETTINGS_SECTIONS.indexOf(activeSection)}
            onSelect={(index) => setActiveSection(SETTINGS_SECTIONS[index] ?? 'general')}
            size="compact"
            idPrefix="settings"
            aria-label="Settings sections"
          >
            <TabsItem index={0} label={SETTINGS_AUTOMATION_TAB} icon={SlidersHorizontal} data-settings-tab="general" />
            <TabsItem index={1} label="Connections" icon={Network} data-settings-tab="connections" />
            <TabsItem index={2} label="Connectors" icon={Plug} data-settings-tab="connectors" />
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
              onOpenHealth={onOpenHealth}
            />
          </Suspense>
        </TabsPanel>
        <TabsPanel
          index={0}
          selectedIndex={SETTINGS_SECTIONS.indexOf(activeSection)}
          idPrefix="settings"
          className="space-y-6"
        >

        {intro}

        <ContextsSection visibility={snapshot.contextVisibility} onSnapshot={onSnapshot} />

        {notice && (
          <div
            role="alert"
            className={cn(
              'flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-5 py-4 text-[13px]',
              settings
                ? 'border-[var(--u-high-edge)] bg-[var(--u-high-soft)] text-[var(--u-high-ink)]'
                : 'border-[var(--u-urgent-edge)] bg-[var(--u-urgent-soft)] text-[var(--u-urgent-ink)]'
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
                  <span>Still loading automation settings…</span>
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
            <section className="divide-y divide-[var(--hairline)] rounded-2xl border border-[var(--hairline)] bg-[var(--surface)]">
              {/* Row 1: Master toggle */}
              <div className="flex items-center justify-between gap-4 px-5 py-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2
                      className="text-[14px] leading-[20px] text-[var(--ink)]"
                      style={{ fontVariationSettings: '"wght" 600' }}
                    >
                      Automated maintenance
                    </h2>
                    <ToneBadge tone={settings.enabled ? 'ok' : 'neutral'}>
                      {settings.enabled ? 'Enabled' : 'Paused'}
                    </ToneBadge>
                  </div>
                  <p className="mt-0.5 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
                    Run enabled cleanup and reconciliation tasks automatically on the schedule below.
                  </p>
                </div>
                <ToggleSwitch
                  checked={settings.enabled}
                  disabled={busyKeys.has('master-toggle')}
                  label="Automated maintenance"
                  dataAttr="master-automation"
                  onChange={(next) =>
                    void savePatch('master-toggle', { enabled: next }, next ? 'Enabled' : 'Paused')
                  }
                />
              </div>

              {/* Row 2: Unified Subscription + Model + Effort picker */}
              <div className="px-5 py-4">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Sparkles className="size-3.5 text-[var(--brand-ink)]" aria-hidden />
                    <span
                      className="text-[13px] text-[var(--ink)]"
                      style={{ fontVariationSettings: '"wght" 600' }}
                    >
                      Provider, model &amp; thinking level
                    </span>
                  </div>
                  {modelConfirm && (
                    <ToneBadge
                      tone="ok"
                      icon={<Check className="size-2.5" strokeWidth={2.5} aria-hidden />}
                    >
                      {modelConfirm.label}
                    </ToneBadge>
                  )}
                </div>
                <p className="mb-3 text-[12px] leading-[17px] text-[var(--ink-tertiary)]">
                  Fixed rules run first, and the plan you pick handles the unclear cases.
                </p>
                <p data-tidy-disclosure className="mb-3 text-[12px] leading-[17px] text-[var(--ink-secondary)]">
                  {TIDYING_DISCLOSURE}
                </p>
                <ModelEffortPicker
                  entries={catalogEntries}
                  providerId={settings.provider}
                  model={savedModelRetired ? '' : settings.model}
                  effort={savedModelRetired ? null : settings.effort}
                  mode="popover"
                  triggerVariant="field"
                  side="bottom"
                  align="start"
                  onRefreshCatalog={() => onRefreshCatalog?.(false)}
                  saving={busyKeys.has('model-effort')}
                  onSelect={handleModelEffortSelect}
                />
                {settings.providerNote && (
                  <p data-provider-note className="mt-2 text-[11.5px] leading-[16px] text-[var(--ink-secondary)]">
                    {settings.providerNote}
                  </p>
                )}
                {!settings.provider && settings.suggestedPlan && (
                  <div data-suggested-plan className="mt-2 flex flex-wrap items-center gap-2">
                    <p className="text-[11.5px] leading-[16px] text-[var(--ink-secondary)]">
                      {settings.suggestedPlan.displayName} is ready, so it is offered first.
                    </p>
                    <Button
                      type="button"
                      size="compact"
                      variant="primary"
                      data-use-suggested-plan
                      loading={busyKeys.has('model-effort')}
                      onClick={() => {
                        const plan = settings.suggestedPlan!;
                        handleModelEffortSelect({ providerId: plan.provider, model: plan.model, effort: plan.effort }, plan.profile);
                      }}
                    >
                      Use {settings.suggestedPlan.displayName}
                    </Button>
                  </div>
                )}
                {savedModelRetired && (
                  <p
                    data-retired-model-notice
                    className="mt-2 text-[11.5px] leading-[16px] text-[var(--u-high-ink)]"
                  >
                    Previously configured model is no longer available in T3. Pick a current model above.
                  </p>
                )}
              </div>

              {/* Row 3: Schedule interval pills */}
              <div className="px-5 py-4">
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Clock className="size-3.5 text-[var(--ink-tertiary)]" aria-hidden />
                    <span
                      className="text-[13px] text-[var(--ink)]"
                      style={{ fontVariationSettings: '"wght" 600' }}
                    >
                      Schedule interval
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
                  aria-label="Automation schedule interval"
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

            {/* Extensible Task List */}
            <section className="space-y-3">
              <SectionLabel count={settings.tasks.length} className="px-1">
                Maintenance tasks
              </SectionLabel>

              {settings.tasks.length === 0 ? (
                <div className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] px-5 py-6 text-center text-[13px] text-[var(--ink-tertiary)]">
                  No maintenance tasks registered by the backend.
                </div>
              ) : (
                <div className="space-y-2.5" data-automation-task-list>
                  {settings.tasks.map((task) => {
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
                          task.lastStatus === 'error'
                            ? 'border-[var(--u-urgent-edge)]'
                            : 'border-[var(--hairline)] hover:border-[var(--hairline-strong)]'
                        )}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <SlidersHorizontal
                                className="size-3.5 shrink-0 text-[var(--ink-tertiary)]"
                                aria-hidden
                              />
                              <h3
                                className="text-[14px] leading-[20px] text-[var(--ink)]"
                                style={{ fontVariationSettings: '"wght" 600' }}
                              >
                                {task.label}
                              </h3>
                              <ToneBadge tone={statusMeta.tone}>{statusMeta.label}</ToneBadge>
                              {taskConfirm && (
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

                            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[var(--ink-tertiary)]">
                              <span className="font-mono tabular-nums">
                                {task.lastRunAt
                                  ? `Last run ${formatRelativeTime(task.lastRunAt)}`
                                  : 'Not run yet'}
                              </span>
                              {typeof task.lastDurationMs === 'number' && (
                                <span className="font-mono tabular-nums">
                                  {(task.lastDurationMs / 1000).toFixed(1)}s
                                </span>
                              )}
                              {task.lastSummary && (
                                <span className="text-[var(--ink-secondary)]">
                                  {task.lastSummary}
                                </span>
                              )}
                            </div>

                            {task.lastError && (
                              <p className="mt-2 rounded-lg bg-[var(--u-urgent-soft)] px-2.5 py-1.5 text-[12px] leading-[17px] text-[var(--u-urgent-ink)]">
                                {task.lastError}
                              </p>
                            )}
                          </div>

                          <div className="flex shrink-0 items-center gap-2.5">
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
                            <ToggleSwitch
                              checked={task.enabled}
                              disabled={taskToggleBusy}
                              label={`Toggle ${task.label}`}
                              dataAttr={`task:${task.id}`}
                              onChange={(next) =>
                                void savePatch(
                                  `toggle-task:${task.id}`,
                                  { tasks: { [task.id]: next } },
                                  next ? 'Enabled' : 'Disabled'
                                )
                              }
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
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
                        No maintenance runs recorded yet.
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

        {/* Push Notifications, Local Voice & Learned Priority/Noise Rules */}
        <section
          aria-label="Notifications, voice, and priority rules"
          className="grid grid-cols-1 gap-4 lg:grid-cols-2"
        >
          <div
            data-settings-push-voice
            className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] p-4"
          >
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--ink)]">
              <Bell className="size-4 text-[var(--brand)]" aria-hidden />
              Push &amp; Local Voice
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">
              Alerts fire only on unresolved human asks, faulty connectors, and subscriptions needing
              sign-in. Quiet hours:{' '}
              <span className="font-mono">
                {pktHourOnLocalClock(snapshot.pushStatus.quietHoursPkt.start)}-
                {pktHourOnLocalClock(snapshot.pushStatus.quietHoursPkt.end)}
              </span>
              .
            </p>
            {alerts?.lost && (
              <div
                role="status"
                className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--u-high-edge)] bg-[var(--u-high-soft)] px-3 py-2 text-xs text-[var(--u-high-ink)]"
              >
                This browser may get no alerts until you turn them on again.
                <Button
                  type="button"
                  size="compact"
                  variant="secondary"
                  disabled={push.busy}
                  onClick={() => void enablePush()}
                >
                  Turn on again
                </Button>
              </div>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={push.busy}
                data-enable-push
                onClick={() => void enablePush()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--brand)] px-3 py-1.5 text-xs font-semibold text-[var(--on-brand)] outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)] disabled:opacity-50"
              >
                {push.busy && pushAction === 'enable' ? (
                  <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden />
                ) : (
                  <BellRing className="size-3.5" aria-hidden />
                )}
                Enable Push ({snapshot.pushStatus.subscriptionCount})
              </button>
              <button
                type="button"
                disabled={push.busy || snapshot.pushStatus.subscriptionCount === 0}
                data-send-test-push
                onClick={async () => {
                  setPushAction('test');
                  try {
                    await push.sendTest();
                  } finally {
                    setPushAction(null);
                  }
                }}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)] disabled:opacity-40"
              >
                {push.busy && pushAction === 'test' && (
                  <Loader2 className="size-3 motion-safe:animate-spin" aria-hidden />
                )}
                Send Test
              </button>
            </div>
            {push.status && (
              <p className="mt-2 text-xs text-[var(--ink-secondary)]">{push.status}</p>
            )}
            <div className="mt-4 flex items-center justify-between border-t border-[var(--hairline)] pt-3 text-xs">
              <span className="flex items-center gap-1.5 text-[var(--ink-secondary)]">
                <Mic className="size-3.5" aria-hidden />
                faster-whisper ({snapshot.voiceStatus.model})
              </span>
              <span
                className={`font-mono ${
                  snapshot.voiceStatus.available ? 'text-[var(--ok-ink)]' : 'text-[var(--ink-tertiary)]'
                }`}
              >
                {snapshot.voiceStatus.available
                  ? snapshot.voiceStatus.warm
                    ? 'Warm'
                    : 'Ready'
                  : 'Not installed'}
              </span>
            </div>
          </div>

          <div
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
                        className="cursor-pointer rounded-lg border border-[var(--hairline-strong)] px-2 py-0.5 text-[11px] text-[var(--ink-secondary)] outline-none hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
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
                        className="cursor-pointer rounded p-1 text-[var(--ink-tertiary)] outline-none hover:text-[var(--u-urgent-ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
                      >
                        <Trash2 className="size-3.5" aria-hidden />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
        </TabsPanel>
      </div>
    </div>
  );
}
