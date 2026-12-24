import { Check } from 'lucide-react';
import { BRAND, type SetupMapMachine } from '@dusk/shared';
import type { Machines } from '@/hooks/use-machines';
import { GetT3Link } from './GetT3Link';
import { MachinesWarning } from './T3SetupMap';
import type { MissingT3 } from './use-missing-t3';

/**
 * What the page says on the left while this computer has no T3, or one that has not answered yet: what it is for, and then
 * what is waited for. `there` names the computer while the page is open on another one.
 */
export function missingT3Words({ state, asked }: MissingT3, there: string | null): { title: string; copy: string } {
  if (state === 'get') {
    return {
      title: 'Get T3 Code first',
      copy: asked ? `Waiting for T3 Code. Install it and open it once, ${BRAND.name} connects by itself.`
        : `T3 Code is the free app that runs your coding agents, and ${BRAND.name} reads it to show you which of them need you.`,
    };
  }
  if (state === 'open') {
    return {
      title: 'Open T3 Code once',
      copy: `T3 Code is on ${there ?? 'this computer'}, but it has not run yet. Open it${there ? ' there' : ''}, ${BRAND.name} connects by itself.`,
    };
  }
  return { title: 'T3 Code is opening', copy: `${BRAND.name} connects as soon as it answers. That can take a minute the first time.` };
}

/** The line under the title once a T3 on another computer is connected, and this one has none. `there` is as above. */
export const elsewhereCopy = (machines: readonly SetupMapMachine[], there: string | null) => {
  const paired = machines.filter((machine) => machine.paired);
  return `${BRAND.name} shows what needs you in T3 on ${paired.length === 1 ? paired[0].label : 'those machines'}. ${there ?? 'This computer'} needs no T3 Code for that.`;
};

/** How many of the three lines are over. */
const DONE: Record<MissingT3['state'], number> = { get: 0, open: 1, opening: 2 };

/**
 * In place of the list of machines while this computer has no T3: the three things that happen, two by the person and the
 * last by itself. The screen changes by itself as T3 comes.
 */
export function MissingT3Card({ machines, missing: { state, asked }, name, there, live, onAsk }: {
  machines: Pick<Machines, 'lost' | 'note'>;
  missing: MissingT3;
  /** The computer this app runs on. */
  name: string;
  /** Its name while this page is open on another one, which is not where T3 belongs. */
  there: string | null;
  /** False in a replay of setup, whose main button only goes on. */
  live: boolean;
  /** The person opens the page to get T3 from. */
  onAsk: () => void;
}) {
  const lines = [
    { title: 'Get T3 Code', text: 'Free, for Mac, Windows and Linux.' },
    { title: 'Open it once', text: 'It sets itself up as it starts.' },
    { title: `${BRAND.name} connects by itself`, text: `Only to ${there ?? 'this computer'}. There is nothing to press.` },
  ];
  return (
    <>
      <div className="onb-float-head">
        <span className="onb-float-title truncate" title={name}>{name}</span>
        <span className="onb-pill" data-onb-live>{state === 'get' ? 'No T3 Code yet' : 'Not connected yet'}</span>
      </div>
      <div className="onb-float-body onb-missing" data-onb-missing={state}>
        {there && <p className="onb-missing-where" data-onb-where>T3 Code belongs on {there}, the computer {BRAND.name} runs on.</p>}
        <ol className="onb-missing-list">
          {lines.map(({ title, text }, i) => {
            const how = i < DONE[state] ? 'done' : i === DONE[state] ? 'now' : 'later';
            return (
              <li key={title} data-state={how} aria-current={how === 'now' ? 'step' : undefined}>
                <span className="onb-missing-mark" aria-hidden="true">{how === 'done' ? <Check /> : i + 1}</span>
                <span className="onb-machine-name">
                  <strong>{title}{how === 'done' && <span className="sr-only">, done</span>}</strong>
                  <span className="onb-machine-sub">{text}</span>
                </span>
                {i === 0 && state === 'get' && (asked || !live) && <GetT3Link onAsk={onAsk}>{asked ? 'Open the page again' : 'Get T3 Code'}</GetT3Link>}
              </li>
            );
          })}
        </ol>
        <MachinesWarning machines={machines} />
      </div>
    </>
  );
}
