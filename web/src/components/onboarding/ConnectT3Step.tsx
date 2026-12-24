import { useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ExternalLink, LoaderCircle, Monitor, Plus } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import type { Machines } from '@/hooks/use-machines';
import { onDuskComputer } from '@/lib/dusk-computer';
import { isAbsent } from '@/lib/machines';
import { EXAMPLE_MACHINES, type ConnectPlan } from './connect-step';
import { elsewhereCopy, MissingT3Card, missingT3Words } from './MissingT3';
import { PairMachine } from './PairMachine';
import { StepLayout } from './StepLayout';
import { T3SetupMap } from './T3SetupMap';
import type { MissingT3 } from './use-missing-t3';

/** The line under the title: what connecting does for the person. */
export const CONNECT_COPY =
  `${BRAND.name} pairs with the T3 on this machine so it can read your threads and send your replies. Machines your T3 links to show up here too.`;

/**
 * Screen 2: the person's T3 machines, each with how it stands. The main button connects all that can
 * be connected, and only the button that says so goes on without one. A replay shows the machines as
 * they are and changes nothing. While this computer has no T3, the screen is about getting one, and it
 * turns into the list by itself once T3 is there.
 */
export function ConnectT3Step({ live, machines, plan, missing, hostName, touch, onAsk, onContinue, onWithout, onBack }: {
  /** False in a replay of setup. */
  live: boolean;
  machines: Machines;
  plan: ConnectPlan;
  missing: MissingT3 | null;
  /** The computer this app runs on, before the machines have been read. */
  hostName?: string;
  touch: boolean;
  /** The person opens the page to get T3 from. */
  onAsk: () => void;
  /** The main button. */
  onContinue: () => void;
  /** Goes on without the machines the button names. */
  onWithout: () => void;
  onBack: () => void;
}) {
  const [pairing, setPairing] = useState(false);
  /** The link that opened the form, which takes the focus back as it closes. The one that says it in its place does, once T3 came. */
  const toggle = useRef<HTMLButtonElement>(null);
  const closeForm = () => {
    setPairing(false);
    (toggle.current?.isConnected === false ? document.querySelector<HTMLElement>('[data-onb-pair-toggle]') : toggle.current)?.focus();
  };
  const { main, without } = plan;
  const waiting = main.kind === 'wait';
  const here = machines.machines?.find((machine) => machine.source === 'this_device');
  const name = here?.label ?? hostName;
  const there = onDuskComputer() ? null : name ?? null;
  const { title, copy } = missing ? missingT3Words(missing, there) : {
    title: 'Connect your T3', copy: here && isAbsent(here) && machines.machines ? elsewhereCopy(machines.machines, there) : CONNECT_COPY,
  };
  // The screen changes by itself as T3 comes, with nothing pressed, so what it says then is said aloud too.
  const words = `${title}. ${copy}`;
  const opened = useRef(words);
  /** A T3 here that is closed may be one that only leads to other computers. */
  const elsewhere = missing !== null || here?.connection.state === 'asleep';
  const pairLink = (label: string, icon: ReactNode) => (
    <button
      type="button"
      className="onb-link"
      data-onb-pair-toggle
      aria-expanded={pairing}
      onClick={(event) => { toggle.current = event.currentTarget; setPairing((open) => !open); }}
    >
      {icon} {label}
    </button>
  );
  return (
    <StepLayout
      step={2}
      title={title}
      copy={copy}
      extra={live && (
        <>
          {elsewhere && pairLink('My T3 is on another computer', <Monitor className="size-3" aria-hidden="true" />)}
          {!missing && pairLink('Add a machine with a pairing link', <Plus className="size-3" aria-hidden="true" />)}
          {pairing && <PairMachine elsewhere={elsewhere} onPair={machines.pair} onClose={closeForm} />}
          <p className="sr-only" role="status">{words === opened.current ? '' : words}</p>
        </>
      )}
      foot={
        <button type="button" className="onb-link" onClick={onBack}>
          <ArrowLeft className="size-3" aria-hidden="true" /> Back
        </button>
      }
    >
      <div className="onb-float" data-fit data-onb-map>
        {missing ? <MissingT3Card machines={machines} missing={missing} name={name ?? 'This computer'} there={there} live={live} onAsk={onAsk} /> : (
          <T3SetupMap
            machines={machines}
            examples={!live && machines.machines?.length === 1 ? EXAMPLE_MACHINES : undefined}
            live={live}
          />
        )}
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
            {main.kind === 'get' && <ExternalLink aria-label="in a new tab" />}
            {!touch && !waiting && <kbd className="onb-cap" aria-hidden="true">↵</kbd>}
          </button>
        </div>
      </div>
    </StepLayout>
  );
}
