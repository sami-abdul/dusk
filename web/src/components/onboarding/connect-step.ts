import type { SetupMapMachine } from '@dusk/shared';
import { isAbsent, isConnecting, isRead } from '@/lib/machines';
import type { MissingT3 } from './use-missing-t3';

/*
 * What step 2's buttons do. Nothing here goes on without a machine unless its button says so.
 */

/** Two made-up machines, so a replay shows what several machines look like. They are marked as examples. */
export const EXAMPLE_MACHINES: readonly SetupMapMachine[] = (['Build server', 'Home lab'] as const).map((label, i) => ({
  environmentId: `example-${i}`, label, source: 'paired', paired: true, routes: [],
  connection: { state: 'connected', route: i ? 't3_connect' : 'tailscale', reason: null, fix: null },
}));

/** What the main button does when it is pressed, and what it says. */
export type MainPress =
  /** Opens the page to get T3 Code from. */
  | { kind: 'get'; label: string }
  /** Connects these machines. */
  | { kind: 'connect'; ids: string[]; label: string }
  /** Asks the server for the machines again. */
  | { kind: 'reload'; label: string }
  /** Nothing until what runs has ended. */
  | { kind: 'wait'; label: string }
  /** Goes to the next step, with every machine connected. */
  | { kind: 'continue'; label: string }
  /** Goes to the next step without what it names, because no press can put that right. */
  | { kind: 'without'; label: string };

export interface ConnectPlan {
  main: MainPress;
  /** The other button, which goes on without the machines or the replies it names. Null when nothing would be left out. */
  without: string | null;
}

/** What the buttons do while this computer waits for its first T3. Going on without one is never more than one press away. */
export const waitPlan = ({ state, asked }: MissingT3): ConnectPlan => ({
  main: state === 'get' && !asked ? { kind: 'get', label: 'Get T3 Code' }
    : { kind: 'wait', label: state === 'opening' ? 'Connecting…' : 'Waiting for T3 Code…' },
  without: 'Go on without T3',
});

/** A replay shows the machines and changes nothing, so its button only goes on. */
export const REPLAY_PLAN: ConnectPlan = { main: { kind: 'continue', label: 'Continue' }, without: null };

/**
 * Whether setup waits for a machine: this device, one that was connected before, and one this
 * device's T3 links to, for as long as something here can still connect it. One that can be read and
 * not answered is not done either. A machine that only another machine or a scan knows is offered and
 * not waited for.
 */
function holds(machine: SetupMapMachine): boolean {
  const { source, paired, via, connection: { state, fix } } = machine;
  if (state === 'connected' || state === 'off' || isAbsent(machine)) return false;
  return source === 'this_device' || state === 'connecting' || (fix !== null && (paired || (source === 'linked' && !via)));
}

const isReadOnly = ({ connection }: SetupMapMachine) => connection.state === 'read_only';

/** A machine as a button names it. */
const named = (machine: SetupMapMachine) => (machine.source === 'this_device' ? 'this device' : machine.label);

const several = (machines: readonly SetupMapMachine[]) => (machines.length === 1 ? named(machines[0]) : `${machines.length} machines`);

/** The words that go on without these: without the machine, or, when its threads show already, without its replies alone. */
function goOnWithout(left: readonly SetupMapMachine[], machines: readonly SetupMapMachine[]): string {
  const read = left.filter(isRead).length;
  if (read === left.length) return `Go on without replies to ${several(left)}`;
  if (read) return 'Go on as they are';
  return `Go on without ${machines.some(isRead) ? several(left) : 'connecting'}`;
}

export function connectPlan({ machines, looking, lost }: {
  /** Null until the server has answered. */
  machines: readonly SetupMapMachine[] | null;
  looking: boolean;
  lost: boolean;
}): ConnectPlan {
  if (!machines) {
    return {
      main: lost ? { kind: 'reload', label: 'Try again' } : { kind: 'wait', label: 'Looking for your T3…' },
      without: 'Go on without connecting',
    };
  }
  const left = machines.filter(holds);
  const without = left.length ? goOnWithout(left, machines) : null;
  const press = left.filter((m) => m.connection.fix === 'press');
  const next = press.filter((m) => m.connection.state === 'ready' || isReadOnly(m));
  const ids = (list: readonly SetupMapMachine[]) => list.map((m) => m.environmentId);
  if (next.length) {
    const label = `${next.every(isReadOnly) ? 'Allow replies on' : 'Connect'} ${several(next)}`;
    return { main: { kind: 'connect', ids: ids(next), label }, without };
  }
  // Only after those that can be connected: one that connects by itself or from its own row keeps no other waiting.
  if (left.some(isConnecting)) return { main: { kind: 'wait', label: 'Connecting…' }, without };
  if (press.length) return { main: { kind: 'connect', ids: ids(press), label: 'Try again' }, without };
  if (without) return { main: { kind: 'without', label: without }, without: null };
  // More machines may come, and going on now would leave them out without a word.
  if (looking) return { main: { kind: 'wait', label: 'Looking for machines…' }, without: 'Go on without looking' };
  return { main: { kind: 'continue', label: 'Continue' }, without: null };
}
