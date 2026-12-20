import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  Play,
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
import { ToneBadge, type Tone } from '@/components/ToneBadge';
import { Button } from '@/components/ui/button';
import { useActionFeedback } from '@/hooks/useActionFeedback';
import { usePushNotifications } from '@/hooks/usePushNotifications';
import { api, ApiError, formatPktTime, formatRelativeTime } from '@/lib/api';
import { pr11Api } from '@/lib/pr11-api';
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
import { cn } from '@/lib/utils';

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

type PendingSave = { patch: AutomationSettingsPatch; retry: () => void };
type SettingsNotice = { message: string; retry?: () => void };
type SettingsMutation = AutomationSettingsPatch | 'run';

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
  onRefreshCatalog?: (force?: boolean) => void;
  onSnapshot: (snap: DashboardSnapshot) => void;
  onOpenHealth?: () => void;
}

/**
 * Unified Settings view:
 * - Automation & Cleanup: master toggle, single Subscription + Model + Effort selector,
 *   schedule interval pills, "Run all now", extensible task list, collapsible recent runs
 * - Push & Local Voice notifications and faster-whisper status
 * - Priority & Noise Rules management
 */
export function AutomationSettingsView({
  snapshot,
  providerCatalog,
  onRefreshCatalog,
  onSnapshot,
  onOpenHealth,
}: AutomationSettingsViewProps) {
  const [settings, setSettings] = useState<AutomationSettingsState | null>(null);
  const [notice, setNotice] = useState<SettingsNotice | null>(null);
  const loading = !settings && !notice;
  const sequence = useRef(0);
  const superseded = useRef<SettingsMutation[]>([]);
  const [fetchedCatalog, setFetchedCatalog] = useState<ProviderCatalogEntry[]>([]);
  const [runsOpen, setRunsOpen] = useState(false);
  const [pushAction, setPushAction] = useState<'enable' | 'test' | null>(null);

  const actions = useActionFeedback();
  const { clearConfirmation, setConfirmation, runAction } = actions;
  const push = usePushNotifications(snapshot.pushStatus.vapidPublicKey);

  // All requests return a whole settings snapshot, even when only one control changed.
  const beginRequest = useCallback(() => {
    clearConfirmation('interval');
    clearConfirmation('model-effort');
    setNotice(null);
    return ++sequence.current;
  }, [clearConfirmation]);

  const isSuperseded = useCallback((request: number, mutation: SettingsMutation) => {
    if (request === sequence.current) return false;
    superseded.current.push(mutation);
    return true;
  }, []);

  const loadSettings = useCallback(async (pending?: PendingSave) => {
    const request = beginRequest();
    if (pending) setNotice({ message: 'Could not confirm the save. Checking the server…' });
    try {
      const data = await pr11Api.getAutomationSettings();
      if (request !== sequence.current) return;
      setSettings(data);
      if (pending) {
        setNotice(
          matchesPatch(data, pending.patch)
            ? { message: 'The save response was missing or invalid. The server now shows your change.' }
            : {
                message: 'The server does not show your change. Retry to save it again.',
                retry: pending.retry,
              }
        );
      }
    } catch (err) {
      if (request !== sequence.current) return;
      const detail = err instanceof Error ? err.message : 'Server unavailable';
      setNotice({
        message: pending
          ? `Could not confirm the save. Showing the last known settings. Retry to check the server. ${detail}`
          : `Could not load automation settings. ${detail}`,
        retry: () => void loadSettings(pending),
      });
    }
  }, [beginRequest]);

  useEffect(() => {
    void loadSettings();
    return () => { ++sequence.current; };
  }, [loadSettings]);

  // A newer response may still show a running task or miss a concurrent change.
  // Wait for all controls to settle so a refresh cannot invalidate an in-flight save.
  useEffect(() => {
    if (actions.isAnyBusy || !superseded.current.length) return;
    const changes = superseded.current.splice(0);
    if (!settings || notice) return;
    const needsRefresh = changes.some((change) =>
      change === 'run'
        ? settings.tasks.some((task) => task.lastStatus === 'running')
        : !matchesPatch(settings, change)
    );
    if (needsRefresh) void loadSettings();
  }, [actions.isAnyBusy, loadSettings, notice, settings]);

  // Load and refresh dynamic provider catalog if parent did not supply one.
  useEffect(() => {
    if (providerCatalog && providerCatalog.length > 0) return;
    let active = true;
    void pr11Api
      .getProviderCatalog()
      .then((entries) => {
        if (active) setFetchedCatalog(entries);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [providerCatalog, snapshot.syncedAt]);

  const activeLiveCatalog = useMemo(() => {
    if (providerCatalog && providerCatalog.length > 0) return providerCatalog;
    if (fetchedCatalog.length > 0) return fetchedCatalog;
    return [];
  }, [providerCatalog, fetchedCatalog]);

  const catalogEntries = useMemo(() => {
    if (activeLiveCatalog.length > 0) return activeLiveCatalog;
    return buildFallbackProviderCatalog(snapshot.subscriptions, {
      activeProviderId: settings?.provider,
      activeModel: settings?.model,
    });
  }, [activeLiveCatalog, snapshot.subscriptions, settings?.provider, settings?.model]);

  const savedModelRetired = useMemo(() => {
    if (!settings?.provider || !settings?.model || activeLiveCatalog.length === 0) return false;
    const entry = activeLiveCatalog.find((e) => e.providerId === settings.provider);
    if (!entry) return true;
    return entry.models.length > 0 && !entry.models.some((m) => m.id === settings.model);
  }, [settings?.provider, settings?.model, activeLiveCatalog]);

  const savePatch = useCallback(
    async (key: string, patch: AutomationSettingsPatch, confirmLabel = 'Saved') => {
      await runAction(key, 'Saving', async () => {
        const request = beginRequest();
        try {
          const updated = await pr11Api.updateAutomationSettings(patch);
          if (isSuperseded(request, patch)) return;
          if (matchesPatch(updated, patch)) {
            setSettings(updated);
            setConfirmation(key, confirmLabel);
            return;
          }
        } catch (err) {
          if (isSuperseded(request, patch)) return;
          if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 408) {
            toast.error('Settings update failed', { description: err.message });
            return;
          }
        }
        // A lost or invalid acknowledgement can follow a committed write. Read before retrying.
        await loadSettings({ patch, retry: () => void savePatch(key, patch, confirmLabel) });
      });
    },
    [beginRequest, isSuperseded, loadSettings, runAction, setConfirmation]
  );

  const handleModelEffortSelect = useCallback(
    (selection: ModelEffortSelection) => {
      void savePatch(
        'model-effort',
        {
          provider: selection.providerId,
          model: selection.model,
          effort: selection.effort,
        },
        'Model updated'
      );
    },
    [savePatch]
  );

  const handleRun = useCallback(
    async (task?: AutomationTaskConfig) => {
      const key = task ? `run-task:${task.id}` : 'run-all';
      const label = task ? 'Running' : 'Running all tasks';
      await runAction(key, label, async () => {
        const request = beginRequest();
        clearConfirmation(key);
        try {
          const result = await (task ? pr11Api.runAutomationTask(task.id) : pr11Api.runAllAutomation());
          if (isSuperseded(request, 'run')) return;
          setSettings(result.settings);
          onSnapshot(result.snapshot);
          if (result.runs.length && result.runs.every((run) => run.status === 'skipped')) {
            setConfirmation(key, 'Skipped', 'high');
            toast.warning(task ? `${task.label} skipped` : 'Maintenance tasks skipped', {
              description: result.summary || 'No tasks needed work.',
            });
            return;
          }
          setConfirmation(key, task ? 'Ran now' : 'Completed');
          toast.success(task ? `${task.label} finished` : 'Maintenance run finished', {
            description: result.summary || 'All enabled tasks completed.',
          });
        } catch (err) {
          if (isSuperseded(request, 'run')) return;
          toast.error(task ? `${task.label} failed` : 'Maintenance run failed', {
            description: err instanceof Error ? err.message : 'Run failed',
          });
          // A rejected run can still have changed task history. Never apply its response.
          if (err instanceof ApiError && err.status === 200) await loadSettings();
        }
      });
    },
    [beginRequest, clearConfirmation, isSuperseded, loadSettings, onSnapshot, runAction, setConfirmation]
  );

  const enabledTaskCount = useMemo(
    () => (settings ? settings.tasks.filter((t) => t.enabled).length : 0),
    [settings]
  );

  const runAllBusy = actions.isBusy('run-all');
  const modelConfirm = actions.getConfirmation('model-effort');
  const intervalConfirm = actions.getConfirmation('interval');

  return (
    <div
      data-settings-view
      className="ci-view-reveal h-full overflow-y-auto px-5 py-6 sm:px-8"
    >
      <div className="mx-auto max-w-4xl space-y-6 pb-10">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--hairline)] pb-4">
          <div className="min-w-0">
            <h1 className="font-display text-[22px] text-[var(--ink)]">
              Settings
            </h1>
            <p className="mt-1 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
              Automation &amp; cleanup, push notifications, local voice, and inbox priority rules.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onOpenHealth && (
              <Button
                type="button"
                size="compact"
                variant="tertiary"
                onClick={onOpenHealth}
              >
                Inspect Health
              </Button>
            )}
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
          </div>
        </div>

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
          <SettingsSkeleton />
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
                  disabled={actions.isBusy('master-toggle')}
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
                  One model configuration powers every maintenance task below.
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
                  saving={actions.isBusy('model-effort')}
                  onSelect={handleModelEffortSelect}
                />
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
                        disabled={actions.isBusy('interval')}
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
                    const taskRunBusy = actions.isBusy(`run-task:${task.id}`) || task.lastStatus === 'running';
                    const taskToggleBusy = actions.isBusy(`toggle-task:${task.id}`);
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
                                {formatPktTime(run.startedAt)}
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
                {String(snapshot.pushStatus.quietHoursPkt.start).padStart(2, '0')}:00-
                {String(snapshot.pushStatus.quietHoursPkt.end).padStart(2, '0')}:00 PKT
              </span>
              .
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={push.busy}
                data-enable-push
                onClick={async () => {
                  setPushAction('enable');
                  try {
                    const ok = await push.enable();
                    if (ok) {
                      const snap = await api.getSnapshot();
                      onSnapshot(snap);
                    }
                  } catch (err) {
                    toast.error('Push setup failed', { description: (err as Error).message });
                  } finally {
                    setPushAction(null);
                  }
                }}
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
                  snapshot.voiceStatus.available ? 'text-[var(--ok-ink)]' : 'text-[var(--u-high-ink)]'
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
      </div>
    </div>
  );
}
