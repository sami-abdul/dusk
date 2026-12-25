import { useCallback, useEffect, useRef, useState } from 'react';
import type { SetupMapMachine, T3InstallState } from '@dusk/shared';
import type { Machines } from '@/hooks/use-machines';
import { isAbsent } from '@/lib/machines';

/** How long a T3 that has just come may take to answer, before the list says what is wrong with it. */
export const OPENING_MS = 60_000;

/** This computer without its first T3, on the screen that helps with that. */
export interface MissingT3 {
  /** There is none, it was never opened, or it has just been opened and does not answer yet. */
  state: 'get' | 'open' | 'opening';
  /** The person has opened the page to get T3 from. */
  asked: boolean;
}

/** What has become of the T3 here that the screen waits for. */
type Arrival =
  /** There is none yet, or nobody has opened it. */
  | 'waits'
  /** It is there and has not answered yet. */
  | 'opens'
  /** It has answered, and this computer is being connected without a press. */
  | 'connects'
  /** That came to nothing, so the next press is the person's. */
  | 'offered'
  /** It refused, or did not answer in its minute, as the list says. It is connected the next time it is ready, which takes another run of a T3 that refused. */
  | 'stands'
  /** It has been connected. A disconnect after that is the person's own, and only their press undoes it. */
  | 'over';

/** The same after a list that shows this computer as `here`. */
function after(arrival: Arrival, here: SetupMapMachine | undefined): Arrival {
  if (arrival === 'over') return arrival;
  if (here?.disconnected) return 'over';
  if (!here || isAbsent(here)) return 'waits';
  const { paired, connection: { state } } = here;
  const early = arrival === 'waits' || arrival === 'opens';
  // After it has come once, a connection that runs is one the person has pressed for.
  if (state === 'connecting') return early ? 'connects' : arrival;
  if (paired) return 'over';
  if (state === 'ready') return early || arrival === 'stands' ? 'connects' : 'offered';
  // T3 puts down its files some seconds before it answers, and its command can come later still.
  return early && here.opening ? 'opens' : 'stands';
}

/**
 * Step 2 for a computer that has no T3 yet: what is missing, or null when the screen shows the machines. The screen says
 * that a T3 opened here connects by itself, so while it is `open` one that comes is connected without a press. That holds
 * for this computer alone, and not in a replay of setup.
 */
export function useMissingT3({ machines, t3, open, live }: {
  machines: Machines;
  /** How far T3 is set up here, also before the machines have been read. */
  t3: T3InstallState | undefined;
  open: boolean;
  live: boolean;
}): {
  missing: MissingT3 | null;
  /** A T3 comes here while another computer is connected already, so the list stays and this computer keeps nobody. */
  beside: boolean;
  ask: () => void;
} {
  const { machines: list, connect } = machines;
  const [asked, setAsked] = useState(false);
  /** How it stood with the last list. Null until the screen has said that it waits, and again once it is left. */
  const [known, setKnown] = useState<Arrival | null>(null);
  /** The list as the screen opened. T3 may have come since, so the screen has said nothing before the next one. */
  const before = useRef(list);
  if (!open) before.current = list;

  const here = list?.find((machine) => machine.source === 'this_device');
  const none = t3 !== undefined && t3 !== 'ready' && (!here || isAbsent(here));
  const said = known ?? (none && list !== before.current ? 'waits' : null);
  const arrival = open && live && said ? after(said, here) : null;

  // What this press does not put right is said in its row, with a button to try again.
  const comes = arrival === 'connects' && here?.connection.state === 'ready' ? here.environmentId : null;
  useEffect(() => {
    setKnown(arrival);
    if (comes !== null) connect([comes], { automatic: true });
  }, [arrival, comes, connect, known]);

  const opening = arrival === 'opens';
  useEffect(() => {
    if (!opening) return;
    const timer = setTimeout(() => setKnown('stands'), OPENING_MS);
    return () => clearTimeout(timer);
  }, [opening]);

  const ask = useCallback(() => {
    setAsked(true);
    // The page that opens hides this one, which asks for no list then. What the screen has said counts all the same.
    setKnown((now) => now ?? 'waits');
  }, []);

  // A T3 on another computer is one too. Then the list shows that one, and this computer as it is.
  const elsewhere = Boolean(list?.some((machine) => machine.source !== 'this_device' && machine.paired));
  const state = elsewhere ? null : none ? (t3 === 'not_installed' ? 'get' as const : 'open' as const) : opening ? 'opening' as const : null;
  // What goes on here without a press then keeps nobody: T3 opens, connects, and is asked for the machines it links to.
  const byItself = opening || arrival === 'connects' || (arrival === 'over' && here?.connection.state === 'connected');
  return { missing: state && { state, asked }, beside: elsewhere && byItself, ask };
}
