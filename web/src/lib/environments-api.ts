import {
  ROUTE_LABELS,
  type ConnectedMachine, type ConnectPoll, type ConnectSignIn, type EnvironmentList, type EnvironmentPatch,
  type EnvironmentSource, type EnvironmentView, type HostStatus, type LinkedEnvironment, type LinkedEnvironmentStatus,
  type LocalDiscovery, type PairRequest, type RouteKind, type RouteSuggestion,
} from '@dusk/shared';
import { apiFetch } from './api';
import type { ThreadMessageItem } from './types';

// The records come from the shared contracts, so the server and the browser cannot drift apart.
export type { ConnectedMachine, PairRequest, RouteKind };
export type Patch = EnvironmentPatch;
export type Suggestion = RouteSuggestion;
export type Machine = EnvironmentView;
export type MachineList = EnvironmentList;
export type Discovery = LocalDiscovery;
export type SignIn = ConnectSignIn;
export type Source = EnvironmentSource;
export const routeLabels = ROUTE_LABELS;
export const statusLabel: Record<HostStatus, string> = {
  online: 'Online', connecting: 'Connecting', degraded: 'Offline', disabled: 'Off',
  sign_in: 'Pair again', compatibility: 'Local history',
};
export type Linked = LinkedEnvironment;
/** A machine a paired machine links to in T3, with the machine that reported it. */
export type Discovered = { link: Linked; via: Machine };
export const linkStatusLabel: Record<LinkedEnvironmentStatus, string> = {
  reachable: 'Reachable', unreachable: 'Not reachable', expired: 'Link expired', unknown: 'Linked in T3',
};
/** Every machine the paired machines link to, once each, in the order they are listed. */
export function discoveredMachines(machines: readonly Machine[]): Discovered[] {
  const seen = new Set(machines.map((m) => m.id));
  const out: Discovered[] = [];
  for (const via of machines) {
    for (const link of via.linkedEnvironments ?? []) {
      if (seen.has(link.environmentId)) continue;
      seen.add(link.environmentId);
      out.push({ link, via });
    }
  }
  return out;
}
export function openThread(link: string, source: unknown) {
  if ((source as Partial<Source>).linkOut !== 'web') return link;
  const parts = /^t3-thread:\/\/v2\/([^/]+)\/(.+)$/.exec(link);
  if (!parts) return link;
  const encode = (id: string) => encodeURIComponent(id).replaceAll('.', '%2E');
  return 'https://app.t3.codes/threads/' + encode(parts[1]) + '/' + encode(parts[2]);
}

const base = '/api/environments';
const path = (id: string) => '/' + encodeURIComponent(id);
const post = <T>(url: string, body: unknown = {}) => apiFetch<T>(base + url, { method: 'POST', body: JSON.stringify(body) });
export const environmentsApi = {
  list: () => apiFetch<MachineList>(base),
  discover: () => post<Discovery>('/discover-local'),
  pair: (input: PairRequest) => post<{ environment: Machine }>('/pair', input),
  start: () => post<SignIn>('/connect/start'),
  poll: (flowId: string) => post<ConnectPoll>('/connect/poll', { flowId }),
  patch: (id: string, patch: Patch) => apiFetch<{ environment: Machine }>(base + path(id), {
    method: 'PATCH', body: JSON.stringify(patch),
  }),
  disconnect: (id: string) => apiFetch(base + path(id), { method: 'DELETE', body: '{}' }),
  probe: (id: string) => post(path(id) + '/probe'),
  probeAll: () => post<MachineList>('/probe-all'),
  test: (id: string) => post<{ canDispatch: boolean }>(path(id) + '/test-dispatch'),
  messages: (key: string) => {
    const id = key.slice(1, key.indexOf('/'));
    const thread = key.slice(key.indexOf('/') + 1);
    return apiFetch<{ messages: ThreadMessageItem[] }>(base + path(id) + '/threads' + path(thread) + '/messages');
  },
  reply: (source: Source, cardId: string, text: string, requestId: string) =>
    post(path(source.environmentId) + '/reply', {
      cardId, text, requestId, threadId: source.threadId, environmentId: source.environmentId, confirmed: true,
    }),
};
