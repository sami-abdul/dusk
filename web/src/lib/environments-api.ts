import {
  BRAND, routeLabel,
  type EnvironmentDisconnected, type EnvironmentList, type EnvironmentPaired, type EnvironmentPatch, type EnvironmentSource,
  type EnvironmentView, type PairRequest, type RouteKind, type SetupMap,
} from '@dusk/shared';
import { ApiError, apiFetch } from './api';
import type { ThreadMessageItem } from './types';

// The records come from the shared contracts, so the server and the browser cannot drift apart.
export type { PairRequest, RouteKind };
export type Patch = EnvironmentPatch;
export type Machine = EnvironmentView;
export type MachineList = EnvironmentList;
export type Source = EnvironmentSource;
export { routeLabel };

/** What the server said was wrong. One that did not answer gave no words, and the browser's own mean nothing to a person. */
export function saidByServer(err: unknown): string {
  return err instanceof ApiError && err.isServerJsonError ? err.message : `${BRAND.name} did not answer. Try again.`;
}

/** Whether a pairing was refused because its address is on a home network and not encrypted. The form asks the person then. */
export const asksFirst = (err: unknown) => err instanceof ApiError && err.unencrypted === true;
/** What it asks. Nothing has been sent to that address before the answer. */
export const NOT_ENCRYPTED = 'This network is not encrypted. Others on it could read along or use this connection. Connect anyway?';

const base = '/api/environments';
/** How long the server may take to say how the machines stand, before it counts as not answering. */
const ANSWER_MS = 15_000;
const path = (id: string) => '/' + encodeURIComponent(id);
const post = <T>(url: string, body: unknown = {}, signal?: AbortSignal) =>
  apiFetch<T>(base + url, { method: 'POST', body: JSON.stringify(body), signal });
export const environmentsApi = {
  list: () => apiFetch<MachineList>(base),
  pair: (input: PairRequest) => post<EnvironmentPaired>('/pair', input),
  /** Every machine this app can see, this device first, each with how it stands. */
  setupMap: () => apiFetch<SetupMap>(base + '/setup-map', { signal: AbortSignal.timeout(ANSWER_MS) }),
  scanTailnet: () => post<SetupMap>('/scan-tailnet'),
  /** Starts connecting machines and answers at once. The map then says how each one stands. */
  connect: (environmentIds: readonly string[], options?: { automatic?: boolean }) =>
    post<SetupMap>('/connect', options?.automatic ? { environmentIds, automatic: true } : { environmentIds }, AbortSignal.timeout(ANSWER_MS)),
  patch: (id: string, patch: Patch) => apiFetch<{ environment: Machine }>(base + path(id), {
    method: 'PATCH', body: JSON.stringify(patch),
  }),
  disconnect: (id: string) => apiFetch<EnvironmentDisconnected>(base + path(id), { method: 'DELETE', body: '{}' }),
  probe: (id: string) => post(path(id) + '/probe'),
  probeAll: () => post<MachineList>('/probe-all'),
  test: (id: string) => post<{ canDispatch: boolean }>(path(id) + '/test-dispatch'),
  messages: (key: string) => {
    const id = key.slice(1, key.indexOf('/'));
    const thread = key.slice(key.indexOf('/') + 1);
    return apiFetch<{ messages: ThreadMessageItem[] }>(base + path(id) + '/threads' + path(thread) + '/messages');
  },
};
