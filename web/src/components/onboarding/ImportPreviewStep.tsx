import { ArrowLeft, CircleAlert, RefreshCw } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import { Led } from './DuskDemoCard';
import { WORK_STEP } from './flow-state';
import { leftOutText, type ScanState } from './import-plan';
import { MachineLines } from './MachineLines';
import { StepLayout } from './StepLayout';

function bars(count: number): number {
  return Math.min(4, Math.max(0, count));
}

interface Words {
  title: string;
  copy: string;
  /** What the main button says. It names an import only where there is something to import. */
  button: 'Import' | 'Continue';
}

/** What this screen says about a scan, and what to do on it. A replay (`live` false) connects nothing on step 2. */
function wordsFor(scan: ScanState, live: boolean): Words {
  const some = (copy: string): Words => ({ title: "Here's what we'll import", copy, button: 'Import' });
  const nothing = (copy: string): Words => ({ title: 'Nothing to import yet', copy, button: 'Continue' });
  // Setup waited, and no thread came. Any other error is a read that failed, which says nothing about what is in T3.
  if (scan.status === 'error' && scan.waited) return nothing('No threads were read. Nothing is changed.');
  if (scan.status === 'error') return { title: 'Your threads could not be read', copy: 'Press Scan again, or Continue to go on without them for now.', button: 'Continue' };
  if (scan.status !== 'ready' || !scan.result || scan.result.connecting) return some('Reading your T3 threads. Nothing is changed.');
  const { source, machines, totals: { userThreads, buriedAsks } } = scan.result;
  if (source === 'synthetic') {
    return nothing(`T3 is not connected. The card shows a sample of what ${BRAND.name} would find. Connect T3 ${live ? 'on step 2' : 'in Settings, Connections,'} to see your own threads.`);
  }
  if (userThreads === 0) {
    return nothing(machines.every(({ state }) => state === 'read')
      ? `T3 has no open threads to import. ${BRAND.name} picks up new ones by itself.`
      : !scan.waited && machines.some(({ state }) => state === 'sending')
        ? 'No threads are here yet. The card says which machine is still sending them.'
        : 'No threads came in. The card says why.');
  }
  const what = !buriedAsks
    ? `${BRAND.name} looks through these threads for asks that need you.`
    : buriedAsks === 1
      ? `1 ask is easy to miss, because newer messages came after it. ${BRAND.name} brings it back to you.`
      : `${buriedAsks} asks are easy to miss, because newer messages came after them. ${BRAND.name} brings them back to you.`;
  return some(`${what} Press Import to go on.`);
}

/** How many threads the read-only scan found, and which machine each came from. It asks for nothing. */
export function ImportPreviewStep({
  live,
  scan,
  onRescan,
  touch,
  onContinue,
  onBack,
}: {
  /** False in a replay of setup. */
  live: boolean;
  scan: ScanState;
  onRescan: () => void;
  touch: boolean;
  onContinue: () => void;
  onBack: () => void;
}) {
  const result = scan.status === 'ready' ? scan.result : null;
  // A paired machine is still sending its threads: the counts wait for them, and setup reads again.
  const reading = scan.status === 'idle' || scan.status === 'loading' || Boolean(result?.connecting);
  const { title, copy, button } = wordsFor(scan, live);
  const busy = scan.status === 'loading';
  const leftOut = result && !result.connecting ? leftOutText(result.totals.excluded) : null;

  return (
    <StepLayout
      step={WORK_STEP}
      title={title}
      copy={copy}
      extra={
        // Not taken away while the scan it started runs, which would take the keyboard's place with it.
        scan.status === 'ready' || (busy && scan.result) ? (
          <button type="button" className="onb-link" data-onb-rescan aria-disabled={busy || undefined} onClick={() => !busy && onRescan()}>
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
                  {Boolean(result.totals.buriedAsks) && (
                    <Led tone="coral" label="Asks" value={String(result.totals.buriedAsks)} sub="Easy to miss" on={bars(result.totals.buriedAsks ?? 0)} />
                  )}
                </div>
              )}
              {result.machines.length > 0 && <MachineLines machines={result.machines} waited={scan.waited} />}
              {leftOut && <p className="onb-note mb-2" data-onb-left-out>{leftOut}</p>}
              {result.notes.map((note) => (
                <p key={note} className="onb-note mb-2" data-onb-scan-note>
                  {note}
                </p>
              ))}
            </>
          )}

          {reading && (
            <div className="flex flex-col gap-2 pb-2" aria-hidden="true">
              <div className="onb-skeleton" style={{ height: 26, width: '70%' }} />
            </div>
          )}
        </div>

        <div className="onb-float-foot">
          <span className="onb-note">Nothing in T3 is changed.</span>
          <button type="button" className="onb-btn" data-variant="glow" data-onb-continue aria-keyshortcuts="Enter" onClick={onContinue}>
            {button} {!touch && <kbd className="onb-cap" aria-hidden="true">↵</kbd>}
          </button>
        </div>
      </div>
    </StepLayout>
  );
}
