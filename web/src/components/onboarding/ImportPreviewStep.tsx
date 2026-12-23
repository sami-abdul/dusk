import { useEffect, useState, type KeyboardEvent } from 'react';
import { ArrowLeft, CircleAlert, Merge, Pencil, RefreshCw, Split } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import { Led } from './DuskDemoCard';
import { clusterSummary, mergeCluster, renameCluster, showsMachines, splitCluster, type ScanState } from './import-plan';
import { MachineLines } from './MachineLines';
import {
  applyClusterOverrides,
  isMachineClusterId,
  resolveClusterOverrides,
  type OnboardingPreferences,
  type OnboardingPreferencesPatch,
  type WorkspaceCluster,
} from './onboarding-types';
import { StepLayout } from './StepLayout';

function bars(count: number): number {
  return Math.min(4, Math.max(0, count));
}

/** What this screen shows and what to do on it. */
function editorialCopy(scan: ScanState, clusters: readonly WorkspaceCluster[]): string {
  if (scan.status === 'error') return 'No threads were read. Nothing is changed.';
  if (scan.status !== 'ready' || !scan.result || scan.result.connecting) return 'Reading your T3 threads. Nothing is changed.';
  if (scan.result.source === 'synthetic') {
    return `Nothing to import yet: ${BRAND.name} cannot reach a T3 on this machine. Below is a sample of what it would find. Set up T3, then scan again.`;
  }
  const buried = scan.result.totals.buriedAsks;
  const found = !buried ? '' : `${buried} ${buried === 1 ? 'ask was' : 'asks were'} buried under later agent turns. ${BRAND.name} brings ${buried === 1 ? 'it' : 'them'} back to you. `;
  if (clusters.length === 0) return `${found}Press Import to go on.`;
  if (clusters.length === 1) return `${found}Your threads are in one workspace. Rename it if you like, then press Import.`;
  // Not once machines were merged, nor when two of the same name share a workspace.
  const oneEach = clusters.every((cluster) => isMachineClusterId(cluster.id)) && clusters.length === scan.result.machines.filter((machine) => machine.threads > 0).length;
  const grouped = oneEach ? 'Each machine is a workspace of its own.' : 'Your threads are grouped by workspace.';
  return `${found}${grouped} Rename or merge them if you like, then press Import.`;
}

/** The left-out count: threads an agent started rather than the operator. */
function leftOutLabel(excluded: { subagents: number; total: number }): string | null {
  if (excluded.subagents > 0) return `${excluded.subagents} agent ${excluded.subagents === 1 ? 'thread' : 'threads'} left out`;
  if (excluded.total > 0) return `${excluded.total} ${excluded.total === 1 ? 'thread' : 'threads'} left out`;
  return null;
}

/** Screen 3: what the read-only scan found, and the workspaces it grouped, to rename or merge here. */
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
  const leftOut = result ? leftOutLabel(result.totals.excluded) : null;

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

  return (
    <StepLayout
      step={3}
      title="Here's what we'll import"
      copy={editorialCopy(scan, clusters)}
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
            <span className="onb-float-title">Your T3 threads</span>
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
          {reading && <div className="onb-skeleton my-2" style={{ height: 76 }} role="status" aria-label="Scanning T3" />}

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
          {/* No thread came within a minute. The machines still say why. */}
          {scan.status === 'error' && scan.waited && scan.result && <MachineLines machines={scan.result.machines} waited />}

          {result && (
            <>
              {!result.connecting && (
                <div className="onb-led-strip">
                  <Led tone="emerald" label="Threads" value={String(result.totals.userThreads)} sub="You opened" on={bars(Math.ceil(result.totals.userThreads / 4))} />
                  {result.totals.buriedAsks !== null && (
                    <Led tone="coral" label="Buried asks" value={String(result.totals.buriedAsks)} sub="Found now" on={bars(result.totals.buriedAsks)} />
                  )}
                  <Led tone="sky" label="Workspaces" value={String(clusters.length)} sub={clusterSummary(clusters)} on={bars(clusters.length)} />
                </div>
              )}
              {showsMachines(result.machines) && <MachineLines machines={result.machines} waited={scan.waited} />}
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
            </>
          )}

          {reading && (
            <div className="flex flex-col gap-2 pb-2" aria-hidden="true">
              <div className="onb-skeleton" style={{ height: 26, width: '70%' }} />
              <div className="onb-skeleton" style={{ height: 96 }} />
            </div>
          )}
        </div>

        <div className="onb-float-foot">
          <span className="onb-note">Nothing in T3 is changed.</span>
          <button type="button" className="onb-btn" data-variant="glow" data-onb-continue aria-keyshortcuts="Enter" onClick={onContinue}>
            {scan.status === 'error' || result?.source === 'synthetic' ? 'Continue' : 'Import'} {!touch && <kbd className="onb-cap" aria-hidden="true">↵</kbd>}
          </button>
        </div>
      </div>
    </StepLayout>
  );
}
