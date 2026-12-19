import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  Bell,
  BellRing,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  KeyRound,
  Mic,
  PlugZap,
  SlidersHorizontal,
  Trash2,
  XCircle,
} from 'lucide-react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { SectionLabel } from '@/components/SectionLabel';
import { T3CoverageBanner } from '@/components/T3CoverageBanner';
import { Button } from '@/components/ui/button';
import { usePushNotifications } from '@/hooks/usePushNotifications';
import { api, formatRelativeTime } from '@/lib/api';
import { getActionableHealthSummary, isActionableHealthCheck } from '@/lib/badges';
import { spring } from '@/lib/springs';
import type { DashboardSnapshot, HealthCheck } from '@/lib/types';

interface HealthViewProps {
  snapshot: DashboardSnapshot;
  workspaceFilter: string;
  onSnapshot: (snap: DashboardSnapshot) => void;
  onOpenSettings?: () => void;
}

export function HealthView({ snapshot, onSnapshot, onOpenSettings }: HealthViewProps) {
  const [passingOpen, setPassingOpen] = useState(false);
  const [accountsOpen, setAccountsOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const push = usePushNotifications(snapshot.pushStatus.vapidPublicKey);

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
          <h1 className="font-display text-[22px] text-[var(--ink)]">Health</h1>
          {onOpenSettings && (
            <Button
              type="button"
              size="compact"
              variant="tertiary"
              data-open-automation-settings
              onClick={onOpenSettings}
            >
              Automation settings
            </Button>
          )}
        </div>

        <T3CoverageBanner coverage={snapshot.t3Coverage} />

        {/* Calm Hero when zero connectors are faulty/degraded and zero accounts need re-authentication */}
        {totalActionable === 0 && nonOkConnectors.length === 0 ? (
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

        {/* Notifications, Local Voice & Learned Rules */}
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] p-4">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--ink)]">
              <Bell className="size-4 text-[var(--brand)]" />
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
                onClick={async () => {
                  try {
                    const ok = await push.enable();
                    if (ok) {
                      const snap = await api.getSnapshot();
                      onSnapshot(snap);
                    }
                  } catch (err) {
                    toast.error('Push setup failed', { description: (err as Error).message });
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--brand)] px-3 py-1.5 text-xs font-semibold text-[var(--on-brand)] disabled:opacity-50"
              >
                <BellRing className="size-3.5" />
                Enable Push ({snapshot.pushStatus.subscriptionCount})
              </button>
              <button
                type="button"
                disabled={push.busy || snapshot.pushStatus.subscriptionCount === 0}
                onClick={() => void push.sendTest()}
                className="rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] disabled:opacity-40"
              >
                Send Test
              </button>
            </div>
            {push.status && (
              <p className="mt-2 text-xs text-[var(--ink-secondary)]">{push.status}</p>
            )}
            <div className="mt-4 flex items-center justify-between border-t border-[var(--hairline)] pt-3 text-xs">
              <span className="flex items-center gap-1.5 text-[var(--ink-secondary)]">
                <Mic className="size-3.5" />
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

          <div className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] p-4">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--ink)]">
              <SlidersHorizontal className="size-4 text-[var(--brand)]" />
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
                  <div key={r.id} className="flex items-center justify-between gap-2 py-2 text-xs">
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
                        onClick={async () => {
                          try {
                            const res = await api.toggleRule(r.id, !r.active);
                            onSnapshot(res.snapshot);
                          } catch (err) {
                            toast.error('Rule update failed', { description: (err as Error).message });
                          }
                        }}
                        className="rounded-lg border border-[var(--hairline-strong)] px-2 py-0.5 text-[11px] text-[var(--ink-secondary)]"
                      >
                        {r.active ? 'On' : 'Off'}
                      </button>
                      <button
                        type="button"
                        aria-label="Delete rule"
                        onClick={async () => {
                          try {
                            const res = await api.deleteRule(r.id);
                            onSnapshot(res.snapshot);
                          } catch (err) {
                            toast.error('Rule delete failed', { description: (err as Error).message });
                          }
                        }}
                        className="p-1 text-[var(--ink-tertiary)] hover:text-[var(--u-urgent-ink)]"
                      >
                        <Trash2 className="size-3.5" />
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
