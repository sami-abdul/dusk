import type { EnvironmentView, MachineHealth, T3Health, T3LinkState } from '@dusk/shared/types';

/** A machine without a connection for this long is silent. A T3 that starts again is back sooner. */
export const SILENT_MS = 60_000;

/** A machine in Connections, and how long it has had no connection. */
export interface MachineInput {
  view: Pick<EnvironmentView, 'id' | 'name' | 'kind' | 'thisDevice' | 'status' | 'activeRoute' | 'routes'>;
  downMs: number;
}

export interface T3HealthInput {
  machines: readonly MachineInput[];
  /** The server still looks for the T3 on this computer, after a start or after setup. */
  looking: boolean;
  /** This computer's T3 is read through its history, also when it is not in Connections. */
  readsHistory: boolean;
  /** The T3 on this computer is another profile than this inbox's. */
  otherProfile: boolean;
}

function machineHealth({ view, downMs }: MachineInput): MachineHealth {
  const { id, name, kind, thisDevice, status, activeRoute, routes } = view;
  const down = status === 'degraded' || status === 'sign_in';
  // The routes are checked every few seconds. The time of the last event would call a quiet machine old.
  const answered = down ? routes.map((r) => r.lastSuccessAt ?? '').sort().at(-1) : '';
  return {
    id, name, kind, thisDevice, status, route: status === 'online' ? activeRoute : null,
    silent: down && downMs >= SILENT_MS, lastSuccessAt: answered || null,
  };
}

function linkState(machines: readonly MachineHealth[], input: T3HealthInput): T3LinkState {
  if (machines.some((m) => m.status === 'online' || m.status === 'compatibility')) return 'connected';
  if (machines.length === 0) return input.readsHistory ? 'connected' : input.looking ? 'connecting' : 'missing';
  return machines.some((m) => m.status === 'connecting' || (m.status === 'degraded' && !m.silent)) ? 'connecting' : 'offline';
}

/** How T3 stands now, for Health and its badge: every machine in Connections, and T3 as a whole. */
export function t3Health(input: T3HealthInput): T3Health {
  const machines = input.machines.map(machineHealth)
    .sort((a, b) => Number(b.thisDevice) - Number(a.thisDevice) || a.name.localeCompare(b.name));
  return { state: linkState(machines, input), otherProfile: input.otherProfile, machines };
}
