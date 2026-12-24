import { useRef, useState } from 'react';
import { ArrowLeft, LoaderCircle, Plus } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import type { Machines } from '@/hooks/use-machines';
import { EXAMPLE_MACHINES, type ConnectPlan } from './connect-step';
import { PairMachine } from './PairMachine';
import { StepLayout } from './StepLayout';
import { T3SetupMap } from './T3SetupMap';

/** The line under the title: what connecting does for the person. */
export const CONNECT_COPY =
  `${BRAND.name} pairs with the T3 on this machine so it can read your threads and send your replies. Machines your T3 links to show up here too.`;

/**
 * Screen 2: the person's T3 machines, each with how it stands. The main button connects all that can
 * be connected, and only the button that says so goes on without one. A replay shows the machines as
 * they are and changes nothing.
 */
export function ConnectT3Step({ live, machines, plan, touch, onContinue, onWithout, onBack }: {
  /** False in a replay of setup. */
  live: boolean;
  machines: Machines;
  plan: ConnectPlan;
  touch: boolean;
  /** The main button. */
  onContinue: () => void;
  /** Goes on without the machines the button names. */
  onWithout: () => void;
  onBack: () => void;
}) {
  const [pairing, setPairing] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const { main, without } = plan;
  const waiting = main.kind === 'wait';
  return (
    <StepLayout
      step={2}
      title="Connect your T3"
      copy={CONNECT_COPY}
      extra={live && (
        <>
          <button
            ref={toggle}
            type="button"
            className="onb-link"
            data-onb-pair-toggle
            aria-expanded={pairing}
            onClick={() => setPairing((open) => !open)}
          >
            <Plus className="size-3" aria-hidden="true" /> Add a machine with a pairing link
          </button>
          {pairing && <PairMachine onPair={machines.pair} onClose={() => { setPairing(false); toggle.current?.focus(); }} />}
        </>
      )}
      foot={
        <button type="button" className="onb-link" onClick={onBack}>
          <ArrowLeft className="size-3" aria-hidden="true" /> Back
        </button>
      }
    >
      <div className="onb-float" data-fit data-onb-map>
        <T3SetupMap
          machines={machines}
          examples={!live && machines.machines?.length === 1 ? EXAMPLE_MACHINES : undefined}
          live={live}
        />
        <div className="onb-float-foot onb-connect-foot">
          {without && (
            <button type="button" className="onb-link" data-onb-without onClick={onWithout}>
              <span className="truncate">{without}</span>
            </button>
          )}
          {/* Not `disabled` while it waits, which would take the keyboard's place away from it. */}
          <button
            type="button"
            className="onb-btn"
            data-variant="glow"
            data-onb-continue
            data-onb-continue-kind={main.kind}
            aria-disabled={waiting || undefined}
            aria-busy={waiting || undefined}
            onClick={onContinue}
          >
            {waiting && <LoaderCircle className="animate-spin" aria-hidden="true" />}
            <span className="truncate">{main.label}</span>
            {!touch && !waiting && <kbd className="onb-cap" aria-hidden="true">↵</kbd>}
          </button>
        </div>
      </div>
    </StepLayout>
  );
}
