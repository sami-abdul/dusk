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
}): {
  missing: MissingT3 | null;
  /** A T3 opens here while another computer is connected already, so the list stays and this computer keeps nobody. */
  beside: boolean;
  ask: () => void;
} {
  const { machines: list, connect } = machines;
  const [asked, setAsked] = useState(false);
  /** The screen has said that it waits for a T3 here. Leaving it ends that. */
  const [waited, setWaited] = useState(false);
  /** The T3 that came has answered, or had its minute for that. From then on the list says how it stands. */
  const [over, setOver] = useState(false);
  /** The list as the screen opened. T3 may have come since, so the screen has said nothing before the next one. */
  const before = useRef(list);
  if (!open) before.current = list;
  const tried = useRef(false);

  const here = list?.find((machine) => machine.source === 'this_device');
  const none = !here || isAbsent(here);
  // A T3 on another computer is one too. Then the list shows that one, and this computer as it is.
  const elsewhere = Boolean(list?.some((machine) => machine.source !== 'this_device' && machine.paired));
  const absent = !elsewhere && t3 !== undefined && t3 !== 'ready' && none
    ? t3 === 'not_installed' ? 'get' as const : 'open' as const : null;
  useEffect(() => {
    if (open && (!absent || list === before.current)) return;
    setWaited(open);
    setOver(false);
  }, [absent, list, open]);

  // T3 puts down its files some seconds before it answers.
  const silent = !none && here.connection.state === 'asleep';
  const opening = waited && !over && t3 === 'ready' && silent && !here.paired;
  const answered = waited && !none && !silent;
  useEffect(() => {
    if (answered) setOver(true);
    if (!opening) return;
    const timer = setTimeout(() => setOver(true), OPENING_MS);
    return () => clearTimeout(timer);
  }, [answered, opening]);

  const comes = live && waited && here?.paired === false && here.connection.state === 'ready' && here.connection.fix === 'press'
    ? here.environmentId : null;
  const closed = none || silent;
  useEffect(() => {
    // Once each time it is opened. What a press could not put right is said in its row, with a button to try again.
    if (closed) tried.current = false;
    if (comes === null || tried.current) return;
    tried.current = true;
    connect([comes]);
  }, [closed, comes, connect]);

  const ask = useCallback(() => setAsked(true), []);
  const state = absent ?? (opening && !elsewhere ? 'opening' as const : null);
  return { missing: state && { state, asked }, beside: opening && elsewhere, ask };
}
