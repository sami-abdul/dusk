import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowLeft, CircleAlert, Merge, Pencil, RefreshCw, Split } from 'lucide-react';
import { BRAND, TIDYING_DISCLOSURE } from '@dusk/shared';
import { ProviderLogo } from '../ProviderLogo';
import { Led } from './DuskDemoCard';
import {
  candidateChoice,
  chosenCandidate,
  planOnScreen,
  clusterSummary,
  mergeCluster,
  quotaBadge,
  rankCandidates,
  renameCluster,
  sameChoice,
  splitCluster,
  withEffort,
  withModel,
  type ScanState,
} from './import-plan';
import {
  applyClusterOverrides,
  isMachineClusterId,
  resolveClusterOverrides,
  type MaintenanceModelCandidate,
  type OnboardingPreferences,
  type OnboardingPreferencesPatch,
  type WorkspaceCluster,
} from './onboarding-types';
import { StepLayout } from './StepLayout';

function bars(count: number): number {
  return Math.min(4, Math.max(0, count));
}

const PICK_PLAN = `Then pick the T3 subscription ${BRAND.name} uses to tidy up in the background.`;

function editorialCopy(scan: ScanState): string {
  if (scan.status === 'error') return 'No threads were read. Nothing is changed.';
  if (scan.status !== 'ready' || !scan.result || scan.result.connecting) return 'Reading your T3 threads. Nothing is changed.';
  if (scan.result.source === 'synthetic') {
    return `Nothing to import yet: ${BRAND.name} cannot reach a T3 on this machine. Below is a sample of what it would find. Set up T3, then scan again.`;
  }
  const buried = scan.result.totals.buriedAsks;
  if (buried === 0) return `Nothing is buried right now. Check how your threads are grouped. ${PICK_PLAN}`;
  return `${buried} ${buried === 1 ? 'ask was' : 'asks were'} buried under later agent turns. ${BRAND.name} brings ${buried === 1 ? 'it' : 'them'} back to you. ${PICK_PLAN}`;
}

/** The left-out count: threads an agent started rather than the operator. */
function leftOutLabel(excluded: { subagents: number; total: number }): string | null {
  if (excluded.subagents > 0) return `${excluded.subagents} agent ${excluded.subagents === 1 ? 'thread' : 'threads'} left out`;
  if (excluded.total > 0) return `${excluded.total} ${excluded.total === 1 ? 'thread' : 'threads'} left out`;
  return null;
}

/**
 * Screen 3: what the read-only scan found, the workspaces it grouped (rename or merge them here),
 * and the subscription that runs background tidying. Every subscription is listed and one is always
 * picked when any exists.
 */
