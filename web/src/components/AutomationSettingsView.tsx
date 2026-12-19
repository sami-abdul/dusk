import { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  History,
  Loader2,
  Play,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  XCircle,
} from 'lucide-react';
import {
  buildFallbackProviderCatalog,
  ModelEffortPicker,
} from '@/components/composer/ModelEffortPicker';
import { toast } from '@/components/liquid-glass/glass-toast';
import { SectionLabel } from '@/components/SectionLabel';
import { ToneBadge, type Tone } from '@/components/ToneBadge';
import { Button } from '@/components/ui/button';
import { useActionFeedback } from '@/hooks/useActionFeedback';
import { formatPktTime, formatRelativeTime } from '@/lib/api';
import { pr11Api } from '@/lib/pr11-api';
import type {
  AutomationIntervalMinutes,
  AutomationRunStatus,
  AutomationSettingsPatch,
  AutomationSettingsState,
  ModelEffortSelection,
  ProviderCatalogEntry,
} from '@/lib/pr11-types';
import { spring } from '@/lib/springs';
import type { DashboardSnapshot } from '@/lib/types';
import { cn } from '@/lib/utils';

const INTERVAL_OPTIONS: { value: AutomationIntervalMinutes; label: string }[] = [
  { value: 0, label: 'Manual only' },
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
  onSnapshot: (snap: DashboardSnapshot) => void;
  onOpenHealth?: () => void;
}

/**
 * Unified Automation & Cleanup Settings view:
 * - Master toggle ("Automated maintenance")
 * - Single unified Subscription + Model + Effort selector powered by `ModelEffortPicker`
 * - Schedule interval pills (Manual only, 10m, 15m, 30m, 60m)
 * - "Run all now" button with live spinner + summary toast
 * - Extensible task list (reconcile_cards, reconcile_comms, triage_degraded_health, + any future task)
 * - Collapsible recent runs history
 */
