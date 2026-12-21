import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowLeft, CircleAlert, Lock, Merge, Pencil, RefreshCw, Split } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import { Led } from './DuskDemoCard';
import {
  candidateChoice,
  chosenCandidate,
  clusterSummary,
  leaveRulesOnly,
  mergeCluster,
  MODEL_ROWS,
  quotaBadge,
  rankCandidates,
  renameCluster,
  sameChoice,
  splitCluster,
  visibleCandidates,
  withEffort,
  withModel,
  type ScanState,
} from './import-plan';
import {
  applyClusterOverrides,
  type MaintenanceModelCandidate,
  type MaintenanceModelConfig,
  type OnboardingPreferences,
  type OnboardingPreferencesPatch,
  type WorkspaceCluster,
} from './onboarding-types';
import { StepLayout } from './StepLayout';

function bars(count: number): number {
  return Math.min(4, Math.max(0, count));
}

function editorialCopy(scan: ScanState): string {
  if (scan.status === 'error') return 'No threads were read. Nothing is changed.';
  if (scan.status !== 'ready' || !scan.result || scan.result.connecting) return 'Reading your T3 threads. Nothing is changed.';
  const buried = scan.result.totals.buriedAsks;
  if (buried === 0) return 'Nothing is buried right now. Pick one T3 plan to keep things tidy.';
  return `${buried} ${buried === 1 ? 'ask was' : 'asks were'} buried under worker turns. Pick one T3 plan to keep things tidy.`;
}

/**
 * Screen 3: what the read-only scan found, the workspaces it grouped (rename or merge them here),
 * and the model that runs background cleanup, with rules-only as the zero-token choice.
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
  const [showAllModels, setShowAllModels] = useState(false);
  const remembered = useRef<MaintenanceModelConfig | null>(null);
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
  const overrides = prefs.workspaceOverrides;
  const clusters = result ? applyClusterOverrides(result.clusters, overrides) : [];
  const candidates = result?.maintenance.candidates ?? [];
  const smartDefault = result?.maintenance.smartDefault ?? { rulesOnly: true as const };
  const choice = prefs.maintenanceModel;
  const rulesOnly = choice?.rulesOnly === true;
  const chosen = chosenCandidate(choice, candidates);
  const ranked = rankCandidates(candidates, smartDefault);
  const shown = visibleCandidates(ranked, chosen, showAllModels);
  const moreCount = ranked.length - shown.length;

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
    if (!step || rulesOnly || shown.length === 0) return;
    event.preventDefault();
    const current = chosen ? shown.indexOf(chosen) : -1;
    const next = (current + step + shown.length) % shown.length;
    pick(shown[next]);
    radios.current[next]?.focus();
  };

  const toggleRulesOnly = () => {
    if (!rulesOnly) {
      if (choice && !choice.rulesOnly) remembered.current = choice;
      onPrefsChange({ maintenanceModel: { rulesOnly: true } });
      return;
    }
    onPrefsChange({ maintenanceModel: leaveRulesOnly(remembered.current, smartDefault, candidates) });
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
        <>
          <span className="onb-pill" data-tone="brand">
            <Lock aria-hidden="true" /> Read-only until you send
          </span>
          {scan.status === 'ready' && (
            <button type="button" className="onb-link" data-onb-rescan onClick={onRescan}>
              <RefreshCw className="size-3" aria-hidden="true" /> Scan again
            </button>
          )}
        </>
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
          {result && !result.connecting && (
            <span
              className="onb-note"
              title={`${result.totals.excluded.settled} settled, ${result.totals.excluded.archived} archived, ${result.totals.excluded.filtered} filtered`}
            >
              {result.totals.excluded.subagents} subagents excluded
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
                Background cleanup model
              </div>
              <div className="onb-switch-row">
                <span>
                  <span id="onb-rules-label" className="font-semibold">
                    Rules-only (0 tokens)
                  </span>
                  <span className="block text-[11px] text-[var(--ink-tertiary)]">Deterministic cleanup. No model calls.</span>
                </span>
                <button
                  type="button"
                  role="switch"
                  className="onb-switch"
                  data-onb-rules-only
                  aria-checked={rulesOnly}
                  aria-labelledby="onb-rules-label"
                  disabled={rulesOnly && candidates.length === 0}
                  onClick={toggleRulesOnly}
                />
              </div>
              {!rulesOnly && shown.length > 0 && (
                <div className="onb-models" role="radiogroup" aria-labelledby="onb-model-label" onKeyDown={onRadioKey}>
                  {shown.map((candidate, i) => {
                    const checked = chosen?.providerInstanceId === candidate.providerInstanceId;
                    const model = checked && choice && !choice.rulesOnly ? choice.model : candidate.recommendedModel;
                    const effort = checked && choice && !choice.rulesOnly ? choice.effort : candidate.recommendedEffort;
                    const isDefault = !smartDefault.rulesOnly && smartDefault.providerInstanceId === candidate.providerInstanceId;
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
                          <span className="onb-avatar" style={{ background: candidate.accentColor ?? '#3F5F9A' }} aria-hidden="true">
                            {candidate.shortBadge.slice(0, 2)}
                          </span>
                          <span className="min-w-0">
                            <strong>
                              {candidate.displayName} · {modelLabel(candidate, model)}
                            </strong>
                            <span className="onb-model-sub">
                              {[effortText && `${effortText} effort`, isDefault && 'Recommended'].filter(Boolean).join(' · ') || 'Default effort'}
                            </span>
                          </span>
                        </span>
                        <span className="onb-pill" data-tone={badge.tone} data-onb-quota>
                          {badge.text}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
              {!rulesOnly && (showAllModels ? ranked.length > MODEL_ROWS : moreCount > 0) && (
                <button
                  type="button"
                  className="onb-link mb-2"
                  data-onb-more-models
                  aria-expanded={showAllModels}
                  onClick={() => setShowAllModels((all) => !all)}
                >
                  {showAllModels ? 'Fewer plans' : `${moreCount} more ${moreCount === 1 ? 'plan' : 'plans'}`}
                </button>
              )}
              {chosen && choice && !choice.rulesOnly && (chosen.models.length > 1 || chosen.effortChoices.length > 0) && (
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
              {sameChoice(choice, smartDefault) ? (
                <p className="onb-note mt-1.5" data-onb-smart-reason>
                  {result.maintenance.reason}
                </p>
              ) : (
                candidates.length === 0 && (
                  <p className="onb-note mt-1.5">No subscription on this host can run cleanup, so {BRAND.name} uses rules only.</p>
                )
              )}
            </>
          )}
        </div>

        <div className="onb-float-foot">
          <span className="onb-note">Zero extra API keys</span>
          <button type="button" className="onb-btn" data-variant="glow" data-onb-continue aria-keyshortcuts="Enter" onClick={onContinue}>
            {scan.status === 'error' ? 'Continue' : 'Import'} {!touch && <kbd className="onb-cap" aria-hidden="true">↵</kbd>}
          </button>
        </div>
      </div>
    </StepLayout>
  );
}
