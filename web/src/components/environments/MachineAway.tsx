import { useContext } from 'react';
import { MonitorOff } from 'lucide-react';
import { isHostAlert, type MachineHealth } from '@dusk/shared';
import { sinceWords } from '@/lib/comms-words';
import type { Source } from '@/lib/environments-api';
import { T3State } from '@/lib/open-in-t3';
import type { InboxCard } from '@/lib/types';

export interface AwayMachine {
  name: string;
  /** Missing until the server says how the machine stands. */
  machine?: MachineHealth;
  /** It has been away for longer than a T3 that starts again, so it is worth a word by itself. */
  missed: boolean;
}

/** The machine of a card while it does not answer, else null. An alert about a machine says so itself. */
export function useMachineAway(card: InboxCard): AwayMachine | null {
  const t3 = useContext(T3State);
  const { environmentId, environmentName, stale } = card as Partial<Source>;
  if (!stale || !environmentName || isHostAlert(card)) return null;
  const machine = t3?.machines.find(({ id }) => id === environmentId);
  return { name: environmentName, machine, missed: machine?.silent ?? true };
}

/** Under the head of a card whose machine does not answer: since when, and what becomes of an answer given now. */
export function MachineAway({ away: { name, machine }, answers, nowMs }: {
  away: AwayMachine;
  /** The card takes an answer here, which waits in the browser for the machine. */
  answers: boolean;
  nowMs: number;
}) {
  const since = sinceWords(machine?.lastSuccessAt, nowMs);
  // T3 on this computer lets the server in again by itself, so only one that stays out needs the person.
  const refused = machine?.state === 'refused' && (machine.silent || !machine.thisDevice);
  return (
    <p
      role="status"
      data-machine-away
      className="flex shrink-0 gap-2 border-b border-[var(--hairline)] bg-[var(--surface-subtle)] px-4 py-2 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]"
    >
      <MonitorOff className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {refused ? (
          <>
            {name} has to be connected again{answers && ' before it takes an answer'}.{' '}
            <a className="text-[var(--brand-ink)]" href="?view=settings&tab=connections">Connect it again</a>
          </>
        ) : machine?.state === 'off' ? (
          `${name} is turned off in Connections.`
        ) : (
          <>
            {since ? `${name} has been out of reach ${since}.` : `${name} cannot be reached right now.`}
            {answers && ' An answer waits here and goes out by itself once it is back.'}
          </>
        )}
      </span>
    </p>
  );
}
