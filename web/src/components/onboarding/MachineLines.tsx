import type { ScanMachine } from '@dusk/shared';
import { machineHints, machineText } from './import-plan';

const LABEL_ID = 'onb-machines';

/** One line for each machine of the scan: its name, and how many threads came from it or why none did. */
export function MachineLines({ machines }: { machines: readonly ScanMachine[] }) {
  return (
    <div className="onb-machines">
      <div className="onb-section-label" id={LABEL_ID}>Machines</div>
      {/* A machine that is still sending changes its line on its own, so the change is read out. */}
      <ul role="list" aria-labelledby={LABEL_ID} aria-live="polite">
        {machines.map((machine) => (
          <li key={machine.id} className="onb-machine" data-onb-machine={machine.id} data-state={machine.state}>
            <span className="onb-machine-dot" aria-hidden="true" />
            <span className="onb-machine-name" title={machine.name}>{machine.name}</span>
            {machine.thisDevice && <span className="onb-note">This device</span>}
            <span className="onb-machine-text">{machineText(machine)}</span>
          </li>
        ))}
      </ul>
      {machineHints(machines).map((hint) => (
        <p key={hint} className="onb-note" data-onb-machine-hint>{hint}</p>
      ))}
    </div>
  );
}
