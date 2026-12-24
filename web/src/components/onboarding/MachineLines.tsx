import type { ScanMachine } from '@dusk/shared';
import { machineHints, machineText } from './import-plan';

const LABEL_ID = 'onb-origins';

/** One line for each machine of the scan: its name, and how many threads came from it or why none did. */
export function MachineLines({ machines, waited = false }: { machines: readonly ScanMachine[]; waited?: boolean }) {
  return (
    // A line and the hints below change on their own while a machine is sending, so a change is read out.
    <div className="onb-origins" aria-live="polite">
      <div className="onb-section-label" id={LABEL_ID}>Machines</div>
      <ul role="list" aria-labelledby={LABEL_ID}>
        {machines.map((machine) => (
          <li key={machine.id} className="onb-origin" data-onb-origin={machine.id} data-state={waited && machine.state === 'sending' ? 'late' : machine.state}>
            <span className="onb-origin-dot" aria-hidden="true" />
            <span className="onb-origin-name" title={machine.name}>{machine.name}</span>
            {machine.thisDevice && <span className="onb-note">This device</span>}
            <span className="onb-origin-text">{machineText(machine, waited)}</span>
          </li>
        ))}
      </ul>
      {machineHints(machines, waited).map((hint) => (
        <p key={hint} className="onb-note" data-onb-origin-hint>{hint}</p>
      ))}
    </div>
  );
}
