import { useState, type MouseEvent } from 'react';
import { Check, CircleAlert, LoaderCircle, Radar } from 'lucide-react';
import { BRAND, type SetupMapMachine } from '@dusk/shared';
import type { Machines } from '@/hooks/use-machines';
import { connectedCount, isAbsent, isConnected, machineButton, machineText } from '@/lib/machines';
import { GetT3Link } from './GetT3Link';
import { PairMachine } from './PairMachine';

/** What went wrong with a press, or that the server says nothing. */
export function MachinesWarning({ machines: { lost, note } }: { machines: Pick<Machines, 'lost' | 'note'> }) {
  const warning = lost ? `${BRAND.name} does not answer. It is asked again every few seconds.` : note;
  return warning && (
    <p className="onb-status" data-tone="warn" role="alert" data-onb-machines-note>
      <CircleAlert aria-hidden="true" />
      <span>{warning}</span>
    </p>
  );
}

/**
 * Step 2's list of T3 machines: this device, those its T3 links to, and others this app knows. Each
 * row says how the machine stands and has at most one button, for what puts it right.
 */
export function T3SetupMap({ machines, examples = [], live }: {
  machines: Machines;
  /** Made-up machines a replay adds, marked as examples and not counted. */
  examples?: readonly SetupMapMachine[];
  /** False in a replay of setup, which shows the machines and changes nothing. */
  live: boolean;
}) {
  // The machine whose pairing link is being entered.
  const [linkFor, setLinkFor] = useState<string | null>(null);
  const { machines: list, looking, tailscale, lost, scanning, t3, connect, scan, pair } = machines;
  // One can be linked in T3 on this computer, which is open and has named those it links to.
  const named = !looking && Boolean(list?.some(({ source, connection: { state } }) =>
    source === 'this_device' && ['ready', 'connecting', 'connected', 'read_only'].includes(state)));

  const press = (machine: SetupMapMachine) => (event: MouseEvent<HTMLButtonElement>) => {
    // The button goes away with the press, so its row takes the focus and Tab goes on from there.
    event.currentTarget.closest('li')?.focus();
    if (machine.connection.fix === 'link') setLinkFor(machine.environmentId);
    else connect([machine.environmentId]);
  };

  const row = (machine: SetupMapMachine, example: boolean) => {
    const { environmentId: id, label, source, connection: { state, fix } } = machine;
    const button = live && !example ? machineButton(machine) : null;
    const pairing = button !== null && fix === 'link' && linkFor === id;
    return (
      <li key={id} className="onb-machine" data-onb-machine={id} data-state={state} aria-atomic="true" tabIndex={-1}>
        <div className="onb-machine-row">
          <span className="onb-live-dot" data-state={state} aria-hidden="true" />
          <span className="onb-machine-name">
            <strong>
              <span className="truncate" title={label}>{label}</span>
              {(source === 'this_device' || example) && <span className="onb-machine-tag">{example ? 'Example' : 'This device'}</span>}
            </strong>
            <span className="onb-machine-sub" data-onb-machine-text>{machineText(machine)}</span>
          </span>
          {state === 'connecting' ? <LoaderCircle className="animate-spin" aria-hidden="true" />
            : button && !pairing ? (
              <button type="button" className="onb-btn" data-size="xs" data-onb-machine-button={id} aria-label={`${button}, ${label}`} onClick={press(machine)}>
                {button}
              </button>
            ) : isAbsent(machine) && t3 === 'not_installed' ? (
              <GetT3Link button>Get T3 Code</GetT3Link>
            ) : state === 'connected' ? <Check className="onb-machine-check" aria-hidden="true" /> : null}
        </div>
        {pairing && <PairMachine machine={machine} onPair={pair} onClose={(field) => { field.closest('li')?.focus(); setLinkFor(null); }} />}
      </li>
    );
  };

  return (
    <>
      <div className="onb-float-head">
        <span className="onb-float-title">Your T3 machines</span>
        {list && (
          <span className="onb-pill" data-tone={list.some(isConnected) ? 'ok' : undefined} data-onb-live>
            {connectedCount(list)}
          </span>
        )}
      </div>
      <div className="onb-float-body onb-machines" data-onb-machines>
        <ul className="onb-machines-list" aria-label="Your T3 machines" aria-live="polite">
          {list?.map((machine) => row(machine, false))}
          {examples.map((machine) => row(machine, true))}
        </ul>
        {(looking || (!list && !lost)) && (
          <p className="onb-status" role="status" data-onb-looking>
            <LoaderCircle className="animate-spin" aria-hidden="true" />
            <span>{list ? 'Looking for the machines your T3 links to…' : 'Looking for your T3…'}</span>
          </p>
        )}
        <MachinesWarning machines={machines} />
        {named && (
          <p className="onb-note" data-onb-one-missing>
            A computer is missing? Link it in T3: Settings, Environments, Linked environments. It shows up here by itself.
          </p>
        )}
        {live && list && tailscale && (
          <button type="button" className="onb-link" data-onb-scan-tailnet aria-disabled={scanning || undefined} onClick={() => !scanning && scan()}>
            {scanning ? <LoaderCircle className="size-3 animate-spin" aria-hidden="true" /> : <Radar className="size-3" aria-hidden="true" />}
            {scanning ? 'Looking through Tailscale…' : 'Look for more through Tailscale'}
          </button>
        )}
      </div>
    </>
  );
}
