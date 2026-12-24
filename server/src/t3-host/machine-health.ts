import type { EnvironmentView, MachineHealth, T3Health, T3LinkState } from '@dusk/shared/types';
import type { LocalHistoryState } from '../adapters/t3-history.js';
import { SAY } from './connector.js';

/** A machine without a connection for this long is silent. A T3 that starts again is back sooner. */
export const SILENT_MS = 60_000;

/** A machine in Connections, and how long it has had no connection. */
export interface MachineInput {
  view: Pick<EnvironmentView, 'id' | 'name' | 'kind' | 'thisDevice' | 'status' | 'connection' | 'routes'>;
  downMs: number;
}

export interface T3HealthInput {
  machines: readonly MachineInput[];
  /** The server still looks for the T3 on this computer, after a start or after setup. */
  looking: boolean;
  /** What is known about reading this computer's T3 through its history. */
  history: LocalHistoryState;
  /** The T3 on this computer is another profile than this inbox's. */
  otherProfile: boolean;
}

function machineHealth({ view, downMs }: MachineInput): MachineHealth {
  const { id, name, kind, thisDevice, status, routes, connection: { state, route, reason } } = view;
  const down = status === 'degraded' || status === 'sign_in';
  // The routes are checked every few seconds. The time of the last event would call a quiet machine old.
  const answered = down ? routes.map((r) => r.lastSuccessAt ?? '').sort().at(-1) : '';
  return {
    id, name, kind, thisDevice, route,
    // While T3 on this computer is closed, Connections says why it could not be paired anew. It is let in as before.
    state: thisDevice && status === 'degraded' && state === 'refused' ? 'asleep' : state,
    // That it is asleep is what its state says.
    reason: reason === SAY.asleep ? null : reason,
    silent: (down || status === 'compatibility') && downMs >= SILENT_MS, lastSuccessAt: answered || null,
  };
}

/** Its threads are read, answered or not. */
const isRead = ({ state }: MachineHealth) => state === 'connected' || state === 'read_only' || state === 'history';

/** It is being connected, or was there a moment ago and comes back without the person. */
const isComing = ({ state, silent, thisDevice }: MachineHealth) =>
  state === 'connecting' || (!silent && (state === 'asleep' || (state === 'refused' && thisDevice)));

function linkState(machines: readonly MachineHealth[], { looking, history }: T3HealthInput): T3LinkState {
  // Read through its history, this computer needs no place in Connections. One that is turned off there is not read.
  const unlisted = !machines.some((machine) => machine.thisDevice);
  if (machines.some(isRead) || (unlisted && history === 'readable')) return 'connected';
  if (machines.some(isComing) || (unlisted && looking)) return 'connecting';
  // The reader of a computer that the person took out of Connections is not checked, and still read through.
  if (unlisted && history === 'unknown') return 'connected';
  return machines.length > 0 ? 'offline' : 'missing';
}

/** How T3 stands now, for Health and its badge: every machine in Connections, and T3 as a whole. */
export function t3Health(input: T3HealthInput): T3Health {
  const machines = input.machines.map(machineHealth)
    .sort((a, b) => Number(b.thisDevice) - Number(a.thisDevice) || a.name.localeCompare(b.name));
  return { state: linkState(machines, input), otherProfile: input.otherProfile, machines };
}
