import { statusLabel } from '@/lib/environments-api';
import type { LocalMachine, OnboardingEnvironment, OnboardingMode } from './onboarding-types';

export type RouteId = OnboardingEnvironment['activeRoute'];

export const ROUTE_LABELS: Record<RouteId, string> = {
  local: 'Local',
  lan: 'LAN',
  tailscale: 'Tailscale',
  t3_connect: 'T3 Connect',
};

/**
 * The T3 server on the machine Dusk runs on. It is always on the map, found or not. Once this device
 * is paired, the map shows how Connections reaches it instead of whether T3 was found.
 */
export function localEnvironment(
  env: { localT3Detected: boolean; hostLabel: string },
  device?: LocalMachine | null
): OnboardingEnvironment {
  if (device) {
    const live = device.status === 'online' || device.status === 'compatibility';
    return {
      id: 'local',
      label: 'This device',
      detail: device.status === 'online' ? `Connected · ${device.name}` : `${statusLabel[device.status]} · ${device.name}`,
      routes: ['local'],
      activeRoute: 'local',
      online: live,
    };
  }
  // Found is not live: T3 may be stopped, and nothing reaches it until this device is paired.
  return {
    id: 'local',
    label: 'This device',
    detail: env.localT3Detected ? env.hostLabel : 'No T3 server found',
    routes: ['local'],
    activeRoute: 'local',
    online: false,
  };
}

/** Two made-up machines, so a replay shows what a multi-machine setup looks like. */
export const SAMPLE_ENVIRONMENTS: readonly OnboardingEnvironment[] = [
  {
    id: 'sample-build',
    label: 'Build server',
    detail: '9 threads',
    routes: ['lan', 'tailscale', 't3_connect'],
    activeRoute: 'tailscale',
    online: true,
  },
  {
    id: 'sample-lab',
    label: 'Home lab',
    detail: '2 threads',
    routes: ['lan', 't3_connect'],
    activeRoute: 't3_connect',
    online: true,
  },
];

/**
 * The machines on the map: this device first, then what another part of Dusk supplies. A replay
 * with nothing supplied shows the samples; a first run shows only what is real.
 */
export function mapEnvironments(
  local: OnboardingEnvironment,
  supplied: readonly OnboardingEnvironment[] | undefined,
  mode: OnboardingMode
): OnboardingEnvironment[] {
  const others = (supplied ?? (mode === 'preview' ? SAMPLE_ENVIRONMENTS : [])).filter((e) => e.id !== local.id);
  return [local, ...others];
}

export interface MapSelection {
  /** The route chosen for each machine, where it differs from the machine's own. */
  routes: Record<string, RouteId>;
  /** Machines left out. This device cannot be left out. */
  excluded: string[];
}

export const emptyMapSelection: MapSelection = { routes: {}, excluded: [] };

export function routeFor(selection: MapSelection, env: OnboardingEnvironment): RouteId {
  const chosen = selection.routes[env.id];
  return chosen && env.routes.includes(chosen) ? chosen : env.activeRoute;
}

export function chooseRoute(selection: MapSelection, env: OnboardingEnvironment, route: RouteId): MapSelection {
  if (!env.routes.includes(route) || routeFor(selection, env) === route) return selection;
  return { ...selection, routes: { ...selection.routes, [env.id]: route } };
}

export function toggleEnvironment(selection: MapSelection, envId: string): MapSelection {
  if (envId === 'local') return selection;
  const excluded = selection.excluded.includes(envId)
    ? selection.excluded.filter((id) => id !== envId)
    : [...selection.excluded, envId];
  return { ...selection, excluded };
}

export function liveCount(envs: readonly OnboardingEnvironment[], selection: MapSelection): number {
  return envs.filter((e) => e.online && !selection.excluded.includes(e.id)).length;
}
