import { Check, RefreshCw, ScanSearch } from 'lucide-react';
import { BRAND, toolState, type MachineCheckSourceResult } from '@dusk/shared';
import '../onboarding/onboarding.css';
import { ServiceLogo } from './service-logos';
import { foundOnComputer } from './tool-words';
import './tool-rows.css';
import type { Tools } from './useTools';

/** `GitHub CLI: did not answer`, for a place the scan could not read. */
const failedWords = ({ label, summary }: MachineCheckSourceResult) => `${label}: ${summary.charAt(0).toLowerCase()}${summary.slice(1)}`;

/**
 * What the scan of this computer found, by name, and where it looked. It runs by itself when the
 * list opens, so what it reads is always on screen.
 */
export function ToolScan({ tools, place }: { tools: Pick<Tools, 'setup' | 'services' | 'scanning' | 'loadError' | 'scanError' | 'scan'>; place: string }) {
  const { setup, services, scanning, loadError, scanError, scan } = tools;
  const last = setup?.lastCheck ?? null;
  const found = (services ?? setup?.services ?? []).filter(foundOnComputer);
  const failed = last?.sources.filter((source) => source.state === 'failed') ?? [];
  const looking = !last && (scanning || (!setup && !loadError));
  return (
    <section className="tool-scan" data-onb-check aria-labelledby="tool-scan-title">
      <div className="tool-scan-head">
        <ScanSearch aria-hidden="true" />
        <strong id="tool-scan-title" role="status">
          {looking ? `Looking on ${place}…` : found.length > 0 ? `Found on ${place}` : last ? `Nothing found on ${place}` : `Tools on ${place}`}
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
                  <ServiceLogo id={service.id} name={service.name} size={18} />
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
      <p className="tool-scan-what">
        {BRAND.name} looks at the GitHub CLI sign-in and at the tools set up in Claude Code, Codex, Cursor and Claude Desktop. It
        keeps names, never keys, and connects nothing by itself.
      </p>
      <div className="tool-scan-foot">
        {/* With no list there is nothing to fill in, and the list has a Try again of its own. */}
        {(setup || looking) && (
          <button type="button" className="onb-btn" data-size="xs" data-onb-run-check aria-disabled={looking || scanning || undefined} onClick={() => !looking && !scanning && void scan()}>
            <RefreshCw aria-hidden="true" data-spin={scanning || undefined} /> {scanning ? 'Looking…' : 'Scan again'}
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
