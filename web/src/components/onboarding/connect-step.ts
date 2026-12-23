import type { SetupMapMachine } from '@dusk/shared';
import { isConnected, isConnecting } from '@/lib/machines';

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
  /** Connects these machines. */
  | { kind: 'connect'; ids: string[]; label: string }
  /** Asks the server for the machines again. */
  | { kind: 'reload'; label: string }
  /** Nothing until what runs has ended. */
  | { kind: 'wait'; label: string }
  /** Goes to the next step, with every machine connected. */
  | { kind: 'continue'; label: string }
  /** Goes to the next step without the machines it names, because nothing here can connect them. */
  | { kind: 'without'; label: string };

export interface ConnectPlan {
  main: MainPress;
  /** The other button, which goes on without the machines it names. Null when nothing would be left out. */
  without: string | null;
}

/** A replay shows the machines and changes nothing, so its button only goes on. */
export const REPLAY_PLAN: ConnectPlan = { main: { kind: 'continue', label: 'Continue' }, without: null };

/**
 * Whether setup waits for a machine: this device, one that was connected before, and one this
 * device's T3 links to, for as long as something here can still connect it. A machine that only
 * another machine or a scan knows is offered and not waited for.
 */
function holds({ source, paired, via, connection: { state, fix } }: SetupMapMachine): boolean {
  if (state === 'connected' || state === 'read_only' || state === 'off') return false;
  return source === 'this_device' || state === 'connecting' || (fix !== null && (paired || (source === 'linked' && !via)));
}

/** A machine as a button names it. */
const named = (machine: SetupMapMachine) => (machine.source === 'this_device' ? 'this device' : machine.label);

const several = (machines: readonly SetupMapMachine[]) => (machines.length === 1 ? named(machines[0]) : `${machines.length} machines`);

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
  const without = !left.length ? null : `Go on without ${machines.some(isConnected) ? several(left) : 'connecting'}`;
  if (left.some(isConnecting)) return { main: { kind: 'wait', label: 'Connecting…' }, without };
  const press = left.filter((m) => m.connection.fix === 'press');
  const ready = press.filter((m) => m.connection.state === 'ready');
  const ids = (list: readonly SetupMapMachine[]) => list.map((m) => m.environmentId);
  if (ready.length) return { main: { kind: 'connect', ids: ids(ready), label: `Connect ${several(ready)}` }, without };
  if (press.length) return { main: { kind: 'connect', ids: ids(press), label: 'Try again' }, without };
  if (without) return { main: { kind: 'without', label: without }, without: null };
  // More machines may come, and going on now would leave them out without a word.
  if (looking) return { main: { kind: 'wait', label: 'Looking for machines…' }, without: 'Go on without looking' };
  return { main: { kind: 'continue', label: 'Continue' }, without: null };
}
