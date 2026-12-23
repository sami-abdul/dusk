import {
  ROUTE_LABELS, routeLabel,
  type ConnectedMachine, type ConnectPoll, type ConnectSignIn, type EnvironmentList, type EnvironmentPatch,
  type EnvironmentSource, type EnvironmentView, type HostStatus, type LinkedEnvironment, type LinkedEnvironmentStatus,
  type LocalDiscovery, type PairRequest, type RouteKind, type RouteSuggestion, type SetupMap,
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
export { routeLabel };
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
/** How much a report of a linked machine says about reaching it: an address counts most, then a known status. */
const linkDetail = (link: Linked) => (link.routeHints.length > 0 ? 2 : 0) + (link.status !== 'unknown' ? 1 : 0);

/**
 * Every machine the paired machines link to, once each, in the order first listed. When several
 * paired machines report the same one, the report that says most about reaching it is kept.
 */
export function discoveredMachines(machines: readonly Machine[]): Discovered[] {
  const paired = new Set(machines.map((m) => m.id));
  const found = new Map<string, Discovered>();
  for (const via of machines) {
    for (const link of via.linkedEnvironments ?? []) {
      if (paired.has(link.environmentId)) continue;
      const kept = found.get(link.environmentId);
      if (!kept || linkDetail(link) > linkDetail(kept.link)) found.set(link.environmentId, { link, via });
    }
  }
  return [...found.values()];
}

/**
 * The machines the list shows for a search. Each machine linked in T3 is listed once, under the
 * machine whose report `discoveredMachines` keeps, as the map shows it. A machine whose name matches
 * comes with every machine listed under it, and a machine with a matching linked machine comes with
 * only the matching ones.
 */
export function listMatches(machines: readonly Machine[], search: string): Machine[] {
  const query = search.toLowerCase().trim();
  const kept = new Map(discoveredMachines(machines).map(({ link, via }) => [link.environmentId, via.id]));
  const out: Machine[] = [];
  for (const machine of machines) {
    const own = (machine.linkedEnvironments ?? []).filter((link) => kept.get(link.environmentId) === machine.id);
    const named = machine.name.toLowerCase().includes(query);
    const linked = named ? own : own.filter((link) => link.label.toLowerCase().includes(query));
    if (named || linked.length) out.push({ ...machine, linkedEnvironments: linked });
  }
  return out;
}

/**
 * The machines linked in T3 that the map shows for a search: the same ones the list shows, so a
 * machine linked in T3 shows when its name matches or the machine it is listed under does.
 */
export function discoveredMatches(machines: readonly Machine[], search: string): Discovered[] {
  const query = search.toLowerCase().trim();
  return discoveredMachines(machines)
    .filter(({ link, via }) => link.label.toLowerCase().includes(query) || via.name.toLowerCase().includes(query));
}
export function openThread(link: string, source: unknown) {
  if ((source as Partial<Source>).linkOut !== 'web') return link;
  const parts = /^t3-thread:\/\/v2\/([^/]+)\/(.+)$/.exec(link);
  if (!parts) return link;
  const encode = (id: string) => encodeURIComponent(id).replaceAll('.', '%2E');
  return 'https://app.t3.codes/threads/' + encode(parts[1]) + '/' + encode(parts[2]);
}

/** The ID of the ask a card shows, for a reply to it. A card keeps its own ID when another ask takes it over. */
export const askKey = (source: Source) => `@${source.environmentId}/${source.threadId}/${source.askId}`;

const base = '/api/environments';
const path = (id: string) => '/' + encodeURIComponent(id);
const post = <T>(url: string, body: unknown = {}) => apiFetch<T>(base + url, { method: 'POST', body: JSON.stringify(body) });
export const environmentsApi = {
  list: () => apiFetch<MachineList>(base),
  discover: () => post<Discovery>('/discover-local'),
  pair: (input: PairRequest) => post<{ environment: Machine }>('/pair', input),
  setupMap: () => apiFetch<SetupMap>(base + '/setup-map'),
  scanTailnet: () => post<SetupMap>('/scan-tailnet'),
  pairLinked: (environmentId: string) => post<{ environment: Machine; map: SetupMap }>('/pair-linked', { environmentId }),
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
