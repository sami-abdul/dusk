import type { Environment, HostStatus, PairRequest, Patch, RouteKind } from '../../../server/src/t3-host/types';
import { apiFetch } from './api';
import type { ThreadMessageItem } from './types';

export type { PairRequest, Patch, RouteKind };
export const routeLabels = { local: 'This device', lan: 'LAN', tailscale: 'Tailscale', t3_connect: 'T3 Connect' };
export const statusLabel: Record<HostStatus, string> = {
  online: 'Online', connecting: 'Connecting', degraded: 'Offline', disabled: 'Off',
  sign_in: 'Pair again', compatibility: 'Local history',
};
export type Suggestion = { kind: RouteKind; origin: string };
export type Machine = Environment & { status: HostStatus; suggestedRoutes: Suggestion[]; lastSyncedAt: string | null };
export type MachineList = {
  environments: Machine[];
  connectAvailable: boolean;
  summary: { total: number; links: number; online: number; degraded: number; disabled: number };
};
export type Discovery = { name: string; environmentId: string; mode: 'rpc' | 'compatibility' };
export type SignIn = { flowId: string; userCode: string; verificationUrl: string; retryMs: number };
export type ConnectedMachine = { environmentId: string; label: string };
export type Source = {
  environmentId: string;
  environmentName: string;
  threadId: string;
  request: boolean;
  signIn: boolean;
  stale: boolean;
  linkOut: 'web' | 'app';
};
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
  poll: (flowId: string) => post<{ machines?: ConnectedMachine[]; retryMs?: number }>('/connect/poll', { flowId }),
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
