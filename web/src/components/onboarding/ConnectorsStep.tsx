import type { RefObject } from 'react';
import { ArrowLeft } from 'lucide-react';
import { toolState } from '@dusk/shared';
import { ToolList } from '../connectors/ToolRow';
import { ToolScan } from '../connectors/ToolScan';
import { computerWords, onDuskComputer } from '../connectors/tool-words';
import { useTools, type ToolsApi } from '../connectors/useTools';
import { useWhatsAppSlot } from '../connectors/whatsapp-slot';
import type { Saver } from '../whatsapp/WhatsAppSetupRow';
import { TOOLS_STEP } from './flow-state';
import type { OnboardingMode } from './onboarding-types';
import { StepLayout } from './StepLayout';

/** What a row says in a replay of setup, where nothing is connected or disconnected. */
export const PREVIEW_TEXT = 'This is a preview, so nothing changes here. Connect and disconnect tools in Settings, Connectors.';

/**
 * The tools. On the left, what the scan of this computer found. On the right, one list where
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
  const whatsapp = useWhatsAppSlot(tools.places, { previewText: preview, saver });
  const services = tools.services ?? [];
  const connected = services.filter((s) => toolState(s) === 'connected').length + (whatsapp.connected ? 1 : 0);

  return (
    <StepLayout
      step={TOOLS_STEP}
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
          <ToolList tools={tools} place={place} slot={whatsapp.slot} />
        </div>

        <div className="onb-float-foot">
          <span className="onb-foot-note">{services.length > 0 && connected === 0 && !tools.setup?.closed ? 'Connect any of these now or later in Settings.' : ''}</span>
          <button type="button" className="onb-btn" data-variant="glow" data-onb-continue aria-keyshortcuts="Enter" onClick={onContinue}>
            Continue {!touch && <kbd className="onb-cap" aria-hidden="true">↵</kbd>}
          </button>
        </div>
      </div>
    </StepLayout>
  );
}
