import { Check, RefreshCw, ScanSearch } from 'lucide-react';
import { BRAND, toolState, type MachineCheckSourceResult } from '@dusk/shared';
import '../onboarding/onboarding.css';
import { ToolLogo } from '../logos/Logo';
import { foundOnComputer, onDuskComputer, scanWords } from './tool-words';
import './tool-rows.css';
import type { Tools } from './useTools';

/** `GitHub CLI: did not answer`, for a place the scan could not read. */
const failedWords = ({ label, summary }: MachineCheckSourceResult) => `${label}: ${summary.charAt(0).toLowerCase()}${summary.slice(1)}`;

/**
 * The scan of the computer Dusk runs on. It asks first: one line says what Dusk looks at, and one
 * button starts it. After that yes it runs by itself when the list opens, and this names what it
 * found and where it looked. The line stays, so what is read is always on screen.
 */
export function ToolScan({
  tools, place, here = onDuskComputer(),
}: {
  tools: Pick<Tools, 'setup' | 'services' | 'scanning' | 'loadError' | 'scanError' | 'scan'>;
  /** Where Dusk runs, from `computerWords`. */
  place: string;
  /** Whether this page is open on that computer. */
  here?: boolean;
}) {
  const { setup, services, scanning, loadError, scanError, scan } = tools;
  if (!setup && !loadError) {
    return (
      <section className="tool-scan" data-onb-check aria-busy="true" aria-label="Loading">
        {['52%', '100%', '100%', '64%'].map((width, n) => (
          <span key={n} className="onb-skeleton tool-scan-blank" style={{ width }} />
        ))}
      </section>
    );
  }
  const last = setup?.lastCheck ?? null;
  const asks = setup !== null && !setup.scanAllowed;
  const found = asks ? [] : (services ?? setup?.services ?? []).filter(foundOnComputer);
  const failed = last?.sources.filter((source) => source.state === 'failed') ?? [];
  const looking = !last && scanning;
  const title = () => {
    if (looking) return `Looking on ${place}…`;
    if (asks) return `Let ${BRAND.name} find your tools on ${place}`;
    if (found.length > 0) return `Found on ${place}`;
    return last ? `Nothing found on ${place}` : `Tools on ${place}`;
  };
  return (
    <section className="tool-scan" data-onb-check data-asks={asks || undefined} aria-labelledby="tool-scan-title">
      <div className="tool-scan-head">
        <ScanSearch aria-hidden="true" />
        <strong id="tool-scan-title" role="status">
          {title()}
        </strong>
      </div>
      {looking ? (
        <div className="tool-found" aria-hidden="true">
          <span className="onb-skeleton tool-chip-blank" />
          <span className="onb-skeleton tool-chip-blank" />
        </div>
      ) : (
        found.length > 0 && (
          <ul className="tool-found" aria-labelledby="tool-scan-title" data-onb-check-result>
            {found.map((service) => {
              const connected = toolState(service) === 'connected';
              return (
                <li key={service.id} className="tool-chip" data-onb-found={service.id} data-connected={connected || undefined}>
                  <ToolLogo id={service.id} name={service.name} size={18} />
                  {service.name}
                  {connected && <Check role="img" aria-label="connected" />}
                </li>
              );
            })}
          </ul>
        )
      )}
      {failed.map((source) => (
        <p key={source.label} className="tool-scan-failed" data-onb-check-failed={source.label}>
          {failedWords(source)}
        </p>
      ))}
      {scanError && (
        <p className="onb-status" data-tone="warn" role="alert">
          {scanError}
        </p>
      )}
      <p className="tool-scan-what">{scanWords(place, here)}</p>
      <div className="tool-scan-foot">
        {/* With no list there is nothing to fill in, and the list has a Try again of its own. */}
        {setup && (
          // One button from the question to Scan again, so the keyboard stays on it.
          <button
            type="button"
            className="onb-btn"
            data-size={asks ? undefined : 'xs'}
            data-variant={asks ? 'ink' : undefined}
            data-onb-run-check
            aria-disabled={scanning || undefined}
            onClick={() => !scanning && void scan()}
          >
            {(scanning || !asks) && <RefreshCw aria-hidden="true" data-spin={scanning || undefined} />}
            {scanning ? 'Looking…' : asks ? 'Find my tools' : 'Scan again'}
          </button>
        )}
        {last && (
          <details className="tool-places">
            <summary>Where {BRAND.name} looked</summary>
            <ul>
              {last.sources.map((source) => (
                <li key={source.label} data-onb-check-source={source.label} data-state={source.state}>
                  <strong>{source.label}</strong> {source.summary}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </section>
  );
}
