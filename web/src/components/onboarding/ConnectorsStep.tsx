import { ArrowLeft, Check, FileUp, ShieldCheck } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import {
  chosenCount,
  monogram,
  NO_CONNECTORS,
  OAUTH_CONNECTORS,
  SAMPLE_T3_MCPS,
  toggleOAuth,
  toggleReuse,
} from './connectors';
import type {
  ConnectorIntents,
  OnboardingMode,
  OnboardingPreferencesPatch,
  T3McpSummary,
} from './onboarding-types';
import { StepLayout } from './StepLayout';

const NEUTRAL_BADGE = 'linear-gradient(135deg,#334155,#475569)';

/**
 * Screen 4: tools. MCP servers already paired in T3 are one tap to reuse, and the ones picked are
 * turned on when a first run is committed, the same as one tap in Settings. GitHub, Linear, Gmail
 * and Slack are marked for OAuth with their scope shown, and an MCP file comes in only on request:
 * both stay intents until their own consent step in Settings, Connectors.
 */
export function ConnectorsStep({
  mode,
  intents,
  t3Mcps,
  onPrefsChange,
  touch,
  onContinue,
  onBack,
}: {
  mode: OnboardingMode;
  intents: ConnectorIntents;
  t3Mcps?: readonly T3McpSummary[];
  onPrefsChange: (patch: OnboardingPreferencesPatch) => void;
  touch: boolean;
  onContinue: () => void;
  onBack: () => void;
}) {
  const mcps = t3Mcps ?? (mode === 'preview' ? SAMPLE_T3_MCPS : []);
  const set = (patch: Partial<ConnectorIntents>) => onPrefsChange({ connectorIntents: patch });
  const chosen = chosenCount(intents);

  return (
    <StepLayout
      step={4}
      title="Connect your tools"
      copy="Reuse what's in T3 or link with OAuth. No disk scanning, ever."
      extra={
        <p className="onb-privacy" data-onb-privacy>
          <ShieldCheck aria-hidden="true" />
          {BRAND.name} never sweeps your disk or reads hidden credentials.
        </p>
      }
      foot={
        <button type="button" className="onb-link" onClick={onBack}>
          <ArrowLeft className="size-3" aria-hidden="true" /> Back
        </button>
      }
    >
      <div className="onb-float" data-fit data-onb-connectors>
        <div className="onb-float-head">
          <span className="onb-float-title">Connectors</span>
          {mcps.length > 0 && (
            <span className="onb-pill" data-tone="ok">
              {mcps.length} ready in T3
            </span>
          )}
        </div>

        <div className="onb-float-body">
          <div className="onb-conn-group">
            <div className="onb-section-label" id="onb-conn-t3">
              Already in T3
            </div>
            {mcps.length > 0 ? (
              <div className="onb-conn-grid" role="group" aria-labelledby="onb-conn-t3">
                {mcps.map((mcp) => {
                  const on = intents.reuseT3.includes(mcp.id);
                  return (
                    <button
                      key={mcp.id}
                      type="button"
                      className="onb-tile"
                      data-onb-reuse={mcp.id}
                      aria-pressed={on}
                      title={mcp.detail}
                      onClick={() => set(toggleReuse(intents, mcp.id))}
                    >
                      <span className="onb-tile-badge" style={{ background: NEUTRAL_BADGE }} aria-hidden="true">
                        {monogram(mcp.label)}
                      </span>
                      <span className="min-w-0">
                        <strong className="truncate">{mcp.label}</strong>
                        <span className="onb-scope">{on ? 'Reusing' : 'In T3'}</span>
                      </span>
                      {on && <Check className="onb-tile-check" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="onb-empty" data-onb-no-mcps>
                No MCP servers are paired in T3 yet.
              </p>
            )}
          </div>

          <div className="onb-conn-group">
            <div className="onb-section-label" id="onb-conn-oauth">
              Link with OAuth
            </div>
            <div className="onb-conn-grid" role="group" aria-labelledby="onb-conn-oauth">
              {OAUTH_CONNECTORS.map((connector) => {
                const on = intents.oauth.includes(connector.id);
                return (
                  <button
                    key={connector.id}
                    type="button"
                    className="onb-tile"
                    data-onb-oauth={connector.id}
                    aria-pressed={on}
                    aria-label={`${connector.label}, ${connector.scope.toLowerCase()}`}
                    title={connector.detail}
                    onClick={() => set(toggleOAuth(intents, connector.id))}
                  >
                    <span className="onb-tile-badge" style={{ background: connector.background }} aria-hidden="true">
                      {connector.monogram}
                    </span>
                    <span className="min-w-0">
                      <strong>{connector.label}</strong>
                      <span className="onb-scope">{connector.scope}</span>
                    </span>
                    {on && <Check className="onb-tile-check" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="onb-conn-group">
            <div className="onb-section-label">Bring your own</div>
            <button
              type="button"
              className="onb-tile w-full"
              data-onb-mcp-file
              aria-pressed={intents.mcpFileImportRequested}
              onClick={() => set({ mcpFileImportRequested: !intents.mcpFileImportRequested })}
            >
              <span className="onb-tile-badge" style={{ background: NEUTRAL_BADGE }} aria-hidden="true">
                <FileUp className="size-3.5" />
              </span>
              <span className="min-w-0">
                <strong>Import MCP file</strong>
                <span className="onb-tile-sub">
                  {intents.mcpFileImportRequested ? 'You pick the file after setup' : `Opt-in. ${BRAND.name} reads only the file you pick.`}
                </span>
              </span>
              {intents.mcpFileImportRequested && <Check className="onb-tile-check" aria-hidden="true" />}
            </button>
          </div>

          {chosen > 0 && (
            <p className="onb-status mt-2.5" data-tone="ok" role="status" data-onb-conn-summary>
              <Check aria-hidden="true" /> {chosen} selected. {BRAND.name} asks for consent after setup.
            </p>
          )}
        </div>

        <div className="onb-float-foot">
          <button
            type="button"
            className="onb-link"
            data-onb-skip-connectors
            onClick={() => {
              if (chosenCount(intents) > 0) onPrefsChange({ connectorIntents: { ...NO_CONNECTORS } });
              onContinue();
            }}
          >
            Skip for now
          </button>
          <button type="button" className="onb-btn" data-variant="glow" data-onb-continue aria-keyshortcuts="Enter" onClick={onContinue}>
            Continue {!touch && <kbd className="onb-cap" aria-hidden="true">↵</kbd>}
          </button>
        </div>
      </div>
    </StepLayout>
  );
}
