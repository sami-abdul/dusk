import { useCallback, useEffect, useRef, useState } from 'react';
import type { T3InstallState } from '@dusk/shared';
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
}): { missing: MissingT3 | null; ask: () => void } {
  const { machines: list, connect } = machines;
  const [asked, setAsked] = useState(false);
  /** The screen has said that it waits for a T3 here. Leaving it ends that. */
  const [waited, setWaited] = useState(false);
  const [late, setLate] = useState(false);
  const pressed = useRef<string | null>(null);

  const here = list?.find((machine) => machine.source === 'this_device');
  // A T3 on another computer is one too. Then the list shows that one, and this computer as it is.
  const elsewhere = list?.some((machine) => machine.source !== 'this_device' && machine.paired);
  const absent = !elsewhere && t3 !== undefined && t3 !== 'ready' && (!here || isAbsent(here))
    ? t3 === 'not_installed' ? 'get' as const : 'open' as const : null;
  useEffect(() => {
    if (!open) {
      setWaited(false);
      setLate(false);
    } else if (absent) setWaited(true);
  }, [absent, open]);

  // T3 puts down its files some seconds before it answers.
  const opening = waited && t3 === 'ready' && here?.paired === false && here.connection.state === 'asleep';
  useEffect(() => {
    if (!opening || late) return;
    const timer = setTimeout(() => setLate(true), OPENING_MS);
    return () => clearTimeout(timer);
  }, [late, opening]);

  const comes = live && waited && here?.paired === false && here.connection.state === 'ready' && here.connection.fix === 'press'
    ? here.environmentId : null;
  useEffect(() => {
    // Once. What a press could not put right is said in its row, with a button to try again.
    if (comes === null || pressed.current === comes) return;
    pressed.current = comes;
    connect([comes]);
  }, [comes, connect]);

  const ask = useCallback(() => setAsked(true), []);
  const state = absent ?? (opening && !late ? 'opening' as const : null);
  return { missing: state && { state, asked }, ask };
}
