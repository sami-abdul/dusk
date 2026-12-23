import { BRAND, mergeAlertSettings, type AlertRefusal, type AlertSettings, type AlertSettingsPatch, type TestAlertResult } from '@dusk/shared';
import { apiFetch, assertMutationResult } from './api';
import type { DashboardSnapshot } from './types';

type Saved = { ok: boolean; snapshot: DashboardSnapshot };

const post = <T,>(url: string, body: unknown) => apiFetch<T>(url, { method: 'POST', body: JSON.stringify(body) });

/** What may alert the person and when, and whether this browser gets alerts. */
export const alertsApi = {
  update: (patch: AlertSettingsPatch) =>
    apiFetch<Saved>('/api/alerts', { method: 'PATCH', body: JSON.stringify(patch) }).then(assertMutationResult),

  subscribe: (sub: { endpoint: string; keys: { p256dh: string; auth: string } }) =>
    post<Saved>('/api/push/subscribe', sub).then(assertMutationResult),

  unsubscribe: (endpoint: string) => post<Saved>('/api/push/unsubscribe', { endpoint }).then(assertMutationResult),

  status: (endpoint: string) =>
    post<{ known: boolean; refusal: AlertRefusal | null }>('/api/push/status', { endpoint }),

  test: (endpoint: string) => post<TestAlertResult>('/api/push/test', { endpoint }),
};

/** What went wrong, in a sentence. A browser reports a server that does not answer as a bare TypeError. */
export function failureText(err: unknown): string {
  return err instanceof Error && err.message && !(err instanceof TypeError) ? err.message : `${BRAND.name} did not answer.`;
}

/** Whether the server's settings already hold this change. */
export function holdsAlertPatch(settings: AlertSettings | undefined, patch: AlertSettingsPatch): boolean {
  return Boolean(settings) && JSON.stringify(mergeAlertSettings(settings!, patch)) === JSON.stringify(settings);
}