export function ImportPreviewStep({
  scan,
  prefs,
  onPrefsChange,
  onRescan,
  touch,
  onContinue,
  onBack,
}: {
  scan: ScanState;
  prefs: OnboardingPreferences;
  onPrefsChange: (patch: OnboardingPreferencesPatch) => void;
  onRescan: () => void;
  touch: boolean;
  onContinue: () => void;
  onBack: () => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [mergeOpen, setMergeOpen] = useState<string | null>(null);
  const radios = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (!mergeOpen || typeof window === 'undefined') return;
    const close = (event: PointerEvent) => {
      const target = event.target as Element | null;
      const chip = target?.closest?.('[data-onb-cluster]');
      if (chip?.getAttribute('data-onb-cluster') !== mergeOpen) setMergeOpen(null);
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [mergeOpen]);

  const result = scan.status === 'ready' ? scan.result : null;
  // A paired machine is still sending its threads: the counts wait for them, and setup reads again.
  const reading = scan.status === 'idle' || scan.status === 'loading' || Boolean(result?.connecting);
  // Saved choices as they apply to this scan. The list and every edit read the same ones.
  const overrides = result ? resolveClusterOverrides(result.clusters, prefs.workspaceOverrides) : prefs.workspaceOverrides;
  const clusters = result ? applyClusterOverrides(result.clusters, overrides) : [];
  // A choice saved under a machine's old ID is saved again under the machine's own, so it stays with
  // the machine if a project of that name turns up later. Only from a complete scan that holds machines
  // alone: T3's history was not read, and a choice under a plain ID there could only be a machine's.
  // With projects in the scan, a project missing from it this time may own the plain ID, so it waits. It
  // waits too while this device is turned off, since that only leaves its projects out.
  const deviceOff = Boolean(result?.machines.some((m) => m.thisDevice && m.state === 'off'));
  const machinesOnly = !deviceOff && Boolean(result?.clusters.length) && Boolean(result?.clusters.every((c) => isMachineClusterId(c.id)));
  const moved = !reading && machinesOnly && JSON.stringify(overrides) !== JSON.stringify(prefs.workspaceOverrides);
  useEffect(() => {
    if (moved) onPrefsChange({ workspaceOverrides: overrides });
  });
  const candidates = result?.maintenance.candidates ?? [];
  const smartDefault = result?.maintenance.smartDefault ?? null;
  const choice = prefs.maintenanceModel;
  const chosen = chosenCandidate(choice, candidates);
  const shown = rankCandidates(candidates, smartDefault);
  const leftOut = result ? leftOutLabel(result.totals.excluded) : null;
  const onScreen = planOnScreen(scan, choice);

  const commitRename = (cluster: WorkspaceCluster) => {
    setEditing(null);
    const next = renameCluster(overrides, cluster, draft);
    if (JSON.stringify(next) !== JSON.stringify(overrides)) onPrefsChange({ workspaceOverrides: next });
  };

  const onRenameKey = (event: KeyboardEvent<HTMLInputElement>, cluster: WorkspaceCluster) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitRename(cluster);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setEditing(null);
    }
  };

  const pick = (candidate: MaintenanceModelCandidate) => {
    if (chosen?.providerInstanceId === candidate.providerInstanceId) return;
    onPrefsChange({ maintenanceModel: candidateChoice(candidate) });
  };

  const onRadioKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0;
    if (!step || shown.length === 0) return;
    event.preventDefault();
    const current = chosen ? shown.indexOf(chosen) : -1;
    const next = (current + step + shown.length) % shown.length;
    pick(shown[next]);
    radios.current[next]?.focus();
  };

  const modelLabel = (candidate: MaintenanceModelCandidate, id: string) =>
    candidate.models.find((m) => m.id === id)?.label ?? id;
  const effortLabel = (candidate: MaintenanceModelCandidate, value: string | null) =>
    value ? candidate.effortChoices.find((e) => e.value === value)?.label ?? value : null;

  return (
    <StepLayout
      step={3}
      title="Here's what we'll import"
      copy={editorialCopy(scan)}
      extra={
        scan.status === 'ready' ? (
          <button type="button" className="onb-link" data-onb-rescan onClick={onRescan}>
            <RefreshCw className="size-3" aria-hidden="true" /> Scan again
          </button>
        ) : undefined
      }
      foot={
        <button type="button" className="onb-link" onClick={onBack}>
          <ArrowLeft className="size-3" aria-hidden="true" /> Back
        </button>
      }
    >
      <div className="onb-float" data-fit data-onb-import aria-busy={reading}>
        <div className="onb-float-head">
          <span className="inline-flex items-center gap-1.5">
            <span className="onb-float-title">Your T3 snapshot</span>
            {result?.source === 'synthetic' && (
              <span className="onb-pill" data-tone="brand" data-onb-sample>
                Sample
              </span>
            )}
          </span>
          {result && !result.connecting && leftOut && (
            <span
              className="onb-note"
              data-onb-left-out
              title={`${result.totals.excluded.subagents > 0 ? 'Threads an agent started rather than you. Also left out' : 'Left out'}: ${result.totals.excluded.settled} settled, ${result.totals.excluded.archived} archived and ${result.totals.excluded.filtered} filtered threads.`}
            >
              {leftOut}
            </span>
          )}
        </div>

        <div className="onb-float-body">
          {reading && (
            <div className="flex flex-col gap-2 py-2" aria-label="Scanning T3">
              <div className="onb-skeleton" style={{ height: 76 }} />
              <div className="onb-skeleton" style={{ height: 26, width: '70%' }} />
              <div className="onb-skeleton" style={{ height: 96 }} />
            </div>
          )}

          {scan.status === 'error' && (
            <div className="flex flex-col items-start gap-2 py-3">
              <p className="onb-status" data-tone="warn" role="alert">
                <CircleAlert aria-hidden="true" /> {scan.error ?? 'The scan did not finish.'}
              </p>
              <button type="button" className="onb-btn" data-size="xs" data-onb-retry onClick={onRescan}>
                <RefreshCw aria-hidden="true" /> Scan again
              </button>
            </div>
          )}

          {result && (
            <>
              {!result.connecting && (
                <div className="onb-led-strip">
                  <Led tone="emerald" label="Threads" value={String(result.totals.userThreads)} sub="You opened" on={bars(Math.ceil(result.totals.userThreads / 4))} />
                  <Led tone="coral" label="Buried asks" value={String(result.totals.buriedAsks)} sub="Found now" on={bars(result.totals.buriedAsks)} />
                  <Led tone="sky" label="Workspaces" value={String(clusters.length)} sub={clusterSummary(clusters)} on={bars(clusters.length)} />
                </div>
              )}
              {result.notes.map((note) => (
                <p key={note} className="onb-note mb-2" data-onb-scan-note>
                  {note}
                </p>
              ))}

              {!result.connecting && clusters.length > 0 && (
                <>
                  <div className="onb-section-label">Workspaces</div>
                  <div className="onb-clusters" role="list">
                    {clusters.map((cluster) => (
                      <div key={cluster.id} role="listitem" className="onb-cluster" data-onb-cluster={cluster.id}>
                        {editing === cluster.id ? (
                          <input
                            className="onb-cluster-input"
                            data-onb-rename-input
                            aria-label={`New name for ${cluster.label}`}
                            value={draft}
                            maxLength={40}
                            autoFocus
                            onChange={(e) => setDraft(e.target.value)}
                            onKeyDown={(e) => onRenameKey(e, cluster)}
                            onBlur={() => commitRename(cluster)}
                          />
                        ) : (
                          <span className="onb-cluster-label" title={cluster.label}>
                            {cluster.label}
                          </span>
                        )}
                        <span className="onb-cluster-count">
                          {cluster.threadCount} {cluster.threadCount === 1 ? 'thread' : 'threads'}
                        </span>
                        {cluster.buriedAskCount > 0 && (
                          <span className="onb-cluster-buried">{cluster.buriedAskCount} buried</span>
                        )}
                        {cluster.mergedFrom.length > 0 && (
                          <button
                            type="button"
                            className="onb-icon-btn"
                            data-onb-split={cluster.id}
                            aria-label={`Split ${cluster.label} back apart`}
                            onClick={() => onPrefsChange({ workspaceOverrides: splitCluster(overrides, cluster.id) })}
                          >
                            <Split aria-hidden="true" />
                          </button>
                        )}
                        {editing !== cluster.id && (
                          <button
                            type="button"
                            className="onb-icon-btn"
                            data-onb-rename={cluster.id}
                            aria-label={`Rename ${cluster.label}`}
                            onClick={() => {
                              setMergeOpen(null);
                              setDraft(cluster.label);
                              setEditing(cluster.id);
                            }}
                          >
                            <Pencil aria-hidden="true" />
                          </button>
                        )}
                        {clusters.length > 1 && (
                          <button
                            type="button"
                            className="onb-icon-btn"
                            data-onb-merge={cluster.id}
                            aria-label={`Merge ${cluster.label} into another workspace`}
                            aria-haspopup="menu"
                            aria-expanded={mergeOpen === cluster.id}
                            onClick={() => setMergeOpen((open) => (open === cluster.id ? null : cluster.id))}
                          >
                            <Merge aria-hidden="true" />
                          </button>
                        )}
                        {mergeOpen === cluster.id && (
                          <div
                            className="onb-merge-menu"
                            role="menu"
                            aria-label={`Merge ${cluster.label} into`}
                            onKeyDown={(e) => {
                              if (e.key !== 'Escape') return;
                              e.preventDefault();
                              e.stopPropagation();
                              setMergeOpen(null);
                            }}
                          >
                            {clusters
                              .filter((other) => other.id !== cluster.id)
                              .map((other, i) => (
                                <button
                                  key={other.id}
                                  type="button"
                                  role="menuitem"
                                  data-onb-merge-into={`${cluster.id}>${other.id}`}
                                  autoFocus={i === 0}
                                  onClick={() => {
                                    setMergeOpen(null);
                                    onPrefsChange({ workspaceOverrides: mergeCluster(overrides, cluster.id, other.id) });
                                  }}
                                >
                                  Into {other.label}
                                </button>
                              ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </>
              )}

              <div className="onb-section-label" id="onb-model-label">
                Background tidying
              </div>
              <p className="onb-note mb-2" data-onb-tidy-copy>
                {BRAND.name} tidies your inbox on its own. It closes asks that were already answered or
                replaced, closes reviews of pull requests that merged or closed, checks whether your
                conversations got a reply, and clears alerts that recovered. Fixed rules handle the clear
                cases. The subscription you pick handles the unclear ones.
              </p>
              {shown.length > 0 && (
                <div className="onb-models" role="radiogroup" aria-labelledby="onb-model-label" onKeyDown={onRadioKey}>
                  {shown.map((candidate, i) => {
                    const checked = chosen?.providerInstanceId === candidate.providerInstanceId;
                    const model = checked && choice ? choice.model : candidate.recommendedModel;
                    const effort = checked && choice ? choice.effort : candidate.recommendedEffort;
                    const isDefault = smartDefault?.providerInstanceId === candidate.providerInstanceId;
                    const badge = quotaBadge(candidate);
                    const effortText = effortLabel(candidate, effort);
                    return (
                      <button
                        key={candidate.providerInstanceId}
                        ref={(el) => {
                          radios.current[i] = el;
                        }}
                        type="button"
                        role="radio"
                        className="onb-model"
                        data-onb-model={candidate.providerInstanceId}
                        aria-checked={checked}
                        tabIndex={checked || (!chosen && i === 0) ? 0 : -1}
                        onClick={() => pick(candidate)}
                      >
                        <span className="onb-model-l">
                          <ProviderLogo
                            driver={candidate.driver}
                            fallbackText={candidate.shortBadge}
                            fallbackColor={candidate.accentColor}
                            className="onb-avatar onb-model-logo"
                          />
                          <span className="min-w-0">
                            <strong>
                              {candidate.displayName} · {modelLabel(candidate, model)}
                            </strong>
                            <span className="onb-model-sub">
                              {[effortText && `${effortText} effort`, isDefault && 'Recommended'].filter(Boolean).join(' · ') || 'Default effort'}
                            </span>
                          </span>
                        </span>
                        <span className="onb-pill" data-tone={badge.tone} data-onb-quota title={candidate.quota.note ?? undefined}>
                          {badge.text}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
              {chosen && choice && (chosen.models.length > 1 || chosen.effortChoices.length > 0) && (
                <div className="onb-model-opts">
                  {chosen.models.length > 1 && (
                    <select
                      className="onb-select"
                      aria-label="Cleanup model"
                      data-onb-model-select
                      value={choice.model}
                      onChange={(e) => onPrefsChange({ maintenanceModel: withModel(choice, e.target.value) })}
                    >
                      {chosen.models.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  )}
                  {chosen.effortChoices.length > 0 && (
                    <select
                      className="onb-select"
                      aria-label="Cleanup effort"
                      data-onb-effort-select
                      value={choice.effort ?? ''}
                      onChange={(e) => onPrefsChange({ maintenanceModel: withEffort(choice, e.target.value || null) })}
                    >
                      {chosen.effortChoices.map((e) => (
                        <option key={e.value} value={e.value}>
                          {e.label} effort
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}
              {(candidates.length === 0 || sameChoice(choice, smartDefault)) && (
                <p className="onb-note mt-1.5" data-onb-smart-reason>
                  {result.maintenance.reason}
                </p>
              )}
            </>
          )}
        </div>

        <div className="onb-float-foot" data-has-plan={onScreen ? '' : undefined}>
          {onScreen ? (
            // The plan and what tidying sends sit by the button, so they are on screen whenever it is
            // pressed, however long the list above. Pressing it agrees to this plan.
            <p className="onb-note onb-foot-plan" data-onb-foot-plan>
              <strong>
                Tidying with {onScreen.candidate.displayName} · {modelLabel(onScreen.candidate, onScreen.consent.plan.model)}
                {effortLabel(onScreen.candidate, onScreen.consent.plan.effort) ? ` · ${effortLabel(onScreen.candidate, onScreen.consent.plan.effort)}` : ''}.
              </strong>{' '}
              <span data-onb-tidy-sends>{TIDYING_DISCLOSURE}</span>
            </p>
          ) : (
            <span className="onb-note">Zero extra API keys</span>
          )}
          <button type="button" className="onb-btn" data-variant="glow" data-onb-continue aria-keyshortcuts="Enter" onClick={onContinue}>
            {scan.status === 'error' || result?.source === 'synthetic' ? 'Continue' : 'Import'} {!touch && <kbd className="onb-cap" aria-hidden="true">↵</kbd>}
          </button>
        </div>
      </div>
    </StepLayout>
  );
}
