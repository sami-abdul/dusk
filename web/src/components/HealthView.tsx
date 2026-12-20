import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  History,
  KeyRound,
  PlugZap,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { SectionLabel } from '@/components/SectionLabel';
import { T3CoverageBanner } from '@/components/T3CoverageBanner';
import { Button } from '@/components/ui/button';
import { formatRelativeTime } from '@/lib/api';
import { getActionableHealthSummary, isActionableHealthCheck } from '@/lib/badges';
import { spring } from '@/lib/springs';
import type { DashboardSnapshot, HealthCheck } from '@/lib/types';

export interface HealthViewProps {
  snapshot: DashboardSnapshot;
  workspaceFilter: string;
  onSnapshot: (snap: DashboardSnapshot) => void;
  onOpenSettings?: () => void;
  onSyncNow?: () => void;
  syncing?: boolean;
  onOpenActivity?: () => void;
}

export function HealthView({
  snapshot,
  onOpenSettings,
  onSyncNow,
  syncing = false,
  onOpenActivity,
}: HealthViewProps) {
  const [passingOpen, setPassingOpen] = useState(false);
  const [accountsOpen, setAccountsOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [syncSlow, setSyncSlow] = useState(false);

  useEffect(() => {
    if (!syncing) {
      setSyncSlow(false);
      return;
    }
    const timer = window.setTimeout(() => setSyncSlow(true), 12_000);
    return () => window.clearTimeout(timer);
  }, [syncing]);
  const [activityOpen, setActivityOpen] = useState(false);

  const {
    faultyConnectors,
    reauthAlerts,
    uncoveredSignedOutSubs,
    okConnectors,
    nonOkConnectors,
    fleetNotes,
    signedOutSubs,
  } = useMemo(() => {
    const summary = getActionableHealthSummary(snapshot);
    const okList: HealthCheck[] = [];
    const nonOkList: HealthCheck[] = [];
    const notes: HealthCheck[] = [];

    for (const h of snapshot.health) {
      if (isActionableHealthCheck(h)) continue;
      if (h.category === 'connector') {
        if (h.state === 'ok') okList.push(h);
        else nonOkList.push(h);
      } else {
        notes.push(h);
      }
    }

    const signedOut = snapshot.subscriptions.filter((s) => s.state === 'signed_out');
    return {
      faultyConnectors: summary.faultyConnectors,
      reauthAlerts: summary.reauthChecks,
      uncoveredSignedOutSubs: summary.signedOutSubscriptions,
      okConnectors: okList,
      nonOkConnectors: summary.nonOkConnectors,
      fleetNotes: notes,
      signedOutSubs: signedOut,
    };
  }, [snapshot]);

  const prevSignedOutCount = signedOutSubs.length;
  useEffect(() => {
    if (prevSignedOutCount > 0) {
      setAccountsOpen(true);
    }
  }, [prevSignedOutCount]);

  const checkedConnectors = [...nonOkConnectors, ...okConnectors];
  const totalActionable =
    faultyConnectors.length + reauthAlerts.length + uncoveredSignedOutSubs.length;
  const authenticatedCount = snapshot.subscriptions.filter(
    (s) => s.state !== 'signed_out' && s.state !== 'unknown'
  ).length;
  const unknownAccountCount = snapshot.subscriptions.filter((s) => s.state === 'unknown').length;
  const showAccountsExpanded = accountsOpen;

  return (
    <div className="ci-view-reveal h-full overflow-y-auto px-5 py-6 sm:px-8">
      <div className="mx-auto max-w-4xl space-y-6 pb-8">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--hairline)] pb-4">
          <div className="min-w-0">
            <h1 className="font-display text-[22px] text-[var(--ink)]">Health</h1>
            <p className="mt-0.5 font-mono text-[11.5px] tabular-nums text-[var(--ink-tertiary)]">
              Last synced {formatRelativeTime(snapshot.syncedAt)}
            </p>
            {syncing && syncSlow && (
              <p
                role="status"
                aria-live="polite"
                data-health-sync-slow
                className="mt-1 text-xs text-[var(--ink-secondary)]"
              >
                Still syncing, taking longer than usual.
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onSyncNow && (
              <Button
                type="button"
                size="compact"
                variant="secondary"
                leadingIcon={RefreshCw}
                loading={syncing}
                data-health-sync
                onClick={onSyncNow}
              >
                Sync now
              </Button>
            )}
            {onOpenActivity && (
              <Button
                type="button"
                size="compact"
                variant="ghost"
                leadingIcon={History}
                data-health-activity
                onClick={onOpenActivity}
              >
                Activity
              </Button>
            )}
            {onOpenSettings && (
              <Button
                type="button"
                size="compact"
                variant="tertiary"
                data-open-automation-settings
                onClick={onOpenSettings}
              >
                Settings
              </Button>
            )}
          </div>
        </div>

        <T3CoverageBanner coverage={snapshot.t3Coverage} />

        {/* Calm Hero when zero connectors are faulty/degraded and zero accounts need re-authentication */}
        {totalActionable === 0 && nonOkConnectors.length === 0 && okConnectors.length === 0 ? (
          <div
            data-health-empty-connectors
            className="flex items-center gap-3.5 rounded-2xl border border-[var(--hairline)] bg-[var(--surface-muted)] px-5 py-4"
          >
            <PlugZap className="size-5 shrink-0 text-[var(--ink-tertiary)]" />
            <div>
              <p className="text-sm font-semibold text-[var(--ink)]">
                No connector checks yet
              </p>
              <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                {authenticatedCount} subscription account{authenticatedCount === 1 ? '' : 's'} authenticated
                {unknownAccountCount > 0 ? ` (${unknownAccountCount} unchecked)` : ''}.
                Connector status will appear once checks report.
              </p>
            </div>
          </div>
        ) : totalActionable === 0 && nonOkConnectors.length === 0 ? (
          <div className="flex items-center gap-3.5 rounded-2xl border border-[var(--ok)]/25 bg-[var(--ok-soft)] px-5 py-4">
            <CheckCircle2 className="size-5 shrink-0 text-[var(--ok-ink)]" />
            <div>
              <p className="text-sm font-semibold text-[var(--ink)]">
                All connectors healthy
              </p>
              <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                {authenticatedCount} subscription account{authenticatedCount === 1 ? '' : 's'} authenticated
                {unknownAccountCount > 0 ? ` (${unknownAccountCount} unchecked)` : ''}.
                Usage limits and failover are managed by your agents.
              </p>
            </div>
          </div>
        ) : totalActionable === 0 ? (
          <div className="flex items-center gap-3.5 rounded-2xl border border-[var(--u-high)]/30 bg-[var(--u-high-soft)] px-5 py-4">
            <AlertTriangle className="size-5 shrink-0 text-[var(--u-high-ink)]" />
            <div>
              <p className="text-sm font-semibold text-[var(--ink)]">
                {nonOkConnectors.length} connector{nonOkConnectors.length === 1 ? '' : 's'} degraded or unchecked
              </p>
              <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                No connector outages or sign-in prompts right now. Expand checked connectors below for status details.
              </p>
            </div>
          </div>
        ) : (
          <section className="space-y-3">
            <SectionLabel tone="urgent" count={totalActionable} className="px-1">
              Needs repair
            </SectionLabel>
            <div className="space-y-2.5">
              {[...reauthAlerts, ...faultyConnectors].map((h) => (
                <div
                  key={h.id}
                  className="rounded-2xl border border-[var(--u-urgent)]/35 bg-[var(--surface)] p-4 shadow-sm"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-start gap-3">
                      <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl bg-[var(--u-urgent-soft)] text-[var(--u-urgent-ink)]">
                        {h.id.startsWith('sub-auth:') || h.id === 'wattson:logins' ? (
                          <KeyRound className="size-4" />
                        ) : (
                          <PlugZap className="size-4" />
                        )}
                      </span>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-[var(--ink)]">{h.name}</div>
                        <p className="mt-0.5 text-xs text-[var(--u-urgent-ink)]">{h.summary}</p>
                        {h.repairHint && (
                          <p className="mt-1.5 rounded-lg bg-[var(--surface-subtle)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                            {h.repairHint}
                          </p>
                        )}
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--ink-tertiary)]">
                      {formatRelativeTime(h.lastCheckedAt)}
                    </span>
                  </div>
                </div>
              ))}
              {uncoveredSignedOutSubs.map((s) => (
                <div
                  key={`signed-out-${s.id}`}
                  className="rounded-2xl border border-[var(--u-urgent)]/35 bg-[var(--surface)] p-4 shadow-sm"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-start gap-3">
                      <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl bg-[var(--u-urgent-soft)] text-[var(--u-urgent-ink)]">
                        <KeyRound className="size-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-[var(--ink)]">
                          {s.name} ({s.provider})
                        </div>
                        <p className="mt-0.5 text-xs text-[var(--u-urgent-ink)]">
                          Account is signed out and requires re-authentication.
                        </p>
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--ink-tertiary)]">
                      {formatRelativeTime(s.updatedAt)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
            {nonOkConnectors.length > 0 && (
              <div className="flex items-center gap-3.5 rounded-2xl border border-[var(--u-high)]/30 bg-[var(--u-high-soft)] px-5 py-3.5">
                <AlertTriangle className="size-4 shrink-0 text-[var(--u-high-ink)]" />
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-[var(--ink)]">
                    Plus {nonOkConnectors.length} degraded or unchecked connector
                    {nonOkConnectors.length === 1 ? '' : 's'}
                  </p>
                  <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                    Expand checked connectors below for details, or configure automatic triage in Settings.
                  </p>
                </div>
              </div>
            )}
          </section>
        )}

        {/* Subscription authentication status (calm single row unless an account is signed out) */}
        {snapshot.subscriptions.length > 0 && (
          <section className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)]">
            <button
              type="button"
              onClick={() => setAccountsOpen((v) => !v)}
              className="flex w-full items-center justify-between px-4 py-3.5 text-left"
            >
              <div className="flex items-center gap-2.5">
                <KeyRound
                  className={`size-4 ${
                    signedOutSubs.length > 0 ? 'text-[var(--u-urgent-ink)]' : 'text-[var(--ok-ink)]'
                  }`}
                />
                <span className="text-sm font-medium text-[var(--ink)]">
                  {signedOutSubs.length > 0
                    ? `${signedOutSubs.length} of ${snapshot.subscriptions.length} accounts need sign-in`
                    : `${authenticatedCount} account${authenticatedCount === 1 ? '' : 's'} signed in`}
                </span>
              </div>
              {showAccountsExpanded ? (
                <ChevronDown className="size-4 text-[var(--ink-tertiary)]" />
              ) : (
                <ChevronRight className="size-4 text-[var(--ink-tertiary)]" />
              )}
            </button>

            <AnimatePresence>
              {showAccountsExpanded && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={spring.fast}
                  className="overflow-hidden border-t border-[var(--hairline)]"
                >
                  <div className="divide-y divide-[var(--hairline)]">
                    {snapshot.subscriptions.map((sub) => {
                      const signedOut = sub.state === 'signed_out';
                      return (
                        <div
                          key={sub.id}
                          className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs"
                        >
                          <div className="flex items-center gap-2">
                            {signedOut ? (
                              <XCircle className="size-3.5 text-[var(--u-urgent-ink)]" />
                            ) : (
                              <CheckCircle2 className="size-3.5 text-[var(--ok-ink)]" />
                            )}
                            <span className="font-medium text-[var(--ink)]">{sub.name}</span>
                            <span className="font-mono text-[10.5px] text-[var(--ink-tertiary)]">
                              {sub.provider}
                            </span>
                          </div>
                          <span
                            className={`font-mono text-[11px] ${
                              signedOut ? 'font-semibold text-[var(--u-urgent-ink)]' : 'text-[var(--ink-tertiary)]'
                            }`}
                          >
                            {signedOut ? 'Needs sign-in' : 'Authenticated'}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </section>
        )}

        {/* Non-broken connectors (collapsed by default) */}
        {checkedConnectors.length > 0 && (
          <section className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)]">
            <button
              type="button"
              onClick={() => setPassingOpen((v) => !v)}
              className="flex w-full items-center justify-between px-4 py-3.5 text-left"
            >
              <div className="flex items-center gap-2.5">
                <PlugZap
                  className={`size-4 ${
                    nonOkConnectors.length > 0 ? 'text-[var(--u-high-ink)]' : 'text-[var(--ok-ink)]'
                  }`}
                />
                <span className="text-sm font-medium text-[var(--ink)]">
                  {checkedConnectors.length} connector{checkedConnectors.length === 1 ? '' : 's'} checked
                  {nonOkConnectors.length > 0 ? ` · ${nonOkConnectors.length} degraded` : ''}
                </span>
              </div>
              {passingOpen ? (
                <ChevronDown className="size-4 text-[var(--ink-tertiary)]" />
              ) : (
                <ChevronRight className="size-4 text-[var(--ink-tertiary)]" />
              )}
            </button>
            <AnimatePresence>
              {passingOpen && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={spring.fast}
                  className="overflow-hidden border-t border-[var(--hairline)]"
                >
                  <div className="divide-y divide-[var(--hairline)]">
                    {checkedConnectors.map((h) => (
                      <div
                        key={h.id}
                        className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-[var(--ink)]">{h.name}</span>
                            {h.state !== 'ok' && (
                              <span className="rounded-full bg-[var(--u-high-soft)] px-1.5 py-0.5 text-[10.5px] font-medium capitalize text-[var(--u-high-ink)]">
                                {h.state}
                              </span>
                            )}
                          </div>
                          <div className="truncate text-[var(--ink-tertiary)]">{h.summary}</div>
                        </div>
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--ink-tertiary)]">
                          {formatRelativeTime(h.lastCheckedAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </section>
        )}

        {/* Host & Fleet Notes (uncolored, closed by default) */}
        {fleetNotes.length > 0 && (
          <section className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)]/75">
            <button
              type="button"
              onClick={() => setNotesOpen((v) => !v)}
              className="flex w-full items-center justify-between px-4 py-3 text-left text-xs text-[var(--ink-tertiary)] hover:text-[var(--ink-secondary)]"
            >
              <span>Host and agent-managed notes ({fleetNotes.length})</span>
              {notesOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
            </button>
            <AnimatePresence>
              {notesOpen && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={spring.fast}
                  className="overflow-hidden border-t border-[var(--hairline)]"
                >
                  <div className="divide-y divide-[var(--hairline)]">
                    {fleetNotes.map((h) => (
                      <div
                        key={h.id}
                        className="flex items-center justify-between gap-3 px-4 py-2 text-xs text-[var(--ink-secondary)]"
                      >
                        <div className="min-w-0">
                          <span className="font-medium text-[var(--ink)]">{h.name}</span>
                          <span className="ml-2 text-[var(--ink-tertiary)]">{h.summary}</span>
                        </div>
                        <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--ink-tertiary)]">
                          {formatRelativeTime(h.lastCheckedAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </section>
        )}

        {/* Recent Activity (collapsed by default) */}
        {snapshot.recentAudit.length > 0 && (
          <section
            data-health-recent-activity
            className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)]/75"
          >
            <button
              type="button"
              aria-expanded={activityOpen}
              onClick={() => setActivityOpen((v) => !v)}
              className="flex w-full cursor-pointer items-center justify-between px-4 py-3 text-left text-xs text-[var(--ink-tertiary)] outline-none hover:text-[var(--ink-secondary)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
            >
              <span className="flex items-center gap-2">
                <History className="size-3.5" aria-hidden />
                Recent activity ({snapshot.recentAudit.length})
              </span>
              {activityOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
            </button>
            <AnimatePresence>
              {activityOpen && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={spring.fast}
                  className="overflow-hidden border-t border-[var(--hairline)]"
                >
                  <div className="divide-y divide-[var(--hairline)]">
                    {snapshot.recentAudit.slice(0, 10).map((entry) => (
                      <div
                        key={entry.id}
                        className="flex items-center justify-between gap-3 px-4 py-2 text-xs text-[var(--ink-secondary)]"
                      >
                        <div className="min-w-0">
                          <span className="font-medium text-[var(--ink)]">{entry.summary}</span>
                          {entry.detail && (
                            <span className="ml-2 text-[var(--ink-tertiary)]">{entry.detail}</span>
                          )}
                        </div>
                        <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--ink-tertiary)]">
                          {formatRelativeTime(entry.createdAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </section>
        )}
      </div>
    </div>
  );
}