export function AutomationSettingsView({
  snapshot,
  providerCatalog,
  onSnapshot,
  onOpenHealth,
}: AutomationSettingsViewProps) {
  const [settings, setSettings] = useState<AutomationSettingsState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [fetchedCatalog, setFetchedCatalog] = useState<ProviderCatalogEntry[]>([]);
  const [runsOpen, setRunsOpen] = useState(false);

  const actions = useActionFeedback();

  const loadSettings = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
      setLoadError(null);
    }
    try {
      const data = await pr11Api.getAutomationSettings();
      setSettings(data);
      setLoadError(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not load automation settings';
      setLoadError(msg);
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings(false);
  }, [loadSettings]);

  // Load dynamic provider catalog if parent did not supply one.
  useEffect(() => {
    if (providerCatalog && providerCatalog.length > 0) return;
    let active = true;
    void pr11Api
      .getProviderCatalog()
      .then((entries) => {
        if (active && entries.length > 0) setFetchedCatalog(entries);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [providerCatalog]);

  const catalogEntries = useMemo(() => {
    if (providerCatalog && providerCatalog.length > 0) return providerCatalog;
    if (fetchedCatalog.length > 0) return fetchedCatalog;
    return buildFallbackProviderCatalog(snapshot.subscriptions, {
      activeProviderId: settings?.provider,
      activeModel: settings?.model,
    });
  }, [providerCatalog, fetchedCatalog, snapshot.subscriptions, settings?.provider, settings?.model]);

  const savePatch = useCallback(
    async (key: string, patch: AutomationSettingsPatch, confirmLabel = 'Saved') => {
      await actions.runAction(
        key,
        'Saving',
        async () => {
          const updated = await pr11Api.updateAutomationSettings(patch);
          setSettings(updated);
          return updated;
        },
        {
          confirmLabel,
          onError: (err) => {
            toast.error('Settings update failed', {
              description: err instanceof Error ? err.message : 'Could not save settings',
            });
          },
        }
      );
    },
    [actions]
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

  const handleRunAll = useCallback(async () => {
    await actions.runAction(
      'run-all',
      'Running all tasks',
      async () => {
        const res = await pr11Api.runAllAutomation();
        if (res.snapshot) onSnapshot(res.snapshot);
        if (res.settings) setSettings(res.settings);
        else await loadSettings(true);
        const runs = Array.isArray(res.runs) ? res.runs : res.run ? [res.run] : [];
        const failedRuns = runs.filter((r) => r.status === 'error');
        const skippedRuns = runs.filter((r) => r.status === 'skipped');
        if (!res.ok || failedRuns.length > 0) {
          const detail =
            failedRuns
              .map((r) => `${r.taskLabel || r.taskId}: ${r.error || 'failed'}`)
              .join('; ') ||
            res.summary ||
            'One or more automation tasks failed.';
          throw new Error(detail);
        }
        if (runs.length > 0 && skippedRuns.length === runs.length) {
          actions.setConfirmation('run-all', 'Skipped', 'high');
          toast.warning('Maintenance tasks skipped', {
            description: res.summary || skippedRuns[0]?.summary || 'No tasks needed work.',
          });
          return res;
        }
        actions.setConfirmation('run-all', 'Completed', 'ok');
        toast.success('Maintenance run finished', {
          description: res.summary || 'All enabled tasks completed.',
        });
        return res;
      },
      {
        onError: (err) => {
          toast.error('Maintenance run failed', {
            description: err instanceof Error ? err.message : 'Run failed',
          });
        },
      }
    );
  }, [actions, onSnapshot, loadSettings]);

  const handleRunTask = useCallback(
    async (taskId: string, taskLabel: string) => {
      await actions.runAction(
        `run-task:${taskId}`,
        'Running',
        async () => {
          const res = await pr11Api.runAutomationTask(taskId);
          if (res.snapshot) onSnapshot(res.snapshot);
          if (res.settings) setSettings(res.settings);
          else await loadSettings(true);
          const run = res.run ?? (Array.isArray(res.runs) ? res.runs[0] : undefined);
          if (!res.ok || run?.status === 'error') {
            throw new Error(run?.error || res.summary || `${taskLabel} failed`);
          }
          if (run?.status === 'skipped') {
            actions.setConfirmation(`run-task:${taskId}`, 'Skipped', 'high');
            toast.warning(`${taskLabel} skipped`, {
              description: run.summary || res.summary || undefined,
            });
            return res;
          }
          actions.setConfirmation(`run-task:${taskId}`, 'Ran now', 'ok');
          toast.success(`${taskLabel} finished`, {
            description: res.summary || run?.summary || undefined,
          });
          return res;
        },
        {
          onError: (err) => {
            toast.error(`${taskLabel} failed`, {
              description: err instanceof Error ? err.message : 'Task failed',
            });
          },
        }
      );
    },
    [actions, onSnapshot, loadSettings]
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
              Automation &amp; Cleanup
            </h1>
            <p className="mt-1 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
              Background maintenance tasks share one model slot and interval schedule.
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
              onClick={() => void handleRunAll()}
            >
              Run all now
            </Button>
          </div>
        </div>

        {loading && !settings ? (
          <div className="flex items-center gap-2.5 rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] px-5 py-8 text-[13px] text-[var(--ink-tertiary)]">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            Loading automation settings...
          </div>
        ) : loadError && !settings ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--u-urgent-edge)] bg-[var(--u-urgent-soft)] px-5 py-4 text-[13px] text-[var(--u-urgent-ink)]"
          >
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="size-4 shrink-0" aria-hidden />
              <span>Could not load automation settings: {loadError}</span>
            </div>
            <Button
              type="button"
              size="compact"
              variant="secondary"
              leadingIcon={RefreshCw}
              onClick={() => void loadSettings(false)}
            >
              Retry
            </Button>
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
                  model={settings.model}
                  effort={settings.effort}
                  mode="popover"
                  triggerVariant="field"
                  side="bottom"
                  align="start"
                  saving={actions.isBusy('model-effort')}
                  onSelect={handleModelEffortSelect}
                />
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
                              onClick={() => void handleRunTask(task.id, task.label)}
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
      </div>
    </div>
  );
}
