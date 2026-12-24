import type { EnvironmentView, MachineHealth, T3Health, T3LinkState } from '@dusk/shared/types';
import { SAY } from './connector.js';

/** A machine without a connection for this long is silent. A T3 that starts again is back sooner. */
export const SILENT_MS = 60_000;

/** A machine in Connections, and how long it has had no connection. */
export interface MachineInput {
  view: Pick<EnvironmentView, 'id' | 'name' | 'kind' | 'thisDevice' | 'status' | 'connection' | 'routes'>;
  downMs: number;
  /** Its T3 has answered since then, and took no connection all the same. */
  tookNone: boolean;
}

/** The reasons that say no more than that the machine sleeps, which its state says already. */
const ASLEEP: ReadonlySet<string | null> = new Set([SAY.asleep, SAY.asleepOnTailscale]);

export interface T3HealthInput {
  machines: readonly MachineInput[];
  /** The server still looks for the T3 on this computer, after a start or after setup. */
  looking: boolean;
  /** This computer's T3 is read through its history, also when it is not in Connections. */
  readsHistory: boolean;
  /** The T3 on this computer is another profile than this inbox's. */
  otherProfile: boolean;
  /** This computer has no T3, and this inbox never belonged to one here. */
  never: boolean;
}

function machineHealth({ view, downMs, tookNone }: MachineInput, readsHistory: boolean): MachineHealth {
  const { id, name, kind, thisDevice, status, routes, connection: { state, route, reason } } = view;
  const down = status === 'degraded' || status === 'sign_in';
  // The routes are checked every few seconds. The time of the last event would call a quiet machine old.
  const answered = down ? routes.map((r) => r.lastSuccessAt ?? '').sort().at(-1) : '';
  // Read through its history, and closed as far as anybody knows. One that was never paired may run, and its reason says what keeps it out.
  const closed = status === 'compatibility' && (reason === SAY.history || routes.some((r) => r.mode === 'rpc'));
  let shown = state;
  // While T3 on this computer is closed, Connections says why it could not be paired anew. It is let in as before.
  if (thisDevice && status === 'degraded' && state === 'refused') shown = 'asleep';
  // A press that got no answer does not undo that the T3 there ended the connection.
  if (!thisDevice && status === 'sign_in' && state === 'asleep') shown = 'refused';
  // The history of T3 on this computer is read all the same, so its threads show. Only an answer does not get through.
  // One that answers each check and takes no connection is as far away as one that sleeps.
  const isAway = shown === 'asleep' || shown === 'refused' || (shown === 'connecting' && tookNone);
  const isShown = thisDevice && readsHistory && isAway;
  return {
    id, name, kind, thisDevice, route, state: isShown ? 'history' : shown,
    ...(isShown && shown === 'refused' && { refused: true as const }),
    reason: ASLEEP.has(reason) || closed || (isShown && shown === 'asleep') ? null : reason,
    // One that answers again is on its way, however long it was away. Not when that has come to nothing before.
    silent: (down || status === 'compatibility') && (state !== 'connecting' || tookNone) && downMs >= SILENT_MS,
    lastSuccessAt: answered || null,
  };
}

/** Its threads are read, answered or not. */
const isRead = ({ state }: MachineHealth) => state === 'connected' || state === 'read_only' || state === 'history';

/** It is being connected, or was there a moment ago and comes back without the person. */
const isComing = ({ state, silent, thisDevice }: MachineHealth) =>
  !silent && (state === 'connecting' || state === 'asleep' || (state === 'refused' && thisDevice));

function linkState(machines: readonly MachineHealth[], input: T3HealthInput): T3LinkState {
  if (input.never && machines.length === 0) return 'absent';
  // The history is read for this computer's T3 also while only other machines are in Connections. One that is there says it itself.
  if (machines.some(isRead) || (input.readsHistory && !machines.some((machine) => machine.thisDevice))) return 'connected';
  if (machines.length === 0) return input.looking ? 'connecting' : 'missing';
  return machines.some(isComing) ? 'connecting' : 'offline';
}

/** How T3 stands now, for Health and its badge: every machine in Connections, and T3 as a whole. */
export function t3Health(input: T3HealthInput): T3Health {
  const machines = input.machines.map((machine) => machineHealth(machine, input.readsHistory))
    .sort((a, b) => Number(b.thisDevice) - Number(a.thisDevice) || a.name.localeCompare(b.name));
  return { state: linkState(machines, input), otherProfile: input.otherProfile, machines };
}
