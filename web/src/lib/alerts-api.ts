import {
  mergeAlertSettings, type AlertRefusal, type AlertSettings, type AlertSettingsPatch, type PageAlertAnswer, type PageAlertVerdict, type TestAlertResult, type Unshown,
  type UnshownRequest,
} from '@dusk/shared';
import { apiFetch, assertMutationResult } from './api';
import type { DashboardSnapshot } from './types';

const post = <T,>(url: string, body: unknown, signal?: AbortSignal) =>
  apiFetch<T>(url, { method: 'POST', body: JSON.stringify(body), signal });

/** What may alert the person and when, and whether this browser gets alerts. */
export const alertsApi = {
  update: (patch: AlertSettingsPatch) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>('/api/alerts', { method: 'PATCH', body: JSON.stringify(patch) })
      .then(assertMutationResult),

  subscribe: (sub: { endpoint: string; keys: { p256dh: string; auth: string }; sound: boolean }, signal?: AbortSignal) =>
    post<{ ok: boolean }>('/api/push/subscribe', sub, signal),

  unsubscribe: (endpoint: string) => post<{ ok: boolean }>('/api/push/unsubscribe', { endpoint }),

  status: (endpoint: string) =>
    post<{ known: boolean; refusal: AlertRefusal | null }>('/api/push/status', { endpoint }),

  test: (endpoint: string) => post<TestAlertResult>('/api/push/test', { endpoint }),

  /** Says how this page stands to an `alert` event, and hears what it does. */
  answer: (answer: PageAlertAnswer) => post<PageAlertVerdict>('/api/alerts/page', answer),
  /** The cards of an alert that no browser on this computer showed a notification for. It takes a few seconds. */
  unshown: (request: UnshownRequest) => post<Unshown>('/api/alerts/page/unshown', request),
};

/** Whether the server's settings already hold this change. */
export function holdsAlertPatch(settings: AlertSettings | undefined, patch: AlertSettingsPatch): boolean {
  return Boolean(settings) && JSON.stringify(mergeAlertSettings(settings!, patch)) === JSON.stringify(settings);
}
