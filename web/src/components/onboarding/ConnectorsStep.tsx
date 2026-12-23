import { useCallback, useState, type RefObject } from 'react';
import { ArrowLeft } from 'lucide-react';
import { toolState } from '@dusk/shared';
import { ToolList } from '../connectors/ToolRow';
import { ToolScan } from '../connectors/ToolScan';
import { computerWords, onDuskComputer } from '../connectors/tool-words';
import { useTools, type ToolPlace, type ToolsApi } from '../connectors/useTools';
import { WhatsAppSetupRow, type Saver } from '../whatsapp/WhatsAppSetupRow';
import type { OnboardingMode } from './onboarding-types';
import { StepLayout } from './StepLayout';

/** What a row says in a replay of setup, where nothing is connected or disconnected. */
export const PREVIEW_TEXT = 'This is a preview, so nothing changes here. Connect and disconnect tools in Settings, Connectors.';

/** The tools listed after WhatsApp, as in SETUP_SERVICE_ORDER on the server. */
const WHATSAPP_GOES_BEFORE: ReadonlySet<string> = new Set(['missive', 'outlook-zoho']);

/**
 * The tool WhatsApp's row goes before, or null for the end of the list. It has a row of its own, so
 * it finds its place here: with the connected tools when it was connected before this screen
 * opened, else after Slack among the tools that are not connected.
 */
export function whatsappPlace(places: ToolPlace[], connectedAtOpen: boolean): string | null {
  if (connectedAtOpen) return places[0]?.id ?? null;
  return places.find((p) => p.state === 'not_connected' && WHATSAPP_GOES_BEFORE.has(p.id))?.id ?? null;
}

/**
 * Screen 5: tools. On the left, what the scan of this computer found. On the right, one list where
 * every tool is connected, found, or not connected, with one button that finishes the connection on
 * this screen. The scan asks once, and from then on runs by itself when the screen opens.
 */
export function ConnectorsStep({
  mode,
  touch,
  onContinue,
  onBack,
  saver,
  api,
}: {
  mode: OnboardingMode;
  touch: boolean;
  onContinue: () => void;
  onBack: () => void;
  /** Filled while something picked here is not saved yet. */
  saver?: RefObject<Saver | null>;
  api?: ToolsApi;
}) {
  const preview = mode === 'preview' ? PREVIEW_TEXT : null;
  const tools = useTools({ api, preview });
  const place = tools.setup ? computerWords(tools.setup.computer, onDuskComputer()) : 'this computer';

  const [whatsapp, setWhatsapp] = useState({ connected: false, atOpen: false });
  const onWhatsApp = useCallback(
    (connected: boolean, atOpen: boolean) => setWhatsapp((prev) => ({ connected, atOpen: atOpen ? connected : prev.atOpen })),
    []
  );
  const services = tools.services ?? [];
  const connected = services.filter((s) => toolState(s) === 'connected').length + (whatsapp.connected ? 1 : 0);

  return (
    <StepLayout
      step={5}
      title="Connect your tools"
      copy="Bring in the rest of your work. Pull requests, issues and email that need you show up next to your agents' asks."
      extra={<ToolScan tools={tools} place={place} />}
      foot={
        <button type="button" className="onb-link" onClick={onBack}>
          <ArrowLeft className="size-3" aria-hidden="true" /> Back
        </button>
      }
    >
      <div className="onb-float tools-float" data-fit data-onb-connectors>
        <div className="onb-float-head">
          <span className="onb-float-title">Your tools</span>
          {connected > 0 && (
            <span className="onb-pill" data-tone="ok" data-onb-connected-count>
              {connected} connected
            </span>
          )}
        </div>

        <div className="onb-float-body">
          {tools.loadError && (
            <div className="tools-lost" role="alert" data-onb-connectors-error>
              <p className="onb-status" data-tone="warn">
                {tools.loadError}
              </p>
              <button type="button" className="onb-btn" data-size="xs" onClick={() => void tools.start()}>
                Try again
              </button>
            </div>
          )}
          {(tools.setup || !tools.loadError) && (
            <ToolList
              tools={tools}
              place={place}
              slot={{
                before: whatsappPlace(tools.places, whatsapp.atOpen),
                node: <WhatsAppSetupRow previewText={preview} onConnectedChange={onWhatsApp} saver={saver} />,
              }}
            />
          )}
        </div>

        <div className="onb-float-foot">
          <span className="onb-foot-note">{services.length > 0 && connected === 0 ? 'Connect any of these now or later in Settings.' : ''}</span>
          <button type="button" className="onb-btn" data-variant="glow" data-onb-continue aria-keyshortcuts="Enter" onClick={onContinue}>
            Continue {!touch && <kbd className="onb-cap" aria-hidden="true">↵</kbd>}
          </button>
        </div>
      </div>
    </StepLayout>
  );
}
